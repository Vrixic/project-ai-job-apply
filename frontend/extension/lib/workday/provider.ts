import { workdayPosting } from "@ai-job-apply/ats-sdk/workday-url";
import { shownElement } from "../providers/shown";
import type { ApplicationProvider, ListedUpload } from "../providers/types";
import { chooseWorkdayOption, workdayAnsweredChoice, workdayUnansweredChoice } from "./choice";
import { fillWorkdayDetails } from "./details";
import { workdayDropdownEmpty } from "./dropdown";
import { fillWorkdayFields, workdayAdapterId, workdaySelectionWritten } from "./fill";
import { dateUnanswered, fillWorkdayHistory } from "./history";
import {
  describeWorkdayEntry,
  inspectWorkdayApplication,
  startWorkdayApplication,
  workdayApplicationIdentity,
  workdayChallengePresent,
  workdayDropdownSelector,
  workdayEntrySelector,
  workdayFooterSelector,
  workdayNextControl,
  workdaySameApplication,
  workdayStep,
  workdayStepRefused,
  workdayUploadSelector,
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

/** A numbered panel of a repeating section (Work Experience 1, ...). */
const REPEATED = '[role="group"][aria-labelledby$="-panel"]';
const ALERT = '[data-automation-id="inputAlert"], [aria-invalid="true"]';

/**
 * Required questions of the step on screen that the extension can read and that have no answer.
 * A widget it cannot read (a search box, a repeating section) is not counted: Workday
 * itself says whether it is answered when the step is left. Emptiness only, never a value.
 * `names` are the employer's words for them, and for any question the page marks as wrong.
 */
function openQuestions(root: Element): { open: number; names: string[]; controls: Element[] } {
  const view = root.ownerDocument.defaultView;
  const names: string[] = [];
  const controls: Element[] = [];
  let open = 0;
  if (!view) return { open, names, controls };
  for (const entry of Array.from(root.querySelectorAll(workdayEntrySelector))) {
    if (entry.parentElement?.closest(workdayEntrySelector)) continue;
    const described = describeWorkdayEntry(entry);
    const first = described.controls[0];
    const readable =
      first !== undefined &&
      (first.matches(workdayDropdownSelector) ||
        first instanceof view.HTMLInputElement ||
        first instanceof view.HTMLSelectElement ||
        first instanceof view.HTMLTextAreaElement);
    // An upload shows what it took in a list beside it, which only the run that attached it reads.
    const date = !entry.closest(REPEATED) && dateUnanswered(entry, view);
    const unanswered =
      described.field.required &&
      (date ||
        (readable &&
          described.field.type !== "file" &&
          !controlsSatisfied(described.controls, true)));
    if (unanswered) open++;
    if (unanswered || entry.querySelector(ALERT)) {
      names.push(described.field.label);
      controls.push((date ? entry.querySelector("input") : first) ?? entry);
    }
  }
  return { open, names, controls };
}

/** The files Workday lists as taken, each with its name, whether it failed, and its delete button. */
function listedUploads(root: Element): ListedUpload[] {
  return Array.from(root.querySelectorAll('[data-automation-id="file-upload-item"]')).map(
    (item) => {
      const name = item.querySelector('[data-automation-id="file-upload-item-name"]') ?? item;
      const remove = item.querySelector<HTMLElement>('[data-automation-id="delete-file"]');
      return {
        name: (name.textContent ?? "").trim(),
        failed: item.querySelector('[data-automation-id="file-upload-failed"]') !== null,
        list: item.parentElement,
        ...(remove ? { remove } : {}),
      };
    },
  );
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
  // Submit is the candidate's to press. The run presses only the button that moves to the next
  // step, and never on the last step (ADR-063 amendment 2026-12-11).
  candidateSubmits: true,
  identity: workdayApplicationIdentity,
  challengePresent: workdayChallengePresent,
  inspect: (document, expectedUrl) => inspectWorkdayApplication(document, expectedUrl),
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
    return listedUploads(root).some((upload) => !upload.failed && upload.name.includes(fileName));
  },
  steps: {
    current(document) {
      const step = workdayStep(document);
      return step
        ? {
            key: step.key,
            kind: step.kind,
            code: step.code,
            name: step.name,
            index: step.index,
            total: step.total,
          }
        : undefined;
    },
    sameApplication: workdaySameApplication,
    start: startWorkdayApplication,
    advance(document) {
      const step = workdayStep(document);
      // Sign-in and Review are never moved on from: the first is the candidate's, the last submits.
      if (!step || step.kind === "end" || step.code === "sign_in") return undefined;
      let read: ReturnType<typeof openQuestions>;
      try {
        read = openQuestions(step.root);
      } catch {
        // A step that cannot be read is not moved on from.
        return { open: 0 };
      }
      const control = workdayNextControl(document);
      return control ? { ...read, control } : read;
    },
    advanceRefused: workdayStepRefused,
    async history(document, packet, hooks, onEntry) {
      // Only My Experience has these sections; another page is not missing them.
      if (workdayStep(document)?.code !== "my_experience") return { notes: [] };
      const result = await fillWorkdayHistory(stepRoot(document), packet, hooks, (entry) =>
        onEntry({ id: `${entry.kind}:${entry.index}`, label: entry.label, status: entry.status }),
      );
      return { notes: result.notes };
    },
    details: fillWorkdayDetails,
    // The disability form is signed by the candidate: nothing on it is proposed, but the run waits
    // for it like the other two.
    resumes: ["application_questions", "voluntary_disclosures", "self_identify"],
    choices: {
      // The employer's own questions.
      pages: ["application_questions"],
      // Sensitive ones: only the candidate's saved answers, each confirmed by them.
      proposed: {
        pages: ["voluntary_disclosures"],
        inspect: (document, expectedUrl) => inspectWorkdayApplication(document, expectedUrl, true),
      },
      unanswered: workdayUnansweredChoice,
      choose: chooseWorkdayOption,
      answered: workdayAnsweredChoice,
    },
    uploadSurface(control) {
      // The file input is never shown; the candidate uses the button or the drop zone around it.
      const zone = control.closest('[data-automation-id="file-upload-drop-zone"]');
      return (
        zone ??
        control.parentElement?.querySelector('[data-automation-id="select-files"]') ??
        undefined
      );
    },
    uploads(document, control) {
      const step = workdayStep(document);
      if (step?.kind !== "fill") return [];
      const root = step.root;
      if (!control) return listedUploads(root);
      // The list stands beside the drop zone, inside the upload's own question or section.
      const bound =
        control.closest('[data-automation-id^="formField-"], [role="group"]') ?? undefined;
      for (let at = control.parentElement; at && root.contains(at); at = at.parentElement) {
        if (at.querySelectorAll(workdayUploadSelector).length > 1) break;
        const listed = listedUploads(at);
        if (listed.length || at === bound) return listed;
      }
      return [];
    },
  },
  // After Submit on Review, Workday moves to the site's `/jobTasks/completed/application` page and
  // says "Application Submitted" (public reports of two independent projects, read 2026-12-23; not
  // seen by this project yet). That address names no posting, so it counts only after a press of
  // Submit on this posting's own Review step in the same tab. In another language, or with other
  // words, the candidate records the outcome.
  submission: {
    samePosting: workdaySameApplication,
    submitControls: (document) =>
      workdayStep(document)?.kind === "end"
        ? Array.from(document.querySelectorAll(workdayFooterSelector))
        : [],
    confirmationUrl(employerUrl, currentUrl) {
      const posting = workdayPosting(employerUrl);
      try {
        const current = new URL(currentUrl);
        if (!posting || current.origin !== posting.origin || current.username || current.password)
          return false;
        const path = current.pathname.split("/").filter(Boolean);
        if (path[0] !== posting.site) path.shift();
        return path.join("/") === `${posting.site}/jobTasks/completed/application`;
      } catch {
        return false;
      }
    },
    accepted: (document) =>
      workdayStep(document) === undefined &&
      Array.from(document.querySelectorAll("h1, h2, h3, h4, p, span, div")).some(
        (node) =>
          node.childElementCount === 0 &&
          /^application submitted[.!]?$/iu.test((node.textContent ?? "").trim()) &&
          shownElement(node),
      ),
  },
  profile: workdayExecutionProfile,
};
