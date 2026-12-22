import { CopyButton } from "./forms.tsx";
import type { Unsent } from "./unsaved.ts";

/** Text typed in this tab and not saved, each in a read-only box with Copy, so it is not lost with the tab (A09-3). */
export function UnsentTexts({ texts }: { texts: Unsent[] }) {
  if (texts.length === 0) return null;
  return <section aria-labelledby="unsent-title" className="unsent">
    <h2 id="unsent-title">Not saved yet</h2>
    <p>This text was typed here and not saved. Copy it before you leave this page.</p>
    {texts.map((item, at) => <div key={`${item.label}-${String(at)}`} className="field">
      <label htmlFor={`unsent-${String(at)}`}>{item.label}</label>
      <textarea id={`unsent-${String(at)}`} readOnly rows={Math.min(8, item.text.split("\n").length + 1)} value={item.text} />
      <div><CopyButton text={item.text}>Copy</CopyButton></div>
    </div>)}
  </section>;
}
