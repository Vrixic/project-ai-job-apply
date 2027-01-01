import type { PacketValue } from "@ai-job-apply/ats-sdk/plan";
import { isActionable } from "../actionable";
import { normalizeOption, selectWorkdayOption, workdayDropdownEmpty } from "./dropdown";
import { workdayDropdownSelector } from "./inspect";
import {
  normalizePrompt,
  type PromptChoice,
  pickWorkdayPrompt,
  workdayPromptAnswered,
  workdayPromptPick,
} from "./prompt";

/**
 * Workday's My Experience sections (ADR-063 amendment 2026-12-14): Work Experience and Education,
 * each a group of numbered panels with an Add button under them. The run fills them from the
 * candidate's approved work history and education, `history.work.<n>.<detail>` and
 * `history.education.<n>.<detail>`, one panel per saved entry in the candidate's order.
 *
 * In a section that already holds something (an earlier run's entries, the candidate's own, or
 * Workday's from the resume), a panel that is one of the saved entries gets only its empty details;
 * nothing is added, deleted or written over. A list answer (a degree, a field of study) is chosen
 * only when exactly one option is the saved text or passes NEAR; anything else is left empty and
 * named. The element names were read from Workday's public page script.
 */

type View = Window & typeof globalThis;

export type HistoryKind = "work" | "education";

export interface HistoryEntry {
  kind: HistoryKind;
  /** From 1, in the candidate's order. */
  index: number;
  details: ReadonlyMap<string, string>;
}

const KEY = /^history\.(work|education)\.([1-9][0-9]?)\.([a-z_]{1,20})$/u;

/** The approved entries of the packet, in order. A value that needs the candidate never travels. */
export function workdayHistoryEntries(packet: readonly PacketValue[]): HistoryEntry[] {
  const found = new Map<
    string,
    { kind: HistoryKind; index: number; details: Map<string, string> }
  >();
  for (const field of packet) {
    const match = KEY.exec(field.fieldKey);
    if (!match || field.needsUserAction || typeof field.value !== "string") continue;
    const value = field.value.trim();
    if (!value) continue;
    const kind = match[1] as HistoryKind;
    const index = Number(match[2]);
    const id = `${kind}:${index}`;
    const entry = found.get(id) ?? { kind, index, details: new Map() };
    entry.details.set(match[3] as string, value);
    found.set(id, entry);
  }
  return [...found.values()].sort((a, b) =>
    a.kind === b.kind ? a.index - b.index : a.kind === "work" ? -1 : 1,
  );
}

const PANEL = '[role="group"][aria-labelledby$="-panel"]';

const SECTION_NAMES: Record<HistoryKind, RegExp> = {
  work: /^(?:work experience|work history|employment history|employment|experience)$/u,
  education: /^(?:education|education history)$/u,
};

const headingOf = (group: Element) => {
  const id = group.getAttribute("aria-labelledby");
  return normalizePrompt(id ? group.ownerDocument.getElementById(id)?.textContent : "");
};

/** The section of this kind in the step, and its own Add button: never one of a section inside. */
function sectionOf(root: Element, kind: HistoryKind) {
  const sections = Array.from(
    root.querySelectorAll('[role="group"][aria-labelledby$="-section"]'),
  ).filter((group) => SECTION_NAMES[kind].test(headingOf(group)));
  const section = sections.length === 1 ? sections[0] : undefined;
  if (!section) return undefined;
  const add = () =>
    Array.from(section.querySelectorAll('[data-automation-id="add-button"]')).filter(
      (button) => button.closest('[role="group"][aria-labelledby$="-section"]') === section,
    );
  return { section, add };
}

/** The section's numbered panels, in page order. */
export function workdayPanels(section: Element): Element[] {
  return Array.from(section.querySelectorAll(PANEL)).filter(
    (panel) => !panel.parentElement?.closest(PANEL),
  );
}

/** Whether a panel, or one question of it, holds anything at all. */
function panelHolds(panel: Element): boolean {
  const view = panel.ownerDocument.defaultView;
  if (!view) return true;
  for (const control of Array.from(panel.querySelectorAll("input, textarea"))) {
    if (control instanceof view.HTMLInputElement) {
      if (control.type === "hidden") continue;
      if (control.type === "checkbox" || control.type === "radio") {
        if (control.checked) return true;
      } else if (control.value.trim() !== "") return true;
    } else if (control instanceof view.HTMLTextAreaElement && control.value.trim() !== "")
      return true;
  }
  if (workdayPromptAnswered(panel)) return true;
  return Array.from(panel.querySelectorAll(workdayDropdownSelector)).some(
    (control) => !workdayDropdownEmpty(control),
  );
}

/** A panel's question by Workday's own property name: `formField-<origin>--<name>` or `formField-<name>`. */
function questionOf(panel: Element, names: readonly string[]): Element | undefined {
  const found = Array.from(panel.querySelectorAll('[data-automation-id^="formField-"]')).filter(
    (entry) => {
      const id = (entry.getAttribute("data-automation-id") ?? "").slice("formField-".length);
      return names.includes(id.split("--").pop() ?? "");
    },
  );
  return found.length === 1 ? found[0] : undefined;
}

export interface HistoryHooks {
  /** False once the run is stopped, past its deadline or no longer approved. */
  current(): boolean;
  /** Resolves after the time, or rejects when the run is stopped. */
  wait(ms: number): Promise<void>;
  /** Proves the approval again before each entry is written. */
  revalidate(): Promise<void>;
  /** Brings a control into view before it is used. */
  reveal?(control: Element): Promise<void>;
}

/** What happened to one entry: fully written, or some details left for the candidate. */
export interface HistoryOutcome {
  kind: HistoryKind;
  index: number;
  /** The employer's own name for the panel, such as "Work Experience 1". */
  label: string;
  status: "filled" | "left";
  /** Details that were not written, by name. Never a value. */
  left: readonly string[];
}

export interface HistoryResult {
  outcomes: HistoryOutcome[];
  /** `history:<kind>:<what>` codes for the run's notes. Never a value. */
  notes: string[];
}

export const setValue = (
  control: HTMLInputElement | HTMLTextAreaElement,
  view: View,
  text: string,
) => {
  const prototype =
    control instanceof view.HTMLTextAreaElement
      ? view.HTMLTextAreaElement.prototype
      : view.HTMLInputElement.prototype;
  control.focus();
  Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(control, text);
  for (const event of ["input", "change"])
    control.dispatchEvent(new view.Event(event, { bubbles: true }));
  control.dispatchEvent(new view.FocusEvent("blur"));
  control.dispatchEvent(new view.FocusEvent("focusout", { bubbles: true }));
};

/** Writes a text answer into an empty box. Answers whether the box now holds exactly it. */
function writeText(entry: Element, view: View, text: string): boolean {
  const boxes = Array.from(entry.querySelectorAll("input, textarea")).filter(
    (control): control is HTMLInputElement | HTMLTextAreaElement =>
      control instanceof view.HTMLTextAreaElement ||
      (control instanceof view.HTMLInputElement &&
        ["text", "search"].includes(control.type) &&
        control.getAttribute("data-uxi-widget-type") !== "selectinput"),
  );
  const box = boxes[0];
  if (boxes.length !== 1 || !box || box.value.trim() !== "" || !isActionable(box, view))
    return false;
  setValue(box, view, text);
  return box.value === text;
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/u;

/** Presses one key on a box as a keyboard would; answers whether the page took the key itself. */
function pressKey(box: HTMLInputElement, view: View, key: string): boolean {
  const init = { key, code: `Digit${key}`, bubbles: true, cancelable: true };
  const taken = !box.dispatchEvent(new view.KeyboardEvent("keydown", init));
  box.dispatchEvent(new view.KeyboardEvent("keypress", init));
  if (!taken) {
    // Nothing handled the key: it goes into the box, as typing would put it there.
    Object.getOwnPropertyDescriptor(view.HTMLInputElement.prototype, "value")?.set?.call(
      box,
      `${box.value}${key}`,
    );
    box.dispatchEvent(
      new view.InputEvent("input", { bubbles: true, data: key, inputType: "insertText" }),
    );
  }
  box.dispatchEvent(new view.KeyboardEvent("keyup", init));
  return taken;
}

/** What a date box holds as a number: the spin box's own count when it keeps one. */
function dateBoxNumber(box: HTMLInputElement): number {
  const now = box.getAttribute("aria-valuenow");
  return Number.parseInt(now !== null && now !== "" ? now : box.value, 10);
}

const DATE_BOXES = ["dateSectionMonth", "dateSectionDay", "dateSectionYear"] as const;

const dateBoxes = (entry: Element, view: View) =>
  DATE_BOXES.flatMap((name) => {
    const box = entry.querySelector(`[data-automation-id="${name}-input"]`);
    return box instanceof view.HTMLInputElement ? [{ name, box }] : [];
  });

const isDayBox = ({ name }: { name: string }) => name === "dateSectionDay";

/** Whether a date question shows its boxes and one of them is empty. */
export const dateUnanswered = (entry: Element, view: View) =>
  dateBoxes(entry, view).some(({ box }) => dateBoxEmpty(box));

/** Whether a date box is empty. Its value is never read further. */
const dateBoxEmpty = (box: HTMLInputElement) => {
  const now = box.getAttribute("aria-valuenow");
  return box.value.trim() === "" && (now === null || now === "" || now === "0");
};

/**
 * Writes a saved date into Workday's date boxes (month, day, year; whichever the question shows).
 * Each box is a spin box that takes typed keys (observed 2026-12-16), so each part is typed key by
 * key: month and day as two digits, the year as four. Answers whether, once the page has settled,
 * every box shown holds its part.
 */
export async function writeDate(
  entry: Element,
  view: View,
  date: string,
  hooks: HistoryHooks,
): Promise<boolean> {
  const parts = DATE.exec(date);
  if (!parts) return false;
  const wanted: Record<string, string> = {
    dateSectionMonth: parts[2] as string,
    dateSectionDay: parts[3] as string,
    dateSectionYear: parts[1] as string,
  };
  const boxes = dateBoxes(entry, view);
  if (boxes.length === 0 || boxes.some(({ box }) => !dateBoxEmpty(box))) return false;
  if (boxes.some(({ box }) => !isActionable(box, view))) return false;
  let last: HTMLInputElement | undefined;
  for (const { name } of boxes) {
    // Read again: the page may draw a box anew once the one before it is complete.
    const box = entry.querySelector(`[data-automation-id="${name}-input"]`);
    if (!(box instanceof view.HTMLInputElement) || !box.isConnected) return false;
    box.focus();
    box.dispatchEvent(new view.FocusEvent("focusin", { bubbles: true }));
    for (const key of wanted[name] as string) {
      if (!hooks.current()) throw new Error("WorkdayHistoryStopped");
      pressKey(box, view, key);
    }
    box.dispatchEvent(new view.Event("change", { bubbles: true }));
    last = box;
    await hooks.wait(60);
  }
  // The page checks the date when focus leaves it.
  last?.dispatchEvent(new view.FocusEvent("blur"));
  last?.dispatchEvent(new view.FocusEvent("focusout", { bubbles: true }));
  await hooks.wait(250);
  const now = dateBoxes(entry, view);
  return (
    now.length === boxes.length &&
    now.every(({ name, box }) => dateBoxNumber(box) === Number(wanted[name]))
  );
}

/** A name without its punctuation, "the" and "&": "The University of X" is "university of x". */
const looseName = (text: string) =>
  normalizeOption(text)
    .replace(/&/gu, " and ")
    .replace(/[^\p{L}\p{N} ]+/gu, " ")
    .replace(/\bthe\b/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();

/** A school's own words, to search by: "Full Example University" is searched as "Full Example". */
export function schoolSearch(saved: string): string | undefined {
  const words = saved
    .replace(/[^\p{L}\p{N}&' ]+/gu, " ")
    .split(/\s+/u)
    .filter((word) => word && !/^(?:the|of|at|university|college|institute|school)$/iu.test(word))
    .join(" ");
  return words.length >= 3 && words !== saved.trim() ? words : undefined;
}

/** A saved degree's level, read from its usual names and abbreviations. */
const DEGREE_LEVELS: readonly { saved: RegExp; option: RegExp }[] = [
  {
    saved: /\b(?:ph\.? ?d|doctor(?:ate)?|doctoral|d\.?phil|ed\.?d)\b/u,
    option: /^(?:doctorate|doctoral degree|doctorate degree|ph\.? ?d\.?)$/u,
  },
  {
    saved: /\b(?:master'?s?|m\.?s\.?c?|m\.?a\.?|m\.?eng|m\.?b\.?a|m\.?tech)(?:\b|$)/u,
    option: /^(?:a )?master'?s?(?: degree)?$/u,
  },
  {
    saved: /\b(?:bachelor'?s?|b\.?s\.?c?|b\.?a\.?|b\.?eng|b\.?tech|b\.?e\.?)(?:\b|$)/u,
    option: /^(?:a )?bachelor'?s?(?: degree)?$/u,
  },
  {
    saved: /\b(?:associate'?s?|a\.?a\.?s?\.?)(?:\b|$)/u,
    option: /^(?:an )?associate'?s?(?: degree)?$/u,
  },
];

/**
 * A saved degree's full name, from its usual abbreviations or with its field after "in": "B.S.",
 * "BSc" and "Bachelor of Science in Biology" are all "bachelor of science". Each is the same
 * degree written another way; a level alone ("Bachelor's Degree") names none of them.
 */
const DEGREE_NAMES: readonly { saved: RegExp; name: string }[] = [
  { saved: /^(?:b\.? ?s\.? ?c?\.?|bachelor of science)$/u, name: "bachelor of science" },
  { saved: /^(?:b\.? ?a\.?|bachelor of arts)$/u, name: "bachelor of arts" },
  { saved: /^(?:b\.? ?eng\.?|bachelor of engineering)$/u, name: "bachelor of engineering" },
  { saved: /^(?:b\.? ?com\.?|bachelor of commerce)$/u, name: "bachelor of commerce" },
  { saved: /^(?:m\.? ?s\.? ?c?\.?|master of science)$/u, name: "master of science" },
  { saved: /^(?:m\.? ?a\.?|master of arts)$/u, name: "master of arts" },
  {
    saved: /^(?:m\.? ?b\.? ?a\.?|master of business administration)$/u,
    name: "master of business administration",
  },
  { saved: /^(?:ed\.? ?m\.?|master of education)$/u, name: "master of education" },
  { saved: /^(?:ph\.? ?d\.?|d\.? ?phil\.?|doctor of philosophy)$/u, name: "doctor of philosophy" },
  { saved: /^(?:ed\.? ?d\.?|doctor of education)$/u, name: "doctor of education" },
  { saved: /^(?:j\.? ?d\.?|juris doctor)$/u, name: "juris doctor" },
  { saved: /^(?:a\.? ?a\.?|associate of arts)$/u, name: "associate of arts" },
  { saved: /^(?:a\.? ?s\.?|associate of science)$/u, name: "associate of science" },
];

/** An option's name without a closing abbreviation in brackets: "Master of Education (Ed.M)". */
const optionName = (option: string) => option.replace(/\s*\([^()]*\)$/u, "").trim();

/**
 * Wider tests for a list answer when no option is the saved text itself, tried in order; an option
 * is still chosen only when exactly one passes. A school matches on its name without punctuation. A
 * degree matches first on its full name ("B.S." is "Bachelor of Science"), then on an option that
 * names only its level ("Bachelor of Science" is "Bachelor's Degree", never "Bachelor of Arts"),
 * never across levels.
 */
export const NEAR: Record<string, (saved: string) => ((option: string) => boolean)[]> = {
  school: (saved) => {
    const name = looseName(saved);
    return name ? [(option) => looseName(option) === name] : [];
  },
  degree: (saved) => {
    // The profile's own list writes some as "Doctor of Philosophy (Ph.D.)".
    const text = optionName(normalizeOption(saved));
    const tests: ((option: string) => boolean)[] = [];
    const base = text
      .replace(
        /,?\s+(?:in|of)\s+(?!arts\b|science\b|engineering\b|commerce\b|business\b|education\b|philosophy\b).*$/u,
        "",
      )
      .trim();
    const named = DEGREE_NAMES.find((degree) => degree.saved.test(base));
    if (named) tests.push((option) => optionName(option) === named.name);
    const levels = DEGREE_LEVELS.filter((level) => level.saved.test(text));
    const level = levels.length === 1 ? levels[0] : undefined;
    if (level) tests.push((option) => level.option.test(option));
    return tests;
  },
};

/** A list answer: a dropdown or a search-and-pick box, chosen only on exactly one equal option. */
async function writeChoice(
  entry: Element,
  view: View,
  text: string,
  hooks: HistoryHooks,
  near: readonly ((option: string) => boolean)[] = [],
  /** Told why the list was left, as a fixed word. */
  onLeft?: (why: string) => void,
  /** A shorter search to try when the saved text finds nothing; the same rows are accepted. */
  shorter?: string,
): Promise<boolean> {
  const dropdowns = Array.from(entry.querySelectorAll(workdayDropdownSelector));
  const dropdown = dropdowns[0];
  if (dropdowns.length === 1 && dropdown instanceof view.HTMLButtonElement) {
    if (!workdayDropdownEmpty(dropdown) || !isActionable(dropdown, view)) return false;
    return (await selectWorkdayOption(dropdown, view, text, hooks, onLeft, near)) !== undefined;
  }
  if (entry.querySelector('[data-uxi-widget-type="selectinput"]')) {
    const wanted = normalizePrompt(text);
    // The search box shows what it found for the saved text: the saved text itself, else one row
    // that passes the wider test.
    const choices: PromptChoice[] = [
      { wanted: (row) => row === wanted, search: text, twins: true },
    ];
    for (const test of near)
      choices.push({ wanted: (row) => test(normalizeOption(row)), search: text });
    if (shorter) {
      for (const one of [...choices]) choices.push({ ...one, search: shorter });
    }
    return (await pickWorkdayPrompt(entry, view, choices, hooks, onLeft)) >= 0;
  }
  return writeText(entry, view, text);
}

type Detail = {
  /** The packet's name for it. */
  key: string;
  /** Workday's property names for the question. */
  names: readonly string[];
  write: "text" | "date" | "choice";
};

const DETAILS: Record<HistoryKind, readonly Detail[]> = {
  work: [
    { key: "title", names: ["jobTitle"], write: "text" },
    { key: "company", names: ["companyName"], write: "text" },
    { key: "location", names: ["location"], write: "text" },
    { key: "start_date", names: ["startDate"], write: "date" },
    { key: "end_date", names: ["endDate"], write: "date" },
    { key: "description", names: ["roleDescription", "description"], write: "text" },
  ],
  education: [
    { key: "school", names: ["school", "schoolName"], write: "choice" },
    { key: "degree", names: ["degree"], write: "choice" },
    { key: "field", names: ["fieldOfStudy"], write: "choice" },
    { key: "start_date", names: ["firstYearAttended", "startDate"], write: "date" },
    { key: "end_date", names: ["lastYearAttended", "endDate"], write: "date" },
  ],
};

/** Ticks "I currently work here" for a job with no end date; never unticks it. */
function markCurrent(panel: Element, view: View): boolean {
  const entry = questionOf(panel, ["currentlyWorkHere"]);
  const box = entry?.querySelector('input[type="checkbox"]');
  if (!(box instanceof view.HTMLInputElement) || !isActionable(box, view)) return false;
  if (!box.checked) box.click();
  return box.checked;
}

/** What a question holds now, to compare on the page with a saved answer; it goes nowhere else. */
function heldText(question: Element, view: View): string {
  if (workdayPromptAnswered(question)) return workdayPromptPick(question);
  const dropdown = question.querySelector(workdayDropdownSelector);
  if (dropdown) return workdayDropdownEmpty(dropdown) ? "" : (dropdown.textContent ?? "").trim();
  const box = question.querySelector("input, textarea");
  return box instanceof view.HTMLInputElement || box instanceof view.HTMLTextAreaElement
    ? box.value.trim()
    : "";
}

/**
 * Whether a panel that already holds answers is this saved entry, so an earlier run's unfinished
 * panel can be completed: a job by its title and company; a school by its name, or, while the name
 * is still empty, by its degree or field. Any of these that differs makes it another entry.
 */
function panelIsEntry(panel: Element, entry: HistoryEntry, view: View): boolean {
  const compare = (key: string): boolean | undefined => {
    const detail = DETAILS[entry.kind].find((one) => one.key === key);
    const question = detail ? questionOf(panel, detail.names) : undefined;
    const held = question ? normalizeOption(heldText(question, view)) : "";
    if (!held) return undefined;
    const saved = entry.details.get(key);
    if (!saved) return false;
    return held === normalizeOption(saved) || (NEAR[key]?.(saved) ?? []).some((test) => test(held));
  };
  if (entry.kind === "work") return compare("title") === true && compare("company") === true;
  const held = ["school", "degree", "field"].map(compare);
  return held.includes(true) && !held.includes(false);
}

type Left = { key: string; why?: string };

async function fillPanel(
  panel: Element,
  entry: HistoryEntry,
  view: View,
  hooks: HistoryHooks,
): Promise<Left[]> {
  const left: Left[] = [];
  const current = entry.kind === "work" && !entry.details.has("end_date");
  for (const detail of DETAILS[entry.kind]) {
    if (!hooks.current()) throw new Error("WorkdayHistoryStopped");
    const value = entry.details.get(detail.key);
    if (!value) continue;
    // The end date's boxes go away once "I currently work here" is ticked, so it comes first.
    if (detail.key === "end_date" && current) continue;
    const question = questionOf(panel, detail.names);
    if (!question) {
      left.push({ key: detail.key });
      continue;
    }
    // Already answered, by an earlier run or the candidate: never written over.
    if (panelHolds(question)) continue;
    if (hooks.reveal) await hooks.reveal(question);
    let written = false;
    let why: string | undefined;
    try {
      if (detail.write === "text") written = writeText(question, view, value);
      // The Profile keeps only the month and year of a job or school, so its day is nobody's answer.
      else if (detail.write === "date" && dateBoxes(question, view).some(isDayBox)) why = "day";
      // A question that asks for the year alone shows only the year box.
      else if (detail.write === "date") written = await writeDate(question, view, value, hooks);
      else
        written = await writeChoice(
          question,
          view,
          value,
          hooks,
          NEAR[detail.key]?.(value) ?? [],
          (word) => {
            why = word;
          },
          detail.key === "school" ? schoolSearch(value) : undefined,
        );
    } catch {
      if (!hooks.current()) throw new Error("WorkdayHistoryStopped");
      written = false;
    }
    if (!written) left.push({ key: detail.key, ...(why ? { why } : {}) });
  }
  const end = current ? questionOf(panel, ["endDate"]) : undefined;
  if (
    current &&
    entry.details.has("start_date") &&
    !(end && panelHolds(end)) &&
    !markCurrent(panel, view)
  )
    left.push({ key: "current" });
  return left;
}

/**
 * Fills the Work Experience and Education sections of the step on screen from the approved
 * entries. Each entry gets its own panel: an empty one Workday already shows, else one the Add
 * button makes. In a section that already holds something, a panel that is one of the saved entries
 * gets only its empty details, and nothing is added or written over.
 */
export async function fillWorkdayHistory(
  root: Element,
  packet: readonly PacketValue[],
  hooks: HistoryHooks,
  /** Told when an entry starts and when it is done. */
  onEntry?: (entry: {
    kind: HistoryKind;
    index: number;
    label: string;
    status: "filling" | "filled" | "left";
  }) => void,
): Promise<HistoryResult> {
  const view = root.ownerDocument.defaultView as View | null;
  const result: HistoryResult = { outcomes: [], notes: [] };
  if (!view) return result;
  const entries = workdayHistoryEntries(packet);
  for (const kind of ["work", "education"] as const) {
    const wanted = entries.filter((entry) => entry.kind === kind);
    if (wanted.length === 0) continue;
    const found = sectionOf(root, kind);
    if (!found) {
      result.notes.push(`history:${kind}:section`);
      continue;
    }
    const { section, add } = found;
    let leftCount = 0;
    const fill = async (panel: Element, entry: HistoryEntry, number: number) => {
      const label = panelLabel(panel, kind, number);
      onEntry?.({ kind, index: entry.index, label, status: "filling" });
      // Workday renders a new panel's questions a moment after the panel itself.
      const ready = Date.now() + 2_000;
      while (
        !panel.querySelector('[data-automation-id^="formField-"]') &&
        Date.now() < ready &&
        hooks.current()
      )
        await hooks.wait(50);
      const left = await fillPanel(panel, entry, view, hooks);
      if (left.length) leftCount++;
      const outcome: HistoryOutcome = {
        kind,
        index: entry.index,
        label,
        status: left.length ? "left" : "filled",
        left: left.map((one) => one.key),
      };
      result.outcomes.push(outcome);
      // Which of the entry's details were left and why, by fixed names, never their values.
      if (left.length)
        result.notes.push(
          `history:${kind}:missed:${number}:${left.map(({ key, why }) => (why ? `${key}-${why}` : key)).join(".")}`,
        );
      // The page asks what the job was, and the approved application says nothing about it.
      const role =
        kind === "work" && !entry.details.has("description")
          ? questionOf(panel, ["roleDescription", "description"])
          : undefined;
      if (role && !panelHolds(role)) result.notes.push(`history:work:undescribed:${number}`);
      const place =
        kind === "work" && !entry.details.has("location")
          ? questionOf(panel, ["location"])
          : undefined;
      if (place && !panelHolds(place)) result.notes.push(`history:work:unlocated:${number}`);
      onEntry?.(outcome);
    };
    const panels = workdayPanels(section);
    if (panels.some(panelHolds)) {
      // An earlier run, the candidate or Workday was here first. Only a panel that is exactly one
      // saved entry is completed; the rest of the section stays as it is.
      const pairs = panels.map((panel) => {
        const same = panelHolds(panel)
          ? wanted.filter((entry) => panelIsEntry(panel, entry, view))
          : [];
        return same.length === 1 ? same[0] : undefined;
      });
      let completed = 0;
      for (const [position, panel] of panels.entries()) {
        const entry = pairs[position];
        if (!entry || pairs.filter((other) => other === entry).length !== 1) continue;
        if (!hooks.current()) return result;
        await hooks.revalidate();
        if (!hooks.current()) return result;
        await fill(panel, entry, position + 1);
        completed++;
      }
      if (completed < Math.max(panels.length, wanted.length))
        result.notes.push(`history:${kind}:present`);
      if (leftCount) result.notes.push(`history:${kind}:left:${leftCount}`);
      continue;
    }
    let added = 0;
    for (const [position, entry] of wanted.entries()) {
      if (!hooks.current()) return result;
      await hooks.revalidate();
      if (!hooks.current()) return result;
      let panel = workdayPanels(section)[position];
      if (!panel) {
        const buttons = add();
        const button = buttons[0];
        if (
          buttons.length !== 1 ||
          !(button instanceof view.HTMLElement) ||
          !isActionable(button, view)
        ) {
          result.notes.push(`history:${kind}:add`);
          break;
        }
        const before = workdayPanels(section).length;
        if (hooks.reveal) await hooks.reveal(button);
        button.click();
        const end = Date.now() + 3_000;
        while (workdayPanels(section).length <= before && Date.now() < end && hooks.current())
          await hooks.wait(50);
        panel = workdayPanels(section)[position];
        if (!panel || panelHolds(panel)) {
          result.notes.push(`history:${kind}:add`);
          break;
        }
      }
      await fill(panel, entry, position + 1);
      added++;
    }
    if (added) result.notes.push(`history:${kind}:added:${added}`);
    if (leftCount) result.notes.push(`history:${kind}:left:${leftCount}`);
  }
  return result;
}

/** The panel's own heading as the page shows it ("Work Experience 1"), else a plain fallback. */
function panelLabel(panel: Element, kind: HistoryKind, number: number) {
  const id = panel.getAttribute("aria-labelledby");
  const text = (id ? panel.ownerDocument.getElementById(id)?.textContent : "")
    ?.replace(/\s+/gu, " ")
    .trim();
  return text || `${kind === "work" ? "Work Experience" : "Education"} ${number}`;
}
