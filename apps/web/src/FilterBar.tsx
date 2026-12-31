import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { FilterIcon } from "./icons/board.tsx";
import { announce } from "./announce.tsx";
import { focusAfter } from "./focus.ts";
import { Popover } from "./Popover.tsx";
import { pressTip } from "./tooltip.ts";
import { categoryLabel } from "./IssueRows.tsx";
import { api, data, versionTag } from "./api.ts";
import { Alert, useAction } from "./forms.tsx";
import { MAX_VALUES, ME, UNASSIGNED, parseDateTime, chipKeys, chipsFromParam, combine, filterProjects, fits, invalidValue, kindsIn, leafChip, namedLeaf, paramFromChips, ruleText, savedFilter, toFilter, withFilter, type Chip, type ChipField, type Condition, type IssueFilter, type Operator } from "./filters.ts";
import { mergeLabels, pickedOptions, valuesOf } from "./labels.tsx";
import { fieldGone } from "./grouping.ts";
import { priorities, priorityLabel, statusesOf, useDirectory, useEpics, useLabelsOf, useMilestonesOf, usePeople, useRefresh, useScope, useTypesOf, type SavedView } from "./issues.ts";
import { answered } from "./settled.ts";
import type { Option } from "./Picker.tsx";
import { Picker } from "./Picker.tsx";
import { currentRoute, navigate, useRoute } from "./route.ts";
import { useScrollEdges } from "./Table.tsx";
import { formatDateTime, formatDay, fromZonedInput, toZonedInput, today } from "./time.ts";
import { parseDate, parseNumber } from "./ux/forgiving.ts";
import { useRecent } from "./ux/remember.ts";
import { tip } from "./tooltip.ts";

type Input = "values" | "date" | "datetime" | "number" | "text" | "url";
/** A field the bar can filter on, with the values the reader may see. */
type Spec = { field: ChipField; id?: string | undefined; label: string; input: Input; options?: (Option & { ids?: string[]; picks?: string[] })[]; operators: Operator[] };

const ordered: Operator[] = ["lt", "lte", "eq", "gte", "gt"];
const dateWords: Record<string, string> = { lt: "before", lte: "on or before", eq: "on", gte: "on or after", gt: "after" };
const numberWords: Record<string, string> = { lt: "<", lte: "≤", eq: "=", gte: "≥", gt: ">", contains: "contains" };

/**
 * Filterable fields for the given readable projects. Every option comes from an endpoint that
 * returns only what the reader may see: their projects' workflows, labels, milestones and assignable people.
 * With `epics`, that project's epics are offered as the Epic chip (ADR 0084). `settled` says whether the names a field's
 * values need have arrived (or failed): until then a value without a name is not "Unknown", it is on its way (R02b-18).
 * Only the values of the fields in `uses` are read: a chip that names a type does not wait for the labels of every project (Y2-5).
 */
function useSpecs(projects: string[], epics: string | undefined, uses: (field: ChipField) => boolean): { specs: Spec[]; settled: (field?: ChipField) => boolean } {
  const { user } = useScope();
  const epicQuery = useEpics(uses("epic") ? epics : undefined);
  const epicList = epicQuery.data;
  const only = (...fields: ChipField[]) => fields.some(uses) ? projects : [];
  const typeQueries = useTypesOf(only("status", "type", "custom-field"));
  const types = typeQueries.flatMap((query) => query.data ?? []).filter((type) => type.active);
  const labels = useLabelsOf(only("label"));
  const milestones = useMilestonesOf(only("milestone"));
  const people = usePeople(only("assignee", "custom-field"));
  const directory = useDirectory();
  const settled = (field?: ChipField) => {
    const waiting: Partial<Record<ChipField, boolean>> = {
      label: !answered(labels),
      milestone: !answered(milestones),
      assignee: !answered([directory]),
      epic: epics !== undefined && !answered([epicQuery]),
    };
    waiting.status = waiting.type = !answered(typeQueries);
    // A custom field may hold people.
    waiting["custom-field"] = waiting.type || !answered([directory]);
    return field ? !waiting[field] : !Object.values(waiting).some(Boolean);
  };
  const unique = (options: Option[]) => [...new Map(options.map((option) => [option.id, option])).values()];
  const peopleOptions = [...people].filter(([id]) => id !== user).map(([id, label]) => ({ id, label }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const fields = unique(types.flatMap((type) => type.definitions
    .filter((field) => field.definition.active && type.fields.some((binding) => binding.fieldId === field.id))
    .map((field) => ({ id: field.id, label: field.definition.name }))));
  const definition = (id: string) => types.flatMap((type) => type.definitions).find((field) => field.id === id)?.definition;
  const specs: Spec[] = [
    { field: "status", label: "Status", input: "values", operators: [], options: unique(statusesOf(types).map((s) => ({ id: s.id, label: s.name }))) },
    { field: "type", label: "Type", input: "values", operators: [], options: unique(types.map((type) => ({ id: type.type.key, label: type.type.settings.name }))) },
    { field: "priority", label: "Priority", input: "values", operators: [], options: priorities.map((p) => ({ id: p, label: priorityLabel[p] ?? p })) },
    // A filter that names the reader is "Me" to them; it keeps their name for the others who read it.
    { field: "assignee", label: "Assignee", input: "values", operators: [], options: [{ id: ME, label: "Me", ids: [ME, user], picks: [ME] }, { id: UNASSIGNED, label: "Unassigned" }, ...peopleOptions] },
    { field: "label", label: "Label", input: "values", operators: [], options: mergeLabels(labels.flatMap((q) => q.data ?? [])) },
    { field: "milestone", label: "Milestone", input: "values", operators: [], options: unique(milestones.flatMap((q) => q.data ?? []).map((m) => ({ id: m.id, label: m.name }))) },
    ...(epics ? [{ field: "epic" as const, label: "Epic", input: "values" as const, operators: [], options: (epicList ?? []).map((e) => ({ id: e.id, label: `${e.key} ${e.title}` })) }] : []),
    { field: "start-date", label: "Start date", input: "date", operators: ordered },
    { field: "due-date", label: "Due date", input: "date", operators: ordered },
  ];
  for (const { id, label } of fields) {
    const field = definition(id);
    if (!field) continue;
    const base = { field: "custom-field" as const, id, label };
    switch (field.kind) {
      case "single-select": case "multi-select":
        specs.push({ ...base, input: "values", operators: [field.kind === "single-select" ? "eq" : "contains"], options: (field.options ?? []).map((o) => ({ id: o.id, label: o.name })) });
        break;
      case "user": case "multi-user":
        specs.push({ ...base, input: "values", operators: [field.kind === "user" ? "eq" : "contains"], options: [...people].map(([value, name]) => ({ id: value, label: value === user ? "Me" : name })) });
        break;
      case "boolean": specs.push({ ...base, input: "values", operators: ["eq"], options: [{ id: "true", label: "Yes" }, { id: "false", label: "No" }] }); break;
      case "short-text": case "long-text": specs.push({ ...base, input: "text", operators: ["contains", "eq"] }); break;
      // The server matches a URL field exactly, so the popup asks for a whole address (A06-5).
      case "url": specs.push({ ...base, input: "url", operators: ["eq"] }); break;
      case "integer": case "decimal": specs.push({ ...base, input: "number", operators: ordered }); break;
      case "date": specs.push({ ...base, input: "date", operators: ordered }); break;
      case "datetime": specs.push({ ...base, input: "datetime", operators: ordered }); break;
    }
  }
  return { specs, settled };
}

const specOf = (specs: Spec[], chip: Chip) => specs.find((spec) => spec.field === chip.field && spec.id === chip.id);

/** Whether every part of a chip has a name to show. */
const named = (spec: Spec | undefined, chip: Chip) => spec !== undefined
  && (spec.input !== "values" || pickedOptions(spec.options ?? [], chip.values).every((value) => spec.options?.some((option) => option.id === value)));

/** The text of a chip whose names are still loading: its field, where that is known, and a bar where the values go. */
const Waiting = ({ label }: { label?: string | undefined }) => <><span className={label ? undefined : "visually-hidden"}>{label ? `${label}:` : "Filter"}</span><span className="skeleton-line" aria-hidden="true" /></>;

/** What a chip says: its field, how it compares and its values, dates as everywhere else ("Due date on or before Jun 30, 2027"). */
export function summary(spec: Spec | undefined, chip: Chip) {
  const label = spec?.label ?? (chip.field === "custom-field" ? "Field" : chip.field);
  if (!spec || spec.input === "values") {
    const names = pickedOptions(spec?.options ?? [], chip.values).map((value) => spec?.options?.find((option) => option.id === value)?.label ?? "Unknown");
    return `${label}: ${names.slice(0, 2).join(", ")}${names.length > 2 ? ` +${String(names.length - 2)}` : ""}`;
  }
  const stored = chip.values[0] ?? "";
  const value = spec.input === "datetime" ? formatDateTime(stored) : spec.input === "date" && stored ? formatDay(stored) : stored;
  const words = spec.input === "date" || spec.input === "datetime" ? dateWords : numberWords;
  return `${label} ${words[chip.operator ?? "eq"] ?? ""} ${spec.input === "text" || spec.input === "url" ? `“${value}”` : value}`;
}

/** Most of the status categories read shorter as the ones left out: "Status is not Backlog". */
function shorter(node: IssueFilter): IssueFilter {
  const values = node.kind === "or" ? (node.children ?? []).flatMap((child) => child.kind === "status-category" && child.value ? [child.value] : []) : [];
  const rest = Object.keys(categoryLabel).filter((category) => !values.includes(category));
  if (values.length < 3 || values.length !== node.children?.length || rest.length === 0) return node;
  return { kind: "not", children: [{ kind: "or", children: rest.map((value) => ({ kind: "status-category", value })) }] };
}

/** A leaf of a saved rule as the reader knows it: field, value and how they compare. */
function condition(node: IssueFilter, specs: Spec[], projectName: (id: string) => string): Condition {
  if (node.kind === "status-category") return { field: "Status", value: categoryLabel[node.value as keyof typeof categoryLabel] };
  if (node.kind === "project") return { field: "Project", value: projectName(node.id ?? "") };
  if (node.kind === "epic") return { field: "Epic", value: specs.find((spec) => spec.field === "epic")?.options?.find((option) => option.id === node.id)?.label ?? "a chosen epic" };
  const leaf = leafChip(node);
  const spec = leaf && specOf(specs, { ...leaf, values: [] });
  if (!leaf || !spec) return { field: leaf?.field === "custom-field" ? "A custom field" : node.kind, value: "a value you can’t see" };
  switch (spec.input) {
    case "values": return { field: spec.label, value: spec.options?.find((option) => option.id === leaf.value || option.ids?.includes(leaf.value))?.label ?? "Unknown" };
    case "date": return { field: spec.label, value: `${dateWords[leaf.operator ?? "eq"] ?? ""} ${formatDay(leaf.value)}` };
    case "datetime": return { field: spec.label, value: `${dateWords[leaf.operator ?? "eq"] ?? ""} ${formatDateTime(leaf.value)}` };
    case "number": return { field: spec.label, value: `${numberWords[leaf.operator ?? "eq"] ?? ""} ${leaf.value}` };
    default: return { field: spec.label, value: `“${leaf.value}”`, contains: leaf.operator === "contains" };
  }
}

/** Operator and value for a date, number or text chip; applied on submit. */
function ValueForm({ spec, chip, onApply }: { spec: Spec; chip: Chip; onApply: (chip: Chip) => void }) {
  const [operator, setOperator] = useState<Operator>(chip.operator ?? spec.operators[0] ?? "eq");
  const [value, setValue] = useState(spec.input === "datetime" && chip.values[0] ? toZonedInput(chip.values[0]) : chip.values[0] ?? "");
  const words = spec.input === "date" || spec.input === "datetime" ? dateWords : numberWords;
  // A div, not a form: the bar also sits inside the View settings form.
  const ref = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState<string>();
  const errorId = useId();
  const dayId = useId();
  // Postel's law: a date is typed in any common way ("tomorrow", "fri", "+3d", "12/31", "Dec 31"), a number with commas or
  // spaces, an address with spaces around it; what is sent stays strict (YYYY-MM-DD, a plain number, the address).
  // A date and time too: "tomorrow 9:30", "fri 2pm", "12/31 14:00" (no browser date-time control, which takes one form only: VIEWS-04).
  const dated = spec.input === "date" || spec.input === "datetime";
  const day = !value.trim() ? undefined : spec.input === "date" ? parseDate(value, today()) : spec.input === "datetime" ? parseDateTime(value, today()) : undefined;
  const strict = (raw: string) => spec.input === "date" ? parseDate(raw, today()) : spec.input === "datetime" ? parseDateTime(raw, today())
    : spec.input === "number" ? (() => { const number = parseNumber(raw); return number === undefined ? raw : String(number); })() : raw;
  const apply = () => {
    const raw = value.trim();
    if (!raw) {
      setProblem(spec.input === "date" || spec.input === "datetime" ? "Choose a date." : spec.input === "number" ? "Enter a number." : "Enter a value.");
      input.current?.focus();
      return;
    }
    const sent = strict(raw);
    if (sent === undefined) {
      setProblem(spec.input === "datetime" ? "Could not read that date and time. Try 2026-12-31 14:30, tomorrow 9:00 or fri 2pm."
        : "Could not read that date. Try 2026-12-31, 12/31, tomorrow, fri or +3d.");
      input.current?.focus();
      return;
    }
    const invalid = invalidValue(spec.input, sent);
    setProblem(invalid);
    if (invalid) return;
    ref.current?.closest<HTMLElement>("[popover]")?.hidePopover();
    onApply({ ...chip, operator, values: [spec.input === "datetime" ? fromZonedInput(sent) ?? sent : sent] });
  };
  return <div ref={ref} className="filter-value">
    {spec.operators.length > 1 && <label className="field"><span>Condition</span>
      <select value={operator} onChange={(event) => { setOperator(event.target.value as Operator); }}>
        {spec.operators.map((item) => <option key={item} value={item}>{words[item] ?? item}</option>)}
      </select></label>}
    <label className="field"><span>{spec.label}</span>
      <input ref={input} value={value} onChange={(event) => { setValue(event.target.value); setProblem(undefined); }}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); apply(); } }}
        type="text" autoComplete="off" spellCheck={false}
        inputMode={spec.input === "number" ? "decimal" : spec.input === "url" ? "url" : undefined} maxLength={4096}
        placeholder={spec.input === "url" ? "https://…" : spec.input === "date" ? "tomorrow, fri, +3d, 12/31…" : spec.input === "datetime" ? "tomorrow 9:00, fri 2pm, 12/31 14:30…" : undefined}
        aria-invalid={problem ? true : undefined} aria-describedby={[problem && errorId, dated && dayId].filter(Boolean).join(" ") || undefined} /></label>
    {/* The day (and time) the typed words mean, before it is taken (recognition over recall). */}
    {dated && <p id={dayId} className="hint filter-day" aria-live="polite">{day
      ? spec.input === "datetime" ? formatDateTime(fromZonedInput(day) ?? day) : formatDay(day, { dateStyle: "full" })
      : spec.input === "datetime" ? "Type a date and a time: tomorrow 9:00, fri 2pm, 12/31 14:30." : "Type a date or a word: today, tomorrow, fri, next week, +3d, 12/31."}</p>}
    {problem && <p id={errorId} className="field-error" role="alert">{problem}</p>}
    <div className="actions dialog-actions"><button type="button" onClick={apply}>Apply</button></div>
  </div>;
}

function ChipEditor({ spec, chip, onChange }: { spec: Spec; chip: Chip; onChange: (chip: Chip) => void }) {
  // Keyed by the chip, so an editor never keeps another chip's unapplied operator or value.
  if (spec.input !== "values") return <ValueForm key={`${chip.operator ?? ""}:${chip.values.join()}`} spec={spec} chip={chip} onApply={onChange} />;
  return <>
    <Picker inline label={spec.label} options={spec.options ?? []} selected={pickedOptions(spec.options ?? [], chip.values)} nameOf={() => "Unknown"}
      // An epic chip names one epic: the newest choice replaces the last.
      onChange={(picked) => {
        const values = valuesOf(spec.options ?? [], picked, chip.values);
        onChange({ ...chip, operator: spec.operators[0], values: spec.field === "epic" ? values.slice(-1) : values.slice(0, MAX_VALUES) });
      }} />
    {chip.values.length >= MAX_VALUES && <p className="hint">A filter takes at most {MAX_VALUES} values.</p>}
  </>;
}

function ChipItem({ spec, gone, pending = false, chip, open, fallback, onChange, onRemove, onClosed }: {
  spec: Spec | undefined; gone?: string | undefined; chip: Chip; open: "popover" | "focus" | undefined; onChange: (chip: Chip) => void; onRemove: () => void; onClosed: () => void;
  /** Its names are still loading. */
  pending?: boolean;
  /** Takes focus when the chip is gone once its popover closes: a new chip that got no value. */
  fallback: RefObject<HTMLElement | null>;
}) {
  const id = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  const text = gone ? gone.replace(/^a field/u, "A field") : pending || chip.values.length === 0 ? spec?.label ?? "Filter" : summary(spec, chip);
  useEffect(() => {
    if (open === "focus") { anchor.current?.focus(); onClosed(); }
  }, [open, onClosed]);
  return <li className={pending ? "chip pending" : "chip"} aria-busy={pending || undefined}>
    <button ref={anchor} type="button" className="chip-edit" popoverTarget={`${id}-pop`} disabled={!spec || pending}>{pending ? <Waiting label={spec?.label} /> : text}</button>
    <button type="button" className="quiet chip-remove" aria-label={`Remove filter ${text}`} onClick={onRemove}>×</button>
    {spec && <Popover id={`${id}-pop`} anchor={anchor} label={`Filter by ${spec.label}`} open={open === "popover"} onClosed={() => {
      onClosed();
      // A popover opened by the app (a new chip's) has no invoker of its own to hand focus back to: the keyboard goes to this
      // chip, not to the page or the Filter button that began it (INT-01, D-10).
      const began = open === "popover" ? fallback.current : null;
      setTimeout(() => {
        const active = document.activeElement;
        if (active === document.body || active === began) (anchor.current ?? fallback.current)?.focus();
      }, 0);
    }}>
      <ChipEditor spec={spec} chip={chip} onChange={onChange} />
    </Popover>}
  </li>;
}

/**
 * Filter chips over a board, list or project list (docs/26, V12-2): values in one chip match
 * with OR, chips combine with AND. `projects` are the readable projects whose options are offered; `epics` adds that
 * project's Epic chip.
 */
export function FilterBar({ unavailable, ...bar }: BarProps & {
  /** Why nothing can be filtered here, in place of the bar. */
  unavailable?: string | undefined;
}) {
  return unavailable ? <p className="muted filter-bar">{unavailable}</p> : <Bar {...bar} />;
}

type BarProps = {
  chips: Chip[]; onChange: (chips: Chip[]) => void; base: IssueFilter | undefined; projects: string[]; epics?: string | undefined;
  /** A saved view's own filter, shown as fixed chips before the reader's own, so whoever opens the view sees what it filters on (A17-14 e). */
  saved?: IssueFilter | undefined; children?: ReactNode;
  /** The order the reader chose, when it is not the page's own: shown as a chip with its ×, so it is never forgotten (working memory). */
  sort?: { label: string; clear: () => void } | undefined;
};

/** The fields people filter by every day come first, the rest under "More fields" (Pareto principle, Hick's law). */
const daily: ChipField[] = ["status", "assignee", "priority", "label"];
const later: ChipField[] = ["due-date", "type", "milestone", "epic", "start-date"];
const rank = (field: ChipField) => { const at = [...daily, ...later].indexOf(field); return at < 0 ? 99 : at; };

function Bar({ chips, onChange, base, saved, projects, epics, children, sort }: BarProps) {
  const own = savedFilter(saved);
  // Options are loaded once filters are wanted (the Filter button is pointed at, focused or used), not on every page load:
  // across many projects that is four requests a project (A14-4). Chips that are shown need those of their own fields.
  const [wanted, setWanted] = useState(false);
  const want = () => { setWanted(true); };
  const used = new Set<string>([...chips, ...own.chips].map((chip) => chip.field).concat(own.other.flatMap(kindsIn) as ChipField[]));
  const { specs, settled } = useSpecs(projects, epics, (field) => wanted || used.has(field));
  const { projects: readable } = useScope();
  const projectName = (id: string) => readable.find((item) => item.id === id)?.name ?? "a project you can’t see";
  const gone = useGone(chips, projects);
  const off = chips.flatMap((chip) => gone(chip) ?? []);
  const id = useId();
  const add = useRef<HTMLButtonElement>(null);
  const [draft, setDraft] = useState<Chip>();
  // A new chip keeps its popover open once its first value commits it to the URL.
  const [opening, setOpening] = useState<string>();
  // On one line with the rest of the header (a phone on its side) the bar scrolls sideways; its faded ends say so (board.css).
  const bar = useRef<HTMLDivElement>(null);
  useScrollEdges(bar);
  const menu = useRef<HTMLDivElement>(null);
  // Changes that would take the view's filter and the chips past the server's limits are refused.
  const [full, setFull] = useState(false);
  const change = (next: Chip[]) => {
    const ok = fits(combine(base, toFilter(next)));
    setFull(!ok);
    if (ok) onChange(next);
    return ok;
  };
  const replace = (at: number, chip: Chip) => {
    if (chip.values.length > 0) { if (change(chips.map((c, i) => i === at ? chip : c))) remembers(chip); return; }
    change(chips.filter((_, i) => i !== at));
    add.current?.focus();
  };
  const pending = (chip: Chip) => !named(specOf(specs, chip), chip) && !settled(chip.field);
  const keys = chipKeys(chips);
  // The new chip stands where it will be once it has a value (the URL lists the epic chip first), under the key it will have,
  // so its popover stays open and in place through the first pick (R02b-4).
  const item = draft && { chip: draft, at: undefined, key: chipKeys([...chips, draft]).at(-1) };
  const committed = chips.map((chip, at) => ({ chip, at, key: keys[at] }));
  const items = item?.chip.field === "epic" ? [item, ...committed] : [...committed, ...(item ? [item] : [])];
  const offered = specs.filter((spec) => spec.field !== "epic" || !chips.some((chip) => chip.field === "epic")).toSorted((a, b) => rank(a.field) - rank(b.field));
  // The filters added lately, offered first in "Add a filter" (choice overload: recent and suggested first).
  const [recent, remember] = useRecent("recent:filters", 4);
  const [search, setSearch] = useState("");
  const remembered = recent.flatMap((text) => {
    try {
      const chip = JSON.parse(text) as Chip;
      const spec = specOf(specs, chip);
      const now = chips.find((item) => item.field === chip.field && item.id === chip.id);
      const already = now !== undefined && chip.values.every((value) => now.values.includes(value));
      return spec && named(spec, chip) && chip.values.length > 0 && !already && (chip.field !== "epic" || epics) ? [{ chip, spec, text: summary(spec, chip) }] : [];
    } catch { return []; }
  });
  const reuse = (chip: Chip) => {
    menu.current?.closest<HTMLElement>("[popover]")?.hidePopover();
    const at = chips.findIndex((item) => item.field === chip.field && item.id === chip.id && specOf(specs, item)?.input === "values");
    const next = at >= 0 ? chips.map((item, index) => index === at ? { ...item, values: [...new Set([...item.values, ...chip.values])].slice(0, MAX_VALUES) } : item) : [...chips, chip];
    if (change(next)) add.current?.focus();
  };
  const remembers = (chip: Chip) => { if (chip.values.length > 0) remember(JSON.stringify(chip)); };
  // "Assigned to me", the filter used most, is one press (Pareto principle); where the page lists only one's own issues it has none.
  const assignee = chips.findIndex((chip) => chip.field === "assignee");
  const mine = assignee >= 0 && (chips[assignee]?.values.includes(ME) ?? false);
  const toggleMine = () => {
    const current = chips[assignee];
    const next = !current ? [...chips, { field: "assignee" as const, values: [ME] }]
      : chips.flatMap((chip, at) => {
        if (at !== assignee) return [chip];
        const values = mine ? chip.values.filter((value) => value !== ME) : [...chip.values, ME].slice(0, MAX_VALUES);
        return values.length > 0 ? [{ ...chip, values }] : [];
      });
    change(next);
  };
  const quick = base?.kind !== "assigned-to-me";
  const needle = search.trim().toLowerCase();
  const matches = (spec: Spec) => !needle || spec.label.toLowerCase().includes(needle);
  const offer = (spec: Spec) => <button key={`${spec.field}:${spec.id ?? ""}`} type="button" className="quiet" hidden={!matches(spec) || undefined}
    onClick={() => {
      menu.current?.closest<HTMLElement>("[popover]")?.hidePopover();
      setSearch("");
      // A field that already has a value chip opens that chip, so a second status (or label, …) is one more value
      // matched with OR, not a second chip that every issue must also match (A06-8).
      const existing = spec.input === "values" ? chips.findIndex((chip) => chip.field === spec.field && chip.id === spec.id) : -1;
      if (existing >= 0) setOpening(keys[existing]);
      else setDraft({ field: spec.field, id: spec.id, operator: spec.operators[0], values: [] });
    }}>
    {spec.label}
  </button>;
  const custom = offered.filter((spec) => spec.field === "custom-field");
  // `role="list"`: the lists are drawn with `display: contents`, so chips and buttons share one wrapping line, and Safari drops
  // the role of a list without markers.
  return <div ref={bar} className="filter-bar" role="group" aria-label="Filters">
    {(own.chips.length > 0 || own.other.length > 0) && <ul role="list" className="chips saved-chips" aria-label="Saved in this view">
      {own.chips.map((chip, at) => {
        const spec = specOf(specs, chip);
        const waits = pending(chip);
        return <li key={`${chip.field}:${chip.id ?? ""}:${String(at)}`} className={waits ? "chip saved-chip pending" : "chip saved-chip"} aria-busy={waits || undefined}>
          <span className="chip-text">{waits ? <Waiting label={spec?.label} /> : summary(spec, chip)}</span></li>;
      })}
      {own.other.map((node, at) => {
        if (namedLeaf(node) && !settled()) return <li key={`rule:${String(at)}`} className="chip saved-chip pending" aria-busy="true"><span className="chip-text"><Waiting /></span></li>;
        const text = ruleText(shorter(node), (leaf) => condition(leaf, specs, projectName));
        return <li key={`rule:${String(at)}`} className="chip saved-chip"><button type="button" className="info-tip" {...pressTip(text)}>{text}</button></li>;
      })}
    </ul>}
    <ul role="list" className="chips">
      {items.map(({ chip, at, key }) => at === undefined
        ? <ChipItem key={key} spec={specOf(specs, chip)} chip={chip} open="popover" fallback={add} onClosed={() => { setDraft(undefined); }}
          onChange={(next) => {
            if (next.values.length === 0 || !change([...chips, next])) return;
            remembers(next);
            setDraft(undefined);
            setOpening(key);
          }}
          onRemove={() => { setDraft(undefined); add.current?.focus(); }} />
        : <ChipItem key={key} spec={specOf(specs, chip)} gone={gone(chip)} pending={!gone(chip) && pending(chip)} chip={chip} fallback={add}
          // A new value chip stays open for more values; a new date, number or text chip is done, so it takes focus.
          open={opening !== key ? undefined : specOf(specs, chip)?.input === "values" ? "popover" : "focus"} onClosed={() => { setOpening(undefined); }}
          onChange={(next) => { replace(at, next); }} onRemove={() => { change(chips.filter((_, i) => i !== at)); add.current?.focus(); }} />)}
    </ul>
    <button ref={add} type="button" className="filter-add" popoverTarget={`${id}-fields`} onPointerEnter={want} onFocus={want} onClick={want} disabled={full || chips.length >= MAX_VALUES}
      {...tip("Add a filter: pick a field, then its values")}><FilterIcon />Filter</button>
    {/* Progressive: a field first, then its values (Hick's law). Recent filters first, the daily fields next, the rest under
        "More fields"; a search field once there are more than seven to scan (choice overload). */}
    <Popover id={`${id}-fields`} anchor={add} label="Add a filter" className="filter-pop" onClosed={() => { setSearch(""); }}>
      <div ref={menu} className="filter-fields">
        {offered.length > 7 && <input type="search" className="filter-search" aria-label="Find a field" placeholder="Find a field…" autoComplete="off" spellCheck={false}
          value={search} onChange={(event) => { setSearch(event.target.value); }}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            menu.current?.querySelector<HTMLButtonElement>("button:not([hidden])")?.click();
          }} />}
        {!needle && remembered.length > 0 && <div role="group" aria-labelledby={`${id}-recent`}><p id={`${id}-recent`} className="filter-heading">Recent</p>
          {remembered.map((item) => <button key={item.text} type="button" className="quiet" onClick={() => { reuse(item.chip); }}>{item.text}</button>)}</div>}
        <div role="group" aria-labelledby={`${id}-daily`}><p id={`${id}-daily`} className="filter-heading" hidden={Boolean(needle) || undefined}>Most used</p>
          {offered.filter((spec) => daily.includes(spec.field)).map(offer)}</div>
        <div role="group" aria-labelledby={`${id}-more`}><p id={`${id}-more`} className="filter-heading" hidden={Boolean(needle) || undefined}>More fields</p>
          {offered.filter((spec) => spec.field !== "custom-field" && !daily.includes(spec.field)).map(offer)}</div>
        {custom.length > 0 && <div role="group" aria-labelledby={`${id}-custom`}><p id={`${id}-custom`} className="filter-heading" hidden={Boolean(needle) || undefined}>Custom fields</p>{custom.map(offer)}</div>}
        {needle && !offered.some(matches) && <p className="hint" role="status">No field matches “{search.trim()}”.</p>}
      </div>
    </Popover>
    {quick && <button type="button" className="quiet quick-filter" aria-pressed={mine} onClick={toggleMine} {...tip(mine ? "Show everyone’s issues" : "Show only issues assigned to you")}>Assigned to me</button>}
    {sort && <span className="chip sort-chip"><span className="chip-text">Sort: {sort.label}</span>
      <button type="button" className="quiet chip-remove" aria-label={`Remove sort ${sort.label}`} onClick={sort.clear}>×</button></span>}
    {chips.length > 0 && <button type="button" className="quiet" onClick={() => { change([]); add.current?.focus(); }}>Clear filters</button>}
    {off.length > 0 && <p className="hint" role="status">Not filtered by {off.join(" or ")}. Remove the filter to hide this note.</p>}
    {full && <p className="hint" role="status">That is as many filters as one view can take. Remove one to add another.</p>}
    {children}
  </div>;
}

/** A chip that cannot filter, with its field's name and why (P18-007). */
function useGone(chips: Chip[], projects: string[]): (chip: Chip) => string | undefined {
  const custom = chips.some((chip) => chip.field === "custom-field");
  const types = useTypesOf(custom ? projects : []).map((query) => query.data);
  return (chip) => custom && chip.field === "custom-field" && chip.id ? fieldGone(types, chip.id) : undefined;
}

/** Readable projects whose options a view's filter bar offers: its project, the projects its filter names, else all. */
export function useViewProjects(view: SavedView): string[] {
  const { projects } = useScope();
  const readable = projects.map((project) => project.id);
  const named = view.scope === "project" && view.scopeId ? [view.scopeId] : filterProjects(view.query?.filter);
  const inScope = named.filter((id) => readable.includes(id));
  return named.length > 0 ? inScope : readable;
}

/**
 * The chips in the URL and a setter that replaces them without a history entry. With `epic`, the `epic=` parameter is
 * the first chip (ADR 0084). A chip on a custom field that was turned off, or that `projects` do not use, is shown but not
 * sent, since the server refuses the whole filter for it (P18-007); `usable` are the others.
 */
export function useURLFilter(projects: string[], epic = false) {
  const route = useRoute();
  const chips: Chip[] = [...(epic && route.epic ? [{ field: "epic" as const, values: [route.epic] }] : []), ...chipsFromParam(route.filter)];
  const gone = useGone(chips, projects);
  const usable = chips.filter((chip) => !gone(chip));
  return { chips, usable, filter: toFilter(usable), setChips: (next: Chip[]) => {
    navigate({ ...route, filter: paramFromChips(next.filter((chip) => chip.field !== "epic")),
      ...(epic && { epic: next.find((chip) => chip.field === "epic")?.values[0] }) }, true);
  } };
}

/** Adds the URL chips to the view's own filter; shown only to people who may edit the view. */
export function SaveToView({ view, chips }: { view: SavedView; chips: Chip[] }) {
  const { workspace } = useScope();
  const refresh = useRefresh();
  const action = useAction();
  const route = useRoute();
  if (!view.canEdit || !view.query || chips.length === 0) return null;
  const query = view.query;
  return <>
    <button type="button" className="secondary" disabled={action.busy} onClick={() => void action.run(async () => {
      data(await api.PUT("/workspaces/{workspace}/views/{view}", {
        params: { path: { workspace, view: view.id }, header: { "If-Match": versionTag(view.version) } },
        body: { name: view.name, scope: view.scope, ...(view.scopeId && { scopeId: view.scopeId }), display: view.display,
          query: withFilter(query, combine(query.filter, toFilter(chips))) },
      }));
      await refresh();
      announce(`Saved to ${view.name}.`);
      // The person may have gone elsewhere, or changed the filter, meanwhile.
      const now = currentRoute();
      if ((["workspace", "project", "tab", "view", "page", "filter"] as const).some((name) => now[name] !== route[name])) return;
      navigate({ ...now, filter: undefined }, true);
      focusAfter(() => document.querySelector(".filter-bar .filter-add"));
    })}>Save to view</button>
    <Alert>{action.error}</Alert>
  </>;
}
