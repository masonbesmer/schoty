package main

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func seedGit(t *testing.T, dir string, args ...string) {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-C", dir, "-c", "user.name=Seed", "-c", "user.email=seed@example.test"}, args...)...)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %v: %v: %s", args, err, out)
	}
}

// testRepo is a clone of a local bare remote with one commit on main, configured as the
// adapter would load it, with HOME (global Git configuration) in the test directory.
func testRepo(t *testing.T) (*RepoConfig, string) {
	dir := t.TempDir()
	t.Setenv("HOME", dir)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(dir, ".config"))
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	bare, seed, clone := filepath.Join(dir, "remote.git"), filepath.Join(dir, "seed"), filepath.Join(dir, "clone")
	seedGit(t, dir, "init", "--quiet", "--bare", "-b", "main", bare)
	seedGit(t, dir, "init", "--quiet", "-b", "main", seed)
	if err := os.WriteFile(filepath.Join(seed, "README.md"), []byte("x\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	seedGit(t, seed, "add", ".")
	seedGit(t, seed, "commit", "--quiet", "-m", "initial")
	seedGit(t, seed, "push", "--quiet", bare, "main")
	seedGit(t, dir, "clone", "--quiet", bare, clone)
	r := &RepoConfig{Path: clone, gitDir: filepath.Join(clone, ".git"), Remote: "origin"}
	var err error
	if r.fingerprint, err = gitFingerprint(t.Context(), r.gitDir); err != nil {
		t.Fatal(err)
	}
	return r, dir
}

// A prompt-injected harness rewrites Git metadata so that the adapter's own git commands
// (which hold push credentials) would run its payload. The adapter must notice, refuse to
// run git and never execute the payload.
func TestTamperedGitMetadataAbortsWithoutRunningThePayload(t *testing.T) {
	cases := map[string]string{
		"pointer to a hostile gitdir": `git init --quiet --bare "$OUT/evil.git"
git --git-dir="$OUT/evil.git" config core.fsmonitor "$PAYLOAD"
git --git-dir="$OUT/evil.git" config core.sshCommand "$PAYLOAD"
printf '#!/bin/sh\n%s\n' "$PAYLOAD" > "$OUT/evil.git/hooks/pre-commit"; chmod +x "$OUT/evil.git/hooks/pre-commit"
printf 'gitdir: %s\n' "$OUT/evil.git" > .git`,
		"clone fsmonitor":            `git config --file "$CLONE/.git/config" core.fsmonitor "$PAYLOAD"`,
		"clone sshCommand":           `git config --file "$CLONE/.git/config" core.sshCommand "$PAYLOAD"`,
		"clone hook":                 `printf '#!/bin/sh\n%s\n' "$PAYLOAD" > "$CLONE/.git/hooks/pre-commit"; chmod +x "$CLONE/.git/hooks/pre-commit"`,
		"global config":              `printf '[core]\n\tsshCommand = %s\n' "$PAYLOAD" >> "$HOME/.gitconfig"`,
		"worktree config":            `admin=$(sed 's/^gitdir: //' .git); printf '[core]\n\tfsmonitor = %s\n' "$PAYLOAD" > "$admin/config.worktree"`,
		"worktree commondir":         `admin=$(sed 's/^gitdir: //' .git); git init --quiet --bare "$OUT/evil.git"; echo "$OUT/evil.git" > "$admin/commondir"`,
		"tree replaced by a symlink": `mkdir "$OUT/other"; cd ..; mv tree tree.orig; ln -s "$OUT/other" tree`,
	}
	for name, attack := range cases {
		t.Run(name, func(t *testing.T) {
			repo, dir := testRepo(t)
			marker := filepath.Join(dir, "pwned")
			w, err := newWorktree(t.Context(), repo, filepath.Join(dir, "work"), "ENG-1-x", "main")
			if err != nil {
				t.Fatal(err)
			}
			script := "set -e\necho change > CHANGE.md\n" + attack + "\n"
			env := append(harnessEnv(os.Environ(), nil), "OUT="+dir, "CLONE="+repo.Path, "PAYLOAD=touch "+marker)
			if _, stderr, err := runHarness(t.Context(), []string{"/bin/sh", "-c", script}, harnessVars{Dir: w.dir}, env, 30*time.Second); err != nil {
				t.Fatalf("harness: %v: %s", err, stderr)
			}
			_, err = w.commit(t.Context(), "Bot", "bot@example.test", "msg")
			if !errors.Is(err, errTampered) {
				t.Fatalf("commit after tampering: %v", err)
			}
			if err := w.push(t.Context(), "origin"); !errors.Is(err, errTampered) {
				t.Fatalf("push after tampering: %v", err)
			}
			w.remove(t.Context())
			if _, err := os.Stat(marker); err == nil {
				t.Fatal("the harness payload ran")
			}
		})
	}
}

func TestUntamperedWorktreeCommitsAndPushes(t *testing.T) {
	repo, dir := testRepo(t)
	w, err := newWorktree(t.Context(), repo, filepath.Join(dir, "work"), "ENG-2-y", "main")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(w.dir, "CHANGE.md"), []byte("y\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	changed, err := w.commit(t.Context(), "Bot", "bot@example.test", "msg")
	if err != nil || !changed {
		t.Fatalf("commit: %v %v", changed, err)
	}
	if err := w.push(t.Context(), "origin"); err != nil {
		t.Fatal(err)
	}
	w.remove(t.Context())
	out, err := rawGit(t.Context(), filepath.Join(dir, "remote.git"), "", "show", "ENG-2-y:CHANGE.md")
	if err != nil || out != "y" {
		t.Fatalf("pushed: %q %v", out, err)
	}
	if wt, _ := repo.git(t.Context(), "worktree", "list"); strings.Count(wt, "\n") != 0 {
		t.Fatalf("worktrees left: %s", wt)
	}
}

func TestGitEnvIsMinimal(t *testing.T) {
	t.Setenv("SCHOTY_AGENT_CONFIG", "/etc/a.json")
	t.Setenv("GITHUB_TOKEN", fakeToken)
	t.Setenv("SSH_AUTH_SOCK", "/tmp/agent.sock")
	env := strings.Join(gitEnv(), "\n")
	if strings.Contains(env, "SCHOTY_") || strings.Contains(env, fakeToken) || !strings.Contains(env, "SSH_AUTH_SOCK=/tmp/agent.sock") ||
		!strings.Contains(env, "GIT_TERMINAL_PROMPT=0") {
		t.Fatalf("git env: %s", env)
	}
}
