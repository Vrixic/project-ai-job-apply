import type { ApplicationInspection, StepQuestion } from "../providers/types";
import {
  type DropdownHooks,
  listWorkdayOptions,
  selectWorkdayOption,
  workdayDropdownEmpty,
} from "./dropdown";
import { chooseRadio, requireActionable, workdaySelectionWritten } from "./fill";
import { workdayDropdownSelector, workdayOptionLabel } from "./inspect";

/**
 * The employer's own questions on a Workday page, for AI-chosen answers (ADR-061, ADR-063). Their
 * shapes were read from Workday's public page script (2026-12-22): one answer is a dropdown whose
 * list exists only while it is open, several answers are a group of checkboxes, and a number is a
 * plain text box that keeps digits only and is saved when it loses focus.
 */

type View = Window & typeof globalThis;
const viewOf = (control: Element | undefined) =>
  (control?.ownerDocument.defaultView ?? undefined) as View | undefined;

/** "How many years ..." is a choice among whole numbers. The last one is never written. */
const YEARS = Array.from({ length: 11 }, (_, index) => String(index));
const MORE_YEARS = "More than 10";
const ASKS_YEARS = /\byears?\b/iu;

function checkboxes(controls: readonly Element[], view: View): HTMLInputElement[] | undefined {
  const boxes = controls.filter(
    (control): control is HTMLInputElement =>
      control instanceof view.HTMLInputElement && control.type === "checkbox",
  );
  return boxes.length > 0 && boxes.length === controls.length ? boxes : undefined;
}

/** One required question with no answer and what may be chosen for it; undefined for any other. */
export async function workdayUnansweredChoice(
  inspection: ApplicationInspection,
  ref: string,
  hooks: DropdownHooks,
): Promise<StepQuestion | undefined> {
  const field = inspection.form.fields.find((candidate) => candidate.ref === ref);
  if (!field?.required) return undefined;
  const controls = inspection.resolve(ref);
  const control = controls[0];
  const view = viewOf(control);
  if (!view || !control) return undefined;
  if (field.type === "radio")
    return controls.some((radio) => radio instanceof view.HTMLInputElement && radio.checked)
      ? undefined
      : { answers: "one", options: field.options };
  const boxes = checkboxes(controls, view);
  if (boxes)
    // One box on its own is a consent or a statement to sign: always the candidate's.
    return boxes.length < 2 || boxes.some((box) => box.checked)
      ? undefined
      : { answers: "several", options: boxes.map(workdayOptionLabel) };
  if (controls.length !== 1) return undefined;
  if (control instanceof view.HTMLButtonElement && control.matches(workdayDropdownSelector)) {
    if (!workdayDropdownEmpty(control)) return undefined;
    const options = await listWorkdayOptions(control, view, hooks);
    return options ? { answers: "one", options } : undefined;
  }
  return field.type === "text" &&
    control instanceof view.HTMLInputElement &&
    control.value.trim() === "" &&
    ASKS_YEARS.test(field.label)
    ? { answers: "one", options: [...YEARS, MORE_YEARS] }
    : undefined;
}

/**
 * The one answer a required dropdown or radio question shows, to be offered for saving once the
 * candidate gave it. Undefined for any other kind of question, and while a list is open.
 */
export function workdayAnsweredChoice(
  inspection: ApplicationInspection,
  ref: string,
): string | undefined {
  const field = inspection.form.fields.find((candidate) => candidate.ref === ref);
  const controls = inspection.resolve(ref);
  const control = controls[0];
  const view = viewOf(control);
  if (!field?.required || !view || !control) return undefined;
  let answer = "";
  if (field.type === "radio") {
    const chosen = controls.filter(
      (radio) => radio instanceof view.HTMLInputElement && radio.checked,
    );
    if (chosen.length === 1 && chosen[0]) answer = workdayOptionLabel(chosen[0]);
  } else if (
    controls.length === 1 &&
    control instanceof view.HTMLButtonElement &&
    control.matches(workdayDropdownSelector) &&
    !workdayDropdownEmpty(control) &&
    control.getAttribute("aria-expanded") !== "true"
  )
    answer = control.textContent ?? "";
  answer = answer.replace(/\s+/gu, " ").trim();
  return answer && answer.length <= 200 ? answer : undefined;
}

/**
 * Chooses one option of a question that holds no answer but the ones this run gave it (`given`,
 * for a question with several answers). Answers whether the page now shows it.
 */
export async function chooseWorkdayOption(
  inspection: ApplicationInspection,
  ref: string,
  option: string,
  given: readonly string[],
  hooks: DropdownHooks,
): Promise<boolean> {
  const field = inspection.form.fields.find((candidate) => candidate.ref === ref);
  const controls = inspection.resolve(ref);
  const control = controls[0];
  const view = viewOf(control);
  if (!field?.required || !view || !control) return false;
  if (field.type === "radio") {
    if (controls.some((radio) => radio instanceof view.HTMLInputElement && radio.checked))
      return false;
    chooseRadio(controls, field.options, option, view);
    return workdaySelectionWritten(controls, option);
  }
  const boxes = checkboxes(controls, view);
  if (boxes) {
    const checked = boxes.filter((box) => box.checked).map(workdayOptionLabel);
    const matches = boxes.filter((box) => workdayOptionLabel(box) === option);
    const box = matches[0];
    if (
      matches.length !== 1 ||
      !box ||
      box.checked ||
      checked.length !== given.length ||
      checked.some((label) => !given.includes(label))
    )
      return false;
    requireActionable(box, view, true);
    box.click();
    await hooks.wait(50);
    // The page may draw its boxes again; the question is read afresh rather than trusted.
    const after = inspection.resolve(ref);
    return after.some(
      (now) =>
        now instanceof view.HTMLInputElement && now.checked && workdayOptionLabel(now) === option,
    );
  }
  if (controls.length !== 1) return false;
  if (control instanceof view.HTMLButtonElement && control.matches(workdayDropdownSelector))
    return (
      workdayDropdownEmpty(control) &&
      (await selectWorkdayOption(control, view, option, hooks)) !== undefined
    );
  if (
    !(control instanceof view.HTMLInputElement) ||
    field.type !== "text" ||
    control.value.trim() !== "" ||
    !YEARS.includes(option)
  )
    return false;
  requireActionable(control, view);
  Object.getOwnPropertyDescriptor(view.HTMLInputElement.prototype, "value")?.set?.call(
    control,
    option,
  );
  for (const event of ["input", "change"])
    control.dispatchEvent(new view.Event(event, { bubbles: true }));
  control.dispatchEvent(new view.FocusEvent("focusout", { bubbles: true }));
  return control.value === option;
}
