# ADR 0197 — A project's types and fields in two tables, with editors under the rows

- Status — Accepted (the owner asked for the redesign on 2026-12-25; the layout was chosen while building it)
- Date — 2026-12-25
- Amended by — ADR 0198 (None where no type requires a field)
- Amends — ADR 0193 (§1 for a page of several lists; its follow-up "one matrix for a project's types and fields"), ADR 0177
  (edits that can be put together), ADR 0022 (types and fields in the web administration)
- Evidence — findings R07-9, R07-22 and R07b-9 of the QA pass, 2026-12-24

## Context

"Issue types, fields, and workflows" in a project's settings was 4,410px long at 1440px (6,494px on a phone): one open form
for each of 7 types, each with the same 12 fields, 175 checkboxes and 7 Save buttons. Nothing said in one place which types
the project has, which workflow each follows, or where a field is used. The usual reason to come, a new field that should
show on issues, took a tick and a Save for each type. Settings › Types and fields began with 7 rename forms, always open.

## Decision

1. **Two tables, the same settings from both sides.** *Issue types*: one row a type with its workflow and how many fields it
   has and requires. *Fields*: one row a field with its kind and the types that have it and require it, in words ("All
   types", "All but Epic", "Bug, Task"). *Fields* has a link of its own among the page's parts.
2. **What changes a row opens under it.** Edit opens a box with a line for each field (or each type): a tick to use it, a tick
   to require it. The lines stand in as many columns as fit and read downwards. Several editors may be open, so that opening
   one never closes, and moves, another. Save closes the editor, and the row says the result; Cancel, Edit again or Escape closes
   it and asks first when something is not saved, as leaving the page does.
3. **A field is saved for all its types at once.** The web client sends one request a type, one after the other, only for the
   types that change. If one is refused half way, the message names the types that have it and those that do not, and the ticks
   of the rest stay, to save again. No API change.
4. **Ticks of two people are put together** (`mergeMarks`, the third argument of `useEdits`): each keeps what they changed.
   The choice between the two versions (ADR 0177) stays for the one case where they contradict each other: one requires
   what the other stopped using. The two tables need this too, since an editor may be open in each. A save
   that meets a newer version reads it, puts both together the same way and is sent once more, so one's own save a moment ago
   is not reported as someone else's.
5. **The workflow is chosen in the row and applies at once**, as a role in a list of people does, and the page says so. It is
   not part of the editor's Save: a workflow's rules may need a field to be on first, or to go first, and only the person
   knows the order.
6. **A type that takes no new issues** is muted, with "No new issues" beside its name. A type of the workspace that the
   project does not use is a row of the same table, "Not used here", whose button is Add; its editor then opens at once.
7. **Read-only is the same page without controls.** A project manager sees and edits the fields the project uses and reads the workflow as
   text; in an archived project the type's button is View and a field has none, since its row says it all.
8. **Settings › Types and fields** has the same tables: a type's name and key with Rename under the row, and a field's kind and
   what it takes (choices, bounds, length) with the dialog for editing it, unchanged.
9. **On a phone a row is a card** with its button beside the name, so that it takes a line for each fact and no more.
10. No button here is filled (ADR 0193 §1, a page with several lists): a row's button is quiet, as in the page's other lists, and
    Add and the editors' Save are outlined.

## Alternatives not taken

- One matrix, fields by types: the best overview for 7 types and 12 fields, but it scrolls both ways from about 9 types, has
  no form on a phone, and each cell has three states behind one Save.
- A closed `<details>` for each type: short, but a field still has to be turned on type by type, and no place says where it is used.
- The fields' names in a type's row: with 12 fields it is three lines, the same in every row.
- Pages of their own for a type and for a field: one more step, and the overview gone while editing.

## Consequences

- At 1440px the two parts are 1,169px together with the seed kit's 7 types and 12 fields, and 2,789px on a phone 390px wide.
  Settings › Types and fields is 1,307px (1,639px before).
- Turning a field on takes one press more than before (Edit) for one type, and far fewer for several.
- A save for several types makes several versions of the project and several audit entries, as the forms did.
- An inactive field can be taken off a type that has it, not put on another, as before.
