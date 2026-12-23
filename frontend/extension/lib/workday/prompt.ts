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

/** Whether the widget already shows a pick. */
export function workdayPromptAnswered(entry: Element): boolean {
  return entry.querySelector(PICKED) !== null;
}

/** The pick the widget shows, to compare on the page with a saved answer; it goes nowhere else. */
export function workdayPromptPick(entry: Element): string {
  return entry.querySelector(PICKED)?.textContent?.trim() ?? "";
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
 * One acceptable answer: the rows it accepts, and what to type to find them. `inside` names the rows
 * of each further list the first row opens, in order (a group such as Workday, then Job Alert).
 */
export interface PromptChoice {
  wanted: (text: string) => boolean;
  inside?: readonly ((text: string) => boolean)[];
  search: string;
}

/**
 * Opens the widget and picks a row: the first choice, in order, that exactly one row is the answer
 * to, typing its search when the list does not show such a row by itself. A row that opens a
 * further list is followed once. Returns the index of the choice picked, or -1 when the widget was
 * left.
 */
export async function pickWorkdayPrompt(
  entry: Element,
  view: View,
  choices: readonly PromptChoice[],
  hooks: PromptHooks,
  onLeft?: (why: PromptLeft) => void,
): Promise<number> {
  const until = async (done: () => boolean, ms: number) => {
    const end = Date.now() + ms;
    while (!done() && Date.now() < end && hooks.current()) await hooks.wait(50);
    return done();
  };
  const input = Array.from(entry.querySelectorAll("input")).find(
    (candidate) => candidate.type !== "hidden" && candidate.type !== "checkbox",
  );
  // Older widgets read a key by its number, so the number is sent with the name.
  const key = (name: string, type: string) => {
    const keyCode = name === "Enter" ? 13 : 27;
    const init = {
      key: name,
      code: name,
      keyCode,
      which: keyCode,
      bubbles: true,
      cancelable: true,
    };
    input?.dispatchEvent(new view.KeyboardEvent(type, init));
  };
  const leave = async (why: PromptLeft) => {
    onLeft?.(hooks.current() ? why : "stopped");
    // What the run typed to search is taken out again, so the box is left as it was found.
    if (input && input.value !== "") {
      Object.getOwnPropertyDescriptor(view.HTMLInputElement.prototype, "value")?.set?.call(
        input,
        "",
      );
      input.dispatchEvent(new view.Event("input", { bubbles: true }));
    }
    if (rows(entry).length > 0) {
      key("Escape", "keydown");
      await until(() => rows(entry).length === 0, 500).catch(() => false);
    }
    return -1;
  };
  if (workdayPromptAnswered(entry) || !hooks.current()) return -1;
  if (!input) return leave("input");
  let chosen = 0;
  const matchOf = (choice: PromptChoice | undefined) =>
    choice ? rows(entry).filter((row) => choice.wanted(normalizePrompt(row.textContent))) : [];
  const match = () => matchOf(choices[chosen]);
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
  const typed = new Set<string>();
  const found = () => choices.findIndex((choice) => matchOf(choice).length === 1);
  for (const choice of choices) {
    if (found() >= 0 || !hooks.current()) break;
    if (!choice.search || typed.has(choice.search)) continue;
    // The list did not offer it by itself: search for it, as the candidate would.
    typed.add(choice.search);
    Object.getOwnPropertyDescriptor(view.HTMLInputElement.prototype, "value")?.set?.call(
      input,
      choice.search,
    );
    input.dispatchEvent(new view.Event("input", { bubbles: true }));
    key("Enter", "keydown");
    key("Enter", "keyup");
    // A long list (every school) can take several seconds to answer a search.
    await until(() => matchOf(choice).length > 0 || workdayPromptAnswered(entry), 8_000);
    // A search with one result may be picked by the page itself: right only when it is the answer.
    if (workdayPromptAnswered(entry)) {
      const pick = normalizePrompt(workdayPromptPick(entry));
      const index = choices.findIndex((one) => !one.inside?.length && one.wanted(pick));
      return index >= 0 ? index : leave("match");
    }
  }
  chosen = Math.max(0, found());
  if (!hooks.current()) return leave("stopped");
  if (rows(entry).length === 0) return leave("open");
  const steps = [choices[chosen]?.wanted, ...(choices[chosen]?.inside ?? [])];
  // One more level than named: a row may open a group with the same name inside it.
  for (let level = 0; level <= steps.length; level++) {
    const step = steps[Math.min(level, steps.length - 1)];
    const found =
      level === 0 ? match() : rows(entry).filter((row) => step?.(normalizePrompt(row.textContent)));
    const row = found[0];
    if (found.length !== 1 || !row) return leave("match");
    press(row);
    if (await until(() => workdayPromptAnswered(entry), 1_500)) {
      // A list that stays open after a pick is closed, so it does not cover the page.
      if (rows(entry).length > 0) key("Escape", "keydown");
      return chosen;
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
