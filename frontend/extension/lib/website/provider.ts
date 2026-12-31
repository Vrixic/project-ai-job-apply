import type { ApplicationProvider, ListedUpload } from "../providers/types";
import { sameWebsiteApplication, websiteIdentity } from "./address";
import {
  chooseWebsiteAnswer,
  unchosen,
  websiteAnsweredChoice,
  websiteSelectionWritten,
  websiteUnansweredChoice,
} from "./choice";
import { emptyText, fillWebsiteFields, guardSubmit, websiteAdapterId } from "./fill";
import {
  buttonText,
  credentialsShown,
  inspectWebsiteApplication,
  isDropdown,
  readWebsiteForm,
  surfaceOf,
  type WebsiteForm,
  websiteChallengePresent,
} from "./inspect";
import { containsDeep, deepElements, parentOf, type View, visible } from "./page";
import { websiteExecutionProfile, websiteVariantId } from "./profiles";

const unavailable = () => Error("WebsiteExecutionUnavailable");
/** The one step code: every page of an unknown website is handled the same way. */
const PAGE = "website";
const FILE_NAME = /[\p{L}\p{N}_()-]{2,}(?:[ .][\p{L}\p{N}_()-]+)*\.(?:pdf|docx?)\b/giu;

/** The files the page names beside one upload, wherever it draws them. */
function listedBeside(control: Element): ListedUpload[] {
  let node = parentOf(control);
  for (let level = 0; node && level < 5; level++, node = parentOf(node)) {
    const holder = node;
    if (holder.matches("form, body, main")) break;
    if (
      deepElements(holder).some(
        (element) =>
          element !== control &&
          element.matches("input:not([type='hidden']), textarea, select") &&
          surfaceOf(element) !== undefined,
      )
    )
      break;
    const names = new Set((holder.textContent ?? "").match(FILE_NAME) ?? []);
    if (names.size) return [...names].map((name) => ({ name, failed: false, list: holder }));
  }
  return [];
}

function controlsSatisfied(controls: readonly Element[], required: boolean): boolean {
  const first = controls[0];
  const view = first?.ownerDocument.defaultView as View | null;
  if (!first || !view) return false;
  if (isDropdown(first)) return !required || !unchosen(controls);
  if (first instanceof view.HTMLSelectElement) return !required || !unchosen(controls);
  if (first instanceof view.HTMLTextAreaElement)
    return first.validity.valid && (!required || !emptyText(first));
  if (!(first instanceof view.HTMLInputElement)) return !required;
  if (first.type === "radio" || first.type === "checkbox") return !required || !unchosen(controls);
  if (first.type === "file")
    return !required || (first.files?.length ?? 0) > 0 || listedBeside(first).length > 0;
  return first.validity.valid && (!required || !emptyText(first));
}

function formOf(document: Document): WebsiteForm {
  const form = readWebsiteForm(document);
  if (!form) throw unavailable();
  return form;
}

/**
 * Which page of the application is on screen. A question an answer reveals does not make another
 * page; a page whose questions are mostly other ones does.
 */
const pages = new WeakMap<Document, { key: number; address: string; names: Set<string> }>();
function pageKey(document: Document, form: WebsiteForm): string {
  const names = new Set(form.questions.map(({ field }) => `${field.name}|${field.label}`));
  const known = pages.get(document);
  const address = document.location.pathname;
  const shared = known ? [...names].filter((name) => known.names.has(name)).length : 0;
  const same =
    known !== undefined &&
    known.address === address &&
    shared * 2 >= Math.min(known.names.size, names.size);
  const key = same ? known.key : (known?.key ?? 0) + 1;
  pages.set(document, { key, address, names });
  return `${PAGE}:${key}`;
}

const MOVES_ON = /^(?:save\s*(?:and|&)\s*)?(?:next|continue|proceed|go\s+on)\b/iu;

/**
 * The general filler (ADR-071): any public website that no tailored reader knows. It fills the
 * page on screen for the candidate's review. It never presses a button that sends or moves on, so
 * the candidate goes to the next page and submits, and the outcome is theirs to record.
 */
export const websiteProvider: ApplicationProvider = {
  id: "website",
  adapterId: websiteAdapterId,
  variantId: websiteVariantId,
  candidateSubmits: true,
  identity: websiteIdentity,
  challengePresent: websiteChallengePresent,
  inspect: inspectWebsiteApplication,
  fill: fillWebsiteFields,
  selectionWritten: websiteSelectionWritten,
  root: (document) => formOf(document).root,
  // Which button submits is not known on an unknown website, so none is ever named.
  submitControl() {
    throw unavailable();
  },
  rootValid: (root) =>
    formOf(root.ownerDocument).questions.every(({ field, controls }) =>
      controlsSatisfied(controls, field.required),
    ),
  controlsSatisfied,
  attachmentAccepted: (root, fileName) =>
    deepElements(root).some(
      (element) =>
        (element.matches("input[type='file']") &&
          Array.from((element as HTMLInputElement).files ?? []).some(
            (file) => file.name === fileName,
          )) ||
        (element.childElementCount === 0 &&
          (element.textContent ?? "").includes(fileName) &&
          visible(element)),
    ),
  steps: {
    current(document) {
      const form = readWebsiteForm(document);
      if (form) return { key: pageKey(document, form), kind: "fill", code: PAGE };
      return credentialsShown(document)
        ? { key: `sign_in:${document.location.pathname}`, kind: "candidate", code: "sign_in" }
        : undefined;
    },
    sameApplication: sameWebsiteApplication,
    advance(document) {
      const form = readWebsiteForm(document);
      if (!form) return undefined;
      const open = form.questions.filter(
        ({ field, controls }) => field.required && !controlsSatisfied(controls, true),
      );
      return {
        open: open.length,
        names: open.map(({ field }) => field.label || "A question the page does not name"),
        controls: open.flatMap(({ controls }) => {
          const shown = controls[0] && surfaceOf(controls[0]);
          return shown ? [shown] : [];
        }),
      };
    },
    last(document) {
      const form = readWebsiteForm(document);
      return (
        form !== undefined &&
        !deepElements(document).some(
          (element) =>
            element.matches(
              "button, input[type='submit'], input[type='button'], [role='button']",
            ) &&
            MOVES_ON.test(buttonText(element)) &&
            (containsDeep(form.root, element) || form.root === document.body) &&
            visible(element),
        )
      );
    },
    choices: {
      pages: [PAGE],
      unanswered: websiteUnansweredChoice,
      async choose(inspection, ref, option, given, hooks) {
        const document = inspection.resolve(ref)[0]?.ownerDocument;
        const release = document && guardSubmit(document);
        try {
          return await chooseWebsiteAnswer(inspection, ref, option, given, hooks);
        } finally {
          release?.();
        }
      },
      answered: websiteAnsweredChoice,
    },
    uploadSurface: surfaceOf,
    uploads: (_document, control) => (control ? listedBeside(control) : []),
  },
  // No unknown website is known to confirm an application, so none is ever reported as sent. The
  // candidate says whether they submitted.
  submission: {
    samePosting: () => false,
    submitControls: () => [],
    confirmationUrl: () => false,
    accepted: () => false,
  },
  profile: websiteExecutionProfile,
};
