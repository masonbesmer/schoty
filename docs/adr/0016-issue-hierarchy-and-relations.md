# ADR 0016 — Issue hierarchy and relations

Status: accepted (2026-11-30); amended by ADR 0099: duplicate edges are antisymmetric

## Hierarchy

Migration 00010 adds an optional parent. A composite foreign key limits parent links to the same organization and project. A parent must be live. Subtask creation inherits the parent's issue type when the request omits it and applies the normal defaults for the project and type. PATCH uses a parent wrapper to distinguish an unchanged parent from an explicit detach. The children endpoint pages through live, direct descendants.

The organization write lock serializes graph changes with issue moves, trash, and access edits. A recursive PostgreSQL query checks the entire ancestor chain before a reparent. Hierarchy depth has no application limit. Move and trash reject implicit detachment. A move can explicitly detach the issue and make its direct children roots in the same transaction. Trash can explicitly make direct children roots. Each detached child's descendants stay attached to that child, and the child receives a new version, audit entry, and outbox event. One mutation can detach up to 1,000 direct children. Trash retains the issue's own parent link, and restore rechecks it: a child whose parent is in the trash is refused (409) until the parent is restored. Children already in the trash do not block trashing their parent, and explicit detachment leaves them attached (QA A04-5).

## Relations and delivery

Relations store one canonical edge. Blockers and duplicates are directional with inverse projections. Related edges are symmetric and unique in either direction. Duplicate edges are antisymmetric: a `duplicates` edge whose inverse is live is refused with 409 `issue_relation_exists` under the organization lock (ADR 0099). Creating or removing a relation requires write access to both live endpoints and the route issue's strong ETag. It advances the route issue's version and commits the idempotency receipt, audit, and outbox event with the edge change. A second recursive query rejects blocker cycles under the same organization lock. It checks retained edges even when an endpoint is trashed, so restoring an endpoint cannot introduce a cycle. Conflict responses omit path details.

Relations stay attached to issue IDs after a move. List queries require read permission on both current projects and exclude trashed endpoints before pagination. Hidden edges contribute no IDs, metadata, or pagination cursor. Removal retains an edge tombstone for safe retry and event authorization. Delivery checks both endpoint projects and the current edge state, including after moves, trash, and access changes.

Workflow warnings for blockers and configurable parent completion rules follow in P2-4. Client hierarchy and relation controls follow in P3-2 and P4-2.
