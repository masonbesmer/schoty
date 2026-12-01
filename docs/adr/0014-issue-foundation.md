# ADR 0014 — Issue identity and lifecycle

Status: accepted (2026-11-30)

## Issue identity and defaults

An issue has a stable UUID and a current project number. Migration 00008 backfills existing keys and raises counters above the highest stored number while preserving counters that are already higher. Creating or moving an issue allocates the next bigint and records a key mapping in the same transaction. The application can append aliases and cannot update or delete them. Project prefixes are immutable in project administration. Both UUID and key lookups authorize against the current owning project.

Projects start with Task, Bug, Story, and Epic bindings and a Backlog status. Quick create uses Task and priority None. The priority wire values retain `medium` from the shared contract. The service checks the destination binding and existing status on move, and checks the current binding on edit, trash, and restore. Typed configuration and configurable workflows follow in P2-2 and P2-4.

## Authorization and writes

Issue operations use the existing tenancy transaction boundary. The organization lock orders writes with changes to memberships, grants, and archive state. Updates also lock the issue row and require a strong version ETag. List queries apply current project permissions before pagination. Archived projects remain readable and their issue writes are disabled. Trash is discoverable through the issue list for users who can mutate issues in the project. Normal lists, UUID lookups, and alias lookups hide trashed rows.

Assignments require active, non-guest organization members with read access to the project. Project labels are usable in that project. Organization labels are reusable across its projects. Moves preserve assignees and labels when valid for the destination. Callers can provide explicit replacement lists, including empty lists, for values that cannot move. The API uses date-only values and nullable PATCH wrappers. When both dates are present, the due date must be on or after the start date.

Descriptions use the shared document envelope. Writes accept schema version 1 paragraphs containing text and hard breaks, with a serialized document limit of 100,000 bytes. P2-5 introduces the full shared schema and permission-checked rich references. The JSON API caps request bodies at 1 MiB.

## Retries and delivery

Issue create, move, trash, and restore require an idempotency key. Receipts store a request digest, source scope, and committed issue version for each actor, organization and operation. A matching retry rechecks write permission in the source and current project and returns the committed version if it is still current. Changed input or a superseded version returns 409. The receipt, audit entry, and River outbox insert commit with the mutation.

Issue events carry only the resource ID, type and version metadata. Replay rechecks access against the current project, including its trash policy. Project label events use that project's read policy. The event transport and client collection invalidation are part of P3-4.
