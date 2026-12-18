# ADR 0123 — Workspace archive import keeps id order, reuses its placeholders, and names a missing parent

- Status — Accepted 2026-12-18 (operator review)
- Date — 2026-12-15
- Amends — ADR 0038 (workspace archive import), ADR 0116 §2 (import in any order)

## Context

The third QA run of 2026-12-15 found three defects in the workspace archive importer and one in INSTALL:

- **A12-1 (Major).** An archive with a `relates` link whose older issue sits deeper in the tree than the other cannot be imported: 422 "a issue_relations row does not fit this workspace: constraint check failed (23514)". Every /seed demo workspace has one. `issue_relations` stores a relates link once, with the lower id first (`CHECK (kind <> 'relates' OR from_issue_id < to_issue_id)`). The importer gave every row a new UUIDv7 in file order, and ADR 0116 §1 exports issues parents first, so a link whose lower-id end is the deeper issue arrived with `from > to`. A catalog check of every check constraint that compares two ids of a row found no other order-dependent one (the rest are `<>`).
- **A12-3, A16-2 (Polish).** An issue whose parent is missing, itself or in a cycle was refused with "a issue_aliases row does not fit this workspace: constraint check failed (23503)", not ADR 0116 §2's "a … row refers to a parent the archive does not contain": the waiting issue was checked only at the end of the archive, after its alias (the next table) had failed on it.
- **A16-1 (Minor).** The second import of an archive with a service identity on one server gave 500: the importer always inserted the identity's disabled placeholder account, `former-<archive id>@import.invalid`, and the second insert hit the unique email.
- **A12-2 (Minor).** INSTALL said an archive from an earlier 2.x build "imports too", but the importer refuses any archive of another schema version (and the archive must come from the same version anyway).

## Decision

1. **New ids keep the archive's order.** The importer draws one new UUIDv7 per archive id, sorts both lists and pairs them, so for any two ids of the archive the new ones compare the same way (canonical lowercase text sorts as PostgreSQL compares `uuid`). Every check that compares two ids of a row therefore holds after the rewrite exactly when it held in the source, whatever order the rows come in; archives already downloaded from the affected build import unchanged. Rejected alternatives: swapping `from` and `to` of a relates row whose rewritten ids invert fixes one constraint by name and leaves any future id-ordered check to fail the same way; exporting issues in id order again would bring back ADR 0116's parent problem.
2. **A missing parent is named when its table ends.** A row of a self-referencing table (`issues`, `issue_comments`) still waiting for its parent when the next table starts is refused there with "a … row refers to a parent the archive does not contain", the wording of ADR 0116 §2, before a later table's row can fail on it. The end-of-archive check stays for the last table. An archive that splits one table's rows into separate runs (no export does) is refused the same way if a row waits across the split.
3. **Placeholders are reused.** A service identity of the archive becomes, as before, a disabled placeholder `former-<archive id>@import.invalid` without memberships, grants or assignments (ADR 0044, V4-8 L7). If that placeholder already exists from an earlier import of the same archive (a disabled person account), the import uses it again, as it already reuses an ordinary member's account by email. If an active account or another kind of account has that address, the archive is refused with 422 rather than attaching to it.
4. **INSTALL.** "Moving a workspace between servers" says that both servers must run the same version, that an archive from another version is refused (so an archive made by an earlier build is imported by upgrading its source and exporting again), and where on the source the archive is downloaded. The import panel in Settings › Backups and import says the same (A17-2).

## Consequences

- /seed workspaces and any workspace with a relates link between issues at different depths can be moved between servers.
- Importing the same archive twice no longer fails on service identities; both copies share the one disabled placeholder per identity, which holds no access.
- No schema, API or contract change; iOS is not affected.
