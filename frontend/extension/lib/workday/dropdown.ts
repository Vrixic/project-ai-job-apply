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

export const normalizeOption = (text: string | null | undefined) => normalize(text);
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
  if (list?.getAttribute("role") === "listbox") return list;
  // A page that does not name its list on the button: the one list on the page while it is open.
  if (id || control.getAttribute("aria-expanded") !== "true") return null;
  const lists = Array.from(control.ownerDocument.querySelectorAll('[role="listbox"]')).filter(
    (candidate) => !candidate.contains(control) && candidate.querySelector('[role="option"]'),
  );
  return lists.length === 1 ? (lists[0] ?? null) : null;
}

const US_STATES: readonly (readonly [string, string])[] = [
  ["al", "alabama"],
  ["ak", "alaska"],
  ["az", "arizona"],
  ["ar", "arkansas"],
  ["ca", "california"],
  ["co", "colorado"],
  ["ct", "connecticut"],
  ["de", "delaware"],
  ["dc", "district of columbia"],
  ["fl", "florida"],
  ["ga", "georgia"],
  ["hi", "hawaii"],
  ["id", "idaho"],
  ["il", "illinois"],
  ["in", "indiana"],
  ["ia", "iowa"],
  ["ks", "kansas"],
  ["ky", "kentucky"],
  ["la", "louisiana"],
  ["me", "maine"],
  ["md", "maryland"],
  ["ma", "massachusetts"],
  ["mi", "michigan"],
  ["mn", "minnesota"],
  ["ms", "mississippi"],
  ["mo", "missouri"],
  ["mt", "montana"],
  ["ne", "nebraska"],
  ["nv", "nevada"],
  ["nh", "new hampshire"],
  ["nj", "new jersey"],
  ["nm", "new mexico"],
  ["ny", "new york"],
  ["nc", "north carolina"],
  ["nd", "north dakota"],
  ["oh", "ohio"],
  ["ok", "oklahoma"],
  ["or", "oregon"],
  ["pa", "pennsylvania"],
  ["ri", "rhode island"],
  ["sc", "south carolina"],
  ["sd", "south dakota"],
  ["tn", "tennessee"],
  ["tx", "texas"],
  ["ut", "utah"],
  ["vt", "vermont"],
  ["va", "virginia"],
  ["wa", "washington"],
  ["wv", "west virginia"],
  ["wi", "wisconsin"],
  ["wy", "wyoming"],
];

/**
 * The ways one approved answer may be written in a list: itself, and for a United States state
 * its two-letter code or its name. The same state either way, never a different answer.
 */
export function workdayAnswerForms(wanted: string): readonly string[] {
  const text = normalize(wanted);
  const state = US_STATES.find(([code, name]) => code === text || name === text);
  return state ? [state[0], state[1]] : [text];
}

/** Why a dropdown was left: a fixed word for a note, never page content. */
export type DropdownLeft = "open" | "options" | "match" | "take" | "stopped";

const optionsOf = (control: Element) =>
  Array.from(listOf(control)?.querySelectorAll('[role="option"]') ?? []).filter(
    (option) => option.getAttribute("aria-disabled") !== "true",
  );

/** Closes an open list as the candidate would: Escape, else the button again. */
async function closeList(
  control: HTMLButtonElement,
  view: View,
  hooks: DropdownHooks,
): Promise<boolean> {
  const open = () => control.getAttribute("aria-expanded") === "true" && listOf(control) !== null;
  const closed = async () => {
    const end = Date.now() + 500;
    while (open() && Date.now() < end && hooks.current()) await hooks.wait(50);
    return !open();
  };
  if (!open()) return true;
  const init = { key: "Escape", code: "Escape", bubbles: true, cancelable: true };
  (listOf(control) ?? control).dispatchEvent(new view.KeyboardEvent("keydown", init));
  if (await closed()) return true;
  // A press outside closes it too, as Workday's own popups do.
  control.ownerDocument.body.dispatchEvent(
    new view.MouseEvent("mousedown", { bubbles: true, cancelable: true }),
  );
  if (await closed()) return true;
  if (!hooks.current()) return false;
  control.click();
  return await closed();
}

/** The row that stands for no answer. It is never offered and never chosen. */
const NO_CHOICE = /^(?:select one|select|please select|choose one|-+)$/u;

/**
 * Opens an empty dropdown, reads its option labels and closes it again, choosing nothing.
 * Undefined when the list did not open, showed no options, or could not be closed.
 */
export async function listWorkdayOptions(
  control: HTMLButtonElement,
  view: View,
  hooks: DropdownHooks,
): Promise<readonly string[] | undefined> {
  if (
    !workdayDropdownEmpty(control) ||
    control.getAttribute("aria-expanded") === "true" ||
    !hooks.current()
  )
    return undefined;
  control.click();
  const end = Date.now() + 3_000;
  let count = -1;
  // Until two reads in a row agree, so a list still being drawn is not taken for a short one.
  while (Date.now() < end && hooks.current()) {
    await hooks.wait(80);
    const now = optionsOf(control).length;
    if (now > 0 && now === count) break;
    count = now;
  }
  const labels = optionsOf(control)
    .map((option) => (option.textContent ?? "").replace(/\s+/gu, " ").trim())
    .filter((label) => label !== "" && !NO_CHOICE.test(normalize(label)));
  const closed = await closeList(control, view, hooks);
  return closed && workdayDropdownEmpty(control) && labels.length > 0 ? labels : undefined;
}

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
  /** Told why when the dropdown is left as it was found. */
  onLeft?: (why: DropdownLeft) => void,
  /**
   * Wider tests of an option's normalized text, tried in order only when no option is the wanted
   * text itself; the first test any option passes decides. The option is still chosen only when
   * exactly one passes it.
   */
  near?: readonly ((option: string) => boolean)[],
): Promise<string | undefined> {
  const until = async (done: () => boolean, ms: number) => {
    const end = Date.now() + ms;
    while (!done() && Date.now() < end && hooks.current()) await hooks.wait(50);
    return done();
  };
  const open = () => control.getAttribute("aria-expanded") === "true" && listOf(control) !== null;
  const giveUp = async (why: DropdownLeft) => {
    onLeft?.(why);
    await closeList(control, view, hooks);
    return undefined;
  };
  if (!workdayDropdownEmpty(control) || open() || !normalize(wanted) || !hooks.current())
    return undefined;
  control.click();
  if (!(await until(open, 1_500))) return giveUp(hooks.current() ? "open" : "stopped");
  // The options render with the list; give a slow page a moment.
  if (!(await until(() => optionsOf(control).length > 0, 1_500)))
    return giveUp(hooks.current() ? "options" : "stopped");
  const forms = workdayAnswerForms(wanted);
  let matches = optionsOf(control).filter((option) =>
    forms.includes(normalize(option.textContent)),
  );
  for (const test of near ?? []) {
    if (matches.length > 0) break;
    matches = optionsOf(control).filter((option) => test(normalize(option.textContent)));
  }
  const option = matches[0];
  if (!hooks.current()) return giveUp("stopped");
  if (matches.length !== 1 || !option) return giveUp("match");
  const label = (option.textContent ?? "").replace(/\s+/gu, " ").trim();
  (option as HTMLElement).click();
  if (!(await until(() => workdayDropdownShows(control, label), 1_500)))
    return giveUp(hooks.current() ? "take" : "stopped");
  return label;
}
