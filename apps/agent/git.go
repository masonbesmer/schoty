package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

// errTampered means the harness (or something else) changed the worktree's Git pointer or
// the clone's Git configuration or hooks; the adapter runs no further Git command and ends
// the run without retrying.
var errTampered = errors.New("the Git metadata changed outside the adapter; refusing to run git")

// gitSafety disables everything a repository's files could make git execute during the
// adapter's commands: the file system monitor, hooks and the ext:: transport. The
// operator's transport settings (core.sshCommand, credential helpers) stay in force; they
// come from configuration the adapter fingerprints at startup and verifies before each
// command, so the harness cannot change them.
var gitSafety = []string{"-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "protocol.ext.allow=never"}

// gitEnvNames is the adapter environment git may see: what the operator's transport needs,
// never Schoty or provider credentials.
var gitEnvNames = []string{"PATH", "HOME", "USER", "LOGNAME", "TMPDIR", "LANG", "LC_ALL", "LC_CTYPE", "XDG_CONFIG_HOME",
	"SSH_AUTH_SOCK", "GIT_SSH", "GIT_SSH_COMMAND", "GIT_SSH_VARIANT", "GIT_ASKPASS", "SSH_ASKPASS",
	"GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_NOSYSTEM",
	"HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "NO_PROXY", "no_proxy", "ALL_PROXY", "all_proxy"}

func gitEnv() []string {
	var env []string
	for _, name := range gitEnvNames {
		if v, ok := os.LookupEnv(name); ok {
			env = append(env, name+"="+v)
		}
	}
	return append(env, "GIT_TERMINAL_PROMPT=0")
}

// rawGit runs git against an explicit Git directory (and work tree, if any), never
// discovering one from a directory the harness could write, with gitSafety and gitEnv.
func rawGit(ctx context.Context, gitDir, workTree string, args ...string) (string, error) {
	full := []string{"--git-dir=" + gitDir}
	dir := gitDir
	if workTree != "" {
		full, dir = append(full, "--work-tree="+workTree), workTree
	}
	cmd := exec.CommandContext(ctx, "git", append(append(full, gitSafety...), args...)...)
	cmd.Dir, cmd.Env = dir, gitEnv()
	out := &boundedBuffer{limit: 64 << 10}
	cmd.Stdout, cmd.Stderr = out, out
	if err := cmd.Run(); err != nil {
		return out.String(), fmt.Errorf("git %s: %w: %s", args[0], err, strings.TrimSpace(out.String()))
	}
	return strings.TrimSpace(out.String()), nil
}

// gitFingerprint hashes the effective Git configuration of gitDir with the origin of each
// value (system, global, the clone's own, includes) and every file under its hooks
// directory.
func gitFingerprint(ctx context.Context, gitDir string) (string, error) {
	cfg, err := rawGit(ctx, gitDir, "", "config", "--list", "--show-origin", "--includes", "-z")
	if err != nil {
		return "", err
	}
	h := sha256.New()
	h.Write([]byte(cfg))
	err = filepath.WalkDir(filepath.Join(gitDir, "hooks"), func(p string, d fs.DirEntry, err error) error {
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		} else if err != nil {
			return err
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		fmt.Fprintf(h, "\x00%s\x00%v\x00", p, info.Mode())
		if info.Mode().IsRegular() {
			b, err := os.ReadFile(p)
			if err != nil {
				return err
			}
			h.Write(b)
		} else if info.Mode()&fs.ModeSymlink != 0 {
			target, _ := os.Readlink(p)
			h.Write([]byte(target))
		}
		return nil
	})
	return hex.EncodeToString(h.Sum(nil)), err
}

// git runs a command in the clone after checking its configuration and hooks still match
// the fingerprint taken at startup.
func (r *RepoConfig) git(ctx context.Context, args ...string) (string, error) {
	if err := r.verify(ctx); err != nil {
		return "", err
	}
	return rawGit(ctx, r.gitDir, "", args...)
}

func (r *RepoConfig) verify(ctx context.Context) error {
	fp, err := gitFingerprint(ctx, r.gitDir)
	if err != nil {
		return err
	}
	if fp != r.fingerprint {
		return fmt.Errorf("%w: the configuration or hooks of %s changed since the adapter started", errTampered, r.Path)
	}
	return nil
}

// worktree is a fresh checkout for one stage. pointer is the content of dir/.git and
// admin the worktree's Git directory in the clone, both recorded before the harness ran;
// adminState is what the harness must not change there.
type worktree struct {
	repo                       *RepoConfig
	dir, branch, base          string
	pointer, admin, adminState string
}

// defaultBranch asks the remote for its HEAD.
func defaultBranch(ctx context.Context, repo *RepoConfig) (string, error) {
	out, err := repo.git(ctx, "ls-remote", "--symref", repo.Remote, "HEAD")
	if err != nil {
		return "", err
	}
	for _, line := range strings.Split(out, "\n") {
		if ref, ok := strings.CutPrefix(line, "ref: refs/heads/"); ok {
			name, _, _ := strings.Cut(ref, "\t")
			return name, validBranch(name)
		}
	}
	return "", fmt.Errorf("remote %s has no default branch", repo.Remote)
}

// newWorktree fetches the remote and checks out branch in a new worktree under workDir,
// starting from the remote branch when an earlier stage pushed it, else from base.
func newWorktree(ctx context.Context, repo *RepoConfig, workDir, branch, base string) (*worktree, error) {
	if err := os.MkdirAll(workDir, 0o700); err != nil {
		return nil, err
	}
	parent, err := os.MkdirTemp(workDir, "run-")
	if err != nil {
		return nil, err
	}
	w := &worktree{repo: repo, dir: filepath.Join(parent, "tree"), branch: branch}
	if err := w.create(ctx, base); err != nil {
		w.remove(context.WithoutCancel(ctx))
		return nil, err
	}
	return w, nil
}

func (w *worktree) create(ctx context.Context, base string) error {
	repo := w.repo
	w.base = repo.Remote + "/" + base
	if _, err := repo.git(ctx, "fetch", "--no-tags", repo.Remote, "+refs/heads/"+base+":refs/remotes/"+w.base); err != nil {
		return err
	}
	if out, err := repo.git(ctx, "ls-remote", "--heads", repo.Remote, "refs/heads/"+w.branch); err == nil && out != "" {
		w.base = repo.Remote + "/" + w.branch
		if _, err := repo.git(ctx, "fetch", "--no-tags", repo.Remote, "+refs/heads/"+w.branch+":refs/remotes/"+w.base); err != nil {
			return err
		}
	}
	if _, err := repo.git(ctx, "worktree", "add", "--no-track", "-B", w.branch, w.dir, w.base); err != nil {
		return err
	}
	raw, err := os.ReadFile(filepath.Join(w.dir, ".git"))
	if err != nil {
		return err
	}
	admin, ok := strings.CutPrefix(strings.TrimSpace(string(raw)), "gitdir: ")
	if !ok || !filepath.IsAbs(admin) {
		return fmt.Errorf("unexpected worktree pointer %q", raw)
	}
	w.pointer, w.admin, w.adminState = string(raw), admin, adminState(admin)
	return nil
}

// adminState is the content of the worktree Git directory files that redirect or
// configure git: commondir, gitdir and config.worktree (absent when the harness started).
func adminState(admin string) string {
	var b bytes.Buffer
	for _, name := range []string{"commondir", "gitdir", "config.worktree"} {
		raw, err := os.ReadFile(filepath.Join(admin, name))
		fmt.Fprintf(&b, "%s\x00%v\x00%s\x00", name, err == nil, raw)
	}
	return b.String()
}

// git runs a command in the worktree with its Git directory and work tree given
// explicitly, after checking that the tree is still a directory, its .git pointer and the
// worktree's Git directory files are as created, and the clone matches its fingerprint.
func (w *worktree) git(ctx context.Context, args ...string) (string, error) {
	st, err := os.Lstat(w.dir)
	if err != nil || !st.IsDir() {
		return "", fmt.Errorf("%w: the worktree is no longer a directory", errTampered)
	}
	raw, err := os.ReadFile(filepath.Join(w.dir, ".git"))
	if err != nil || string(raw) != w.pointer {
		return "", fmt.Errorf("%w: the worktree's .git pointer changed", errTampered)
	}
	if adminState(w.admin) != w.adminState {
		return "", fmt.Errorf("%w: the worktree's Git directory was redirected or configured", errTampered)
	}
	if err := w.repo.verify(ctx); err != nil {
		return "", err
	}
	return rawGit(ctx, w.admin, w.dir, args...)
}

// remove deletes the worktree directory without running git in it, then prunes it and
// deletes its local branch in the clone; the pushed branch stays on the remote.
func (w *worktree) remove(ctx context.Context) {
	_ = os.RemoveAll(filepath.Dir(w.dir))
	_, _ = w.repo.git(ctx, "worktree", "prune")
	_, _ = w.repo.git(ctx, "branch", "-D", w.branch)
}

// commit records the harness's changes as the agent and reports whether the branch now
// has commits that are not on its start point (the harness may also have committed).
func (w *worktree) commit(ctx context.Context, name, email, message string) (bool, error) {
	status, err := w.git(ctx, "status", "--porcelain")
	if err != nil {
		return false, err
	}
	if status != "" {
		if _, err := w.git(ctx, "add", "-A"); err != nil {
			return false, err
		}
		if _, err := w.git(ctx, "-c", "user.name="+name, "-c", "user.email="+email, "commit", "--quiet", "-m", message); err != nil {
			return false, err
		}
	}
	ahead, err := w.git(ctx, "rev-list", "--count", w.base+"..HEAD")
	return ahead != "0", err
}

func (w *worktree) push(ctx context.Context, remote string) error {
	_, err := w.git(ctx, "push", "--quiet", remote, "HEAD:refs/heads/"+w.branch)
	return err
}
