# ADR 0017 — Versioned workflows

Status: accepted (2026-11-30); binding a closed workflow by a project manager amended by ADR 0121

## Definitions and bindings

Migration 00011 adds reusable organization workflows, a mutable draft, and append-only published versions. A project/type binding refers to a published version. An unbound type uses the built-in Backlog, To do, In progress, Done and Canceled categories and the standard transitions. Organization administrators manage shared workflows. Project managers bind versions to their projects. A binding change must preserve the ID and category of existing issue statuses. Incompatible status changes use publication and explicit mappings.

Existing issue operations resolve statuses against the bound workflow. Create uses its initial status. Move preserves a status only when the destination has the same ID and category. General PATCH continues to update issue fields, and the transition endpoint changes the status.

## Transition evaluation

The Go engine validates a bounded rule tree with AND, OR and NOT, role and typed field predicates, child completion, blocker state, and related-issue status categories. Unsupported rules are rejected. Conditions run against persisted state to determine availability. Validators run against candidate fields inside the same transaction. Related-state predicates use current status categories across the graph and return generic results without link or issue details. Done and Canceled satisfy completion checks.

An open blocker produces a generic warning. Acknowledgment applies to the warning. A failed condition or validator still rejects the operation. The organization lock orders graph, field, workflow and issue writes. The issue version, field and status edits, retry receipt, audit and outbox event commit in the same transaction. Binding and field updates protect the applicability of published rules.

## Publication

Preview reports affected binding and issue counts, removed statuses, changed required-field references, incompatible bindings, and missing mappings. Its token covers the draft revision, binding versions, project versions, current issue versions, and explicit mappings. Publication rechecks the token and compatibility under the write lock, inserts a new immutable version, then migrates all affected bindings and issues, including trashed issues. The same transaction updates project and issue versions and records scoped audit and outbox events. A publication handles up to 1,000 issues and 1,000 bindings. Rollback clones a historical version and publishes a new one with explicit reverse mappings.

P3-1 introduces board column mappings and their publication impact checks. P3-3 adds the workflow editor UI. A downgrade to migration 00010 requires all issues to be in Backlog, so deployments that have used other statuses should restore a pre-upgrade backup.
