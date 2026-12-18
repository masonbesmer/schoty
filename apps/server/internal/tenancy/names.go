package tenancy

import (
	"context"
	"fmt"

	"github.com/google/uuid"

	"schoty/internal/db/sqlcdb"
)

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
