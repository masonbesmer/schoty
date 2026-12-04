package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

// git runs git in dir with the adapter's own environment (its push credentials, e.g. the SSH
// agent) and never prompts.
func git(ctx context.Context, dir string, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, "git", append([]string{"-C", dir}, args...)...)
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0")
	out := &boundedBuffer{limit: 64 << 10}
	cmd.Stdout, cmd.Stderr = out, out
	if err := cmd.Run(); err != nil {
		return out.String(), fmt.Errorf("git %s: %w: %s", args[0], err, strings.TrimSpace(out.String()))
	}
	return strings.TrimSpace(out.String()), nil
}

// worktree is a fresh checkout for one stage.
type worktree struct {
	clone, dir, branch, base string
}

// defaultBranch asks the remote for its HEAD.
func defaultBranch(ctx context.Context, repo *RepoConfig) (string, error) {
	out, err := git(ctx, repo.Path, "ls-remote", "--symref", repo.Remote, "HEAD")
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
	start := repo.Remote + "/" + base
	if _, err := git(ctx, repo.Path, "fetch", "--no-tags", repo.Remote, "+refs/heads/"+base+":refs/remotes/"+start); err != nil {
		os.RemoveAll(parent)
		return nil, err
	}
	if out, err := git(ctx, repo.Path, "ls-remote", "--heads", repo.Remote, "refs/heads/"+branch); err == nil && out != "" {
		start = repo.Remote + "/" + branch
		if _, err := git(ctx, repo.Path, "fetch", "--no-tags", repo.Remote, "+refs/heads/"+branch+":refs/remotes/"+start); err != nil {
			os.RemoveAll(parent)
			return nil, err
		}
	}
	w := &worktree{clone: repo.Path, dir: filepath.Join(parent, "tree"), branch: branch, base: start}
	if _, err := git(ctx, repo.Path, "worktree", "add", "--no-track", "-B", branch, w.dir, start); err != nil {
		os.RemoveAll(parent)
		return nil, err
	}
	return w, nil
}

// remove deletes the worktree and its local branch; the pushed branch stays on the remote.
func (w *worktree) remove(ctx context.Context) {
	_, _ = git(ctx, w.clone, "worktree", "remove", "--force", w.dir)
	_ = os.RemoveAll(filepath.Dir(w.dir))
	_, _ = git(ctx, w.clone, "worktree", "prune")
	_, _ = git(ctx, w.clone, "branch", "-D", w.branch)
}

// commit records the harness's changes as the agent and reports whether the branch now
// has commits that are not on its start point (the harness may also have committed).
func (w *worktree) commit(ctx context.Context, name, email, message string) (bool, error) {
	status, err := git(ctx, w.dir, "status", "--porcelain")
	if err != nil {
		return false, err
	}
	if status != "" {
		if _, err := git(ctx, w.dir, "add", "-A"); err != nil {
			return false, err
		}
		if _, err := git(ctx, w.dir, "-c", "user.name="+name, "-c", "user.email="+email, "commit", "--quiet", "-m", message); err != nil {
			return false, err
		}
	}
	ahead, err := git(ctx, w.dir, "rev-list", "--count", w.base+"..HEAD")
	return ahead != "0", err
}

func (w *worktree) push(ctx context.Context, remote string) error {
	_, err := git(ctx, w.dir, "push", "--quiet", remote, "HEAD:refs/heads/"+w.branch)
	return err
}
