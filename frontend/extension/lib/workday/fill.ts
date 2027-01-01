import { type PacketValue, packetAnswer } from "@ai-job-apply/ats-sdk/plan";
import { isActionable, isOverlayChoice } from "../actionable";
import { RUN_BUDGET_MS } from "../execution-budget";
import { buildFillPlan } from "../fill-plan";
import type { ApplicationInspection, FillAuthority } from "../providers/types";
import { selectWorkdayOption, workdayDropdownEmpty, workdayDropdownShows } from "./dropdown";
import { LONG_LABEL, workdayDropdownSelector, workdayOptionLabel } from "./inspect";
import {
  type PromptChoice,
  phoneCodeCountry,
  pickWorkdayPrompt,
  workdayCountryForms,
  workdayPromptAnswered,
} from "./prompt";

const unavailable = () => new Error("WorkdayFillUnavailable");
export const workdayAdapterId = "workday-application-v1";

type View = Window & typeof globalThis;

/** The control must be one the candidate could use; a click target is also hit-tested. */
export function requireActionable(control: Element, view: View, click = false) {
  if (click && isOverlayChoice(control, view)) {
    control.scrollIntoView?.({ block: "center", inline: "nearest" });
  }
  if (!isActionable(control, view, { hitTest: click })) throw unavailable();
}

const isDropdown = (control: Element | undefined): control is HTMLButtonElement =>
  control?.matches(workdayDropdownSelector) === true;

/**
 * Whether `option` is the one chosen answer: the label a dropdown shows, or the one checked radio
 * of a group. Answers yes or no only.
 */
export function workdaySelectionWritten(controls: readonly Element[], option: string): boolean {
  const view = controls[0]?.ownerDocument.defaultView;
  const first = controls[0];
  if (!view || !first) return false;
  if (isDropdown(first)) return controls.length === 1 && workdayDropdownShows(first, option);
  if (controls.length < 2) return false;
  const labels = controls.map(workdayOptionLabel);
  if (labels.filter((label) => label === option).length !== 1) return false;
  const chosen: number[] = [];
  controls.forEach((control, index) => {
    if (control instanceof view.HTMLInputElement && control.type === "radio" && control.checked)
      chosen.push(index);
  });
  return chosen.length === 1 && labels[chosen[0] ?? -1] === option;
}

/** Clicks the one radio whose label is exactly `option`. The caller verifies what was written. */
export function chooseRadio(
  controls: readonly Element[],
  options: readonly string[],
  option: string,
  view: View,
) {
  const index = options.indexOf(option);
  const control = controls[index];
  if (
    index < 0 ||
    options.filter((candidate) => candidate === option).length !== 1 ||
    controls.length !== options.length ||
    !(control instanceof view.HTMLInputElement) ||
    control.type !== "radio"
  )
    throw unavailable();
  requireActionable(control, view, true);
  control.click();
}

/** The words an approved answer is on the page: Yes and No for a boolean, the text otherwise. */
function wantedText(entry: PacketValue | undefined): string {
  if (!entry || entry.needsUserAction) return "";
  if (typeof entry.value === "boolean") return entry.value ? "Yes" : "No";
  return typeof entry.value === "string" ? entry.value.trim() : "";
}

/**
 * The phone number as Workday's own box takes it: without the country code, which Workday asks for
 * in a question of its own and refuses inside the number. Only a code that is plainly marked (a
 * leading + and a separator after it, or +1 before ten digits) is taken off; anything else is
 * written as saved.
 */
/**
 * A saved LinkedIn address in the form Workday's LinkedIn box accepts: `https://www.linkedin.com/`
 * and the same path. Workday refused a shorter form on 2026-12-16. Anything else is written as saved.
 */
export function workdayLinkedInUrl(saved: string): string {
  const match = /^(?:https?:\/\/)?(?:[a-z]{2,3}\.)?linkedin\.com(\/\S*)?$/iu.exec(saved.trim());
  return match ? `https://www.linkedin.com${match[1] ?? "/"}` : saved;
}

export function workdayPhoneNumber(saved: string): string {
  const text = saved.trim();
  const marked = /^\+\d{1,3}[\s.-]+(\S.*)$/u.exec(text);
  if (marked?.[1]) return marked[1].trim();
  const northAmerican = /^\+1(\d{10})$/u.exec(text.replace(/[\s.()-]/gu, ""));
  if (northAmerican?.[1]) return northAmerican[1];
  return text;
}

type HouseAnswer =
  | { kind: "radio"; key: string; option: string }
  | {
      kind: "prompt";
      key: string;
      /** The acceptable answers in order, each with the note it leaves. */
      choices: readonly (PromptChoice & {
        note: string;
        /** Text for a box the page shows after the pick. */
        detail?: string;
      })[];
    };

/** Where the candidate heard of the job: through this product. */
const HEARD_THROUGH = "applydash.ai";

/**
 * The owner's standing answers for three Workday questions (ADR-063 amendment 2026-12-11), by the
 * question's own name on the page. They apply only in a build that carries the owner's Workday
 * authorization, which is the only kind of build that fills Workday at all.
 */
function houseAnswer(
  field: { name: string; label: string; type: string; options: readonly string[] },
  values: ReadonlyMap<string, PacketValue>,
): HouseAnswer | undefined {
  // A question is named by its own id on the page, with or without its section before it
  // ("source" or "source--source"); the two widgets are also known by their usual wording.
  const name = field.name.toLowerCase().split("--").pop() ?? "";
  const label = field.label.toLowerCase().replace(/[\s*?:]+$/u, "");
  if (name === "candidateispreviousworker" && field.type === "radio")
    return { kind: "radio", key: "workday.previous_worker", option: "No" };
  if (field.type !== "unknown") return undefined;
  if (name === "source" || label === "how did you hear about us")
    return {
      kind: "prompt",
      key: "workday.source",
      // Workday then Job Alert; else Other, with this product named in the box it shows; else the
      // one row that names Workday (its own site first).
      choices: [
        {
          // The owner's first answer: the Workday group, then Job Alert inside it.
          note: "workday.source_job_alert",
          wanted: (row) => row === "workday",
          inside: [(row) => row === "job alert"],
          search: "Workday",
        },
        {
          note: "workday.source",
          wanted: (row) => row === "other",
          search: "Other",
          detail: HEARD_THROUGH,
        },
        { note: "workday.source_workday", wanted: (row) => row === "workday", search: "Workday" },
        {
          note: "workday.source_workday",
          wanted: (row) => /\bworkday\b/u.test(row) && /\b(?:website|site|careers?)\b/u.test(row),
          search: "Workday",
        },
        {
          note: "workday.source_workday",
          wanted: (row) => /\bworkday\b/u.test(row),
          search: "Workday",
        },
      ],
    };
  if (name === "countryphonecode" || /\bphone code$/u.test(label)) {
    const country = wantedText(values.get("contact.address.country"));
    const { search, forms } = workdayCountryForms(country);
    if (forms.length === 0) return undefined;
    return {
      kind: "prompt",
      key: "workday.phone_code",
      choices: [
        {
          note: "workday.phone_code",
          wanted: (row) => forms.includes(phoneCodeCountry(row)),
          search,
        },
      ],
    };
  }
  return undefined;
}

/** Writes the detail into the one empty text box the page shows for the same question. */
function writeFollowUp(entry: Element, view: View, text: string) {
  const own = entry.getAttribute("data-automation-id") ?? "";
  const stem = own.split("--")[0] ?? "";
  if (!stem.startsWith("formField-")) return;
  const boxes = Array.from(entry.ownerDocument.querySelectorAll(`[data-automation-id^="${stem}"]`))
    .filter((other) => other !== entry && !other.contains(entry) && !entry.contains(other))
    .flatMap((other) => Array.from(other.querySelectorAll('input[type="text"], textarea')))
    .filter(
      (box): box is HTMLInputElement | HTMLTextAreaElement =>
        (box instanceof view.HTMLInputElement || box instanceof view.HTMLTextAreaElement) &&
        box.value.trim() === "" &&
        isActionable(box, view, { hitTest: false }),
    );
  const box = boxes[0];
  if (boxes.length !== 1 || !box) return;
  const prototype =
    box instanceof view.HTMLTextAreaElement
      ? view.HTMLTextAreaElement.prototype
      : view.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(box, text);
  for (const event of ["input", "change"])
    box.dispatchEvent(new view.Event(event, { bubbles: true }));
  box.dispatchEvent(new view.FocusEvent("focusout", { bubbles: true }));
}

/** Internal adapter primitive. Caller must supply fresh owning approval checks, never page data. */
export async function fillWorkdayFields(
  inspection: ApplicationInspection,
  packet: readonly PacketValue[],
  authority: FillAuthority,
): Promise<{
  filled: readonly string[];
  selected: readonly string[];
  /** `halt:<where>:<field key>` for the first field that could not be filled. Never a value. */
  notes: readonly string[];
  reviewRequired: boolean;
}> {
  const filled: string[] = [];
  const selected: string[] = [];
  const notes: string[] = [];
  // Where the field being filled is, for a note when it stops: a fixed word, never page content.
  let where = "start";
  let key = "";
  const halted = () => {
    if (!notes.some((note) => note.startsWith("halt:")))
      notes.push(`halt:${where}:${key.replace(/[^a-z0-9_.-]/gu, "").slice(0, 50) || "none"}`);
  };
  const deadline = authority.deadline;
  const current = () =>
    !authority.signal.aborted &&
    Number.isFinite(deadline) &&
    Date.now() < deadline &&
    deadline <= Date.now() + (authority.maximumMs ?? RUN_BUDGET_MS) &&
    authority.registry.status(workdayAdapterId, authority.variantId, new Date()).mode ===
      "autofill";
  if (!current()) return { filled, selected, notes, reviewRequired: true };
  const values = new Map(packet.map((entry) => [entry.fieldKey, entry]));
  const plan = buildFillPlan(inspection.form, structuredClone(packet), {
    resume: false,
    coverLetter: false,
  });
  // A label this long is a paragraph: a saved answer matched to words somewhere inside it may not
  // answer what it asks. Those questions are never filled from the packet.
  const long = new Set(
    inspection.form.fields
      .filter((field) => field.label.length > LONG_LABEL)
      .map((field) => field.ref),
  );
  let rejectWait: (() => void) | undefined;
  const stopped = new Promise<never>((_, reject) => {
    rejectWait = () => reject(unavailable());
  });
  // A stopped run that never awaited `stopped` must not leave an unhandled rejection.
  void stopped.catch(() => undefined);
  const abort = () => rejectWait?.();
  const timer = setTimeout(abort, Math.max(0, deadline - Date.now()));
  authority.signal.addEventListener("abort", abort, { once: true });
  if (authority.signal.aborted) abort();
  const hooks = {
    current,
    wait: (ms: number) =>
      Promise.race([new Promise<void>((resolve) => setTimeout(resolve, ms)), stopped]),
  };
  /** Proves the approval again and returns the question's live controls, brought into view. */
  const prepare = async (ref: string, fieldKey: string) => {
    key = fieldKey;
    where = "proof";
    authority.onField?.(fieldKey, ref);
    await Promise.race([authority.revalidateApproval(), stopped]);
    if (!current()) throw unavailable();
    where = "read";
    const controls = inspection.resolve(ref);
    const field = inspection.form.fields.find((candidate) => candidate.ref === ref);
    const view = controls[0]?.ownerDocument.defaultView as View | null;
    if (!field || !view || controls.length === 0) throw unavailable();
    if (authority.reveal && controls[0]) {
      where = "reveal";
      await Promise.race([authority.reveal(controls[0]), stopped]);
      if (!current()) throw unavailable();
      inspection.resolve(ref);
    }
    where = "control";
    return { controls, field, view };
  };
  /**
   * One field failed. The run goes on to the next field when the step is still the one that was
   * read; when it is not (the page changed under the fill), it stops and says so, and the caller
   * reads the step again. A stopped run never goes on.
   */
  const goOn = (ref: string): boolean => {
    halted();
    if (!current()) return false;
    try {
      inspection.resolve(ref);
      return true;
    } catch {
      return false;
    }
  };
  try {
    for (const action of plan.actions) {
      if ((action.kind !== "fill" && action.kind !== "select") || long.has(action.ref)) continue;
      try {
        const { controls, field, view } = await prepare(action.ref, action.fieldKey);
        let matchesApproved: () => boolean;
        let eventTarget: Element | undefined;
        if (action.kind === "select") {
          // Only a radio group lists its options in the page; a dropdown is handled below.
          const option = action.option;
          // Never over what the candidate, or Workday from their own account, already chose.
          if (
            controls.some((control) => control instanceof view.HTMLInputElement && control.checked)
          ) {
            authority.onFilled?.(action.ref);
            continue;
          }
          chooseRadio(controls, field.options, option, view);
          matchesApproved = () => workdaySelectionWritten(controls, option);
        } else {
          const control = controls[0];
          if (controls.length !== 1 || !control) throw unavailable();
          requireActionable(control, view);
          if (
            !(
              control instanceof view.HTMLTextAreaElement ||
              control instanceof view.HTMLInputElement
            )
          )
            throw unavailable();
          if (control instanceof view.HTMLInputElement && control.type === "checkbox") {
            const value = action.value;
            // A box that only says "I have one" is not where an approved text goes.
            if (typeof value !== "boolean") continue;
            if (control.checked !== value) {
              requireActionable(control, view, true);
              control.click();
            }
            matchesApproved = () => control.checked === value;
          } else {
            if (field.type === "file") throw unavailable();
            // Never over what the candidate, or Workday from their own account, already entered.
            if (control.value.trim() !== "") {
              // Answered already: shown as done, and never counted as written by this run.
              authority.onFilled?.(action.ref);
              continue;
            }
            const text =
              action.fieldKey === "contact.phone"
                ? workdayPhoneNumber(String(action.value))
                : action.fieldKey === "links.linkedin"
                  ? workdayLinkedInUrl(String(action.value))
                  : String(action.value);
            const prototype =
              control instanceof view.HTMLTextAreaElement
                ? view.HTMLTextAreaElement.prototype
                : view.HTMLInputElement.prototype;
            // The native setter, so a framework that tracks the value sees a real change.
            Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(control, text);
            matchesApproved = () => control.value === text;
            eventTarget = control;
          }
        }
        filled.push(action.ref);
        if (action.kind === "select") selected.push(action.ref);
        const requireWritten = () => {
          if (!matchesApproved()) throw unavailable();
        };
        where = "write";
        requireWritten();
        if (eventTarget) {
          where = "event";
          for (const event of ["input", "change"]) {
            if (!current()) throw unavailable();
            inspection.resolve(action.ref);
            requireWritten();
            eventTarget.dispatchEvent(new view.Event(event, { bubbles: true }));
          }
          // The page validates a field when focus leaves it.
          eventTarget.dispatchEvent(new view.FocusEvent("blur"));
          eventTarget.dispatchEvent(new view.FocusEvent("focusout", { bubbles: true }));
        }
        where = "after";
        inspection.resolve(action.ref);
        if (!current()) throw unavailable();
        requireWritten();
        authority.onFilled?.(action.ref);
      } catch (error) {
        if (authority.throwOnFailure) throw error;
        if (!goOn(action.ref)) return { filled, selected, notes, reviewRequired: true };
      }
    }
    // Dropdowns: the planner cannot match an option it was not shown, so it hands these back with
    // the answer's key. Each is opened and set only on one exact option, else left as it was found.
    for (const action of plan.actions) {
      if (action.kind !== "require_user" || action.reason !== "option_not_found") continue;
      if (!action.fieldKey || action.fieldKey.startsWith("job.salary") || long.has(action.ref))
        continue;
      const question = inspection.form.fields.find((field) => field.ref === action.ref);
      const saved = question && packetAnswer(question, action.fieldKey, values);
      const wanted = wantedText(saved === "not_settled" ? undefined : saved);
      if (!wanted) continue;
      try {
        const { controls, view } = await prepare(action.ref, action.fieldKey);
        const control = controls[0];
        if (controls.length !== 1 || !isDropdown(control) || !workdayDropdownEmpty(control))
          continue;
        requireActionable(control, view, true);
        where = "dropdown";
        const chosen = await selectWorkdayOption(control, view, wanted, hooks, (why) => {
          // Left as it was found; the note says at which point, for the next fix.
          where = `dropdown-${why}`;
          halted();
          authority.onLeft?.(action.ref);
        });
        if (!current()) throw unavailable();
        // Choosing may show further questions; then the step is no longer the one that was read.
        where = "after";
        inspection.resolve(action.ref);
        if (chosen !== undefined) {
          selected.push(action.ref);
          authority.onFilled?.(action.ref);
        }
      } catch (error) {
        if (authority.throwOnFailure) throw error;
        if (!goOn(action.ref)) return { filled, selected, notes, reviewRequired: true };
      }
    }
    // The owner's standing answers (ADR-063 amendment 2026-12-11) for three questions no saved
    // answer covers. Each is set only where the page holds nothing yet, and is named in a note.
    // The radio first: a list left open by a search-and-pick question must not keep it from its answer.
    const houseFields = inspection.form.fields
      .map((field) => ({ field, house: houseAnswer(field, values) }))
      .sort((a, b) => Number(a.house?.kind !== "radio") - Number(b.house?.kind !== "radio"));
    for (const { field, house } of houseFields) {
      if (!house) continue;
      try {
        const { controls, view } = await prepare(field.ref, house.key);
        let note = house.key;
        const entry = controls[0];
        if (!entry) continue;
        if (house.kind === "radio") {
          if (
            controls.some((control) => control instanceof view.HTMLInputElement && control.checked)
          ) {
            // Answered already: shown as done, never changed.
            authority.onFilled?.(field.ref);
            continue;
          }
          where = "house-radio";
          chooseRadio(controls, field.options, house.option, view);
          if (!workdaySelectionWritten(controls, house.option)) throw unavailable();
        } else {
          if (workdayPromptAnswered(entry)) {
            authority.onFilled?.(field.ref);
            continue;
          }
          where = "house-prompt";
          const picked = await pickWorkdayPrompt(entry, view, house.choices, hooks, (why) => {
            where = `prompt-${why}`;
            halted();
            authority.onLeft?.(field.ref);
          });
          if (!current()) throw unavailable();
          const choice = house.choices[picked];
          if (!choice) continue;
          if (choice.detail) {
            // Choosing may show one more box for the detail; it is answered when it is empty.
            await hooks.wait(600);
            if (!current()) throw unavailable();
            writeFollowUp(entry, view, choice.detail);
          }
          note = choice.note;
        }
        selected.push(field.ref);
        notes.push(`assumed:${note}`);
        authority.onFilled?.(field.ref);
      } catch (error) {
        if (authority.throwOnFailure) throw error;
        if (!goOn(field.ref)) return { filled, selected, notes, reviewRequired: true };
      }
    }
    return {
      filled,
      selected,
      notes,
      reviewRequired:
        plan.requiresTakeover || plan.actions.some((action) => action.kind === "require_user"),
    };
  } catch {
    if (authority.throwOnFailure) throw unavailable();
    halted();
    // Partial effects require review. Never replay or restore a previous value automatically.
    return { filled, selected, notes, reviewRequired: true };
  } finally {
    clearTimeout(timer);
    authority.signal.removeEventListener("abort", abort);
  }
}
