# ADR 0082 — Permanent purge of deleted organizations and projects

- Status — Accepted; ADR 0181 purges an import's placeholder accounts with their workspaces; ADR 0180 keeps the workspace's name and address in the purge record
- Date — 2026-12-09

## Context

ADR 0081 added soft delete for organizations and projects and left a permanent purge for later. A deleted organization's rows, files and audit events stayed forever. docs/02-domain.md asks for an admin-only manual purge, an explicit deletion policy with confirmation, a minimal audit tombstone, and issue keys that are never reused.

## Decision

- **Who and when.** Only something already soft-deleted can be purged; a live target answers 404. Both need recent authentication. (ADR 0104: the web asks for the workspace's name before purging it, and the instance list shows who deleted it.)
  - Organizations: instance administrators, `POST /admin/orgs/{org}/purge`.
  - Projects: organization owners or instance administrators, `POST /orgs/{org}/projects/{project}/purge`. Organization admins can delete and restore but not purge.
- **How.** Migration 00059 adds `SECURITY DEFINER` functions, because the app role cannot delete from most tables. They read the foreign keys at run time, so a table added later is purged without changing them.
  - `purge_table_order()` sorts every table with an `org_id` column children first and refuses a cycle.
  - `purge_organization(org)` deletes the organization's rows from every such table, its security audit included, then the organization row.
  - `purge_project(org, project)` collects, parents first, the rows that name the project in `project_id` and every row that depends on them through a foreign key: cross-project issue relations, notifications, project-scoped views and labels. Then it deletes them children first. SET NULL keys are left to PostgreSQL.
  - Two references have no foreign key. The project's AI budgets are deleted. Its AI reservations stay with `project_id` cleared, so organization, user and agent budgets still count that spend.
- **Tombstones.** A purged project keeps its row with `purged_at` set and its name replaced by its key. Its key and slug therefore stay reserved, and old issue keys never resolve to new issues. Restore refuses it, and the deleted-projects list hides it. The organization's audit events stay; the project purge is audited as `project.purged`. An organization purge is audited at instance level (`organization.purged`, no organization id), since the organization's own audit is gone.
- **Files.** The purge enqueues a `schoty_attachment_purge` River job in the same transaction. It removes the purged attachments, or the organization's whole folder, and waits while a backup holds the barrier.
- **No automatic retention.** Nothing is purged on a timer. An operator who wants one can call the endpoints.

## Consequences

- A purge cannot be undone except by restoring a backup taken before it.
- Jobs already queued for purged rows find nothing and finish.
- A foreign key cycle added in future makes every purge fail loudly until the order is resolved.
