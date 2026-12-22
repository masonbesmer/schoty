# ADR 0015 — Typed issue fields and project bindings

Status: accepted (2026-11-30); field names unique in any letter case and the issue view of inactive fields amended by ADR 0122

## Configuration and issue writes

Migration 00009 gives each organization its own Task, Bug, Story, and Epic templates. Organization administrators can rename them or add a new type with an immutable key. Project managers select which types accept new issues and configure the applicable fields, defaults, and creation requirements (defaults through the API only, ADR 0179). The configuration endpoints use strong ETags. Changing a shared definition also advances the versions of its bound projects.

Field definitions support short and long text, integers, exact decimals, booleans, dates, instants, single and multiple selections, single and multiple users, and URLs. Integers stay within the safe range for all generated clients. Decimals use base-10 strings on the wire. Instants normalize to UTC with microsecond precision. Dates stay date-only. URLs accept HTTP(S) without embedded credentials and remain stored text.

Go validates the value shape, bounds, membership, and project applicability during issue mutations. PostgreSQL constrains the stored JSONB value to its field kind. Composite tenant foreign keys protect values and selection and user junctions. The service keeps stable option IDs and redacts disabled, removed, and guest user references from issue reads. Issue create and move supply applicable defaults and check required fields. Edits preserve omitted values and reject clearing an active required value. Move requires an explicit clear for values that cannot enter the destination. A disabled issue type stops create and move-in while keeping existing issues accessible.

## Deactivation and filtering

Retiring an option preserves its historical selections and prevents new assignments. Deactivating a field or removing its binding preserves stored issue values. The value remains readable on the authorized issue and can be explicitly cleared. It is excluded from active field filters and defaults. Reattaching an existing field can make its retained value applicable again.

A filter requires a readable project, field ID, operator, and typed operand. Equality works for scalar values and single selections. Membership works for multi-select and multi-user fields. Text supports case-sensitive substring matching. Integers, decimals, dates, and instants support ordered comparisons. The database applies the active project/type binding and typed predicate before pagination. Tenant-wide search, saved filters, and sorting follow in P2-6.

## Previewing and applying revisions

The preview lists incompatible issue IDs and binding defaults, including values on trashed issues. A token binds the proposed definition to the field version, all scanned issue versions, and current bindings. Applying an incompatible edit requires the token and explicit mappings (replacement or clear) for every affected issue value and binding default. Every mapping is validated again. The definition, defaults, values, issue versions, audit, and outbox writes commit in one transaction. A preview or incompatible edit is bounded to 1,000 stored issue values and 1,000 bindings for one field.

The issue API and generated clients expose this configuration. Web configuration screens follow in P3-3. Workflow-specific required-field checks follow in P2-4. Restoring a schema backup is necessary to downgrade after using custom types, since the previous schema cannot represent them.
