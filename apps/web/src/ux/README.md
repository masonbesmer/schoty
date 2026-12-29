# Shared UX primitives (Laws of UX)

Every screen of the web app is built from these parts. Area code uses them and adds no primitives of its own; when one is
missing, extend it here. One import serves all of them:

```ts
import { Button, Notice, Section, Steps, announce, ask } from "./ux/index.ts";      // from src/
import { Button, Notice } from "../ux/index.ts";                                     // from src/admin/
```

CSS for the new parts is `src/css/ux.css` (imported once by `main.tsx`); the global system is `src/styles.css`; tokens are
`packages/design-tokens/src/tokens.css`. Use tokens only: no raw colours, sizes, radii, shadows or durations.

## 1. Rules the tokens enforce

| Rule | Tokens / classes | Laws |
|---|---|---|
| Every target ≥ 32×32 (fine pointer), ≥ 44×44 (coarse). A smaller drawing needs a hit area of that size (padding or `::after`). Only a link inside a line of text may be 24px (`--hit-inline`). | `--target` (32/44), `--target-lg` (36/44: view header, New issue, dialog footer), `--row` (32/44: one row of a menu, picker, select, palette), `--hit` (= `--target`), `--hit-inline` (24) | Fitts |
| ≥ 8px between separate targets side by side, unless they share one frame (segmented control, format toolbar, calendar grid). | `--gap-inline` | Fitts, Proximity |
| Spacing encodes relation: label→control and field→its hint/error `--gap-label` (6px) < field→field `--gap-field` (14px: 1rem at the 14px root) < group→group `--gap-group` (28px) < section→section `--gap-section` (35px). | also `--space-1…12` (quarter-rem scale: 1,2,3,4,5,6,8,10,12) | Proximity, Common region, Chunking |
| Radius: controls/chips `--radius-sm`/`--radius`, cards/panels/menus `--radius-md`, dialogs `--radius-xl`, pills `--radius-pill`. Elevation: `--shadow-1` (cards), `--shadow-2` (menus, popovers), `--shadow-3` (dialogs). | | Prägnanz, Aesthetic-usability |
| Notice grounds by tone; each keeps AA for all text tokens. | `--notice` (info), `--warn-subtle`, `--danger-subtle`, `--success-subtle` | Selective attention |
| Motion only for state changes: `--fast` (120ms), `--slow` (240ms), `--flash` (1.6s change cue), `--wait-delay` (150ms before any loader shows). Everything stops under `prefers-reduced-motion`. | | Doherty, Von Restorff |

## 2. Visual system (plain classes, same look everywhere)

- **Buttons** (Von Restorff, Similarity): primary = class-less `<button>` or `.primary` (accent fill) — **exactly one filled button per view or dialog: the view's one primary**, at the end of its row. Every other in-page action is `.secondary` or `.quiet`, so each area chooses the one fill on purpose (a form being edited, the recommended next step). The shell's persistent **New issue** (navigator and top bar) is global chrome and is **`.tinted`**, never filled: accent tint ground, accent ink, 1px accent edge, weight 600 and its "+" (AA in both themes for every accent, `accent.test.ts`); `.tinted` is for that create action only. `.secondary` (outlined); `.quiet` (no edge); `.danger-fill` (red fill, only in a confirmation of something destructive); `.quiet.danger` (a row's remove: neutral at rest, red on hover/focus). `.button-lg` = 36px. `.icon-only` = square `--target`. Links drawn as buttons: `<a className="button secondary">` or `buttonClass("secondary")`.
- **Links** (Similarity): links in text are underlined at rest (`p a`, `.muted a`, hints, notices, section descriptions, results, `dd`); `button.link` is underlined too. Links drawn as rows, tabs or chips carry their own row/tab/chip look instead. Never colour alone.
- **Inputs**: one style (`input`, `select`, `textarea`: `--target` tall, `--control-line` edge, focus halo). Label above (`.field` / `Field`), hint under (`.hint`).
- **Chips** (Similarity): status = `.lozenge.status-*`; label = `.label-chip`; removable filter = `.chip` (`.chip-edit` + `.chip-remove`, each a full target); quiet tag beside a name = `.chip-note` (accent tint), `.chip-off` (off/disabled), `.badge.kind` (what it is). Nothing else.
- **Regions**: `Section` (below) or `.panel` (a framed card everywhere); cards `--raised-bg` + `--line` + `--radius-md`. One section-header style: `Section`'s head.
- **Notices**: `.notice.info|warning|error|success` get the tone's icon automatically; plain `.notice` stays neutral. An error at a field is `notice error at-field` (what `Form` draws) or `.field-error`, which now draws the same icon, tint and edge: never red ink alone.
- **Current item**: `--current-ring` (compact items) or `--current-bar` (rows), never tint or weight alone. A change cue (`flashChanged`) is a 2px inset frame all round with a fading tint, so it never reads as "current".
- **Connected structures** (Uniform connectedness), CSS only: `ol.ux-timeline` with a `<span className="ux-timeline-mark" data-tone="done|active|failed" />` first in each `li` (one line through the marks: activity, run stages, status history). A tree: `.ux-tree-item` on each item that hangs from the one above it (its parent or the sibling before) draws a guide down and a branch into it; the place sets `--tree-x` (where the guide runs, from the item's edge), `--tree-tick` (the branch) and `--tree-reach` (how far up it starts, default 50%: an item as tall just above). The sub-issue list (`css/subissues.css`) and sub-issues nested in lists (`css/lists.css`) both use it.
- **Busy buttons**: any `button[aria-busy="true"]` shows a spinner before its words at once (`Button busy` also swaps the label without changing width).

## 3. Components

### Actions and feedback

| Primitive | Import | Props | Laws |
|---|---|---|---|
| `Button` | `ux/Button.tsx` | `variant?: "primary"\|"secondary"\|"tinted"\|"quiet"\|"danger"\|"danger-quiet"` (default primary; `tinted` is the shell's New issue only), `size?: "md"\|"lg"`, `busy?`, `busyLabel?`, `icon?`, `type?` (default `"button"`), plus any button attribute. Busy: spinner + `busyLabel` at once, same width, `aria-busy`, stays focusable (`aria-disabled`). | Von Restorff, Doherty, Fitts, Similarity |
| `IconButton` | `ux/Button.tsx` | `label` (name + tooltip), `icon`, `shortcut?` (key hint in the tooltip), `variant?` (default quiet) | Fitts, Paradox of the active user |
| `buttonClass(variant, size)` | `ux/Button.tsx` | class string for `<a>` drawn as a button | Similarity |
| `announce(text, opts)` | `announce.tsx` | `{ failure?: true }` stays until dismissed; `{ undo: fn }` adds **Undo** (10s, also Ctrl/⌘Z outside fields) — use instead of a confirmation for anything reversible; `{ action: { label, run } }` the one next step after a result ("Open"); `{ seen: true }` only shows the toast, for a caller whose own live region already says it (a board's move status), so it is not said twice. | Flow, Tesler, Peak-end, Doherty |
| `ask(question, onConfirm)` | `confirm.tsx` | `title` (the question with its verb), `object?` (exactly what is affected: key + title, name), `detail?` (the consequence, shown as a warning), `action` (the verb: "Delete project"; "OK/Yes" become "Continue"), `typed?` (type the name to enable), `dismiss?`, `tone?: "danger"\|"primary"`. Cancel has focus; the action is red. Only for what cannot be undone. | Cognitive bias, Tesler, Jakob |
| `flashChanged(el, text?)` / `useFlashOnChange(value, text?)` | `ux/changed.ts` | marks an element changed by an action or by someone else for 1.6s (tint + accent edge; still under reduced motion) and says `text` politely. One change at a time. | Selective attention, Working memory |

### Waiting and progress

| Primitive | Import | Props | Laws |
|---|---|---|---|
| `Steps` | `ux/Progress.tsx` | `steps: string[]`, `current` (0-based), `label?`, `complete?`. "Step n of m", one line from the first mark's centre to the last one's, already half way to the second mark, done/current/upcoming by shape and words, `aria-current="step"`. `complete` (implied when `current` is past the end or the flow stands on a last step named "Done") draws every step done and fills the line to the last mark. | Goal-gradient, Zeigarnik, Uniform connectedness, Peak-end |
| `Progress` | `ux/Progress.tsx` | `done`, `total`, `label`, `unit?` ("done"), `compact?`. Bar + "3 of 8 done" / "All 8 done"; `role="progressbar"`. For sub-issues, agent runs, today's work. | Goal-gradient, Zeigarnik |
| `Bar` | `ux/Progress.tsx` | `parts: { share, faded? }[]` (percent of the whole, in order: done, then canceled faded), `label?` (with it a `progressbar` with `max`, `now`, `valueText`; without, drawing only), `complete?` (success colour), `marker?` (a percentage: today), `className?`. **The one drawing of a progress bar**: `Progress`, `LimitMeter`, `Checklist`, an epic's row and a milestone's row use it; put your own words beside it. | Similarity, Goal-gradient |
| `ProgressBar` | `ux/Progress.tsx` | `value?` (0–1; omit = indeterminate), `label`, `children?` (words beside it). For uploads, imports, exports, backups. An import's value and words come from `importBar` and `useImportProgress` (`importProgress.ts`, ADR 0211): the upload's bytes, then the server's count. | Doherty |
| `LimitMeter` | `ux/Progress.tsx` | `count`, `limit`, `label`, `className?`. A count against a limit it may pass (a board column's WIP limit, ADR 0209): a `Bar` + "3 of 5", full at the limit, "Over limit by 2" with an icon past it (the bar in the warning colour); `role="progressbar"` whose text says "at the limit" or "over the limit by k". `limitState()` gives the words. | Goal-gradient, Zeigarnik, Von Restorff |
| `SkeletonText` / `SkeletonList` / `SkeletonGrid` / `SkeletonTable` | `ux/Skeleton.tsx` | `lines` / `rows`,`tall` / `count`,`minWidth` / `columns`,`rows`; `label` (the one status). Hidden for 150ms, in by 300ms, content-shaped, no layout shift. | Doherty, Aesthetic-usability |
| `SkeletonRows` / `SkeletonBoard` / `SkeletonCards` | `loading.tsx` | whole issue list / board / board cards | Doherty |
| `Loading` / `PageLoading` | `loading.tsx` | `children` (the words: the one status, said after --wait-delay), `shape?: "text"\|"list"\|"table"\|"grid"\|"form"\|"editor"\|"page"\|"spinner"`, `rows?`. **Both draw an outline of what comes by default**, never a spinner over an empty area: `PageLoading` defaults to "page" (a title, a paragraph, rows), `Loading` to "list"; with no `shape`, the words choose ("Loading editor…" → an editor-sized box, "…notes…" → text, "…settings…" → form). `Loading inline` and `shape="spinner"` keep the spinner beside the words (a wait inside a line, a code chunk whose page is unknown); `Loading className="visually-hidden"` says the status only. | Doherty, Aesthetic-usability |
| `useShownAfter(active, delay = 150)` | `loading.tsx` | the same delay rule for a wait drawn by script | Doherty |
| `LoadFailed` | `LoadFailed.tsx` | `what` ("The issues"), `error`, `onRetry`, `busy?`, `inline?`, `kept?` ("Your filter is kept.") | Peak-end, Flow |
| `LoadMore` | `LoadMore.tsx` | `query`, `rows` (selector), `left?` → "Show 25 more" | Zeigarnik |

### States

| Primitive | Import | Props | Laws |
|---|---|---|---|
| `EmptyState` | `EmptyState.tsx` | `icon` (NavIcon), `title` (sentence), `children` (what belongs here), `action` (the one starting action, outlined), `className="compact"` for a small list inside a part of a page (icon beside the words). Never a bare "No … yet." | Paradox of the active user, Flow |
| `SuccessState` | `ux/Result.tsx` | `title`, `children` (the result, with numbers), `next?` (the next step), `focus?`, `level?`. The designed last screen of a flow. | Peak-end |
| `ErrorState` | `ux/Result.tsx` | `title`, `children` (what happened, plain words), `kept?` (what was kept), `onRetry?`, `retryLabel?`, `busy?`, `other?` (another way on), `detail?` (technical, folded), `live?` (default true = `role="alert"`; false for a failure already there when the page opens, such as a failed run's page, read in order). | Peak-end, Cognitive bias, Flow |
| `Notice` | `ux/Notice.tsx` | `tone?: "info"\|"warn"\|"error"\|"success"`, `title?`, `children`, `action?`, `onDismiss?`, `live?` (false for one present on load). Icon + words + colour; in the flow next to what it concerns, never a promo-style top banner. | Selective attention, Von Restorff |
| `NotAvailable` | `NotAvailable.tsx` | `title`, `children` (why) — page the reader cannot open, with a way on | Flow |
| `Marker` | `ux/Marker.tsx` | `tone?: "draft"\|"unsaved"\|"attention"`, `children` ("Draft", "Not saved", "Waiting for you"). A dot + words beside something half-done; its row offers the way to resume. | Zeigarnik, Selective attention |

### Layout

| Primitive | Import | Props | Laws |
|---|---|---|---|
| `Section` | `ux/Layout.tsx` | `title`, `description?`, `actions?` (end of the head row), `tone?: "plain"\|"bordered"\|"tinted"\|"danger"`, `level?: 2\|3`, `id?`, `headingId?` (a stable heading id that focus can return to; the heading gets `tabIndex=-1`), `role?: "group"` (a part of something larger, such as a group of rows in a column: drawn as `<div role="group">` instead of a landmark). `<section aria-labelledby>` otherwise. | Common region, Chunking, Proximity |
| `FieldGroup` | `ux/Layout.tsx` | `legend`, `hint?`, `bordered?`, `disabled?`. Fieldset whose fields are `--gap-field` apart; groups `--gap-group` apart. Long forms: groups of ≤ 7 fields, rare ones in a closed `<details className="folded">`. | Proximity, Chunking, Hick |
| `Toolbar` | `ux/Layout.tsx` | `label`, `children` (start), `end?` (primary at the far end), `plain?` | Common region, Serial position |
| `Divider` | `ux/Layout.tsx` | `label?`. Only where space alone does not separate two groups. | Occam |
| `Breadcrumbs` | `ux/Breadcrumbs.tsx` | `items: { label, to?: Route, href? }[]` (last = current page, `aria-current`), `label?`. Long trails fold the middle. | Working memory, Jakob |
| `TableScroll` | `Table.tsx` | `label`, `actions?`, `cards?` | Fitts, Aesthetic-usability |

### Choosing

| Primitive | Import | Props | Laws |
|---|---|---|---|
| `Menu` + `useMenuButton` | `ux/Menu.tsx` (also re-exported by `IssueMenu.tsx`) | `label`, `at`, `trigger`, `onClose`, `className?`, `filter?` (`true`/placeholder/`false`). Over 7 items (counted through `role="group"` blocks and, once drawn, from the page) → filter field at the top, typing filters. The popup is `.menu`; its items are in `.menu-list[role=menu]`, and the filter field stands beside that list, not in it (a menu owns menu items only): style items with `.menu [role^=menuitem]` or `.menu-list > …`, never `.menu > …`. Items: `<button role="menuitem" tabIndex={-1}>`; checked = `menuitemradio`/`menuitemcheckbox` + `aria-checked`; recommended = `data-recommended`; danger last after `<div role="separator" />`. | Hick, Choice overload, Serial position, Jakob |
| `MoreMenu` | `ux/Menu.tsx` | `label?` ("More actions"), `items: { label, run?, href?, danger?, disabled?, hint? }[]`, `className?`, `end?`. The overflow "…" for rare actions; danger items forced last. **A settings row shows one action and a `MoreMenu` labelled "More actions for <name>"** with the rest, the destructive one last ("Delete…" when it asks first); browser specs open it with `rowAction()` (`e2e/helpers.ts`). An item that cannot be used now says why as a second line (`<span className="menu-note">` with `aria-describedby`, as `ViewList.tsx`), never only in a tooltip. | Hick, Pareto, Serial position |
| `SelectPopup` | `SelectPopup.tsx` | as before + `recentKey?` (one prop: remembers picks under the key and lists them first under "Recent"), or `recent?: string[]` if the caller keeps them; `recommended?: string`; `query?` (the filter's starting text). Over 7 rows → filter field automatically. Current value checked. | Hick, Choice overload, Working memory |
| `Picker` | `Picker.tsx` | as before + `recentKey?` (or `recent?`), `recommended?`. Always searchable, groups via `option.group`. | Choice overload, Postel |
| `SearchSelect` | `ux/SearchSelect.tsx` | drop-in for a native `<select>`: `value`, `onChange(value)`, `options: { value, label, group?, hint?, disabled? }[]`, and `label?` (drawn above) or `aria-label?` or `aria-labelledby?` (else the first `<span>` of a `<label>` around it names it), `aria-describedby?`, `aria-invalid?`, `id?`, `name?` (a hidden input for `Form`), `placeholder?` ("Choose…"), `recentKey?`, `recommended?`, `disabled?`, `required?` (an empty value is refused at the button), `className?`. Left to a form like a native select: `StoredSearchSelect` (`admin/common.tsx`, `defaultValue` instead of `value`/`onChange`; it takes in a newer stored value until the person picks). Inside a composer that closes on blur, count focus in its popup (the element its button's `aria-controls` names) as inside (`focusPlace` in `quickCreate.ts`). A button (`role="combobox"`, `aria-haspopup="listbox"`) that names the choice and opens the select popup: filter field over 7 options, group headings, recent first, recommended tagged, current checked; arrows / Enter / Space open it, a letter opens it and starts the filter, Home/End/Esc inside; works in dialogs and tables (top layer). **Native `<select>` only for fixed lists of ≤ 7 options**; anything data-driven or longer uses this. | Choice overload, Hick, Working memory, Fitts |
| `CompareChoice` | `ux/Compare.tsx` | `legend`, `name`, `options: { id, title, summary?, has: (boolean\|string)[], disabled?, note? }[]`, `facts: string[]`, `value`, `onChange`, `recommended?`, `hint?`. Side-by-side radio cards; differing facts emphasised. For roles, permission levels, plans, project types. | Choice overload, Cognitive bias |
| `DateChoice` / `TypedDate` | `DatePicker.tsx` | `TypedDate`: `label`, `onPick(day)`, `min?`, `max?` — type "tomorrow", "fri", "+3d", "12/31"; says the day before taking it. Put it at the top of any date popup (`DuePopup` has its own field on the same `parseDate`). | Postel |

```tsx
// Instead of <select name="agent">{profiles.map(…<option>)}</select> inside a Form:
<label className="field"><span>Agent</span>
  <SearchSelect name="agent" required value={agent} onChange={setAgent} recentKey={`recent:agents:${workspace}`} recommended={suggested}
    options={profiles.map((p) => ({ value: p.id, label: p.displayName, hint: p.harness, group: p.enabled ? "Ready" : "Turned off" }))} />
</label>
```

### Forms and input

| Primitive | Import | Props | Laws |
|---|---|---|---|
| `Form` + `useAction` | `forms.tsx` | **`noValidate`: the browser's bubbles never show.** On submit: normalise first (email, `data-normalise="text\|code\|token\|key\|number\|date"`, a `pattern` field fitted by case, spaces and dashes), then check `required`, email/url type, number (bad input, `min`/`max`, `step`), `pattern` (message = `title`, else the field's hint), `minlength`/`maxlength`, custom validity, a `data-normalise="number"` text field's `min`/`max`, and a `SearchSelect`'s required value; the first problem is shown at its field (focused, `aria-invalid`, nothing cleared) in words that say how to fix it. The submit button gets `aria-busy` (spinner) while the action runs. Enter submits, **Ctrl/⌘ Enter submits from a textarea**. | Postel, Flow, Jakob, Doherty |
| `Alert` | `forms.tsx` | an action's failure where no field answers for it: `children` (what happened), `kept?` (what was kept), `code?` (adds the way on for `forbidden`, `rate_limited`, `version_conflict`… via `wayOn(code)`), `onRetry?`, `retryLabel?`, `busy?`. | Peak-end, Flow |
| `Field`, `TokenField` | `forms.tsx` | `label`, `hint?`, `data-normalise?` | Proximity, Postel |
| `TextAreaField` | `forms.tsx` | `label`, `submit` (what Ctrl/⌘ Enter does there: "saves the milestone"; `undefined` where nothing sends it, with `otherwise?`: how the text is kept), `hint?`, plus any textarea attribute. **Every field of several lines** says under it what Enter and Ctrl/⌘ Enter do (`enterKeys` in `keyboard.ts`); the rich editor says it under its text itself (`submit` prop; the comment box's "Enter sends" is known by its place). | Jakob |
| `parseDate(text, today)` | `ux/forgiving.ts` | ISO, compact, today/tomorrow/yesterday, weekdays, "next fri", next week/month, eow/eom, "+3d"/"in 2 weeks"/"2 days ago", 12/31, 31.12.2026, "Dec 31", "5th of jan" → `YYYY-MM-DD` or `undefined` | Postel |
| `parseNumber`, `parseTime`, `normaliseEmail`, `compactCode`, `digitsOnly`, `normaliseIssueKey`, `tidyText` | `ux/forgiving.ts` | "1,234.5"; "9am"/"0900"/"21.30"→"21:30"; " Ann <A@X.org>"; "123 456"; "atl 12"→"ATL-12"; names | Postel |
| `fill.email()`, `.username()`, `.currentPassword()`, `.newPassword()`, `.oneTimeCode()`, `.name()`, `.thingName()`, `.url()`, `.token()`, `.search()` | `ux/remember.ts` | spread on an input: correct `type`, `autoComplete`, `inputMode`, spell-check | Parkinson |
| `lastUsed(key)`, `rememberLastUsed(key, v)` | `ux/remember.ts` | prefill what was picked last (project, status, assignee, view). Keys `last:<area>:<field>`. | Parkinson |
| `useRecent(key, max)`, `recentIds`, `withRecent` | `ux/remember.ts` | `[ids, add, clear]`: recent ids for `recent=` of pickers and palettes; `clear` forgets them ("Clear recent searches"). Keys `recent:<what>[:<scope>]`. | Choice overload, Working memory |

### Overlays and help

| Primitive | Import | Props | Laws |
|---|---|---|---|
| `FormActions` | `Dialog.tsx` | the end of an inline form in a dialog footer's order: `apart?` (Delete, Clear: first, set apart), Cancel (`onCancel`; left out without it), then the one primary (`children`) at the end edge. `DialogActions` takes the same `onCancel` and `apart`. | Jakob, Similarity |
| `Dialog` + `DialogActions` | `Dialog.tsx` | `title`, `context?` (line under the title: the issue key + title it is about), `onClose`, `returnFocus?`, `bare?`, `className?`. Esc closes, × top right, focus trapped and restored, Ctrl/⌘ Enter submits. `DialogActions`: `cancel?`, `safe?`; children = the ONE primary at the far right, Cancel beside it. | Jakob, Working memory, Fitts |
| `Popover` | `Popover.tsx` | anchored; Esc, press outside and Tab past its end close it; focus returns | Jakob |
| `tip(text, keys?)` / `pressTip` / `cut` | `tooltip.ts` | tooltip with an optional key hint (`tip("New issue", "C")`) | Paradox of the active user |
| `InfoTip` | `Tip.tsx` | `text`, `children?` (omitted → "?" help mark named by `label`), `shortcut?` | Paradox of the active user |
| `chord("Ctrl K")`, `isSubmitChord(e)`, `enterKeys({ submit, enterSends?, otherwise? })` | `keyboard.ts` | key names as this device writes them; Ctrl/⌘ Enter test; the hint for a multi-line field | Jakob |
| `carryTo(path, notice, name)`, `carryNext(notice, name)` | `carried.ts` | a flow that ends by loading another page (`location.assign`) leaves its last words in the address; the first `Announcer` there says them as a toast (keys: workspace deleted, joined, left). Never end a flow on a bare page load. | Peak-end |

## 4. What each area still owes

- `DuePopup` (NewIssuePopups.tsx) has its own typed field (bounds, month jump, quick days) rather than `TypedDate`; both read
  with `parseDate`, so they accept the same words. Fold them into one when either changes.
- No native date, time or number inputs remain: dates are typed (`TypedDate`, `data-normalise="date"`, `parseDate`), settings
  date-times read through `zonedInput` (`admin/zoned.ts`), times of day are `TimeField` and numbers held in state `CountInput`
  (`forms.tsx`; `onClear` when an empty field means "none"); keep it so.
- **Native `<select>` only for a fixed list of 7 or fewer** (48 such are left, each checked); anything from data is a `SearchSelect`.
- No native `title=` tooltips: put the words in the field's hint (`Form` reads it for its message) or in `tip()` / `InfoTip`.
- **One filled button per view** (Von Restorff): the shell's New issue is `tinted`; each view's own primary (view-head New issue /
  New epic / New milestone, the issue view's next step, a form's Save) is the one filled button, every other in-page submit
  `.secondary`. laws-shell counts it on eleven main pages; keep a new page to it.
- On a page of several forms, give each submit `className="secondary edit-primary"`: outlined at rest, filled only while focus
  is in its form (`css/settings.css`). A settings form that saves with a button ends in `SaveBar` (`admin/common.tsx`). Show a
  secret once with `Secret` (`admin/common.tsx`, groups of four via `secretGroups`).
- Give `SelectPopup`/`Picker` callers a `recentKey`.
- Page waits draw an outline by default; pass `shape` where the words do not say it ("table" for a settings table, "form"
  for a form page) and `rows` to match the usual count.
- Spacing uses the ladder only (`--space-*`, `--gap-*`; a gap between targets `--gap-inline`). What is still raw in area CSS is
  off the 4px grid (2, 6, 10px), nested in another `calc()`, a control's own padding or a negative margin: move it when a
  surface is reworked.
- Use `announce(…, { undo })` instead of `ask()` for reversible actions where the server can restore (moves to the trash do,
  through `useUndoTrash` in `trash.ts`; reuse it, never a second restore helper). `App.tsx` renders the `Announcer` on every
  page, so Undo toasts work on `/account` and `/admin` too. What still asks: an owner deleting their own workspace, stepping
  down one's own role, moving another member to guest or a demotion that revokes their invitations.
- Toolbars and menus: most-used first, rare in `MoreMenu`, destructive last; a settings row shows one action and its `MoreMenu`.
