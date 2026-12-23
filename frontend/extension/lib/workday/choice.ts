import type { ApplicationInspection } from "../providers/types";
import {
  type DropdownHooks,
  listWorkdayOptions,
  selectWorkdayOption,
  workdayDropdownEmpty,
} from "./dropdown";
import { chooseRadio, workdaySelectionWritten } from "./fill";
import { workdayDropdownSelector } from "./inspect";

/**
 * Single-choice questions on a Workday page for AI-chosen answers (ADR-061, ADR-063): a radio group
 * or a dropdown. A dropdown lists its options only while it is open, so an empty one is opened,
 * read and closed again. A question that holds an answer is never opened and never changed.
 */

function unanswered(controls: readonly Element[], type: string): boolean {
  const view = controls[0]?.ownerDocument.defaultView;
  if (!view) return false;
  if (type === "radio")
    return controls.every(
      (control) => control instanceof view.HTMLInputElement && !control.checked,
    );
  return (
    type === "select" &&
    controls.length === 1 &&
    controls[0]?.matches(workdayDropdownSelector) === true &&
    workdayDropdownEmpty(controls[0])
  );
}

/** The option labels of one required question with no answer, or undefined when it is not one. */
export async function workdayUnansweredChoice(
  inspection: ApplicationInspection,
  ref: string,
  hooks: DropdownHooks,
): Promise<readonly string[] | undefined> {
  const field = inspection.form.fields.find((candidate) => candidate.ref === ref);
  if (!field?.required) return undefined;
  const controls = inspection.resolve(ref);
  if (!unanswered(controls, field.type)) return undefined;
  if (field.type === "radio") return field.options;
  const view = controls[0]?.ownerDocument.defaultView as (Window & typeof globalThis) | null;
  const control = controls[0];
  if (!view || !(control instanceof view.HTMLButtonElement)) return undefined;
  return await listWorkdayOptions(control, view, hooks);
}

/** Chooses one option of a question that is still unanswered; whether the page now shows it. */
export async function chooseWorkdayOption(
  inspection: ApplicationInspection,
  ref: string,
  option: string,
  hooks: DropdownHooks,
): Promise<boolean> {
  const field = inspection.form.fields.find((candidate) => candidate.ref === ref);
  const controls = inspection.resolve(ref);
  const view = controls[0]?.ownerDocument.defaultView as (Window & typeof globalThis) | null;
  const control = controls[0];
  if (!field?.required || !view || !control || !unanswered(controls, field.type)) return false;
  if (field.type === "radio") {
    chooseRadio(controls, field.options, option, view);
    return workdaySelectionWritten(controls, option);
  }
  if (!(control instanceof view.HTMLButtonElement)) return false;
  return (await selectWorkdayOption(control, view, option, hooks)) !== undefined;
}
