package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"schoty/internal/backup"
	"schoty/internal/config"
	"schoty/internal/db"

	"filippo.io/age"
	"github.com/jackc/pgx/v5/pgxpool"
)

const backupUsage = `usage:
  schoty admin backup create [--output FILE] [--no-encrypt]
  schoty admin backup list
  schoty admin backup verify  (--input FILE | --from-target NAME) [--identity FILE] [--allow-unauthenticated-archive]
  schoty admin backup restore (--input FILE | --from-target NAME) [--identity FILE] [--keep-sessions] [--allow-unauthenticated-archive]
Without --output, create publishes to SCHOTY_BACKUP_TARGET and applies retention, which keeps
every archive of the last 24 hours and, older, only the newest of each day. With --output it writes FILE (never replacing one) and
applies no retention; FILE is not listed and not pruned unless it is in the target and named
like the target's archives. --no-encrypt skips SCHOTY_BACKUP_AGE_RECIPIENTS.
Pass --identity only for an encrypted (.age) archive.
Restore runs offline into an installation that was never set up; see docs/INSTALL.md.`

func ownerPool(ctx context.Context, cfg *config.Config) (*pgxpool.Pool, error) {
	return ownerPoolApp(ctx, cfg, "schoty")
}

func ownerPoolApp(ctx context.Context, cfg *config.Config, app string) (*pgxpool.Pool, error) {
	if cfg.DB.OwnerUser == "" {
		return nil, errors.New("SCHOTY_DB_OWNER_USER is not set; this command needs the owner role, which bypasses row-level security")
	}
	pool, err := db.ConnectApp(ctx, app, cfg.DB.Host, cfg.DB.Port, cfg.DB.Name, cfg.DB.SSLMode, cfg.DB.OwnerUser, cfg.DB.OwnerPassword, 4)
	if err != nil {
		return nil, err
	}
	if err := waitFor(ctx, pool.Ping); err != nil {
		pool.Close()
		return nil, fmt.Errorf("database unreachable: %w", err)
	}
	return pool, nil
}

func backupStore(cfg *config.Config) (backup.Store, error) {
	b := cfg.Backup
	if err := b.StoreComplete(); err != nil {
		return nil, err
	}
	return backup.OpenStore(backup.StoreConfig{Target: b.Target, S3Endpoint: b.S3Endpoint, S3Region: b.S3Region,
		S3AccessKeyID: b.S3AccessKeyID, S3SecretKey: b.S3Secret})
}

// backupJob builds the job scheduled by serve and run by `create` without --output.
func backupJob(cfg *config.Config, owner *pgxpool.Pool, log *slog.Logger) (*backup.Job, error) {
	store, err := backupStore(cfg)
	if err != nil {
		return nil, err
	}
	src := backup.Source{Owner: owner, AttachmentRoot: cfg.AttachmentRoot, MasterKey: cfg.MasterKey,
		AppVersion: version, Recipients: cfg.Backup.Recipients}
	if !strings.HasPrefix(cfg.Backup.Target, "s3://") {
		src.TempDir = cfg.Backup.Target // space for backups is planned on this volume
	}
	return &backup.Job{Source: src, Store: store, KeepDaily: cfg.Backup.KeepDaily, KeepWeekly: cfg.Backup.KeepWeekly, Log: log}, nil
}

// newBackupAdmin describes backups for the admin page and the scheduler, without a runner.
func newBackupAdmin(cfg *config.Config, pool *pgxpool.Pool) *backup.Admin {
	b := cfg.Backup
	at := "02:00"
	if b.Daily {
		at = fmt.Sprintf("%02d:%02d", b.Hour, b.Minute)
	}
	return &backup.Admin{Pool: pool, Target: b.Target, Encrypted: len(b.Recipients) > 0,
		Defaults: backup.Settings{Enabled: b.Daily, Time: at, KeepDaily: b.KeepDaily, KeepWeekly: b.KeepWeekly}}
}

// backupAdmin describes backups for serve. With SCHOTY_BACKUP_RUNNER=worker the server
// only queues runs; otherwise it runs them with an owner pool. Without a target, or
// without either, backups are unavailable and Job is nil.
func backupAdmin(ctx context.Context, cfg *config.Config, app *pgxpool.Pool, log *slog.Logger) (*backup.Admin, error) {
	a := newBackupAdmin(cfg, app)
	switch {
	case cfg.Backup.Target == "":
		a.Reason = "No backup target is configured (SCHOTY_BACKUP_TARGET)."
		return a, nil
	case cfg.Backup.Runner == "worker":
		a.Worker = true
		return a, nil
	case cfg.DB.OwnerUser == "":
		a.Reason = "Backups need a backup worker (SCHOTY_BACKUP_RUNNER=worker) or SCHOTY_DB_OWNER_USER, a database role that bypasses row-level security."
		return a, nil
	}
	owner, err := ownerPool(ctx, cfg)
	if err != nil {
		return nil, err
	}
	if a.Job, err = backupJob(cfg, owner, log); err != nil {
		owner.Close()
		return nil, fmt.Errorf("backup target: %w", err)
	}
	return a, nil
}

// backupWorker runs queued and scheduled backups once a minute with the owner role, for a
// server started with SCHOTY_BACKUP_RUNNER=worker (ADR 0069), and records every 30 s that
// it runs. It stops on SIGTERM; a backup in progress is cancelled and recorded as failed.
func backupWorker(ctx context.Context, cfg *config.Config, log *slog.Logger) error {
	if err := cfg.Backup.StoreComplete(); err != nil {
		return err
	}
	owner, err := ownerPoolApp(ctx, cfg, db.WorkerApplicationName)
	if err != nil {
		return err
	}
	defer owner.Close()
	if err := requireSchema(ctx, owner); err != nil {
		return err
	}
	a := newBackupAdmin(cfg, owner)
	if a.Job, err = backupJob(cfg, owner, log); err != nil {
		return fmt.Errorf("backup target: %w", err)
	}
	s := &backup.Scheduler{Admin: a, Worker: true}
	if err := backup.WorkerSeen(ctx, owner); err != nil {
		return err
	}
	tidyBackups(ctx, a.Job, log)
	go func() {
		t := time.NewTicker(30 * time.Second)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				if err := backup.WorkerSeen(ctx, owner); err != nil && ctx.Err() == nil {
					log.Error("backup worker heartbeat", "err", err)
				}
			}
		}
	}()
	log.Info("backup worker started", "target", cfg.Backup.Target, "version", version)
	t := time.NewTicker(time.Minute)
	defer t.Stop()
	for {
		if err := s.Tick(ctx); err != nil && ctx.Err() == nil {
			log.Error("backup tick", "err", err)
		}
		select {
		case <-ctx.Done():
			if err := backup.WorkerStopped(context.WithoutCancel(ctx), owner); err != nil {
				log.Error("backup worker stop", "err", err)
			}
			log.Info("backup worker stopped")
			return nil
		case <-t.C:
		}
	}
}

// tidyBackups removes what interrupted backups left in the target and notes runs whose
// archive is gone (A12-2, A13-3). Problems are logged: they must not stop the runner.
func tidyBackups(ctx context.Context, job *backup.Job, log *slog.Logger) {
	job.Sweep()
	if err := job.NoteMissing(ctx); err != nil && ctx.Err() == nil {
		log.Warn("backup history", "err", err)
	}
}

// backupArgs are the parsed arguments of `schoty admin backup`.
type backupArgs struct {
	sub, output, input, fromTarget, identity string
	noEncrypt, keepSessions, allowUnauth     bool
}

// parseBackupArgs parses a subcommand and only the flags it takes. Help is written to out
// and returns flag.ErrHelp; anything else wrong returns an error with the usage.
func parseBackupArgs(args []string, out io.Writer) (*backupArgs, error) {
	if len(args) > 0 && isHelp(args[0]) {
		fmt.Fprintln(out, backupUsage)
		return nil, flag.ErrHelp
	}
	if len(args) == 0 || !slices.Contains([]string{"create", "list", "verify", "restore"}, args[0]) {
		return nil, errors.New(backupUsage)
	}
	a := &backupArgs{sub: args[0]}
	fs := flag.NewFlagSet("schoty admin backup "+a.sub, flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	switch a.sub {
	case "create":
		fs.StringVar(&a.output, "output", "", "write the archive to this file instead of the configured target, outside retention")
		fs.BoolVar(&a.noEncrypt, "no-encrypt", false, "do not encrypt even if SCHOTY_BACKUP_AGE_RECIPIENTS is set")
	case "verify", "restore":
		fs.StringVar(&a.input, "input", "", "archive file")
		fs.StringVar(&a.fromTarget, "from-target", "", "archive name in SCHOTY_BACKUP_TARGET")
		fs.StringVar(&a.identity, "identity", "", "age identity file, only for an encrypted (.age) archive")
		fs.BoolVar(&a.allowUnauth, "allow-unauthenticated-archive", false, "accept an archive made before manifest authentication (2026-12-02)")
		if a.sub == "restore" {
			fs.BoolVar(&a.keepSessions, "keep-sessions", false, "keep restored sign-in sessions (default: everyone signs in again)")
		}
	}
	usage := func(w io.Writer) {
		line := backupUsage[strings.Index(backupUsage, "schoty admin backup "+a.sub):]
		fmt.Fprintf(w, "usage:\n  %s\n", line[:strings.Index(line, "\n")])
		fs.SetOutput(w)
		fs.PrintDefaults()
		fs.SetOutput(io.Discard)
	}
	err := fs.Parse(args[1:])
	if errors.Is(err, flag.ErrHelp) {
		usage(out)
		return nil, err
	}
	if err == nil && fs.NArg() > 0 {
		err = fmt.Errorf("unexpected argument %q", fs.Arg(0))
	}
	if err != nil {
		var b strings.Builder
		usage(&b)
		return nil, fmt.Errorf("%w\n%s", err, strings.TrimSpace(b.String()))
	}
	return a, nil
}

func backupCommand(ctx context.Context, cfg *config.Config, log *slog.Logger, a *backupArgs, stdout io.Writer) error {
	out := json.NewEncoder(stdout)
	out.SetIndent("", "  ")

	switch a.sub {
	case "create":
		// --output never replaces a file: refuse before the backup runs, not after (A12-4).
		if a.output != "" {
			if _, err := os.Lstat(a.output); err == nil {
				return fmt.Errorf("%s already exists; choose another file name or remove the old file first", a.output)
			} else if !errors.Is(err, os.ErrNotExist) {
				return err
			}
		}
		owner, err := ownerPool(ctx, cfg)
		if err != nil {
			return err
		}
		defer owner.Close()
		if a.output == "" {
			job, err := backupJob(cfg, owner, log)
			if err != nil {
				return err
			}
			if a.noEncrypt {
				job.Source.Recipients = nil
			}
			name, res, err := job.Run(ctx)
			if err != nil {
				return err
			}
			return out.Encode(summary(name, res))
		}
		path, err := filepath.Abs(a.output)
		if err != nil {
			return err
		}
		store, err := backup.OpenStore(backup.StoreConfig{Target: filepath.Dir(path)})
		if err != nil {
			return err
		}
		src := backup.Source{Owner: owner, AttachmentRoot: cfg.AttachmentRoot, MasterKey: cfg.MasterKey, AppVersion: version,
			Recipients: cfg.Backup.Recipients, TempDir: filepath.Dir(path)}
		if a.noEncrypt {
			src.Recipients = nil
		}
		var res *backup.Result
		if err := store.Put(ctx, filepath.Base(path), func(w io.Writer) error {
			res, err = backup.Create(ctx, src, w)
			return err
		}); err != nil {
			return err
		}
		return out.Encode(summary(path, res))

	case "list":
		store, err := backupStore(cfg)
		if err != nil {
			return err
		}
		names, err := store.List(ctx)
		if err != nil {
			return err
		}
		if names == nil {
			names = []string{} // an empty target prints [], not null (A12-3)
		}
		return out.Encode(names)

	case "verify", "restore":
		open, err := archiveOpener(ctx, cfg, a.input, a.fromTarget)
		if err != nil {
			return err
		}
		ids, err := readIdentities(a.identity)
		if err != nil {
			return err
		}
		if a.sub == "verify" {
			m, err := backup.Verify(open, ids)
			if err != nil {
				return err
			}
			// Checksums alone do not prove the archive came from this instance: one the
			// master key cannot authenticate fails, except an archive without a MAC when
			// the operator accepts it as for restore (V9 FS-4).
			authErr := backup.Authenticate(m, cfg.MasterKey)
			s := manifestSummary(m)
			s["authenticated"] = authErr == nil
			if err := out.Encode(s); err != nil {
				return err
			}
			if errors.Is(authErr, backup.ErrUnauthenticated) && a.allowUnauth {
				return nil
			}
			return authErr
		}
		owner, err := ownerPool(ctx, cfg)
		if err != nil {
			return err
		}
		defer owner.Close()
		m, err := backup.Restore(ctx, open, backup.Target{Owner: owner, AppRole: cfg.DB.AppUser, AttachmentRoot: cfg.AttachmentRoot,
			MasterKey: cfg.MasterKey, Identities: ids, KeepSessions: a.keepSessions, AllowUnauthenticated: a.allowUnauth})
		if err != nil {
			return err
		}
		if err := db.SetAppRolePassword(ctx, owner, cfg.DB.AppUser, cfg.DB.AppPassword); err != nil {
			return fmt.Errorf("configure app role: %w", err)
		}
		s := manifestSummary(m)
		s["restored"] = true
		s["sessions_revoked"] = !a.keepSessions
		return out.Encode(s)
	}
	return errors.New(backupUsage)
}

func archiveOpener(ctx context.Context, cfg *config.Config, input, fromTarget string) (backup.Opener, error) {
	switch {
	case (input == "") == (fromTarget == ""):
		return nil, errors.New("pass exactly one of --input or --from-target")
	case input != "":
		return func() (io.ReadCloser, error) { return os.Open(input) }, nil
	}
	store, err := backupStore(cfg)
	if err != nil {
		return nil, err
	}
	return func() (io.ReadCloser, error) { return store.Open(ctx, fromTarget) }, nil
}

func readIdentities(path string) ([]age.Identity, error) {
	if path == "" {
		return nil, nil
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	ids, err := age.ParseIdentities(f)
	if err != nil {
		return nil, errors.New("identity file does not contain age identities")
	}
	return ids, nil
}

func summary(archive string, res *backup.Result) map[string]any {
	s := manifestSummary(res.Manifest)
	s["archive"], s["bytes"], s["sha256"] = archive, res.Bytes, res.SHA256
	return s
}

func manifestSummary(m *backup.Manifest) map[string]any {
	var rows int64
	for _, t := range m.Tables {
		rows += t.Rows
	}
	return map[string]any{"created_at": m.CreatedAt, "app_version": m.AppVersion, "schema_version": m.SchemaVersion,
		"encrypted": m.Encrypted, "tables": len(m.Tables), "rows": rows, "attachments": len(m.Files)}
}
