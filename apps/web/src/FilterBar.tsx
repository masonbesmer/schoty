import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { api, data, versionTag } from "./api.ts";
import { Alert, useAction } from "./forms.tsx";
import { MAX_VALUES, ME, UNASSIGNED, chipsFromParam, combine, filterProjects, fits, paramFromChips, toFilter, withFilter, type Chip, type ChipField, type IssueFilter, type Operator } from "./filters.ts";
import { priorities, priorityLabel, useLabelsOf, useMilestonesOf, usePeople, useRefresh, useScope, useTypesOf, type SavedView } from "./issues.ts";
import type { Option } from "./Picker.tsx";
import { Picker } from "./Picker.tsx";
import { navigate, useRoute } from "./route.ts";

type Input = "values" | "date" | "datetime" | "number" | "text";
/** A field the bar can filter on, with the values the reader may see. */
type Spec = { field: ChipField; id?: string | undefined; label: string; input: Input; options?: Option[]; operators: Operator[] };

const ordered: Operator[] = ["lt", "lte", "eq", "gte", "gt"];
const dateWords: Record<string, string> = { lt: "before", lte: "on or before", eq: "on", gte: "on or after", gt: "after" };
const numberWords: Record<string, string> = { lt: "<", lte: "≤", eq: "=", gte: "≥", gt: ">", contains: "contains" };

/**
 * Filterable fields for the given readable projects. Every option comes from an endpoint that
 * returns only what the reader may see: their projects' workflows, labels, milestones and assignable people.
 */
function useSpecs(projects: string[]): Spec[] {
  const { user } = useScope();
  const types = useTypesOf(projects).flatMap((query) => query.data ?? []).filter((type) => type.active);
  const labels = useLabelsOf(projects);
  const milestones = useMilestonesOf(projects);
  const people = usePeople(projects);
  const unique = (options: Option[]) => [...new Map(options.map((option) => [option.id, option])).values()];
  const peopleOptions = [...people].filter(([id]) => id !== user).map(([id, label]) => ({ id, label }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const fields = unique(types.flatMap((type) => type.definitions
    .filter((field) => field.definition.active && type.fields.some((binding) => binding.fieldId === field.id))
    .map((field) => ({ id: field.id, label: field.definition.name }))));
  const definition = (id: string) => types.flatMap((type) => type.definitions).find((field) => field.id === id)?.definition;
  const specs: Spec[] = [
    { field: "status", label: "Status", input: "values", operators: [], options: unique(types.flatMap((type) => (type.statuses ?? []).map((s) => ({ id: s.id, label: s.name })))) },
    { field: "type", label: "Type", input: "values", operators: [], options: unique(types.map((type) => ({ id: type.type.key, label: type.type.settings.name }))) },
    { field: "priority", label: "Priority", input: "values", operators: [], options: priorities.map((p) => ({ id: p, label: priorityLabel[p] ?? p })) },
    { field: "assignee", label: "Assignee", input: "values", operators: [], options: [{ id: ME, label: "Me" }, { id: UNASSIGNED, label: "Unassigned" }, ...peopleOptions] },
    { field: "label", label: "Label", input: "values", operators: [], options: unique(labels.flatMap((q) => q.data ?? []).map((l) => ({ id: l.id, label: l.name }))) },
    { field: "milestone", label: "Milestone", input: "values", operators: [], options: unique(milestones.flatMap((q) => q.data ?? []).map((m) => ({ id: m.id, label: m.name }))) },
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
      case "url": specs.push({ ...base, input: "text", operators: ["eq"] }); break;
      case "integer": case "decimal": specs.push({ ...base, input: "number", operators: ordered }); break;
      case "date": specs.push({ ...base, input: "date", operators: ordered }); break;
      case "datetime": specs.push({ ...base, input: "datetime", operators: ordered }); break;
    }
  }
  return specs;
}

const specOf = (specs: Spec[], chip: Chip) => specs.find((spec) => spec.field === chip.field && spec.id === chip.id);

function summary(spec: Spec | undefined, chip: Chip) {
  const label = spec?.label ?? (chip.field === "custom-field" ? "Field" : chip.field);
  if (!spec || spec.input === "values") {
    const names = chip.values.map((value) => spec?.options?.find((option) => option.id === value)?.label ?? "Unknown");
    return `${label}: ${names.slice(0, 2).join(", ")}${names.length > 2 ? ` +${String(names.length - 2)}` : ""}`;
  }
  const value = spec.input === "datetime" ? new Date(chip.values[0] ?? "").toLocaleString() : chip.values[0] ?? "";
  const words = spec.input === "date" || spec.input === "datetime" ? dateWords : numberWords;
  return `${label} ${words[chip.operator ?? "eq"] ?? ""} ${spec.input === "text" ? `“${value}”` : value}`;
}

/** Places a popover under its anchor; popovers sit in the top layer, fixed to the viewport. */
function place(popover: HTMLElement, anchor: HTMLElement | null, clamp: boolean) {
  if (!anchor) return;
  const rect = anchor.getBoundingClientRect();
  popover.style.inset = "auto";
  popover.style.top = `${String(rect.bottom + 4)}px`;
  popover.style.left = `${String(Math.max(8, clamp ? Math.min(rect.left, innerWidth - popover.offsetWidth - 8) : rect.left))}px`;
}

function Popover({ id, anchor, label, open, onClosed, children }: {
  id: string; anchor: RefObject<HTMLElement | null>; label: string; open?: boolean | undefined; onClosed?: (() => void) | undefined; children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const closed = useRef(onClosed);
  useEffect(() => { closed.current = onClosed; });
  useEffect(() => {
    const popover = ref.current;
    if (!popover) return;
    // beforetoggle places it before it shows; toggle (async) keeps it on screen and focuses
    // its first field, unless focus already moved inside.
    const before = (event: Event) => { if ((event as ToggleEvent).newState === "open") place(popover, anchor.current, false); };
    const toggle = (event: Event) => {
      if ((event as ToggleEvent).newState === "open") {
        place(popover, anchor.current, true);
        if (!popover.contains(document.activeElement)) (popover.querySelector<HTMLElement>("input, select") ?? popover.querySelector("button"))?.focus();
      } else {
        // A popover opened from a chip that was just replaced has no invoker to return focus to.
        if (!document.activeElement || document.activeElement === document.body) anchor.current?.focus();
        closed.current?.();
      }
    };
    popover.addEventListener("beforetoggle", before);
    popover.addEventListener("toggle", toggle);
    return () => { popover.removeEventListener("beforetoggle", before); popover.removeEventListener("toggle", toggle); };
  }, [anchor]);
  useEffect(() => { if (open && !ref.current?.matches(":popover-open")) ref.current?.showPopover(); }, [open]);
  return <div ref={ref} id={id} popover="auto" className="popover" role="dialog" aria-label={label}>{children}</div>;
}

/** Operator and value for a date, number or text chip; applied on submit. */
function ValueForm({ spec, chip, onApply }: { spec: Spec; chip: Chip; onApply: (chip: Chip) => void }) {
  const [operator, setOperator] = useState<Operator>(chip.operator ?? spec.operators[0] ?? "eq");
  const [value, setValue] = useState(spec.input === "datetime" && chip.values[0] ? toLocal(chip.values[0]) : chip.values[0] ?? "");
  const words = spec.input === "date" || spec.input === "datetime" ? dateWords : numberWords;
  // A div, not a form: the bar also sits inside the View settings form.
  const ref = useRef<HTMLDivElement>(null);
  const apply = () => {
    const raw = value.trim();
    if (!raw) return;
    ref.current?.closest<HTMLElement>("[popover]")?.hidePopover();
    onApply({ ...chip, operator, values: [spec.input === "datetime" ? new Date(raw).toISOString() : raw] });
  };
  return <div ref={ref} className="filter-value">
    {spec.operators.length > 1 && <label className="field"><span>Condition</span>
      <select value={operator} onChange={(event) => { setOperator(event.target.value as Operator); }}>
        {spec.operators.map((item) => <option key={item} value={item}>{words[item] ?? item}</option>)}
      </select></label>}
    <label className="field"><span>{spec.label}</span>
      <input value={value} onChange={(event) => { setValue(event.target.value); }}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); apply(); } }}
        type={spec.input === "date" ? "date" : spec.input === "datetime" ? "datetime-local" : "text"}
        inputMode={spec.input === "number" ? "decimal" : undefined} maxLength={4096} /></label>
    <button type="button" onClick={apply}>Apply</button>
  </div>;
}

const toLocal = (iso: string) => {
  const date = new Date(iso);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};

function ChipEditor({ spec, chip, onChange }: { spec: Spec; chip: Chip; onChange: (chip: Chip) => void }) {
  // Keyed by the chip, so an editor never keeps another chip's unapplied operator or value.
  if (spec.input !== "values") return <ValueForm key={`${chip.operator ?? ""}:${chip.values.join()}`} spec={spec} chip={chip} onApply={onChange} />;
  return <>
    <Picker label={spec.label} options={spec.options ?? []} selected={chip.values} nameOf={() => "Unknown"}
      onChange={(values) => { onChange({ ...chip, operator: spec.operators[0], values: values.slice(0, MAX_VALUES) }); }} />
    {chip.values.length >= MAX_VALUES && <p className="hint">A filter takes at most {MAX_VALUES} values.</p>}
  </>;
}

function ChipItem({ spec, chip, open, onChange, onRemove, onClosed }: {
  spec: Spec | undefined; chip: Chip; open: "popover" | "focus" | undefined; onChange: (chip: Chip) => void; onRemove: () => void; onClosed: () => void;
}) {
  const id = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  const text = chip.values.length > 0 ? summary(spec, chip) : spec?.label ?? "Filter";
  useEffect(() => {
    if (open === "focus") { anchor.current?.focus(); onClosed(); }
  }, [open, onClosed]);
  return <li className="chip">
    <button ref={anchor} type="button" className="chip-edit" popoverTarget={`${id}-pop`} disabled={!spec}
      title={spec ? undefined : "This field is not available to you."}>{text}</button>
    <button type="button" className="quiet chip-remove" aria-label={`Remove filter ${text}`} onClick={onRemove}>×</button>
    {spec && <Popover id={`${id}-pop`} anchor={anchor} label={`Filter by ${spec.label}`} open={open === "popover"} onClosed={onClosed}>
      <ChipEditor spec={spec} chip={chip} onChange={onChange} />
    </Popover>}
  </li>;
}

/**
 * Filter chips over a board, list or project list (docs/26, V12-2): values in one chip match
 * with OR, chips combine with AND. `projects` are the readable projects whose options are offered.
 */
export function FilterBar({ chips, onChange, base, projects, unavailable, children }: {
  chips: Chip[]; onChange: (chips: Chip[]) => void; base: IssueFilter | undefined; projects: string[]; unavailable?: string | undefined; children?: ReactNode;
}) {
  const specs = useSpecs(projects);
  const id = useId();
  const add = useRef<HTMLButtonElement>(null);
  const [draft, setDraft] = useState<Chip>();
  // A new chip keeps its popover open once its first value commits it to the URL.
  const [opening, setOpening] = useState<number>();
  const menu = useRef<HTMLDivElement>(null);
  // Changes that would take the view's filter and the chips past the server's limits are refused.
  const [full, setFull] = useState(false);
  if (unavailable) return <p className="muted filter-bar">{unavailable}</p>;
  const change = (next: Chip[]) => {
    const ok = fits(combine(base, toFilter(next)));
    setFull(!ok);
    if (ok) onChange(next);
    return ok;
  };
  const replace = (at: number, chip: Chip) => {
    if (chip.values.length > 0) { change(chips.map((c, i) => i === at ? chip : c)); return; }
    change(chips.filter((_, i) => i !== at));
    add.current?.focus();
  };
  return <div className="filter-bar" role="group" aria-label="Filters">
    <ul className="chips">
      {chips.map((chip, at) => <ChipItem key={`${chip.field}:${chip.id ?? ""}:${String(at)}`} spec={specOf(specs, chip)} chip={chip}
        // A new value chip stays open for more values; a new date, number or text chip is done, so it takes focus.
        open={opening !== at ? undefined : specOf(specs, chip)?.input === "values" ? "popover" : "focus"} onClosed={() => { setOpening(undefined); }}
        onChange={(next) => { replace(at, next); }} onRemove={() => { change(chips.filter((_, i) => i !== at)); add.current?.focus(); }} />)}
      {draft && <ChipItem key="draft" spec={specOf(specs, draft)} chip={draft} open="popover" onClosed={() => { setDraft(undefined); }}
        onChange={(next) => {
          if (next.values.length === 0 || !change([...chips, next])) return;
          setDraft(undefined);
          setOpening(chips.length);
        }}
        onRemove={() => { setDraft(undefined); add.current?.focus(); }} />}
    </ul>
    <button ref={add} type="button" className="secondary" popoverTarget={`${id}-fields`} disabled={full || chips.length >= MAX_VALUES}>+ Filter</button>
    <Popover id={`${id}-fields`} anchor={add} label="Add a filter">
      <div ref={menu} className="filter-fields">
        {specs.map((spec) => <button key={`${spec.field}:${spec.id ?? ""}`} type="button" className="quiet"
          onClick={() => { menu.current?.closest<HTMLElement>("[popover]")?.hidePopover(); setDraft({ field: spec.field, id: spec.id, operator: spec.operators[0], values: [] }); }}>
          {spec.label}
        </button>)}
      </div>
    </Popover>
    {chips.length > 0 && <button type="button" className="quiet" onClick={() => { change([]); }}>Clear filters</button>}
    {full && <p className="hint" role="status">That is as many filters as one view can take. Remove one to add another.</p>}
    {children}
  </div>;
}

/** Readable projects whose options a view's filter bar offers: its project, the projects its filter names, else all. */
export function useViewProjects(view: SavedView): string[] {
  const { projects } = useScope();
  const readable = projects.map((project) => project.id);
  const named = view.scope === "project" && view.scopeId ? [view.scopeId] : filterProjects(view.query?.filter);
  const inScope = named.filter((id) => readable.includes(id));
  return named.length > 0 ? inScope : readable;
}

/** The chips in the URL and a setter that replaces them without a history entry. */
export function useURLFilter() {
  const route = useRoute();
  const chips = chipsFromParam(route.filter);
  return { chips, filter: toFilter(chips), setChips: (next: Chip[]) => { navigate({ ...route, filter: paramFromChips(next) }, true); } };
}

/** Adds the URL chips to the view's own filter; shown only to people who may edit the view. */
export function SaveToView({ view, chips }: { view: SavedView; chips: Chip[] }) {
  const { org } = useScope();
  const refresh = useRefresh();
  const action = useAction();
  const route = useRoute();
  if (!view.canEdit || !view.query || chips.length === 0) return null;
  const query = view.query;
  return <>
    <button type="button" disabled={action.busy} onClick={() => void action.run(async () => {
      data(await api.PUT("/orgs/{org}/views/{view}", {
        params: { path: { org, view: view.id }, header: { "If-Match": versionTag(view.version) } },
        body: { name: view.name, scope: view.scope, ...(view.scopeId && { scopeId: view.scopeId }), display: view.display,
          query: withFilter(query, combine(query.filter, toFilter(chips))) },
      }));
      await refresh();
      navigate({ ...route, filter: undefined }, true);
    })}>Save to view</button>
    <Alert>{action.error}</Alert>
  </>;
}
