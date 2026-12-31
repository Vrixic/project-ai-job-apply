import { interactiveCaptchaPresent } from "@ai-job-apply/ats-sdk/extract";

type FormField = ApplicationInspection["form"]["fields"][number];

import { mapFormFields } from "@ai-job-apply/ats-sdk/mapping";
import { formStructureDigestInput } from "@ai-job-apply/ats-sdk/observed-form";
import type { ApplicationInspection } from "../providers/types";
import { applicationAddress, sameWebsiteApplication, websiteIdentity } from "./address";
import {
  choiceLabel,
  cleanLabel,
  closestDeep,
  containsDeep,
  deepElements,
  groupText,
  labelsOf,
  markedRequired,
  parentOf,
  questionText,
  textOf,
  type View,
  visible,
} from "./page";

/**
 * Reads the one application form a page of an unknown website shows (ADR-071), from standard form
 * semantics only: labels, legends, ARIA and the text around a control. It never enters a frame and
 * never reads what is entered. Structure was tried on public forms of several systems on
 * 2026-12-30; nothing here names any of them.
 */
const refused = () => new Error("WebsiteInspectionUnavailable");
const MAXIMUM_FIELDS = 200;
const MAXIMUM_OPTIONS = 300;

const OUTSIDE_FORM =
  "header, nav, footer, [role='search'], [role='navigation'], [role='banner'], [role='contentinfo'], [id*='cookie' i], [class*='cookie' i], [id*='onetrust' i], [id*='cybot' i]";
const DROPDOWN =
  "[role='combobox'], button[aria-haspopup='listbox'], [role='button'][aria-haspopup='listbox'], input[aria-autocomplete='list']";
/** The country list beside a phone number is part of the number, not a question. */
const PHONE_COUNTRY =
  /\b(?:calling|dial(?:ling|ing)?|phone|area)\s+code\b|\bcountry\s+(?:code|for)\b/iu;
const LIST_CONTROL = "[role='listbox'], [role='menu'], [role='dialog'][class*='country' i]";
const UNSET_OPTION = /^(?:-+|\u2014+|\.{3}|…)?\s*(?:(?:please\s+)?(?:select|choose|pick)\b.*)?$/iu;
/** Never answered for the candidate: consents, signatures, identity, money and credentials. */
export const CANDIDATE_ONLY =
  /\b(?:consent|i\s+agree|agree\s+(?:to|that|with)|certify|attest|acknowledge\w*|declare|signature|sign\s+here|initials|terms\s+(?:of|and|&)|privacy|gdpr|background\s+check|credit\s+check|drug\s+test|social\s+security|ssn|national\s+(?:id|insurance)|passport|driver'?s?\s+licen[cs]e|(?:credit|debit)\s+card|card\s+number|cvv|cvc|iban|bank|routing\s+number|password|passcode|one[\s-]time\s+code|verification\s+code|captcha|date\s+of\s+birth|birth\s*date|true\s+and\s+(?:correct|accurate|complete))\b|\bconfirm\b.*\b(?:true|accurate|correct|truthful)\b/iu;

export interface WebsiteQuestion {
  field: FormField;
  controls: readonly Element[];
}
export interface WebsiteForm {
  /** The element that holds the form's questions. */
  root: Element;
  questions: readonly WebsiteQuestion[];
}

const viewOf = (document: Document): View => {
  const view = document.defaultView;
  if (!view) throw refused();
  return view as View;
};

const shownText = (element: Element | undefined) => cleanLabel(textOf(element));
const FILE_BUTTON =
  /^(?:upload|attach|add|choose|select)\s+(?:(?:your|a)\s+)?(?:resume|cv|resume\s*\/\s*cv|cv\s*\/\s*resume|curriculum\s+vitae)$/iu;

/**
 * The visible "Upload Resume" button of the form's only file input, when the page hides that input
 * and draws the button somewhere else. With a second file input it would be a guess.
 */
export function resumeButtonOf(control: Element): Element | undefined {
  const root = closestDeep(control, "form, [role='form']");
  if (!root) return undefined;
  const elements = deepElements(root);
  if (elements.filter((element) => element.matches("input[type='file']")).length !== 1)
    return undefined;
  const buttons = elements.filter(
    (element) =>
      element.matches("button, a, [role='button']") &&
      FILE_BUTTON.test(
        shownText(element)
          .normalize("NFKD")
          .replace(/\p{M}+/gu, ""),
      ) &&
      visible(element),
  );
  return buttons.length === 1 ? buttons[0] : undefined;
}

/** What a person presses for a control: itself, or the drawn choice or button laid around it. */
export function surfaceOf(control: Element): Element | undefined {
  if (visible(control)) return control;
  const view = control.ownerDocument.defaultView as View | null;
  if (!view || !(control instanceof view.HTMLInputElement)) return undefined;
  if (!["radio", "checkbox", "file"].includes(control.type)) return undefined;
  const label = labelsOf(control).find(visible);
  if (label) return label;
  if (control.type !== "file") {
    const drawn = closestDeep(control, "[role='radio'], [role='checkbox'], [role='switch']");
    return drawn && visible(drawn) ? drawn : undefined;
  }
  // A file button or drop zone that stands around this one upload and no other question.
  let node = parentOf(control);
  for (let level = 0; node && level < 5; level++, node = parentOf(node)) {
    if (node.matches("form, body, main")) break;
    const other = deepElements(node).some(
      (element) =>
        element !== control &&
        element.matches("input:not([type='hidden']), textarea, select") &&
        visible(element),
    );
    if (other) break;
    // Hidden notes (an error waiting to be shown) are no button.
    if (visible(node) && textOf(node) !== "") return node;
  }
  return resumeButtonOf(control);
}

export const isDropdown = (control: Element | undefined): control is HTMLElement =>
  control?.matches(DROPDOWN) === true;

function isQuestionControl(element: Element, view: View): boolean {
  if (element.closest(OUTSIDE_FORM) && !element.closest("form")?.querySelector("input[type=file]"))
    return false;
  if (closestDeep(element, LIST_CONTROL)) return false;
  if (element.matches(":disabled") || element.getAttribute("aria-disabled") === "true")
    return false;
  if (isDropdown(element)) {
    if (PHONE_COUNTRY.test(element.getAttribute("aria-label") ?? "")) return false;
    // A wrapper that holds its own search box is counted once, by that box.
    if (element.querySelector(`input${"[role='combobox']"}`)) return false;
    return visible(element);
  }
  if (element instanceof view.HTMLInputElement) {
    if (
      ["hidden", "submit", "button", "reset", "image", "search", "password", "range"].includes(
        element.type,
      ) ||
      element.readOnly ||
      element.autocomplete.startsWith("cc-") ||
      element.autocomplete === "one-time-code"
    )
      return false;
    return surfaceOf(element) !== undefined;
  }
  if (element instanceof view.HTMLTextAreaElement)
    return !element.readOnly && !/captcha/iu.test(element.name) && visible(element);
  return element instanceof view.HTMLSelectElement && visible(element);
}

const requiredBy = (element: Element | null) =>
  element !== null &&
  (element.hasAttribute("required") || element.getAttribute("aria-required") === "true");

/** The options of a native list, without its "Select…" entry. */
export function listedOptions(select: HTMLSelectElement): HTMLOptionElement[] {
  return Array.from(select.options).filter(
    (option) =>
      option.value !== "" &&
      !option.disabled &&
      !UNSET_OPTION.test((option.textContent ?? "").trim()),
  );
}

export const optionText = (option: Element) =>
  (option.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 200);

function describe(controls: Element[], all: readonly Element[], view: View): WebsiteQuestion {
  const first = controls[0] as Element;
  const choices =
    first instanceof view.HTMLInputElement &&
    (first.type === "radio" || (first.type === "checkbox" && controls.length > 1));
  const upload = first instanceof view.HTMLInputElement && first.type === "file";
  const raw = choices
    ? groupText(controls, all)
    : questionText(first, all) || (upload ? shownText(resumeButtonOf(first)) : "");
  const required =
    markedRequired(raw) ||
    controls.some(requiredBy) ||
    (choices && requiredBy(closestDeep(first, "fieldset, [role='radiogroup'], [role='group']")));
  let type: FormField["type"] = "unknown";
  let options: string[] = [];
  if (isDropdown(first)) type = "select";
  else if (first instanceof view.HTMLTextAreaElement) type = "textarea";
  else if (first instanceof view.HTMLSelectElement) {
    type = first.multiple ? "unknown" : "select";
    options = listedOptions(first).map(optionText);
  } else if (first instanceof view.HTMLInputElement) {
    if (choices) {
      // Several answers may apply: the planner leaves such a group, and it is asked box by box.
      type = first.type === "radio" ? "radio" : "unknown";
      options = controls.map(choiceLabel);
    } else if (["text", "email", "tel", "url"].includes(first.type)) type = "text";
    else if (["checkbox", "file", "date", "number"].includes(first.type))
      type = first.type as FormField["type"];
  }
  if (options.length > MAXIMUM_OPTIONS) throw refused();
  return {
    field: {
      ref: "",
      label: cleanLabel(raw).slice(0, 1000),
      name: (first.getAttribute("name") || first.id || "").slice(0, 300),
      type,
      required,
      options,
    },
    controls,
  };
}

/** The questions of one form, in page order: radios and checkboxes of one name are one question. */
function questionsOf(controls: readonly Element[], view: View): WebsiteQuestion[] {
  const groups: Element[][] = [];
  const byKey = new Map<string, Element[]>();
  for (const control of controls) {
    const input = control instanceof view.HTMLInputElement ? control : undefined;
    let key: string | undefined;
    if (input?.type === "radio" || input?.type === "checkbox") {
      const box = closestDeep(input, "fieldset, [role='radiogroup'], [role='group']");
      if (input.name) key = `${input.type}:${input.name}`;
      else if (box)
        key = `${input.type}:#${controls.findIndex((other) => containsDeep(box, other))}`;
    }
    const known = key && byKey.get(key);
    if (known) known.push(control);
    else {
      const group = [control];
      groups.push(group);
      if (key) byKey.set(key, group);
    }
  }
  if (groups.length > MAXIMUM_FIELDS) throw refused();
  return groups.map((group, index) => {
    const question = describe(group, controls, view);
    question.field.ref = `f${index}`;
    return question;
  });
}

const SUBMITS = /\b(?:apply|application|submit|send|continue|next)\b/iu;
const isButton = (element: Element) =>
  element.matches("button, input[type='submit'], input[type='button'], [role='button']");
export const buttonText = (button: Element) =>
  (
    (button as HTMLInputElement).value ||
    button.textContent ||
    button.getAttribute("aria-label") ||
    ""
  )
    .replace(/\s+/gu, " ")
    .trim();

const IDENTITY = new Set([
  "identity.legal_name.first",
  "identity.legal_name.last",
  "identity.legal_name.full",
  "contact.email",
  "contact.phone",
]);

/**
 * How surely these questions are an application form: an upload for the resume with the
 * applicant's own details, those details under a button that applies, or questions at an address
 * that says it is an application. A newsletter box, a search or a sign-in is none of them.
 */
function weight(
  root: Element,
  questions: readonly WebsiteQuestion[],
  elements: readonly Element[],
  address: string,
): number {
  const keys = mapFormFields({
    fields: questions.map(({ field }) => field),
    challengePresent: false,
    labelsOnly: true,
  }).map((mapping) => mapping.fieldKey);
  const details = keys.filter((key) => key !== null && IDENTITY.has(key)).length;
  const upload = questions.some(({ field }) => field.type === "file");
  const labelled = questions.filter(({ field }) => field.label).length;
  if (upload && details >= 1) return 3;
  const applies = elements.some(
    (element) =>
      isButton(element) && containsDeep(root, element) && SUBMITS.test(buttonText(element)),
  );
  if (details >= 2 && labelled >= 3 && (applies || applicationAddress(address))) return 2;
  return labelled >= 1 && applies && applicationAddress(address) ? 1 : 0;
}

/** A sign-in or new account on screen: the candidate's own, always. */
export function credentialsShown(document: Document): boolean {
  return deepElements(document).some(
    (element) =>
      element.matches("input[type='password'], input[autocomplete='one-time-code']") &&
      visible(element),
  );
}

/** The one application form the page shows, or undefined. Two equal ones are never chosen between. */
export function readWebsiteForm(document: Document): WebsiteForm | undefined {
  const view = viewOf(document);
  const elements = deepElements(document);
  if (elements.some((element) => element.matches("input[type='password']") && visible(element)))
    return undefined;
  const groups = new Map<Element, Element[]>();
  for (const element of elements) {
    if (
      !element.matches(`input, textarea, select, ${DROPDOWN}`) ||
      !isQuestionControl(element, view)
    )
      continue;
    const root = closestDeep(element, "form, [role='form']") ?? document.body;
    const group = groups.get(root);
    if (group) group.push(element);
    else groups.set(root, [element]);
  }
  let best: { form: WebsiteForm; weight: number } | undefined;
  let equal = false;
  for (const [root, controls] of groups) {
    const questions = questionsOf(controls, view);
    const sure = weight(root, questions, elements, document.location.href);
    if (!sure) continue;
    if (!best || sure > best.weight) {
      best = { form: { root, questions }, weight: sure };
      equal = false;
    } else if (sure === best.weight) equal = true;
  }
  return equal ? undefined : best?.form;
}

/** A visible challenge, or a credential prompt. An idle badge or hidden frame is neither. */
export function websiteChallengePresent(document: Document): boolean {
  if (credentialsShown(document)) return true;
  const frames = Array.from(
    document.querySelectorAll(
      "iframe[src*='hcaptcha'], iframe[src*='recaptcha'], iframe[src*='turnstile'], .cf-turnstile",
    ),
  );
  if (frames.some((frame) => !frame.closest(".grecaptcha-badge") && visible(frame))) return true;
  // Without a layout nothing can be told to be hidden, so the stricter reading holds.
  return (
    document.documentElement.getClientRects().length === 0 && interactiveCaptchaPresent(document)
  );
}

export const modelOf = (form: WebsiteForm, document: Document): ApplicationInspection["form"] => ({
  fields: form.questions.map(({ field }) => field),
  challengePresent: websiteChallengePresent(document),
  labelsOnly: true,
});

/**
 * One reading of the form. A handle stays good while its own controls are the ones that were read
 * and still shown, so an answer that reveals another question does not stop the fill; the run
 * reads the page again afterwards.
 */
export function inspectWebsiteApplication(
  document: Document,
  expectedUrl: string,
): ApplicationInspection {
  const identity = websiteIdentity(expectedUrl);
  const view = document.defaultView;
  if (
    !identity ||
    !view ||
    view.top !== view ||
    !sameWebsiteApplication(expectedUrl, document.location.href)
  )
    throw refused();
  const read = readWebsiteForm(document);
  if (!read) throw refused();
  const form = modelOf(read, document);
  const handles = new Map(
    read.questions.map(({ field, controls }) => [field.ref, Object.freeze([...controls])] as const),
  );
  const address = document.location.href;
  return {
    identity,
    form,
    structure: formStructureDigestInput(form),
    resolve(ref) {
      const controls = handles.get(ref);
      if (
        !controls ||
        document.location.href !== address ||
        controls.some(
          (control) => !containsDeep(read.root, control) || surfaceOf(control) === undefined,
        )
      )
        throw refused();
      return controls;
    },
    dispose() {
      handles.clear();
    },
  };
}
