// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Form, useAction } from "./forms.tsx";

let root: Root;
let box: HTMLElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // jsdom lays nothing out, so it has no scrolling to do.
  Element.prototype.scrollIntoView = () => undefined;
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});
afterEach(() => { act(() => { root.unmount(); }); box.remove(); vi.unstubAllGlobals(); });

function Sample({ sent }: { sent: (fields: FormData) => void }) {
  const action = useAction();
  return <Form action={action} submit={(fields) => { sent(fields); }}>
    <label className="field"><span>Key</span><input name="key" required pattern="[a-z][a-z0-9\-]{0,9}" /></label>
    <label className="field"><span>Retries</span><input name="retries" type="number" min={0} max={3} /></label>
    <button type="submit">Save</button>
  </Form>;
}

const send = () => {
  const button = box.querySelector("button");
  button?.focus();
  act(() => { box.querySelector("form")?.requestSubmit(button); });
};
const input = (name: string) => box.querySelector<HTMLInputElement>(`input[name=${name}]`);

it("turns the browser's own check off and refuses at the field, in words that say what to do, keeping what was typed", () => {
  const sent = vi.fn();
  act(() => { root.render(<Sample sent={sent} />); });
  expect(box.querySelector("form")?.noValidate).toBe(true);
  send();
  expect(sent).not.toHaveBeenCalled();
  expect(box.querySelector('[role="alert"]')?.textContent).toBe("Key can’t be blank. Fill it in to continue.");
  expect(input("key")?.getAttribute("aria-invalid")).toBe("true");

  // Forgiving first: an upper-case key fits the lower-case pattern once lower-cased, so it is taken.
  const key = input("key");
  if (key) key.value = "ATL";
  const retries = input("retries");
  if (retries) retries.value = "5";
  send();
  expect(input("key")?.value).toBe("atl");
  expect(sent).not.toHaveBeenCalled();
  expect(box.querySelector('[role="alert"]')?.textContent).toBe("Retries needs to be 3 or less.");
  expect(input("retries")?.value).toBe("5");

  if (retries) retries.value = "2";
  send();
  expect(sent).toHaveBeenCalledTimes(1);
  expect((sent.mock.calls[0]?.[0] as FormData).get("key")).toBe("atl");
});
