import type { components } from "@schoty/sdk";
import { useAssignable, usePeople, type ProjectIssueType } from "./issues.ts";
import { Picker } from "./Picker.tsx";
import { decimalProblem } from "./fieldErrors.ts";
import { formatDateTime, formatDay, fromZonedInput, toZonedInput } from "./time.ts";

type FieldValue = components["schemas"]["FieldValue"];
const maxSafe = Number.MAX_SAFE_INTEGER;
type Definition = components["schemas"]["FieldDefinition"];
export type FieldValues = Record<string, FieldValue | null>;

/** Converts edited values to the API form; null clears a value. */
export const fieldChanges = (values: FieldValues) =>
  Object.entries(values).map(([fieldId, value]) => value ? { fieldId, value } : { fieldId });

/** A stored value as text for the properties column; "" when it is not set. */
export function fieldText(field: Definition, value: FieldValue | null | undefined, people: { id: string; label: string }[]) {
  if (!value) return "";
  if (value.text !== undefined) return value.text;
  if (value.integer !== undefined) return String(value.integer);
  if (value.decimal !== undefined) return value.decimal;
  if (value.date !== undefined) return formatDay(value.date);
  if (value.dateTime !== undefined) return formatDateTime(value.dateTime);
  if (value.boolean !== undefined) return value.boolean ? "Yes" : "No";
  return (value.ids ?? []).map((id) => field.definition.options?.find((option) => option.id === id)?.name ?? people.find((person) => person.id === id)?.label ?? "Unknown").join(", ");
}

/** One field's input; also bulk edit's value input (QA A17-4). */
export function FieldInput({ field, value, required, onChange, people, named, invalid = false }: {
  field: Definition; value: FieldValue | undefined; required: boolean; onChange: (value: FieldValue | null) => void; people: { id: string; label: string }[];
  named: Map<string, string>; invalid?: boolean;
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
      return <label className="field">{label}<textarea {...bad} rows={3} required={required} maxLength={maxLength}
        value={value?.text ?? ""} onChange={(event) => { text("text")(event.target.value); }} /></label>;
    case "integer":
      // Without bounds of its own the field still takes only safe integers, which the server can read (A07-8).
      return <label className="field">{label}<input {...bad} type="number" step={1} required={required} min={minimum ?? -maxSafe} max={maximum ?? maxSafe}
        value={value?.integer ?? ""} onChange={(event) => { onChange(event.target.value ? { integer: Number(event.target.value) } : null); }} /></label>;
    case "decimal":
      return <label className="field">{label}<input {...bad} inputMode="decimal" required={required}
        value={value?.decimal ?? ""} onChange={(event) => {
          event.target.setCustomValidity(decimalProblem(name, event.target.value, minimum, maximum));
          text("decimal")(event.target.value);
        }} /></label>;
    case "date":
      return <label className="field">{label}<input {...bad} type="date" required={required} min={minimum} max={maximum}
        value={value?.date ?? ""} onChange={(event) => { text("date")(event.target.value); }} /></label>;
    case "datetime": {
      // Entered and shown in the display time zone (ADR 0095).
      const local = value?.dateTime ? toZonedInput(value.dateTime) : "";
      return <label className="field">{label}<input {...bad} type="datetime-local" required={required} value={local}
        min={minimum && toZonedInput(minimum)} max={maximum && toZonedInput(maximum)}
        onChange={(event) => { const at = fromZonedInput(event.target.value); onChange(at ? { dateTime: at } : null); }} /></label>;
    }
    case "boolean":
      return <label className="field">{label}<select {...bad} required={required} value={value?.boolean === undefined ? "" : String(value.boolean)}
        onChange={(event) => { onChange(event.target.value ? { boolean: event.target.value === "true" } : null); }}>
        <option value="">Not set</option><option value="true">Yes</option><option value="false">No</option>
      </select></label>;
    case "single-select":
      return <label className="field">{label}<select {...bad} required={required} value={value?.ids?.[0] ?? ""}
        onChange={(event) => { onChange(event.target.value ? { ids: [event.target.value] } : null); }}>
        <option value="">Not set</option>
        {(options ?? []).filter((option) => option.active || value?.ids?.includes(option.id)).map((option) =>
          <option key={option.id} value={option.id}>{option.name}</option>)}
      </select></label>;
    case "multi-select": {
      const ids = value?.ids ?? [];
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
        nameOf={(id) => named.get(id) ?? "Person without access"} onChange={(ids) => { onChange(ids.length ? { ids } : null); }} />;
  }
}

/**
 * Inputs for the active field bindings of one project issue type; `optional` drops the required marks (templates, A04-1).
 * A popover holding them opens on the field `start` names (P13-006); `invalid` marks fields a check found wanting.
 */
export function FieldInputs({ project, config, current, edits, onChange, optional = false, start, invalid = [] }: {
  project: string; config: ProjectIssueType | undefined; current: FieldValues; edits: FieldValues; onChange: (edits: FieldValues) => void; optional?: boolean; start?: string | undefined; invalid?: string[] | undefined;
}) {
  // Person fields offer the people who may be assigned in the project.
  const people = (useAssignable(project).data ?? []).map((person) => ({ id: person.id, label: person.displayName }));
  // Names of everyone a value may hold, a disabled account included (A12-2).
  const named = usePeople([project]);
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
          <p>{value ? fieldText(field, value, [...named].map(([id, label]) => ({ id, label }))) : "Cleared when you save."}</p>
          {value && <button type="button" className="secondary" onClick={() => { onChange({ ...edits, [field.id]: null }); }}>Clear {field.definition.name}</button>}
        </div>;
      }
      return <div key={field.id} className="custom-field" data-field={`customFields.${field.id}`} data-autofocus={start === field.id || undefined}>
        <FieldInput field={field} value={value ?? undefined} required={!optional && binding.required} people={people} named={named} invalid={invalid.includes(field.id)}
          onChange={(next) => { onChange({ ...edits, [field.id]: next }); }} />
      </div>;
    })}
  </fieldset>;
}
