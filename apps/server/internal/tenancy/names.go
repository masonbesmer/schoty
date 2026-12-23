package tenancy

import (
	"context"
	"fmt"
	"slices"

	"github.com/google/uuid"

	"schoty/internal/access"
	"schoty/internal/db/sqlcdb"
	"schoty/internal/plaintext"
)

// HiddenName stands for a person a guest may not see the name of (ADR 0143): guests read only
// their own. It is the web's placeholder, so fields that must hold a name still do.
const HiddenName = "Name not shown"

// seesNames reports whether the caller reads other people's names: everyone but guests.
func seesNames(policy access.Workspace) bool { return policy.Role != access.Guest }

// personName is name as the caller may read it.
func (m issueMutation) personName(user uuid.UUID, name string) string {
	if user != m.actor && !seesNames(m.policy) {
		return HiddenName
	}
	return name
}

// lineText checks a new title or name against the one rule for them (ADR 0172). current is the
// text it replaces, empty for a new record: text stored before the rule may stay as it is, so
// everything else about its record can still be edited.
func lineText(field, next, current string) error {
	if next == current {
		return nil
	}
	if reason := plaintext.Problem(next); reason != "" {
		return IssueFieldError{Field: field, Code: "invalid_characters", Message: reason}
	}
	return nil
}

// lineTexts is lineText for a list of names saved together, such as a workflow's statuses.
func lineTexts(field string, next, stored []string) error {
	for _, name := range next {
		if !slices.Contains(stored, name) {
			if err := lineText(field, name, ""); err != nil {
				return err
			}
		}
	}
	return nil
}

// NameTakenError: another record of the same kind already uses this name in any letter case. Pickers show only names, so
// issue types, workflows, Git connections, service identities and pipelines refuse a name in use (ADR 0160, A07-7, A11-8).
// Names that were already duplicated before stay until renamed.
type NameTakenError struct{ Kind string }

func (e NameTakenError) Error() string { return "tenancy: " + e.Kind + " name already used" }

// checkNameFree runs `SELECT EXISTS (query)` and returns NameTakenError when it finds a row.
func checkNameFree(ctx context.Context, q *tenantTx, kind, query string, args ...any) error {
	var taken bool
	if err := q.tx.QueryRow(ctx, `SELECT EXISTS (`+query+`)`, args...).Scan(&taken); err != nil {
		return err
	}
	if taken {
		return NameTakenError{Kind: kind}
	}
	return nil
}

// WorkflowBindingError is an ErrWorkflowBinding that says what is in the way: the workflow, the
// field or the status (A07-8).
type WorkflowBindingError struct{ Message string }

func (e WorkflowBindingError) Error() string        { return e.Message }
func (e WorkflowBindingError) Is(target error) bool { return target == ErrWorkflowBinding }

// workflowName is the workflow's name for a refusal, or "a workflow" when it cannot be read.
func workflowName(ctx context.Context, q *tenantTx, workspace, id uuid.UUID) string {
	row, err := q.GetWorkflow(ctx, sqlcdb.GetWorkflowParams{WorkspaceID: workspace, ID: id})
	if err != nil {
		return "a workflow"
	}
	return fmt.Sprintf("the workflow %q", row.Name)
}
