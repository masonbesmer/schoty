import { Fragment, useId, useRef, useState, type ReactNode } from "react";
import { Value } from "./DatePicker.tsx";
import { CaretIcon } from "./icons/new-issue.tsx";
import { Popover, type Placement } from "./Popover.tsx";
import "./css/select-popup.css";
import { tip } from "./tooltip.ts";

const letters = new Intl.Segmenter();
const initials = (name: string) => name.split(/\s+/u).filter(Boolean).slice(0, 2)
  .map((word) => letters.segment(word)[Symbol.iterator]().next().value?.segment ?? "").join("").toUpperCase() || "?";
/** One of four tones, from the name, so a person or label keeps its colour. */
const tone = (name: string) => { let sum = 0; for (let at = 0; at < name.length; at++) sum += name.charCodeAt(at); return sum % 4; };
/** A person's initials tile. Decoration only. */
export const Avatar = ({ name }: { name: string }) => <span className="select-avatar" data-tone={tone(name)} aria-hidden="true">{initials(name)}</span>;
/** A label's dot (labels have no colour of their own). Decoration only. */
/** The order of the priority list. */
export const priorityOrder = ["none", "low", "medium", "high", "urgent"] as const;

export const Dot = ({ name }: { name: string }) => <span className="select-dot" data-tone={tone(name)} aria-hidden="true" />;

/**
 * A property chip: a button named by its (visually hidden) label and value, opening `popup` in a popover 16px below it,
 * or (`over`) over the dialog. `popup` gets a function that closes the popover and returns focus to the chip.
 */
/** The hover text on the property buttons (ADR 0092; measured in the issue view's side panel and the New issue dialog's chips). */
const chipTooltip: Record<string, string> = { Status: "Set status…", Priority: "Set priority…", Assignees: "Assign to...", Milestone: "Add to Milestone" };

export function Chip({ label, text, placeholder, icon, popup, fixed, disabled = Boolean(fixed), small = false, caret = false, over = false, pill = false, tone }: {
  label: string; text: string; placeholder: string; icon: ReactNode; popup: (close: () => void) => ReactNode; disabled?: boolean;
  /** Why the value cannot be changed here: the chip is a plain tag with this as its tooltip. */
  fixed?: string | undefined;
  small?: boolean; caret?: boolean; over?: boolean;
  /** A rounded "Add label" button while there is no value. */
  pill?: boolean;
  /** A status category class (`status-active`…): the icon and value are drawn as that category's lozenge. */
  tone?: string | undefined;
}) {
  const id = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  // Each opening starts fresh (no search or position left from the last time).
  const [round, setRound] = useState(0);
  // By id, not the ref: `popup` runs during render, where refs are not read.
  const close = () => { document.getElementById(`${id}-chip`)?.focus(); document.getElementById(`${id}-pop`)?.hidePopover(); };
  const placement: Placement = over ? { over: true } : { gap: 16 };
  return <div className={`prop${small ? " small" : ""}${caret ? " caret" : ""}${pill && !text ? " pill" : ""}${fixed ? " fixed" : ""}`} {...tip(fixed)}>
    <span className="prop-label" id={`${id}-label`}>{label}</span>
    <button ref={anchor} id={`${id}-chip`} type="button" className="prop-value" data-prop={label} disabled={disabled} popoverTarget={`${id}-pop`} aria-labelledby={`${id}-label ${id}-value`} {...tip(disabled ? undefined : chipTooltip[label])}
      onClick={() => { setRound(round + 1); }}>
      {tone ? <span className={`lozenge ${tone}`}>{icon}<Value id={`${id}-value`} text={text} placeholder={placeholder} /></span>
        : <>{icon}<Value id={`${id}-value`} text={text} placeholder={placeholder} /></>}{caret && !fixed && <CaretIcon />}
    </button>
    {fixed && <span className="visually-hidden">{fixed}</span>}
    {!disabled && <Popover id={`${id}-pop`} anchor={anchor} label={label} className="select-pop" placement={placement}><Fragment key={round}>{popup(close)}</Fragment></Popover>}
  </div>;
}

