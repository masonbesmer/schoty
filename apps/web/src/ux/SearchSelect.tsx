/**
 * A searchable select (Laws of UX: choice overload, Hick's law, working memory, Fitts's law, Jakob's law). A drop-in for a
 * native `<select>` whose options come from data or can be more than seven: people, projects, templates, repositories,
 * statuses, profiles, pipelines, workspaces.
 *
 *   <label className="field"><span>Agent</span>
 *     <SearchSelect name="agent" value={agent} onChange={setAgent} recentKey={`recent:agents:${workspace}`} recommended={suggested}
 *       options={profiles.map((p) => ({ value: p.id, label: p.displayName, hint: p.harness }))} /></label>
 *   <SearchSelect label="Template" value={template} onChange={setTemplate} options={…} required name="templateId" />
 *
 * It is a button that names the current choice (role="combobox", `aria-haspopup="listbox"`) and opens the shared select popup
 * under it: a filter field at the top once there are more than seven options (type to filter), `group` headings, the recent
 * choices first under "Recent" when `recentKey` is given (remembered on this device), the `recommended` option tagged, the
 * current one checked. Keys: ArrowDown, ArrowUp, Alt+ArrowDown, Enter or Space open it (a letter opens it and starts the
 * filter); in it arrows, Home and End move, Enter picks, Escape closes; focus comes back to the button. Rows are --row tall
 * (32px, 44px for touch). The popup lives in the top layer, so it works inside dialogs and table cells. With `name` a hidden
 * input carries the value, so it works inside `Form` (with `required`, an empty value is refused at the button).
 *
 * Native `<select>` stays right only for a fixed list of seven or fewer options.
 *
 * Its name: `aria-label`, or `label` (drawn above it as a field label), or `aria-labelledby` (words drawn elsewhere), or the first
 * `<span>` of a `<label>` around it. `aria-invalid` and `aria-describedby` work as on a native field.
 */
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Popover } from "../Popover.tsx";
import { SelectPopup, type SelectItem } from "../SelectPopup.tsx";

export type SearchOption = { value: string; label: string; group?: string | undefined; hint?: string | undefined; disabled?: boolean | undefined };

/** The rows of the popup for `options`: `hint` as the quieter text beside the name. */
export const searchSelectItems = (options: readonly SearchOption[]): SelectItem[] => options.map((option) => ({
  id: option.value, label: option.label,
  ...(option.group !== undefined && { group: option.group }), ...(option.hint !== undefined && { via: option.hint }), ...(option.disabled && { disabled: true }),
}));

/** The words on the closed control: the current option's label, else the placeholder. */
export const searchSelectText = (options: readonly SearchOption[], value: string, placeholder: string) => options.find((option) => option.value === value)?.label ?? placeholder;

/** What a key on the closed control does: open the list, open it with the key as the start of the filter, or nothing. */
export function searchSelectKey(event: Pick<KeyboardEvent, "key" | "altKey" | "ctrlKey" | "metaKey">): "open" | "type" | undefined {
  if (["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) return "open";
  if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) return "type";
  return undefined;
}

export function SearchSelect({ label, "aria-label": ariaLabel, "aria-labelledby": namedBy, "aria-describedby": describedBy, "aria-invalid": invalid, id, name, value,
  onChange, options, placeholder = "Choose…", recentKey, recommended, disabled = false, required = false, className }: {
  label?: string | undefined; "aria-label"?: string | undefined;
  /** The element that names it, when its words stand elsewhere (a settings row's label cell). */
  "aria-labelledby"?: string | undefined;
  /** The hint or message that describes it, as on a native field. */
  "aria-describedby"?: string | undefined;
  /** Marks a refused value, as on a native field (drawn with a red edge). */
  "aria-invalid"?: boolean | undefined;
  id?: string | undefined; name?: string | undefined; value: string; onChange: (value: string) => void;
  options: readonly SearchOption[]; placeholder?: string | undefined; recentKey?: string | undefined; recommended?: string | undefined; disabled?: boolean | undefined;
  required?: boolean | undefined; className?: string | undefined;
}) {
  const own = useId();
  const buttonId = id ?? `${own}-button`;
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [width, setWidth] = useState(0);
  // Named by the first span of a label around it (the `<label className="field"><span>Agent</span>` of a native select), so its
  // name is the label's words and not the label plus the current choice.
  const [labelledBy, setLabelledBy] = useState<string>();
  const [labelWords, setLabelWords] = useState<string>();
  // Looked at again whenever the popup opens or closes, not only on the first render: the label around it can be drawn anew
  // (its span without the id given here); until then the name would be the label's words plus the choice.
  useLayoutEffect(() => {
    if (label || ariaLabel || namedBy) return;
    const words = button.current?.labels[0]?.querySelector(":scope > span:first-child");
    if (!words) return;
    if (!words.id) words.id = `${own}-label`;
    // Its words without what is only drawn (a required field's "*").
    const text = [...words.childNodes].filter((node) => !(node instanceof Element && node.getAttribute("aria-hidden") === "true"))
      .map((node) => node.textContent ?? "").join("").trim() || undefined;
    if (words.id !== labelledBy) setLabelledBy(words.id);
    if (text !== labelWords) setLabelWords(text);
  }, [label, ariaLabel, namedBy, own, labelledBy, labelWords, open]);
  // The words of the element `aria-labelledby` names, read as the popup opens (the list and its filter are named by them).
  const [namedText, setNamedText] = useState<string>();
  // The list in the popup has the control's name too; the popup around it has none, so the closed popup never answers to it.
  const listName = label ?? ariaLabel ?? namedText ?? labelWords ?? placeholder;
  // A click (and Enter or Space) opens the popup through popoverTarget, which also leaves the button out of the popup's light
  // dismiss; a key that opens it from here shows it once its list is drawn.
  const pending = useRef(false);
  const show = (start = "", byKey = false) => {
    setTyped(start);
    if (namedBy) setNamedText(document.getElementById(namedBy)?.textContent.trim() || undefined);
    setWidth(button.current?.offsetWidth ?? 0);
    setOpen(true);
    pending.current = byKey;
  };
  useLayoutEffect(() => {
    if (!open || !pending.current) return;
    pending.current = false;
    const pop = document.getElementById(`${own}-pop`);
    if (pop && !pop.matches(":popover-open")) pop.showPopover();
  }, [open, own]);
  const close = () => { document.getElementById(`${own}-pop`)?.hidePopover(); button.current?.focus(); };
  const text = searchSelectText(options, value, placeholder);
  const empty = !options.some((option) => option.value === value);
  const control = <button ref={button} id={buttonId} type="button" role="combobox" aria-haspopup="listbox" aria-expanded={open} aria-controls={`${own}-pop`}
    aria-label={ariaLabel} aria-labelledby={ariaLabel ? undefined : label ? `${own}-label` : namedBy ?? labelledBy} aria-describedby={describedBy}
    aria-invalid={invalid || undefined} aria-required={required || undefined} disabled={disabled}
    className={["search-select", empty && "empty", className].filter(Boolean).join(" ")} popoverTarget={`${own}-pop`} data-value={value}
    onClick={() => { show(); }}
    onKeyDown={(event) => {
      const does = searchSelectKey(event);
      if (!does || open) return;
      // Enter and Space are the button's own (they open it through popoverTarget); the others open it here.
      if (does === "open" && (event.key === "Enter" || event.key === " ")) return;
      event.preventDefault();
      show(does === "type" ? event.key : "", true);
    }}>
    <span className="search-select-text">{text}</span>
    <svg className="icon search-select-caret" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"
      strokeLinejoin="round" aria-hidden="true" focusable="false"><path d="m4.5 6.5 3.5 3.5 3.5-3.5" /></svg>
  </button>;
  return <>
    {label ? <div className="field search-select-field"><span id={`${own}-label`}>{label}</span>{control}</div> : control}
    {name !== undefined && <input type="hidden" name={name} value={value} data-control={buttonId} data-required={required ? (label ?? ariaLabel ?? labelWords ?? "").toLowerCase() : undefined} />}
    <Popover id={`${own}-pop`} anchor={button} className="select-pop search-select-pop" onClosed={() => { setOpen(false); }}>
      {/* Inside a `<label>` (the README's pattern) a press on a row or the filter would also "click" the labelled button, which
          opens the popup again right after a pick: the press is the popup's own, so the label's activation is cancelled. */}
      {open && <div className="search-select-body" style={{ inlineSize: `max(calc(234 * var(--px)), ${String(width)}px)` }} onClick={(event) => { event.preventDefault(); }}>
        <SelectPopup label={listName} searchLabel={`Filter ${listName}`} items={searchSelectItems(options)} selected={empty ? [] : [value]} recentKey={recentKey} recommended={recommended}
          query={typed} onPick={(picked) => { close(); if (picked !== value) onChange(picked); }} />
      </div>}
    </Popover>
  </>;
}
