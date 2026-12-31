import { listedForms } from "@ai-job-apply/ats-sdk/saved-answers";
import type { ApplicationInspection, StepQuestion } from "../providers/types";
import { CANDIDATE_ONLY, isDropdown, listedOptions, optionText, surfaceOf } from "./inspect";
import {
  choiceLabel,
  controlledBy,
  deepElements,
  labelsOf,
  parentOf,
  textOf,
  type View,
  visible,
} from "./page";

/** Choices on an unknown website (ADR-071): only one exact option, and only where none is chosen. */
export interface ChoiceHooks {
  current(): boolean;
  wait(ms: number): Promise<void>;
}

export const plain = (text: string | null | undefined) =>
  (text ?? "")
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/[‘’ʼ`´]/gu, "'")
    .replace(/\s+/gu, " ")
    .trim()
    .toLowerCase();

const PLACEHOLDER =
  /^(?:-+|\.{3}|…)?\s*(?:(?:please\s+)?(?:select|choose|pick|search|start typing|type to)\b.*)?$/iu;

/** What a dropdown shows as its answer; empty while it shows only its placeholder. */
export function dropdownAnswer(control: Element): string {
  const view = control.ownerDocument.defaultView as View | null;
  if (!view) return "";
  const settled = (text: string) => (PLACEHOLDER.test(text) ? "" : text);
  if (control instanceof view.HTMLInputElement) {
    if (control.value.trim()) return settled(control.value.trim());
    // Many dropdowns draw the chosen answer beside an empty search box.
    const skip = labelsOf(control);
    const placeholder = plain(control.placeholder);
    let node = parentOf(control);
    for (let level = 0; node && level < 3; level++, node = parentOf(node)) {
      if (
        node.matches("form, fieldset, body") ||
        skip.some((label) => node?.contains(label)) ||
        deepElements(node).filter((element) =>
          element.matches("input:not([type='hidden']), select, textarea"),
        ).length > 2
      )
        return "";
      const text = textOf(node);
      if (text) return plain(text) === placeholder ? "" : settled(text);
    }
    return "";
  }
  return settled((control.textContent ?? "").replace(/\s+/gu, " ").trim());
}

/** A press that could send a form, or leave the page, is never made. */
export function safeToPress(target: Element): boolean {
  const view = target.ownerDocument.defaultView as View | null;
  if (!view) return false;
  for (let node: Element | null = target; node; node = parentOf(node)) {
    if (node.matches("a[href], [type='submit'], [type='image'], [type='reset']")) return false;
    if (node instanceof view.HTMLButtonElement && node.type === "submit") return false;
  }
  return true;
}

function press(target: Element, view: View) {
  const box = target.getBoundingClientRect();
  const init = {
    bubbles: true,
    cancelable: true,
    composed: true,
    button: 0,
    clientX: box.left + box.width / 2,
    clientY: box.top + box.height / 2,
  };
  const pointer = (name: string, buttons: number) => {
    if (typeof view.PointerEvent === "function")
      target.dispatchEvent(
        new view.PointerEvent(name, { ...init, buttons, pointerType: "mouse", isPrimary: true }),
      );
  };
  pointer("pointerdown", 1);
  target.dispatchEvent(new view.MouseEvent("mousedown", { ...init, buttons: 1 }));
  if (target.matches("input, button, [tabindex]")) (target as HTMLElement).focus();
  pointer("pointerup", 0);
  target.dispatchEvent(new view.MouseEvent("mouseup", init));
  (target as HTMLElement).click();
}

/** Opens a dropdown, hands its options to `act`, and leaves it closed. */
async function withOptions<T>(
  control: HTMLElement,
  hooks: ChoiceHooks,
  search: string | undefined,
  act: (options: readonly Element[]) => Promise<T | undefined>,
): Promise<T | undefined> {
  const view = control.ownerDocument.defaultView as View | null;
  if (!view || !visible(control) || !safeToPress(control) || !hooks.current()) return undefined;
  const lists = () =>
    deepElements(control.ownerDocument).filter(
      (element) => element.matches("[role='listbox']") && visible(element),
    );
  const before = new Set(lists());
  const options = () => {
    const own = controlledBy(control).filter(visible);
    // Without a named list, only one that this press brought up is this dropdown's.
    const opened = own.length ? own : lists().filter((list) => !before.has(list));
    return opened.length === 1
      ? deepElements(opened[0] as Element).filter(
          (element) =>
            element.matches("[role='option']") &&
            element.getAttribute("aria-disabled") !== "true" &&
            visible(element),
        )
      : [];
  };
  const until = async (ms: number) => {
    const end = Date.now() + ms;
    while (!options().length && Date.now() < end && hooks.current()) await hooks.wait(80);
  };
  const input = control instanceof view.HTMLInputElement ? control : undefined;
  const type = (text: string) => {
    Object.getOwnPropertyDescriptor(view.HTMLInputElement.prototype, "value")?.set?.call(
      input,
      text,
    );
    input?.dispatchEvent(new view.Event("input", { bubbles: true, composed: true }));
  };
  const had = input?.value ?? "";
  press(control, view);
  let result: T | undefined;
  try {
    await until(1_200);
    if (hooks.current()) result = await act(options());
    if (result === undefined && search && input && hooks.current()) {
      type(search);
      await hooks.wait(700);
      await until(2_500);
      if (hooks.current()) result = await act(options());
    }
  } finally {
    if (result === undefined && input && input.value !== had) type(had);
    if (options().length)
      control.dispatchEvent(
        new view.KeyboardEvent("keydown", {
          key: "Escape",
          code: "Escape",
          bubbles: true,
          composed: true,
        }),
      );
    control.blur();
  }
  return result;
}

/** Chooses the one option that is exactly one of `wanted`, and proves that the dropdown shows it. */
export async function chooseInDropdown(
  control: HTMLElement,
  wanted: readonly string[],
  hooks: ChoiceHooks,
): Promise<string | undefined> {
  if (dropdownAnswer(control) !== "") return undefined;
  const view = control.ownerDocument.defaultView as View;
  const chosen = await withOptions(control, hooks, wanted[0], async (options) => {
    for (const form of wanted) {
      const matches = options.filter((option) => plain(optionText(option)) === plain(form));
      if (matches.length > 1) return undefined;
      const option = matches[0];
      if (!option) continue;
      if (!safeToPress(option)) return undefined;
      const label = optionText(option);
      press(option, view);
      return label;
    }
    return undefined;
  });
  if (chosen === undefined) return undefined;
  const end = Date.now() + 1_500;
  while (plain(dropdownAnswer(control)) !== plain(chosen) && Date.now() < end && hooks.current())
    await hooks.wait(80);
  return plain(dropdownAnswer(control)) === plain(chosen) ? chosen : undefined;
}

/** Whether exactly this option is the chosen one. */
export function websiteSelectionWritten(controls: readonly Element[], option: string): boolean {
  const first = controls[0];
  const view = first?.ownerDocument.defaultView as View | null;
  if (!first || !view) return false;
  if (isDropdown(first)) return plain(dropdownAnswer(first)) === plain(option);
  if (first instanceof view.HTMLSelectElement)
    return (
      first.selectedOptions.length === 1 &&
      plain(optionText(first.selectedOptions[0] as Element)) === plain(option)
    );
  const checked = controls.filter(
    (control) => control instanceof view.HTMLInputElement && control.checked,
  );
  return checked.length === 1 && plain(choiceLabel(checked[0] as Element)) === plain(option);
}

/** Presses a radio or checkbox through the control itself, where a person could press it too. */
export function tick(control: Element, view: View): boolean {
  const surface = surfaceOf(control);
  if (!(control instanceof view.HTMLInputElement) || !surface || !safeToPress(surface))
    return false;
  if (!control.checked) control.click();
  return control.checked;
}

/** Whether nothing is chosen yet in a choice question. */
export function unchosen(controls: readonly Element[]): boolean {
  const first = controls[0];
  const view = first?.ownerDocument.defaultView as View | null;
  if (!first || !view) return false;
  if (isDropdown(first)) return dropdownAnswer(first) === "";
  if (first instanceof view.HTMLSelectElement)
    return !listedOptions(first).some((option) => option.selected);
  return !controls.some((control) => control instanceof view.HTMLInputElement && control.checked);
}

/** Chooses `option` in a question that has no answer, and answers whether the page shows it. */
export async function chooseWebsiteOption(
  controls: readonly Element[],
  forms: readonly string[],
  hooks: ChoiceHooks,
): Promise<string | undefined> {
  const first = controls[0];
  const view = first?.ownerDocument.defaultView as View | null;
  if (!first || !view || !hooks.current() || !unchosen(controls)) return undefined;
  if (isDropdown(first)) return chooseInDropdown(first, forms, hooks);
  const list = first instanceof view.HTMLSelectElement ? first : undefined;
  const items: Element[] = list ? listedOptions(list) : [...controls];
  const label = (item: Element) => (list ? optionText(item) : choiceLabel(item));
  for (const form of forms) {
    const matches = items.filter((item) => plain(label(item)) === plain(form));
    if (matches.length > 1) return undefined;
    const item = matches[0];
    if (!item) continue;
    const chosen = label(item);
    if (list) {
      if (list.multiple || !visible(list)) return undefined;
      Object.getOwnPropertyDescriptor(view.HTMLSelectElement.prototype, "value")?.set?.call(
        list,
        (item as HTMLOptionElement).value,
      );
      for (const event of ["input", "change"])
        list.dispatchEvent(new view.Event(event, { bubbles: true, composed: true }));
    } else if (!tick(item, view)) return undefined;
    await hooks.wait(120);
    return websiteSelectionWritten(controls, chosen) ? chosen : undefined;
  }
  return undefined;
}

export const formsOf = (fieldKey: string, value: string) => listedForms(fieldKey, value);

/** A required choice question without an answer, for a saved answer or AI to settle (ADR-061). */
export async function websiteUnansweredChoice(
  inspection: ApplicationInspection,
  ref: string,
  hooks: ChoiceHooks,
): Promise<StepQuestion | undefined> {
  const field = inspection.form.fields.find((candidate) => candidate.ref === ref);
  const controls = inspection.resolve(ref);
  const first = controls[0];
  if (!field?.required || !first || !field.label || CANDIDATE_ONLY.test(field.label))
    return undefined;
  if (field.type === "unknown")
    return controls.length > 1 && unchosen(controls)
      ? { answers: "several", options: field.options }
      : undefined;
  if ((field.type !== "radio" && field.type !== "select") || !unchosen(controls)) return undefined;
  if (!isDropdown(first)) return { answers: "one", options: field.options };
  const options = await withOptions(first, hooks, undefined, async (listed) =>
    listed.length ? listed.map(optionText) : undefined,
  );
  return options ? { answers: "one", options } : undefined;
}

export async function chooseWebsiteAnswer(
  inspection: ApplicationInspection,
  ref: string,
  option: string,
  given: readonly string[],
  hooks: ChoiceHooks,
): Promise<boolean> {
  const field = inspection.form.fields.find((candidate) => candidate.ref === ref);
  const controls = inspection.resolve(ref);
  const view = controls[0]?.ownerDocument.defaultView as View | null;
  if (!field || !view || CANDIDATE_ONLY.test(field.label)) return false;
  if (field.type !== "unknown")
    return (await chooseWebsiteOption(controls, [option], hooks)) !== undefined;
  const ticked = controls.filter(
    (control) => control instanceof view.HTMLInputElement && control.checked,
  );
  // Only beside this run's own answers, never beside the candidate's.
  if (ticked.some((control) => !given.includes(choiceLabel(control)))) return false;
  const matches = controls.filter((control) => plain(choiceLabel(control)) === plain(option));
  return matches.length === 1 && hooks.current() && tick(matches[0] as Element, view);
}

/** The one answer a single-choice question shows. */
export function websiteAnsweredChoice(
  inspection: ApplicationInspection,
  ref: string,
): string | undefined {
  const field = inspection.form.fields.find((candidate) => candidate.ref === ref);
  const controls = inspection.resolve(ref);
  const first = controls[0];
  const view = first?.ownerDocument.defaultView as View | null;
  if (!field || !first || !view || (field.type !== "radio" && field.type !== "select"))
    return undefined;
  if (CANDIDATE_ONLY.test(field.label) || unchosen(controls)) return undefined;
  if (isDropdown(first)) return dropdownAnswer(first);
  if (first instanceof view.HTMLSelectElement)
    return first.selectedOptions[0] ? optionText(first.selectedOptions[0]) : undefined;
  const chosen = controls.find(
    (control) => control instanceof view.HTMLInputElement && control.checked,
  );
  return chosen ? choiceLabel(chosen) : undefined;
}
