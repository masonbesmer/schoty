# ADR 0019 — Authorized search and saved views

- Status — Accepted
- Date — 2026-12-01

Search covers live issues, projects, labels, and active users. Within an organization transaction, resolve the caller’s readable projects before scoring, counting, producing snippets, or paginating. User discovery requires an active non-guest membership with access to a project the caller can also read. Organization labels are discoverable by members and by guests with access to a project.

PostgreSQL indexes issue titles and the authored text nodes in their rich-text descriptions. Full-text matching uses the simple dictionary with title weighting. Trigram matching supports fuzzy names, and issue keys match their canonical project and number. Snippets contain at most 240 characters of authored text (amended by ADR 0175: about 200 characters around the first searched word, with mentions and references as the reader may see them). Reference attributes, link destinations, attachment metadata, and comments are outside the index (amended by ADR 0110: the authored text of live comments finds their issue). Migration 00013 backfills the projection for existing issues and requires the bundled `pg_trgm` extension.

The issue query API uses a bounded expression tree with Boolean groups, exact project/type/status/priority/assignee/label predicates, date comparisons, and typed custom-field predicates. Filter values and cursor positions bind as SQL parameters. Sort fields are allowlisted. Scalar custom fields can participate in sorting when applicable to the issue’s active project/type binding. Pages use the selected sort key with nulls last and issue ID as a tiebreaker. Search pages use score, kind, and ID. Counts are computed over the authorized matches before pagination. Cursors are tied to the caller and query, and saved-view result cursors also include the view version.

| View scope | Read | Edit |
|---|---|---|
| Personal | Owner | Owner |
| Team | Team roster readers | Team leads and organization administrators |
| Project | Project readers | Project managers while the project is active |
| Organization | Non-guest organization members | Organization administrators |

The server sets ownership from the authenticated actor at creation. A change of scope requires edit rights on both the current and destination scopes. Shared queries run with the reader’s current issue permissions. If a saved reference becomes unreadable, the API omits the query definition and treats the inaccessible predicate as SQL unknown when running the query. Negation therefore preserves the unknown value. An independently matching branch of an OR can still return a readable issue. An unavailable custom sort falls back to issue ID ordering.

Creation retries use actor-scoped receipts. Updates and soft deletion require the current ETag. View writes record audit and outbox events transactionally, and delivery rechecks the current scope. Pre-existing ownerless rows retain their data for the rank proof and are excluded from the saved-view API. Board columns, rank moves, and workflow column mappings enter the product API in P3-1.
