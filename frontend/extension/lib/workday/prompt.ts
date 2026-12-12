/**
 * Workday's search-and-pick widget (ADR-063 amendment 2026-12-11): a text box that opens a list of
 * `promptOption` rows, takes a typed search on Enter, and shows what was picked as a
 * `selectedItem` beside the box. Used for "How Did You Hear About Us?" and the phone country code.
 *
 * One row is picked only when exactly one row is the wanted answer, and only in a widget that
 * holds no pick yet. Anything else leaves the widget as it was found, for the candidate.
 *
 * The element names were read from Workday's public page script, not from an observed application.
 */

type View = Window & typeof globalThis;

export interface PromptHooks {
  /** False once the run is stopped, past its deadline or no longer approved. */
  current(): boolean;
  /** Resolves after the time, or rejects when the run is stopped. */
  wait(ms: number): Promise<void>;
}

/** Why a widget was left: a fixed word for a note, never page content. */
export type PromptLeft = "input" | "open" | "match" | "take" | "stopped";

export const normalizePrompt = (text: string | null | undefined) =>
  (text ?? "")
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/\s+/gu, " ")
    .trim()
    .toLowerCase();

const PICKED = '[data-automation-id="selectedItem"], [data-automation-id="selectedItemList"] li';
const ROW = '[data-automation-id="promptOption"]';

/** Whether the widget already shows a pick. What was picked is never read. */
export function workdayPromptAnswered(entry: Element): boolean {
  return entry.querySelector(PICKED) !== null;
}

/** The rows of the list that is open now: never the picks shown inside a question. */
function rows(entry: Element): Element[] {
  const document = entry.ownerDocument;
  const lists = Array.from(document.querySelectorAll('[data-automation-id="activeListContainer"]'));
  const found = lists.length
    ? lists.flatMap((list) => Array.from(list.querySelectorAll(ROW)))
    : Array.from(document.querySelectorAll(ROW));
  return found.filter((row) => row.closest(PICKED) === null);
}

/**
 * Opens the widget and picks the one row `wanted` accepts, typing `search` when the list does not
 * show such a row by itself. A row that opens a further list is followed once. Returns whether the
 * widget then shows a pick.
 */
export async function pickWorkdayPrompt(
  entry: Element,
  view: View,
  wanted: (text: string) => boolean,
  search: string,
  hooks: PromptHooks,
  onLeft?: (why: PromptLeft) => void,
): Promise<boolean> {
  const until = async (done: () => boolean, ms: number) => {
    const end = Date.now() + ms;
    while (!done() && Date.now() < end && hooks.current()) await hooks.wait(50);
    return done();
  };
  const input = Array.from(entry.querySelectorAll("input")).find(
    (candidate) => candidate.type !== "hidden" && candidate.type !== "checkbox",
  );
  const key = (name: string, type: string) =>
    input?.dispatchEvent(
      new view.KeyboardEvent(type, { key: name, code: name, bubbles: true, cancelable: true }),
    );
  const leave = async (why: PromptLeft) => {
    onLeft?.(hooks.current() ? why : "stopped");
    if (rows(entry).length > 0) {
      key("Escape", "keydown");
      await until(() => rows(entry).length === 0, 500).catch(() => false);
    }
    return false;
  };
  if (workdayPromptAnswered(entry) || !hooks.current()) return false;
  if (!input) return leave("input");
  const match = () => rows(entry).filter((row) => wanted(normalizePrompt(row.textContent)));
  // The box opens the list on a click; on some pages its frame or its list icon does.
  const press = (target: Element) => {
    for (const type of ["mousedown", "mouseup"])
      target.dispatchEvent(new view.MouseEvent(type, { bubbles: true, cancelable: true }));
    (target as HTMLElement).click();
  };
  input.focus();
  for (const target of [
    input,
    entry.querySelector('[data-automation-id="multiselectInputContainer"]'),
    entry.querySelector(
      '[data-automation-id="promptIcon"], [data-automation-id="promptSearchButton"]',
    ),
  ]) {
    if (!target) continue;
    press(target);
    if (await until(() => rows(entry).length > 0, 1_200)) break;
    if (!hooks.current()) break;
  }
  if (match().length !== 1 && search) {
    // The list did not offer it by itself: search for it, as the candidate would.
    Object.getOwnPropertyDescriptor(view.HTMLInputElement.prototype, "value")?.set?.call(
      input,
      search,
    );
    input.dispatchEvent(new view.Event("input", { bubbles: true }));
    key("Enter", "keydown");
    key("Enter", "keyup");
    await until(() => match().length > 0, 4_000);
  }
  if (!hooks.current()) return leave("stopped");
  if (rows(entry).length === 0) return leave("open");
  for (let level = 0; level < 2; level++) {
    const found = match();
    const row = found[0];
    if (found.length !== 1 || !row) return leave("match");
    press(row);
    if (await until(() => workdayPromptAnswered(entry), 1_500)) {
      // A list that stays open after a pick is closed, so it does not cover the page.
      if (rows(entry).length > 0) key("Escape", "keydown");
      return true;
    }
    // The row may have opened a further list (a group with the same name inside it).
    if (!(await until(() => rows(entry).length > 0 && !rows(entry).includes(row), 1_500))) break;
  }
  return leave("take");
}

const UNITED_STATES = ["us", "usa", "u.s.", "u.s.a.", "united states", "united states of america"];

/** How a saved country may be written in a list of phone codes; the same country, never another. */
export function workdayCountryForms(country: string): { search: string; forms: readonly string[] } {
  const text = normalizePrompt(country);
  if (UNITED_STATES.includes(text))
    return { search: "United States of America", forms: UNITED_STATES };
  return { search: country.trim(), forms: text ? [text] : [] };
}

/** A phone-code row reads "Country (+N)"; the country alone decides. */
export const phoneCodeCountry = (row: string) => row.replace(/\(\s*\+?[\d\s-]+\)\s*$/u, "").trim();
