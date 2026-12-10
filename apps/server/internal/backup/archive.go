// Package backup creates, verifies, and restores consistent instance archives:
// a logical PostgreSQL snapshot, the attachment objects it references, and a
// checksummed manifest, optionally encrypted with age (ADR 0029).
package backup

import (
	"archive/tar"
	"bufio"
	"bytes"
	"compress/gzip"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strings"
	"time"

	"filippo.io/age"
	"github.com/google/uuid"
)

const (
	formatVersion = 1
	manifestName  = "manifest.json"
	maxManifest   = 256 << 20
)

var (
	ErrEncrypted       = errors.New("archive is encrypted: an age identity is required")
	ErrCorrupt         = errors.New("archive is corrupt or incomplete")
	ErrUnsupported     = errors.New("archive format or schema is newer than this binary")
	ErrMasterKey       = errors.New("configured master key does not match the archive's instance")
	ErrTargetInUse     = errors.New("restore target is not empty")
	ErrTargetRunning   = errors.New("an Schoty server is connected to the target database")
	ErrUnauthenticated = errors.New("archive has no manifest authentication (made before 2026-12-02); restore with --allow-unauthenticated-archive only if you know it is genuine")
)

type Manifest struct {
	Format         int        `json:"format"`
	AppVersion     string     `json:"app_version"`
	CreatedAt      time.Time  `json:"created_at"`
	SchemaVersion  int64      `json:"schema_version"`
	RiverVersion   int        `json:"river_version"`
	Encrypted      bool       `json:"encrypted"`
	MasterKeyCheck string     `json:"master_key_check"`
	KeyRecovery    string     `json:"key_recovery"`
	Tables         []Table    `json:"tables"`
	Sequences      []Sequence `json:"sequences"`
	Files          []File     `json:"files"`
	// ManifestMAC authenticates everything above (and through the per-entry SHA-256s,
	// every entry) with the master key, so an archive cannot be forged from the public
	// age recipients alone. Absent in archives from before the 2026-12-02 security review.
	ManifestMAC string `json:"manifest_mac,omitempty"`
}

// manifestMAC is an HMAC-SHA256 over the manifest serialized without its MAC.
func manifestMAC(key []byte, m Manifest) string {
	m.ManifestMAC = ""
	raw, _ := json.Marshal(m)
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte("schoty backup manifest v1\n"))
	mac.Write(raw)
	return hex.EncodeToString(mac.Sum(nil))
}

// Table data is PostgreSQL COPY text for Columns (generated columns excluded),
// stored in foreign-key dependency order.
type Table struct {
	Name    string   `json:"name"`
	Columns []string `json:"columns"`
	Rows    int64    `json:"rows"`
	Size    int64    `json:"size"`
	SHA256  string   `json:"sha256"`
}

type Sequence struct {
	Name      string `json:"name"`
	LastValue int64  `json:"last_value"`
	IsCalled  bool   `json:"is_called"`
}

// File is an attachment object at files/<workspace>/<id>.blob.
type File struct {
	Path   string `json:"path"`
	Size   int64  `json:"size"`
	SHA256 string `json:"sha256"`
}

const keyRecovery = `Restoring needs (1) this archive, (2) when encrypted, an age identity matching one of
the recipients it was encrypted to, and (3) the original instance master key
(SCHOTY_MASTER_KEY_FILE). Neither key is stored in the archive. The master key seals
stored secrets such as TOTP factors; restore refuses a different key (master_key_check
is an HMAC of the key, not the key), and the manifest itself is authenticated with
the master key (manifest_mac). Keep both keys apart from the backups.`

// masterKeyCheck identifies a master key without revealing it.
func masterKeyCheck(key []byte) string {
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte("schoty backup master key check v1"))
	return hex.EncodeToString(mac.Sum(nil)[:16])
}

var tableName = regexp.MustCompile(`^[a-z_][a-z0-9_]{0,62}$`)

func tableEntry(name string) string { return "db/" + name + ".copy" }
func fileEntry(workspace, id uuid.UUID) string {
	return "files/" + workspace.String() + "/" + id.String() + ".blob"
}

// parseEntry accepts only the names this package writes; anything else is rejected
// before it can reach the database or the filesystem.
func parseEntry(name string) (table string, workspace, id uuid.UUID, ok bool) {
	if t, found := strings.CutPrefix(name, "db/"); found {
		t, found = strings.CutSuffix(t, ".copy")
		return t, uuid.Nil, uuid.Nil, found && tableName.MatchString(t)
	}
	rest, found := strings.CutPrefix(name, "files/")
	o, i, found2 := strings.Cut(rest, "/")
	i, found3 := strings.CutSuffix(i, ".blob")
	if !found || !found2 || !found3 {
		return "", uuid.Nil, uuid.Nil, false
	}
	workspace, err1 := uuid.Parse(o)
	id, err2 := uuid.Parse(i)
	if err1 != nil || err2 != nil || fileEntry(workspace, id) != name {
		return "", uuid.Nil, uuid.Nil, false
	}
	return "", workspace, id, true
}

// writer streams tar → gzip → (age) → out.
type writer struct {
	tw      *tar.Writer
	gz      *gzip.Writer
	enc     io.WriteCloser
	modTime time.Time
}

func newWriter(out io.Writer, recipients []age.Recipient, modTime time.Time) (*writer, error) {
	w := &writer{modTime: modTime}
	if len(recipients) > 0 {
		enc, err := age.Encrypt(out, recipients...)
		if err != nil {
			return nil, err
		}
		w.enc, out = enc, enc
	}
	w.gz = gzip.NewWriter(out)
	w.tw = tar.NewWriter(w.gz)
	return w, nil
}

// add writes exactly size bytes from r and returns their SHA-256.
func (w *writer) add(name string, size int64, r io.Reader) (string, error) {
	if err := w.tw.WriteHeader(&tar.Header{Typeflag: tar.TypeReg, Name: name, Size: size, Mode: 0600, ModTime: w.modTime, Format: tar.FormatPAX}); err != nil {
		return "", err
	}
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(w.tw, h), io.LimitReader(r, size))
	if err != nil {
		return "", err
	}
	if n != size {
		return "", fmt.Errorf("%s: read %d of %d bytes", name, n, size)
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func (w *writer) close() error {
	if err := w.tw.Close(); err != nil {
		return err
	}
	if err := w.gz.Close(); err != nil {
		return err
	}
	if w.enc != nil {
		return w.enc.Close()
	}
	return nil
}

// entry is one data entry seen while scanning. Body must be read by the visitor or it
// is drained; the checksum always covers the full entry.
type entry struct {
	Name      string
	Table     string
	Workspace uuid.UUID
	ID        uuid.UUID
	Body      io.Reader
}

// scan reads an archive, hands each data entry to visit, and checks every entry
// against the trailing manifest. It never trusts a name it did not parse.
func scan(in io.Reader, identities []age.Identity, visit func(entry) error) (*Manifest, []byte, error) {
	br := bufio.NewReader(in)
	var r io.Reader = br
	if head, _ := br.Peek(len("age-encryption.org/")); string(head) == "age-encryption.org/" {
		if len(identities) == 0 {
			return nil, nil, ErrEncrypted
		}
		dec, err := age.Decrypt(br, identities...)
		if err != nil {
			return nil, nil, fmt.Errorf("decrypt archive: %w", err)
		}
		r = dec
	}
	gz, err := gzip.NewReader(r)
	if err != nil {
		return nil, nil, fmt.Errorf("%w: %v", ErrCorrupt, err)
	}
	tr := tar.NewReader(gz)
	type seen struct {
		size int64
		sum  string
	}
	entries := map[string]seen{}
	var raw []byte
	for {
		hdr, err := tr.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, nil, fmt.Errorf("%w: %v", ErrCorrupt, err)
		}
		if raw != nil {
			return nil, nil, fmt.Errorf("%w: entry after manifest", ErrCorrupt)
		}
		if hdr.Typeflag != tar.TypeReg || hdr.Size < 0 {
			return nil, nil, fmt.Errorf("%w: unexpected entry type for %q", ErrCorrupt, hdr.Name)
		}
		if hdr.Name == manifestName {
			if hdr.Size > maxManifest {
				return nil, nil, fmt.Errorf("%w: manifest too large", ErrCorrupt)
			}
			if raw, err = io.ReadAll(tr); err != nil {
				return nil, nil, fmt.Errorf("%w: %v", ErrCorrupt, err)
			}
			continue
		}
		table, workspace, id, ok := parseEntry(hdr.Name)
		if !ok {
			return nil, nil, fmt.Errorf("%w: unexpected entry %q", ErrCorrupt, hdr.Name)
		}
		if _, dup := entries[hdr.Name]; dup {
			return nil, nil, fmt.Errorf("%w: duplicate entry %q", ErrCorrupt, hdr.Name)
		}
		h := sha256.New()
		body := io.TeeReader(tr, h)
		if visit != nil {
			if err := visit(entry{Name: hdr.Name, Table: table, Workspace: workspace, ID: id, Body: body}); err != nil {
				return nil, nil, err
			}
		}
		if _, err := io.Copy(io.Discard, body); err != nil {
			return nil, nil, fmt.Errorf("%w: %v", ErrCorrupt, err)
		}
		entries[hdr.Name] = seen{hdr.Size, hex.EncodeToString(h.Sum(nil))}
	}
	// gzip verifies its CRC at EOF; drain trailing padding so a damaged tail is caught.
	if _, err := io.Copy(io.Discard, gz); err != nil {
		return nil, nil, fmt.Errorf("%w: %v", ErrCorrupt, err)
	}
	if raw == nil {
		return nil, nil, fmt.Errorf("%w: no manifest", ErrCorrupt)
	}
	var m Manifest
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&m); err != nil {
		return nil, nil, fmt.Errorf("%w: manifest: %v", ErrCorrupt, err)
	}
	if m.Format != formatVersion {
		return nil, nil, fmt.Errorf("%w: format %d", ErrUnsupported, m.Format)
	}
	want := map[string]seen{}
	for _, t := range m.Tables {
		want[tableEntry(t.Name)] = seen{t.Size, t.SHA256}
	}
	for _, f := range m.Files {
		want[f.Path] = seen{f.Size, f.SHA256}
	}
	if len(want) != len(m.Tables)+len(m.Files) || len(want) != len(entries) {
		return nil, nil, fmt.Errorf("%w: manifest lists %d entries, archive has %d", ErrCorrupt, len(want), len(entries))
	}
	for name, got := range entries {
		if want[name] != got {
			return nil, nil, fmt.Errorf("%w: checksum mismatch for %q", ErrCorrupt, name)
		}
	}
	return &m, raw, nil
}
