package backup

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash"
	"io"
	"os"
	"slices"
	"strings"
	"syscall"
	"time"

	"schoty/internal/db"

	"filippo.io/age"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Source describes the instance to back up. Owner must bypass row-level security
// (superuser or BYPASSRLS); a role that cannot read every row fails instead of
// producing a partial archive.
type Source struct {
	Owner          *pgxpool.Pool
	AttachmentRoot string
	MasterKey      []byte
	AppVersion     string
	Recipients     []age.Recipient // empty: unencrypted
	TempDir        string          // spool for table data; "" uses the OS default
}

// Result describes a written archive.
type Result struct {
	Manifest *Manifest
	Bytes    int64
	SHA256   string // of the archive bytes as written (ciphertext when encrypted)
}

// tables lists data tables in foreign-key dependency order (parents first).
// Migration bookkeeping is recreated by migrations, not copied; backup_worker describes
// the running worker of this installation, not data.
func tables(ctx context.Context, q pgx.Tx) ([]Table, error) {
	rows, err := q.Query(ctx, `
SELECT c.relname, array(SELECT a.attname::text FROM pg_attribute a
  WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = '' ORDER BY a.attnum)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname NOT IN ('goose_db_version', 'river_migration', 'backup_worker')
ORDER BY c.relname`)
	if err != nil {
		return nil, err
	}
	all, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Table, error) {
		var t Table
		return t, r.Scan(&t.Name, &t.Columns)
	})
	if err != nil {
		return nil, err
	}
	rows, err = q.Query(ctx, `
SELECT DISTINCT c.relname, p.relname FROM pg_constraint k
JOIN pg_class c ON c.oid = k.conrelid JOIN pg_class p ON p.oid = k.confrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE k.contype = 'f' AND n.nspname = 'public' AND k.conrelid <> k.confrelid`)
	if err != nil {
		return nil, err
	}
	parents := map[string][]string{}
	var child, parent string
	if _, err := pgx.ForEachRow(rows, []any{&child, &parent}, func() error {
		parents[child] = append(parents[child], parent)
		return nil
	}); err != nil {
		return nil, err
	}
	// Kahn's algorithm, name order for a stable archive layout.
	ordered := make([]Table, 0, len(all))
	done := map[string]bool{}
	for len(ordered) < len(all) {
		progress := false
		for _, t := range all {
			if done[t.Name] || slices.ContainsFunc(parents[t.Name], func(p string) bool { return !done[p] }) {
				continue
			}
			done[t.Name], progress = true, true
			ordered = append(ordered, t)
		}
		if !progress {
			return nil, errors.New("foreign keys form a cycle between tables; backup order is undefined")
		}
	}
	return ordered, nil
}

func columnList(cols []string) string {
	quoted := make([]string, len(cols))
	for i, c := range cols {
		quoted[i] = pgx.Identifier{c}.Sanitize()
	}
	return strings.Join(quoted, ", ")
}

type hashingWriter struct {
	w io.Writer
	h hash.Hash
	n int64
}

func (h *hashingWriter) Write(p []byte) (int, error) {
	n, err := h.w.Write(p)
	h.h.Write(p[:n])
	h.n += int64(n)
	return n, err
}

// barrierWait bounds the wait for the backup barrier: deleters hold it only for their
// transaction, so a longer hold is another session that must not stall backups for good.
const barrierWait = 10 * time.Minute

func holdBarrier(ctx context.Context, conn *pgx.Conn) error {
	deadline := time.Now().Add(barrierWait)
	for {
		var held bool
		if err := conn.QueryRow(ctx, `SELECT pg_try_advisory_lock($1)`, db.BackupBarrier).Scan(&held); err != nil {
			return fmt.Errorf("acquire backup barrier: %w", err)
		}
		if held {
			return nil
		}
		if time.Now().After(deadline) {
			return errors.New("acquire backup barrier: backup barrier held by another session")
		}
		select {
		case <-ctx.Done():
			return fmt.Errorf("acquire backup barrier: backup barrier held by another session: %w", ctx.Err())
		case <-time.After(time.Second):
		}
	}
}

// Create writes a consistent archive to out. It holds the backup barrier, so attachment
// deletion waits, and reads the database from one repeatable-read snapshot, so other
// writes continue (ADR 0029).
func Create(ctx context.Context, src Source, out io.Writer) (*Result, error) {
	root, err := os.OpenRoot(src.AttachmentRoot)
	if err != nil {
		return nil, fmt.Errorf("open attachment root: %w", err)
	}
	defer root.Close()
	conn, err := src.Owner.Acquire(ctx)
	if err != nil {
		return nil, err
	}
	defer conn.Release()
	if err := holdBarrier(ctx, conn.Conn()); err != nil {
		return nil, err
	}
	defer func() {
		if _, err := conn.Exec(context.Background(), `SELECT pg_advisory_unlock($1)`, db.BackupBarrier); err != nil {
			_ = conn.Conn().Close(context.Background()) // ending the session releases the lock
		}
	}()
	tx, err := conn.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(context.Background())
	// Fails loudly for a role subject to RLS instead of silently skipping rows.
	if _, err := tx.Exec(ctx, `SET LOCAL row_security = off`); err != nil {
		return nil, err
	}

	m := &Manifest{Format: formatVersion, AppVersion: src.AppVersion, CreatedAt: time.Now().UTC().Truncate(time.Second),
		Encrypted: len(src.Recipients) > 0, MasterKeyCheck: masterKeyCheck(src.MasterKey), KeyRecovery: keyRecovery,
		Tables: []Table{}, Sequences: []Sequence{}, Files: []File{}}
	if err := tx.QueryRow(ctx, `SELECT COALESCE(max(version_id), 0) FROM goose_db_version WHERE is_applied`).Scan(&m.SchemaVersion); err != nil {
		return nil, err
	}
	if m.RiverVersion, err = db.RiverVersion(ctx, tx); err != nil {
		return nil, err
	}
	if m.Tables, err = tables(ctx, tx); err != nil {
		return nil, err
	}

	hw := &hashingWriter{w: out, h: sha256.New()}
	aw, err := newWriter(hw, src.Recipients, m.CreatedAt)
	if err != nil {
		return nil, err
	}
	spool, err := os.CreateTemp(src.TempDir, "schoty-backup-*.copy")
	if err != nil {
		return nil, err
	}
	defer os.Remove(spool.Name())
	defer spool.Close()
	if err := lockFile(spool); err != nil { // kept by sweepLeftovers while this runs
		return nil, err
	}
	for i := range m.Tables {
		t := &m.Tables[i]
		if err := spool.Truncate(0); err != nil {
			return nil, err
		}
		if _, err := spool.Seek(0, io.SeekStart); err != nil {
			return nil, err
		}
		tag, err := tx.Conn().PgConn().CopyTo(ctx, spool, "COPY "+pgx.Identifier{t.Name}.Sanitize()+" ("+columnList(t.Columns)+") TO STDOUT")
		if err != nil {
			return nil, fmt.Errorf("dump %s: %w", t.Name, err)
		}
		t.Rows = tag.RowsAffected()
		if t.Size, err = spool.Seek(0, io.SeekCurrent); err != nil {
			return nil, err
		}
		if _, err := spool.Seek(0, io.SeekStart); err != nil {
			return nil, err
		}
		if t.SHA256, err = aw.add(tableEntry(t.Name), t.Size, spool); err != nil {
			return nil, err
		}
	}

	// Sequences are not transactional; their current values are at least the snapshot's.
	rows, err := tx.Query(ctx, `SELECT sequencename FROM pg_sequences WHERE schemaname = 'public' ORDER BY 1`)
	if err != nil {
		return nil, err
	}
	names, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return nil, err
	}
	for _, name := range names {
		s := Sequence{Name: name}
		if err := tx.QueryRow(ctx, `SELECT last_value, is_called FROM `+pgx.Identifier{name}.Sanitize()).Scan(&s.LastValue, &s.IsCalled); err != nil {
			return nil, err
		}
		m.Sequences = append(m.Sequences, s)
	}

	// Every attachment whose committed state implies stored bytes must be included and
	// intact; a missing or changed object fails the backup rather than being omitted.
	rows, err = tx.Query(ctx, `SELECT workspace_id, id, byte_size, sha256 FROM issue_attachments
WHERE state IN ('staged', 'ready', 'deleting') ORDER BY workspace_id, id`)
	if err != nil {
		return nil, err
	}
	type object struct {
		workspace, id uuid.UUID
		size          int64
		sum           string
	}
	objects, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (object, error) {
		var o object
		return o, r.Scan(&o.workspace, &o.id, &o.size, &o.sum)
	})
	if err != nil {
		return nil, err
	}
	for _, o := range objects {
		name := fileEntry(o.workspace, o.id)
		// Non-blocking, so a FIFO planted under the root cannot stall the backup.
		f, err := root.OpenFile(o.workspace.String()+"/"+o.id.String()+".blob", os.O_RDONLY|syscall.O_NONBLOCK, 0)
		if err != nil {
			return nil, fmt.Errorf("attachment %s: %w", name, err)
		}
		info, err := f.Stat()
		if err == nil && !info.Mode().IsRegular() {
			f.Close()
			return nil, fmt.Errorf("attachment %s: not a regular file", name)
		}
		if err != nil || info.Size() != o.size {
			f.Close()
			return nil, fmt.Errorf("attachment %s: size does not match its record", name)
		}
		sum, err := aw.add(name, o.size, f)
		f.Close()
		if err != nil {
			return nil, fmt.Errorf("attachment %s: %w", name, err)
		}
		if sum != o.sum {
			return nil, fmt.Errorf("attachment %s: checksum does not match its record", name)
		}
		m.Files = append(m.Files, File{Path: name, Size: o.size, SHA256: sum})
	}

	m.ManifestMAC = manifestMAC(src.MasterKey, *m)
	raw, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return nil, err
	}
	if _, err := aw.add(manifestName, int64(len(raw)), bytes.NewReader(raw)); err != nil {
		return nil, err
	}
	if err := aw.close(); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &Result{Manifest: m, Bytes: hw.n, SHA256: hex.EncodeToString(hw.h.Sum(nil))}, nil
}
