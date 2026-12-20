# ADR 0144 — Custom fields in CSV import, bulk edit, list columns and sort

- Status — Accepted
- Date — 2026-12-18
- Amends — ADR 0058 (CSV import mapping), ADR 0036 (bulk edit changes), ADR 0059 (view display), ADR 0019 (sortable field kinds)
- Finding — QA report 419a3f8a, A17-4

## Context

Custom fields (ADR 0015) could be filled only issue by issue. A CSV import offered only the twelve built-in targets, bulk edit only priority, status, labels, milestone, assignees and dates, list views only built-in columns, and the sort menu only built-in sorts, although the issue query already sorted by scalar custom fields. A team adding a Severity field to 29 existing bugs had to open each one.

## Decision

**CSV import.** The import form takes an optional `fieldMapping` part: a JSON object of column header to the id of a custom field (`CsvImportFieldMapping`). Each field must be active and bound to an active type of the project, a header may be in `mapping` or `fieldMapping` but not both, a field comes from one column, and the header must name exactly one column; otherwise the whole request is 422 `invalid_mapping`. A cell is read by the field's kind: text as is; integer and decimal numbers; `true`/`false`, `yes`/`no` or `1`/`0` for booleans; dates as `dueDate` reads them; RFC 3339 date-times; option names in any letter case (multi-select: several, comma-separated, unless the whole cell names one option); assignable people's emails for person fields, looked up with the assignees under the same 200-email limit. An empty cell sets nothing, so the binding's default applies. A cell that does not read is a row error `invalid_value` on field `customFields.<id>` with the cell's value. The values then go through the same code as a person's create (`applyCustomFields`): bounds, lengths, required fields (`required`) and fields that do not apply to the row's type (`not_applicable`) fail the row. The result echoes `fieldMapping`. The web maps a header that equals a field's name to it and lists the project's active fields under "Custom fields" in each column's choice.

**Bulk edit.** `IssueBulkChanges.customFields` (`IssueFieldValues`, 1–50 entries) sets, or without `value` clears, fields on every issue, through the single-issue update rules: an issue whose type the field does not apply to fails with `not_applicable`, a required field cannot be cleared (`cannot_clear`), an invalid value is `invalid_value`. Each issue still takes all of the bulk edit's changes or none (ADR 0114). The web's bulk bar has a Custom field choice with the field's own input, Set and Clear.

**List columns.** `ViewDisplay.fieldColumns` (up to 10 distinct field ids) are shown after `columns`. On save each must be active and applicable in a project the author can read, unless the view already stored it, so a field deactivated later does not block other edits; clients leave out a column whose field the reader cannot see. The project Issues page keeps them in the URL as `columns=…,field:<id>`; list rows show a set value as a muted property, tables as a column.

**Sort.** The query also sorts single-select fields, in the order of the field's options. The web offers each sortable field (short text, integer, decimal, date, date-time, boolean, single select) ascending and descending as `sort=field:<id>` and `sort=field:<id>:desc`; a view saved from the page keeps the sort in its query. Multi-select, person, long-text and URL fields stay unsortable.

## Consequences

- No migration: values are stored as any edit stores them, and views keep the new display property in their JSON.
- Contract additions only (optional properties and a new schema); older clients ignore them. The iOS app needs a regenerated SDK to show field columns (docs/IOS-DEBT.md).
- Imported and bulk-edited values are audited and recorded in activity as `customFields`, like any edit.
