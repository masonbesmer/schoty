package main

import (
	"errors"
	"flag"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"schoty/internal/config"
)

// A01-6: help never runs a command, and unknown commands, flags and arguments are refused,
// all before configuration is read.
func TestParseCommand(t *testing.T) {
	for _, c := range []struct {
		args []string
		cmd  string
		code int // -1: run cmd
		text string
	}{
		{nil, "serve", -1, ""},
		{[]string{"--help"}, "", 0, "usage: schoty"},
		{[]string{"-h"}, "", 0, "usage: schoty"},
		{[]string{"help"}, "", 0, "usage: schoty"},
		{[]string{"admin", "--help"}, "", 0, "usage: schoty"},
		{[]string{"admin", "setup-token", "--help"}, "", 0, "usage: schoty admin setup-token\n  print a one-time token"},
		{[]string{"admin", "setup-token", "-h"}, "", 0, "usage: schoty admin setup-token"},
		{[]string{"config", "check", "--help"}, "", 0, "usage: schoty config check"},
		{[]string{"admin", "upgrade", "check", "--help"}, "", 0, "usage: schoty admin upgrade check"},
		{[]string{"admin", "setup-token", "--bogus"}, "", 2, `got "--bogus"`},
		{[]string{"migrate", "now"}, "", 2, `got "now"`},
		{[]string{"admin", "upgrade"}, "", 2, "usage: schoty"},
		{[]string{"admin", "upgrade", "go"}, "", 2, `unknown command "admin upgrade go"`},
		{[]string{"admin"}, "", 2, "usage: schoty"},
		{[]string{"bogus"}, "", 2, `unknown command "bogus"`},
		{[]string{"admin", "setup-token"}, "admin setup-token", -1, ""},
		{[]string{"admin", "upgrade", "check"}, "admin upgrade check", -1, ""},
		{[]string{"backup-worker"}, "backup-worker", -1, ""},
		{[]string{"admin", "backup", "list", "--bogus"}, "admin backup", -1, ""}, // parsed by parseBackupArgs
		{[]string{"admin", "reset-password", "owner@example.test"}, "admin reset-password", -1, ""},
		{[]string{"admin", "reset-password", "--help"}, "", 0, "usage: schoty admin reset-password\n  <email>"},
		{[]string{"admin", "reset-password"}, "", 2, "takes one argument"},
		{[]string{"admin", "reset-password", "a@example.test", "b@example.test"}, "", 2, "takes one argument"},
		{[]string{"admin", "reset-password", "--email"}, "", 2, "takes one argument"},
	} {
		cmd, _, code, text := parseCommand(c.args)
		if cmd != c.cmd || code != c.code || !strings.Contains(text, c.text) {
			t.Errorf("%q: got %q %d %q", c.args, cmd, code, text)
		}
	}
}

// A12-6: help is not an error, and each subcommand lists only its own flags.
func TestParseBackupArgs(t *testing.T) {
	var out strings.Builder
	if _, err := parseBackupArgs([]string{"restore", "--help"}, &out); !errors.Is(err, flag.ErrHelp) {
		t.Fatalf("restore --help: %v", err)
	}
	if help := out.String(); !strings.Contains(help, "schoty admin backup restore") || !strings.Contains(help, "-keep-sessions") ||
		strings.Contains(help, "-output") || strings.Contains(help, "-no-encrypt") {
		t.Fatalf("restore help:\n%s", help)
	}
	out.Reset()
	if _, err := parseBackupArgs([]string{"--help"}, &out); !errors.Is(err, flag.ErrHelp) || !strings.Contains(out.String(), "--output FILE") {
		t.Fatalf("backup --help: %v\n%s", err, out.String())
	}
	for _, args := range [][]string{nil, {"bogus"}, {"restore", "--output", "x"}, {"create", "--keep-sessions"}, {"list", "extra"}} {
		if _, err := parseBackupArgs(args, &out); err == nil || errors.Is(err, flag.ErrHelp) || !strings.Contains(err.Error(), "usage:") {
			t.Errorf("%q: %v", args, err)
		}
	}
	a, err := parseBackupArgs([]string{"create", "--output", "/tmp/x.tar.gz", "--no-encrypt"}, &out)
	if err != nil || a.sub != "create" || a.output != "/tmp/x.tar.gz" || !a.noEncrypt {
		t.Fatalf("create: %+v %v", a, err)
	}
}

// A12-3, A12-4: an empty target lists as [], and --output refuses an existing file before
// it connects to the database or writes anything.
func TestBackupCommandListAndExistingOutput(t *testing.T) {
	dir := t.TempDir()
	cfg := &config.Config{}
	cfg.Backup.Target = dir
	var out strings.Builder
	if err := backupCommand(t.Context(), cfg, slog.New(slog.DiscardHandler), &backupArgs{sub: "list"}, &out); err != nil || strings.TrimSpace(out.String()) != "[]" {
		t.Fatalf("list of an empty target: %q %v", out.String(), err)
	}
	existing := filepath.Join(dir, "pre-upgrade.tar.gz")
	if err := os.WriteFile(existing, []byte("old"), 0o600); err != nil {
		t.Fatal(err)
	}
	err := backupCommand(t.Context(), cfg, slog.New(slog.DiscardHandler), &backupArgs{sub: "create", output: existing}, io.Discard)
	if err == nil || !strings.Contains(err.Error(), "pre-upgrade.tar.gz already exists; choose another file name") {
		t.Fatalf("existing --output: %v", err)
	}
	if data, _ := os.ReadFile(existing); string(data) != "old" {
		t.Fatal("the existing file changed")
	}
}
