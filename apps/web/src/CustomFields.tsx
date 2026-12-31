import type { components } from "@schoty/sdk";
import type { Problem } from "@schoty/sdk";
import { APIError, problemText } from "./api.ts";
import { useAssignable, usePeople, useUnnamed, type ProjectIssueType } from "./issues.ts";
import { Picker } from "./Picker.tsx";
import { decimalProblem } from "./fieldErrors.ts";
import { formatDateTime, formatDay, fromZonedInput, toZonedInput } from "./time.ts";
import { useId, useState, type ReactNode } from "react";
import { dateAfter } from "./dates.ts";
import { parseDate, parseNumber } from "./ux/forgiving.ts";
import { parseDateTime } from "./typedDate.ts";
import { SearchSelect } from "./ux/SearchSelect.tsx";
import { TextAreaField } from "./forms.tsx";

/**
 * A date (or, with `time`, a date and time) typed in words or numbers (Laws of UX: Postel's law) instead of the browser's date
 * control: "2027-03-01", "12/31", "tomorrow", "fri", "+3d", and for a time "tomorrow 9:00" or "fri 3pm". The line under it
 * says which day it reads before anything is taken; leaving the field or Enter takes it, and what cannot be read stays as typed,
 * said at the field, with the value before it kept. `value` is "YYYY-MM-DD" (or "YYYY-MM-DDTHH:MM" in the display time zone).
 */
function TypedDay({ label, value, time = false, required, min, max, invalid, onChange }: {
  label: ReactNode; value: string; time?: boolean; required: boolean; min?: string | undefined; max?: string | undefined; invalid: boolean;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const shown = time ? value.replace("T", " ") : value;
  const [typed, setTyped] = useState(shown);
  // A value set from elsewhere (a template, Discard) replaces what is shown.
  const [from, setFrom] = useState(shown);
  if (shown !== from) { setFrom(shown); setTyped(shown); }
  const today = dateAfter(0);
  const read = typed.trim() ? time ? parseDateTime(typed, today) : parseDate(typed, today) : "";
  const outside = read && ((min && read < min) || (max && read > max));
  const name = (day: string) => time ? `${formatDay(day.slice(0, 10))}, ${day.slice(11)}` : formatDay(day);
  const bounds = [min && `no earlier than ${name(min)}`, max && `no later than ${name(max)}`].filter(Boolean).join(", ");
  const line = read === undefined ? `Could not read that. Try ${time ? "2027-03-01 14:30, tomorrow 9:00 or fri 3pm" : "2027-03-01, 12/31, tomorrow, fri or +3d"}; nothing was changed.`
    : outside ? `${name(read)} is outside what this field takes: ${bounds}.` : read && read !== value ? `Reads as ${name(read)}.` : bounds ? `A date ${bounds}.` : "";
  const take = () => {
    if (read === undefined || outside) return;
    onChange(read);
    setTyped(read ? time ? read.replace("T", " ") : read : "");
  };
  return <label className="field typed-date">{label}
    <input type="text" inputMode="text" autoComplete="off" spellCheck={false} required={required} value={typed} aria-describedby={line ? `${id}-hint` : undefined}
      aria-invalid={invalid || read === undefined || Boolean(outside) || undefined} placeholder={time ? "Type a date and time…" : "Type a date…"}
      onChange={(event) => { setTyped(event.target.value); }} onBlur={take}
      onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); take(); } }} />
    {line && <span id={`${id}-hint`} className={read === undefined || outside ? "hint refused" : "hint"} role="status">{line}</span>}
  </label>;
}

/**
 * A whole number typed as people write it (Postel's law): "1,000", "1 000", " 12 " are read as the number; the browser's
 * number control is not used, so nothing typed is refused before it is read. What is no whole number is kept as typed and
 * refused, with what the field takes, when the values are saved (`refusedValues`).
 */
function TypedInteger({ label, value, required, invalid, onChange }: {
  label: ReactNode; value: number | undefined; required: boolean; invalid: boolean; onChange: (value: FieldValue | null) => void;
}) {
  const shown = value === undefined || Number.isNaN(value) ? "" : String(value);
  const [typed, setTyped] = useState(shown);
  // A value set from elsewhere (a template, Discard) replaces what is shown; this field's own reading of the text does not.
  const [seen, setSeen] = useState(value);
  const [mine, setMine] = useState(value);
  if (!Object.is(value, seen)) { setSeen(value); if (!Object.is(value, mine)) setTyped(shown); }
  return <label className="field">{label}<input type="text" inputMode="numeric" autoComplete="off" required={required} aria-invalid={invalid || undefined} value={typed}
    onChange={(event) => {
      const raw = event.target.value;
      setTyped(raw);
      const next = raw.trim() ? parseNumber(raw) ?? Number.NaN : undefined;
      setMine(next);
      onChange(next === undefined ? null : { integer: next });
    }} /></label>;
}

type FieldValue = components["schemas"]["FieldValue"];
type Definition = components["schemas"]["FieldDefinition"];
export type FieldValues = Record<string, FieldValue | null>;

/** Converts edited values to the API form; null clears a value. */
export const fieldChanges = (values: FieldValues) =>
  Object.entries(values).map(([fieldId, value]) => value ? { fieldId, value } : { fieldId });

/** A stored value as text for the properties column; "" when it is not set. `nameless` stands for a person who is not in `people`. */
export function fieldText(field: Definition, value: FieldValue | null | undefined, people: { id: string; label: string }[], nameless = "Unknown") {
  if (!value) return "";
  if (value.text !== undefined) return value.text;
  if (value.integer !== undefined) return Number.isNaN(value.integer) ? "Not a whole number" : String(value.integer);
  if (value.decimal !== undefined) return value.decimal;
  if (value.date !== undefined) return formatDay(value.date);
  if (value.dateTime !== undefined) return formatDateTime(value.dateTime);
  if (value.boolean !== undefined) return value.boolean ? "Yes" : "No";
  return (value.ids ?? []).map((id) => field.definition.options?.find((option) => option.id === id)?.name ?? people.find((person) => person.id === id)?.label ?? nameless).join(", ");
}

/** The range a field takes, as the end of "… must be a number …", or "" without one. */
function rangeOf({ kind, minimum, maximum }: Definition["definition"]) {
  const show = (value: string) => kind === "date" ? formatDay(value) : kind === "datetime" ? formatDateTime(value) : value;
  return minimum !== undefined && maximum !== undefined ? `from ${show(minimum)} to ${show(maximum)}` : minimum !== undefined ? `${show(minimum)} or later`
    : maximum !== undefined ? `${show(maximum)} or earlier` : "";
}
/** What a field takes, said where a value was refused: "Story points takes a whole number from 0 to 100." */
function takes(definition: Definition["definition"]) {
  const { name, kind, maxLength, minimum, maximum } = definition;
  const number = minimum !== undefined && maximum !== undefined ? ` from ${minimum} to ${maximum}` : minimum !== undefined ? ` of at least ${minimum}` : maximum !== undefined ? ` of at most ${maximum}` : "";
  const range = rangeOf(definition);
  switch (kind) {
    case "integer": return `${name} takes a whole number${number}.`;
    case "decimal": return `${name} takes a number${number}, with at most 12 decimal places.`;
    case "date": case "datetime": return `${name} takes a date${range && ` ${range}`}.`;
    case "url": return `${name} takes a web address that starts with https:// or http://.`;
    case "short-text": case "long-text": return `${name} takes ${maxLength === undefined ? "text" : `at most ${String(maxLength)} characters`}.`;
    default: return `${name} does not take this value.`;
  }
}

/** The filled fields of a form whose value the field's own limits refuse, with what each takes; the server checks the same (P11-009). */
export function refusedValues(config: ProjectIssueType | undefined, values: FieldValues): { id: string; text: string }[] {
  return (config?.definitions ?? []).flatMap((field) => {
    const value = values[field.id];
    const { kind, name, minimum, maximum } = field.definition;
    if (!value) return [];
    const plain = value.date ?? (value.dateTime === undefined ? undefined : new Date(value.dateTime).toISOString());
    const bound = (limit: string) => kind === "datetime" ? new Date(limit).toISOString() : limit;
    const bad = value.integer !== undefined ? !Number.isSafeInteger(value.integer) || (minimum !== undefined && value.integer < Number(minimum)) || (maximum !== undefined && value.integer > Number(maximum))
      : value.decimal !== undefined ? decimalProblem(name, value.decimal, minimum, maximum) !== ""
      : plain !== undefined && ((minimum !== undefined && plain < bound(minimum)) || (maximum !== undefined && plain > bound(maximum)));
    return bad ? [{ id: field.id, text: takes(field.definition) }] : [];
  });
}

/** The server's refusal of custom fields in the fields' own names and limits, not their ids and codes (P11-009); any other error as it is. */
export function namedFields(error: unknown, definitions: Definition[] | undefined): unknown {
  if (!(error instanceof APIError)) return error;
  const refused = error.problem?.fieldErrors ?? [];
  const parts = refused.map((item) => {
    const field = definitions?.find((definition) => `customFields.${definition.id}` === item.field);
    if (!field) return problemText({ ...error.problem, fieldErrors: [item] } as Problem) ?? "";
    return item.code === "required" ? `${field.definition.name} is required.` : item.message ? `${field.definition.name}: ${item.message}` : takes(field.definition);
  });
  return refused.some((item) => item.field.startsWith("customFields.")) ? new Error(parts.join(" "), { cause: error }) : error;
}

/** One field's input; also bulk edit's value input (QA A17-4). */
export function FieldInput({ field, value, required, onChange, people, named, nameless = "Person without access", invalid = false, keys = {} }: {
  field: Definition; value: FieldValue | undefined; required: boolean; onChange: (value: FieldValue | null) => void; people: { id: string; label: string }[];
  named: Map<string, string>; nameless?: string; invalid?: boolean;
  /** What Ctrl/⌘ Enter does where the fields stand (`submit`), or how a text of several lines is kept (`otherwise`): said under it. */
  keys?: { submit?: string | undefined; otherwise?: string | undefined } | undefined;
}) {
  const { name, kind, options, maxLength, minimum, maximum } = field.definition;
  const label = <span>{name}{required && <span aria-hidden="true"> *</span>}</span>;
  const text = (key: "text" | "decimal" | "date") => (raw: string) => { onChange(raw ? { [key]: raw } : null); };
  const bad = { "aria-invalid": invalid || undefined };
  switch (kind) {
    case "short-text": case "url":
      return <label className="field">{label}<input {...bad} type={kind === "url" ? "url" : "text"} required={required} maxLength={maxLength}
        value={value?.text ?? ""} onChange={(event) => { text("text")(event.target.value); }} /></label>;
    case "long-text":
      // What Enter and Ctrl/⌘ Enter do here is said under it (Jakob's law).
      return <TextAreaField {...bad} label={label} submit={keys.submit} otherwise={keys.otherwise} rows={3} required={required} maxLength={maxLength}
        value={value?.text ?? ""} onChange={(event) => { text("text")(event.target.value); }} />;
    case "integer":
      // Without bounds of its own the field still takes only safe integers, which the server can read (A07-8): `refusedValues`.
      return <TypedInteger label={label} value={value?.integer} required={required} invalid={invalid} onChange={onChange} />;
    case "decimal":
      return <label className="field">{label}<input {...bad} inputMode="decimal" required={required}
        value={value?.decimal ?? ""} onChange={(event) => {
          event.target.setCustomValidity(decimalProblem(name, event.target.value, minimum, maximum));
          text("decimal")(event.target.value);
        }} onBlur={(event) => {
          // Postel's law: "1,234.50" or " 12 " is read as the number it is, and sent strictly ("1234.50").
          const tidy = groupedDecimal(event.target.value);
          if (tidy !== event.target.value) { event.target.setCustomValidity(decimalProblem(name, tidy, minimum, maximum)); text("decimal")(tidy); }
        }} /></label>;
    case "date":
      return <TypedDay label={label} value={value?.date ?? ""} required={required} min={minimum} max={maximum} invalid={invalid} onChange={text("date")} />;
    case "datetime": {
      // Entered and shown in the display time zone (ADR 0095).
      const local = value?.dateTime ? toZonedInput(value.dateTime) : "";
      return <TypedDay time label={label} value={local} required={required} min={minimum && toZonedInput(minimum)} max={maximum && toZonedInput(maximum)} invalid={invalid}
        onChange={(typed) => { const at = typed ? fromZonedInput(typed) : undefined; onChange(at ? { dateTime: at } : null); }} />;
    }
    case "boolean":
      return <label className="field">{label}<select {...bad} required={required} value={value?.boolean === undefined ? "" : String(value.boolean)}
        onChange={(event) => { onChange(event.target.value ? { boolean: event.target.value === "true" } : null); }}>
        <option value="">Not set</option><option value="true">Yes</option><option value="false">No</option>
      </select></label>;
    case "single-select": {
      const shown = (options ?? []).filter((option) => option.active || value?.ids?.includes(option.id));
      // The field's options come from data, so they can be more than seven: one searchable select at every length (Laws of UX:
      // choice overload, similarity), with "Not set" first to clear it. A required field's empty value is refused at the button.
      return <label className="field">{label}<SearchSelect name="" aria-invalid={invalid} required={required} value={value?.ids?.[0] ?? ""} placeholder="Not set"
        options={[{ value: "", label: "Not set" }, ...shown.map((option) => ({ value: option.id, label: option.name, ...(!option.active && { hint: "Inactive" }) }))]}
        onChange={(picked) => { onChange(picked ? { ids: [picked] } : null); }} /></label>;
    }
    case "multi-select": {
      const ids = value?.ids ?? [];
      const shown = (options ?? []).filter((option) => option.active || ids.includes(option.id));
      if (shown.length > 7) return <Picker invalid={invalid} label={required ? `${name} (required)` : name} options={shown.map((option) => ({ id: option.id, label: option.name }))}
        selected={ids} onChange={(next) => { onChange(next.length ? { ids: next } : null); }} />;
      return <fieldset {...bad} className="checks"><legend>{label}</legend>
        {(options ?? []).filter((option) => option.active || ids.includes(option.id)).map((option) =>
          <label key={option.id} className="check"><input type="checkbox" checked={ids.includes(option.id)} onChange={(event) => {
            const next = event.target.checked ? [...ids, option.id] : ids.filter((id) => id !== option.id);
            onChange(next.length ? { ids: next } : null);
          }} /> {option.name}</label>)}
      </fieldset>;
    }
    case "user": case "multi-user":
      return <Picker invalid={invalid} label={required ? `${name} (required)` : name} options={people} selected={value?.ids ?? []} single={kind === "user"}
        nameOf={(id) => named.get(id) ?? nameless} onChange={(ids) => { onChange(ids.length ? { ids } : null); }} />;
  }
}

/** A decimal typed with group separators or spaces ("1,234.50", " 12 "), as the plain number the server reads; anything else as typed. */
export const groupedDecimal = (raw: string) => {
  const trimmed = raw.trim().replace(/^\+/u, "");
  return /^-?\d{1,3}(?:[,\s]\d{3})+(?:\.\d+)?$/u.test(trimmed) ? trimmed.replace(/[,\s]/gu, "") : trimmed;
};

/**
 * Inputs for the active field bindings of one project issue type; `optional` drops the required marks (templates, A04-1).
 * A popover holding them opens on the field `start` names (P13-006); `invalid` marks fields a check found wanting.
 */
export function FieldInputs({ project, config, current, edits, onChange, optional = false, start, invalid = [], submit }: {
  project: string; config: ProjectIssueType | undefined; current: FieldValues; edits: FieldValues; onChange: (edits: FieldValues) => void; optional?: boolean; start?: string | undefined; invalid?: string[] | undefined;
  /** What Ctrl/⌘ Enter does where the fields stand ("creates the issue"), said under a text field of several lines. */
  submit?: string | undefined;
}) {
  // Person fields offer the people who may be assigned in the project.
  const people = (useAssignable(project).data ?? []).map((person) => ({ id: person.id, label: person.displayName }));
  // Names of everyone a value may hold, a disabled account included (A12-2).
  const named = usePeople([project]);
  const nameless = useUnnamed(project)("Person without access");
  if (!config || config.fields.length === 0) return null;
  return <fieldset className="custom-fields"><legend>Fields</legend>
    {config.fields.map((binding) => {
      const field = config.definitions.find((item) => item.id === binding.fieldId);
      if (!field) return null;
      const value = binding.fieldId in edits ? edits[binding.fieldId] : current[binding.fieldId];
      if (!field.definition.active) {
        // An inactive field keeps its value readable and clearable but takes no new one (ADR 0015, A07b-1).
        if (!value && !(binding.fieldId in edits)) return null;
        return <div key={field.id} className="field"><span>{field.definition.name} (inactive)</span>
          <p>{value ? fieldText(field, value, [...named].map(([id, label]) => ({ id, label })), nameless) : "Cleared when you save."}</p>
          {value && <button type="button" className="secondary" onClick={() => { onChange({ ...edits, [field.id]: null }); }}>Clear {field.definition.name}</button>}
        </div>;
      }
      return <div key={field.id} className="custom-field" data-field={`customFields.${field.id}`} data-autofocus={start === field.id || undefined}>
        <FieldInput field={field} value={value ?? undefined} required={!optional && binding.required} people={people} named={named} nameless={nameless} invalid={invalid.includes(field.id)} keys={{ submit }}
          onChange={(next) => { onChange({ ...edits, [field.id]: next }); }} />
      </div>;
    })}
  </fieldset>;
}
