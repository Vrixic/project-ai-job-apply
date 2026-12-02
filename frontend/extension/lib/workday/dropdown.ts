/**
 * Workday's dropdown (ADR-063): a `button[aria-haspopup="listbox"]` that shows the chosen label and
 * carries the chosen value in its `value` attribute. Its options exist only while it is open, as
 * `[role="option"]` items of the `[role="listbox"]` the button names in `aria-controls`.
 *
 * Only an approved answer is ever chosen, only when exactly one listed option is that answer, and
 * only on a dropdown with nothing chosen yet. Anything else leaves the dropdown closed and as it
 * was found, for the candidate.
 */

type View = Window & typeof globalThis;

const normalize = (text: string | null | undefined) =>
  (text ?? "")
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/[‘’ʼ`´]/gu, "'")
    .replace(/\s+/gu, " ")
    .trim()
    .toLowerCase();

export interface DropdownHooks {
  /** False once the run is stopped, past its deadline or no longer approved. */
  current(): boolean;
  /** Resolves after the time, or rejects when the run is stopped. */
  wait(ms: number): Promise<void>;
}

/** Nothing chosen yet: the button carries no value. A chosen dropdown is never changed. */
export function workdayDropdownEmpty(control: Element): boolean {
  return (control.getAttribute("value") ?? "") === "";
}

/** Whether the closed dropdown shows exactly this label as its choice. */
export function workdayDropdownShows(control: Element, label: string): boolean {
  return (
    !workdayDropdownEmpty(control) &&
    control.getAttribute("aria-expanded") !== "true" &&
    normalize(control.textContent) === normalize(label)
  );
}

function listOf(control: Element): Element | null {
  const id = control.getAttribute("aria-controls");
  const list = id ? control.ownerDocument.getElementById(id) : null;
  return list?.getAttribute("role") === "listbox" ? list : null;
}

const optionsOf = (control: Element) =>
  Array.from(listOf(control)?.querySelectorAll('[role="option"]') ?? []).filter(
    (option) => option.getAttribute("aria-disabled") !== "true",
  );

/**
 * Opens the dropdown and chooses the one option whose text is exactly `wanted`. Returns the label
 * the page then shows, or undefined when there is no single exact option or the page did not take
 * the choice (the dropdown is closed again and left for the candidate).
 */
export async function selectWorkdayOption(
  control: HTMLButtonElement,
  view: View,
  wanted: string,
  hooks: DropdownHooks,
): Promise<string | undefined> {
  const until = async (done: () => boolean, ms: number) => {
    const end = Date.now() + ms;
    while (!done() && Date.now() < end && hooks.current()) await hooks.wait(50);
    return done();
  };
  const open = () => control.getAttribute("aria-expanded") === "true" && listOf(control) !== null;
  const giveUp = async () => {
    if (open()) {
      const init = { key: "Escape", code: "Escape", bubbles: true, cancelable: true };
      (listOf(control) ?? control).dispatchEvent(new view.KeyboardEvent("keydown", init));
      await until(() => !open(), 500);
    }
    return undefined;
  };
  if (!workdayDropdownEmpty(control) || open() || !normalize(wanted) || !hooks.current())
    return undefined;
  control.click();
  if (!(await until(open, 1_500))) return giveUp();
  // The options render with the list; give a slow page a moment.
  await until(() => optionsOf(control).length > 0, 800);
  const matches = optionsOf(control).filter(
    (option) => normalize(option.textContent) === normalize(wanted),
  );
  const option = matches[0];
  if (matches.length !== 1 || !option || !hooks.current()) return giveUp();
  const label = (option.textContent ?? "").replace(/\s+/gu, " ").trim();
  (option as HTMLElement).click();
  if (!(await until(() => workdayDropdownShows(control, label), 1_500))) return giveUp();
  return label;
}
