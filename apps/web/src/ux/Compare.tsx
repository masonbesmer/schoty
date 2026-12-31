/**
 * Side-by-side choice (Laws of UX: choice overload, Hick's law, cognitive bias, similarity).
 *
 *   <CompareChoice legend="Role" name="role" value={role} onChange={setRole} recommended="member"
 *     facts={["Read issues", "Create and edit issues", "Manage members", "Delete the project"]}
 *     options={[
 *       { id: "viewer", title: "Viewer", summary: "Reads everything, changes nothing.", has: [true, false, false, false] },
 *       { id: "member", title: "Member", summary: "Does the daily work.", has: [true, true, false, false] },
 *       { id: "admin", title: "Admin", summary: "Runs the project.", has: [true, true, true, true] },
 *     ]} />
 *
 * For comparable options (roles, permission levels, plans, project types): each option is a card with its name, one
 * sentence and the same list of facts, a check or a dash per fact, so the differences can be seen at once instead of
 * remembered between screens. The facts that differ between options are marked "differs" for assistive tech and drawn in
 * ink, the shared ones muted. One option can be marked recommended (with words, not colour alone); the safe one should be
 * the default value. Native radios: arrow keys move, the group is one Tab stop.
 */
import { useId, type ReactNode } from "react";

export type CompareOption = { id: string; title: string; summary?: ReactNode; has: readonly (boolean | string)[]; disabled?: boolean; note?: string };

export function CompareChoice({ legend, name, options, facts, value, onChange, recommended, hint }: {
  legend: string; name: string; options: readonly CompareOption[]; facts: readonly string[]; value: string; onChange: (id: string) => void;
  recommended?: string | undefined; hint?: ReactNode;
}) {
  const id = useId();
  // A fact differs when not every option says the same about it.
  const differs = facts.map((_, at) => new Set(options.map((option) => String(option.has[at] ?? false))).size > 1);
  return <fieldset className="ux-compare" aria-describedby={hint ? `${id}-hint` : undefined}>
    <legend>{legend}</legend>
    {hint && <p id={`${id}-hint`} className="hint">{hint}</p>}
    <div className="ux-compare-options">
      {options.map((option) => <label key={option.id} className="ux-compare-option" data-recommended={option.id === recommended || undefined}>
        <span className="ux-compare-head">
          <input type="radio" name={name} value={option.id} checked={value === option.id} disabled={option.disabled} onChange={() => { onChange(option.id); }} />
          <span className="ux-compare-title">{option.title}</span>
          {option.id === recommended && <span className="badge kind ux-recommended">Recommended</span>}
        </span>
        {option.summary && <span className="ux-compare-summary">{option.summary}</span>}
        <span className="ux-compare-facts">
          {facts.map((fact, at) => {
            const has = option.has[at] ?? false;
            return <span key={fact} className={differs[at] ? "ux-fact differs" : "ux-fact"}>
              <span className="ux-fact-mark" aria-hidden="true">{has === true ? "✓" : has === false ? "–" : "•"}</span>
              <span>{typeof has === "string" ? `${fact}: ${has}` : fact}<span className="visually-hidden">{has === true ? ": yes" : has === false ? ": no" : ""}{differs[at] ? " (differs)" : ""}</span></span>
            </span>;
          })}
        </span>
        {option.note && <span className="hint">{option.note}</span>}
      </label>)}
    </div>
  </fieldset>;
}
