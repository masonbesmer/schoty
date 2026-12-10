package tenancy

import (
	"context"
	"errors"
	"fmt"

	"schoty/internal/api"
	"schoty/internal/db/sqlcdb"
	"schoty/internal/git"

	"github.com/google/uuid"
)

// ErrGitBranchDisabled: the repository's connection does not allow branch creation.
var ErrGitBranchDisabled = errors.New("git: branch creation is off for this connection")

// branchTarget reads what branch creation needs under the issue's authorization:
// contributors only, repository mapped to the issue's project.
func (s *Service) branchTarget(ctx context.Context, actor, workspace, issue, repository uuid.UUID) (gitConnection, int64, string, error) {
	var conn gitConnection
	var providerID int64
	var name string
	err := s.inCollaboration(ctx, actor, workspace, issue, false, func(m issueMutation, row sqlcdb.Issue, project Project) error {
		if !project.Policy.CanMutateIssues() {
			return ErrForbidden
		}
		var err error
		if conn, providerID, err = connectionForRepository(ctx, m.q, workspace, repository, project.ID); err != nil {
			return err
		}
		name, err = git.RenderBranch(conn.BranchTemplate, fmt.Sprintf("%s-%d", project.Key, row.Number), row.Title, row.TypeKey)
		return err
	})
	return conn, providerID, name, err
}

// SuggestIssueGitBranch returns the templated name and whether creation is allowed.
func (s *Service) SuggestIssueGitBranch(ctx context.Context, actor, workspace, issue, repository uuid.UUID) (api.GitBranchSuggestion, error) {
	if s.git == nil {
		return api.GitBranchSuggestion{}, ErrGitUnavailable
	}
	conn, _, name, err := s.branchTarget(ctx, actor, workspace, issue, repository)
	return api.GitBranchSuggestion{Name: name, Enabled: conn.BranchCreation && !conn.Paused}, err
}

// CreateIssueGitBranch creates the branch on the host, then records a branch link. The
// host call happens outside any transaction; the link is written after rechecking access.
func (s *Service) CreateIssueGitBranch(ctx context.Context, actor, workspace, issue uuid.UUID, meta AuditMeta, in api.GitBranchCreate) (api.GitLink, error) {
	if s.git == nil {
		return api.GitLink{}, ErrGitUnavailable
	}
	conn, providerID, name, err := s.branchTarget(ctx, actor, workspace, issue, in.RepositoryId)
	if err != nil {
		return api.GitLink{}, err
	}
	switch {
	case !conn.BranchCreation:
		return api.GitLink{}, ErrGitBranchDisabled
	case conn.Paused:
		return api.GitLink{}, ErrGitPaused
	}
	if in.Name != nil {
		name = *in.Name
	}
	if err := git.ValidBranch(name); err != nil {
		return api.GitLink{}, err
	}
	gc, err := s.git.client(conn)
	if err != nil {
		return api.GitLink{}, err
	}
	repo, err := gc.Repo(ctx, providerID)
	if err != nil {
		return api.GitLink{}, gitRemoteError(err)
	}
	base := repo.DefaultBranch
	if in.Base != nil {
		base = *in.Base
	}
	if git.ValidBranch(base) != nil || !conn.remoteURL(repo.HTMLURL) {
		return api.GitLink{}, ErrGitRemote
	}
	sha, err := gc.CreateBranch(ctx, providerID, name, base)
	if errors.Is(err, git.ErrExists) {
		return api.GitLink{}, err
	} else if err != nil {
		return api.GitLink{}, gitRemoteError(err)
	}
	link := git.Link{Kind: "branch", RemoteID: name, URL: gc.BranchURL(repo, name), Title: name}
	if len(sha) == 40 {
		link.HeadSHA = sha
	}
	var out api.GitLink
	err = s.inCollaboration(ctx, actor, workspace, issue, true, func(m issueMutation, _ sqlcdb.Issue, project Project) error {
		if !project.Policy.CanMutateIssues() {
			return ErrForbidden
		}
		if _, _, err := connectionForRepository(ctx, m.q, workspace, in.RepositoryId, project.ID); err != nil {
			return err
		}
		id, err := upsertLink(ctx, m.q, workspace, issue, in.RepositoryId, link, "explicit", &actor)
		if err != nil {
			return err
		}
		if err := linksChanged(ctx, m.q, workspace, issue); err != nil {
			return err
		}
		if err := gitAudit(ctx, m.q, actor, meta, workspace, "issue.git_branch_created", "issue", issue,
			map[string]any{"link_id": id, "repository_id": in.RepositoryId, "branch": name, "base": base}); err != nil {
			return err
		}
		links, err := issueLinks(ctx, m.q, workspace, issue)
		for _, l := range links {
			if l.Id == id {
				out = l
			}
		}
		return err
	})
	return out, err
}
