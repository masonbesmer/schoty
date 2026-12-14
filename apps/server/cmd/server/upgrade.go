package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"syscall"
	"time"

	"schoty/internal/backup"
	"schoty/internal/config"
	"schoty/internal/db"

	"github.com/jackc/pgx/v5"
)

// migrateAtlas runs the one-time rename of an Atlas-named database (ADR 0062).
func migrateAtlas(ctx context.Context, cfg *config.Config) error {
	if cfg.DB.OwnerUser == "" {
		return errors.New("SCHOTY_DB_OWNER_USER is not set; migrate-atlas needs the owner role")
	}
	// One connection: migrate-atlas refuses while any other session uses the database.
	owner, err := db.Connect(ctx, cfg.DB.Host, cfg.DB.Port, cfg.DB.Name, cfg.DB.SSLMode, cfg.DB.OwnerUser, cfg.DB.OwnerPassword, 1)
	if err != nil {
		return err
	}
	defer owner.Close()
	if err := waitFor(ctx, owner.Ping); err != nil {
		return fmt.Errorf("database unreachable: %w", err)
	}
	changed, err := db.MigrateAtlas(ctx, owner)
	if err != nil {
		return err
	}
	return json.NewEncoder(os.Stdout).Encode(map[string]bool{"changed": changed})
}

// upgradeCheck reports, in a read-only transaction, whether this binary can upgrade the
// database, and the backup state an operator should confirm first. It fails when the
// upgrade is refused.
func upgradeCheck(ctx context.Context, cfg *config.Config, args []string) error {
	if len(args) != 1 || args[0] != "check" {
		return errors.New("usage: schoty admin upgrade check")
	}
	owner, err := ownerPool(ctx, cfg)
	if err != nil {
		return err
	}
	defer owner.Close()
	// Archives in the target, including ones `backup create` made outside the scheduler.
	var names []string
	listed := false
	var listErr error
	if cfg.Backup.Target != "" {
		store, err := backupStore(cfg)
		if err == nil {
			names, err = store.List(ctx)
		}
		listed, listErr = err == nil, err
	}
	known := db.Known()
	r := map[string]any{"target_schema": known[len(known)-1], "binary_version": version, "backup_target": cfg.Backup.Target}
	var refusal error
	err = pgx.BeginTxFunc(ctx, owner, pgx.TxOptions{AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		s, err := db.ReadSchema(ctx, tx)
		if err != nil {
			return err
		}
		refusal = db.CheckUpgrade(s, known, db.MinimumVersion)
		pending := []int64{}
		for _, v := range known {
			if v > s.Current() {
				pending = append(pending, v)
			}
		}
		r["current_schema"], r["pending_migrations"], r["supported"] = s.Current(), pending, refusal == nil
		if refusal != nil {
			r["reason"] = refusal.Error()
		}
		// Runs the backup job recorded as succeeded were published and read back intact. Only
		// one whose archive is still in the target counts (A13-3): retention may have pruned
		// it, and after a restore the runs are another installation's.
		r["last_verified_backup"] = nil
		var runs bool
		if err := tx.QueryRow(ctx, `SELECT to_regclass('backup_runs') IS NOT NULL`).Scan(&runs); err != nil || !runs || !listed {
			return err
		}
		rows, err := tx.Query(ctx, `SELECT archive, finished_at FROM backup_runs
		  WHERE state = 'succeeded' AND archive = ANY($1) AND finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT 1`, append([]string{}, names...))
		if err != nil {
			return err
		}
		var archive string
		var finished time.Time
		_, err = pgx.ForEachRow(rows, []any{&archive, &finished}, func() error {
			r["last_verified_backup"] = map[string]any{"archive": archive, "finished_at": finished, "age_hours": int(time.Since(finished).Hours())}
			return nil
		})
		return err
	})
	if err != nil {
		return err
	}
	// Backup target problems are reported, not fatal: the check is still useful without them.
	r["backup_free_bytes"], r["newest_archive"] = nil, nil
	var problems []string
	if listErr != nil {
		problems = append(problems, "list backup target: "+listErr.Error())
	}
	if t := cfg.Backup.Target; t == "" {
		problems = append(problems, "no backup target is configured (SCHOTY_BACKUP_TARGET)")
	} else if !strings.HasPrefix(t, "s3://") {
		var st syscall.Statfs_t
		if err := syscall.Statfs(t, &st); err != nil {
			problems = append(problems, "backup target: "+err.Error())
		} else {
			r["backup_free_bytes"] = uint64(st.Bavail) * uint64(st.Bsize)
		}
	}
	if len(problems) > 0 {
		r["backup_problems"] = problems
	}
	var newest time.Time
	for _, n := range names {
		if at, ok := backup.ArchiveTime(n); ok && at.After(newest) {
			newest = at
			r["newest_archive"] = map[string]any{"archive": n, "age_hours": int(time.Since(at).Hours())}
		}
	}
	out := json.NewEncoder(os.Stdout)
	out.SetIndent("", "  ")
	if err := out.Encode(r); err != nil {
		return err
	}
	return refusal
}
