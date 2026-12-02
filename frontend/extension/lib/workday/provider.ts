import type { ApplicationProvider } from "../providers/types";
import { workdayDropdownEmpty } from "./dropdown";
import { fillWorkdayFields, workdayAdapterId, workdaySelectionWritten } from "./fill";
import {
  describeWorkdayEntry,
  inspectWorkdayApplication,
  workdayApplicationIdentity,
  workdayChallengePresent,
  workdayDropdownSelector,
  workdayEntrySelector,
  workdaySameApplication,
  workdayStep,
} from "./inspect";
import { workdayExecutionProfile, workdayVariantId } from "./profiles";

const unavailable = () => Error("WorkdayExecutionUnavailable");

function controlsSatisfied(controls: readonly Element[], required: boolean): boolean {
  const view = controls[0]?.ownerDocument.defaultView;
  const first = controls[0];
  if (!view || !first) return false;
  // A dropdown is answered once it carries a value. Its choice is never read.
  if (first.matches(workdayDropdownSelector)) return !required || !workdayDropdownEmpty(first);
  // A widget the extension cannot read: only a not-required one can be assumed fine.
  if (
    !(
      first instanceof view.HTMLInputElement ||
      first instanceof view.HTMLSelectElement ||
      first instanceof view.HTMLTextAreaElement
    )
  )
    return !required;
  for (const control of controls) {
    if (
      (control instanceof view.HTMLInputElement || control instanceof view.HTMLTextAreaElement) &&
      !control.validity.valid
    )
      return false;
  }
  if (!required) return true;
  if (first instanceof view.HTMLInputElement) {
    if (first.type === "radio" || first.type === "checkbox")
      return controls.some(
        (control) => control instanceof view.HTMLInputElement && control.checked,
      );
    // Workday clears its upload input once it has taken a file; the list beside it shows it.
    if (first.type === "file") return (first.files?.length ?? 0) > 0;
  }
  return first.value.trim() !== "";
}

/** The step on screen, which must be one the extension fills. */
function stepRoot(document: Document): Element {
  const step = workdayStep(document);
  if (step?.kind !== "fill") throw unavailable();
  return step.root;
}

export const workdayProvider: ApplicationProvider = {
  id: "workday",
  adapterId: workdayAdapterId,
  variantId: workdayVariantId,
  // Every button that moves between steps or submits is the candidate's to press (ADR-063).
  candidateSubmits: true,
  identity: workdayApplicationIdentity,
  challengePresent: workdayChallengePresent,
  inspect: inspectWorkdayApplication,
  fill: fillWorkdayFields,
  selectionWritten: workdaySelectionWritten,
  root: stepRoot,
  submitControl(root, profile) {
    const view = root.ownerDocument.defaultView;
    const buttons = root.ownerDocument.querySelectorAll(profile.submitSelector);
    const button = buttons[0];
    if (!view || buttons.length !== 1 || !(button instanceof view.HTMLButtonElement))
      throw unavailable();
    return button;
  },
  rootValid(root) {
    for (const entry of Array.from(root.querySelectorAll(workdayEntrySelector))) {
      if (entry.parentElement?.closest(workdayEntrySelector)) continue;
      const described = describeWorkdayEntry(entry);
      if (!controlsSatisfied(described.controls, described.field.required)) return false;
    }
    return true;
  },
  controlsSatisfied,
  attachmentAccepted(root, fileName) {
    // Workday lists each file it has taken beside the upload control, by name.
    return Array.from(root.querySelectorAll('[data-automation-id="file-upload-item"]')).some(
      (item) => (item.textContent ?? "").includes(fileName),
    );
  },
  steps: {
    current(document) {
      const step = workdayStep(document);
      return step ? { key: step.key, kind: step.kind } : undefined;
    },
    sameApplication: workdaySameApplication,
    uploadSurface(control) {
      // The file input is never shown; the candidate uses the button or the drop zone around it.
      const zone = control.closest('[data-automation-id="file-upload-drop-zone"]');
      return (
        zone ??
        control.parentElement?.querySelector('[data-automation-id="select-files"]') ??
        undefined
      );
    },
  },
  profile: workdayExecutionProfile,
};
