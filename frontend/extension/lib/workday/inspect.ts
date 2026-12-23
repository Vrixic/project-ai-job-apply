import { formStructureDigestInput } from "@ai-job-apply/ats-sdk/observed-form";
import { sameWorkdayPosting, workdayPosting } from "@ai-job-apply/ats-sdk/workday-url";
import type { ApplicationInspection } from "../providers/types";

/**
 * Workday candidate sites (`<tenant>.wd<n>.myworkdayjobs.com`), the "apply flow" pages (ADR-063).
 *
 * One document holds every step of an application inside `[data-automation-id="applyFlowPage"]`:
 * a progress bar and the step on screen. Each step has its own container, and each question is a
 * `formField-<input id>` wrapper holding a `label` (or a `legend`) and the control. A required
 * question's label ends with a star that is hidden from screen readers.
 *
 * The shell, the progress bar and the sign-in step were read on a public posting on 2026-12-01.
 * The names of the step containers, the field wrapper, the dropdown and the upload control come
 * from the site's public page script. No step after sign-in was observed, so this is not provider
 * fixture acceptance, and a build cannot act on Workday without the owner's evidence (D4-012).
 */
export const workdayShellSelector = '[data-automation-id="applyFlowPage"]';
export const workdayEntrySelector = '[data-automation-id^="formField-"]';
export const workdayUploadSelector =
  'input[type="file"][data-automation-id="file-upload-input-ref"]';
export const workdayDropdownSelector = 'button[aria-haspopup="listbox"]';

const MAX_ENTRIES = 150;
const MAX_OPTIONS = 50;
const MAX_TEXT = 300;
/** A question longer than this is a paragraph, common among an employer's own questions. */
export const LONG_LABEL = 300;
/** Question and option text is read up to this length; the rest of a longer one is cut off. */
const MAX_LABEL = 4_000;
const MAXIMUM_NODES = 20_000;
const CREDENTIAL_PROMPT = 'input[autocomplete="one-time-code"], input[type="password"]';
const CHALLENGE_FRAME =
  'iframe[src*="hcaptcha"], iframe[src*="recaptcha"], iframe[src*="turnstile"], .cf-turnstile';
const refused = () => new Error("WorkdayInspectionUnavailable");

/**
 * What the extension does on each step, and the short code a note names it by. A step that is not
 * listed is never filled, and neither is anything on the steps that ask sensitive questions: on
 * Voluntary Disclosures an answer is only proposed, and chosen once the candidate confirms it.
 */
const STEP_PAGES: Readonly<Record<string, { kind: "fill" | "candidate" | "end"; code: string }>> = {
  signInContent: { kind: "candidate", code: "sign_in" },
  applyFlowAutoFillPage: { kind: "fill", code: "autofill" },
  applyFlowMyInfoPage: { kind: "fill", code: "my_information" },
  applyFlowMyExpPage: { kind: "fill", code: "my_experience" },
  applyFlowPrimaryQuestionsPage: { kind: "fill", code: "application_questions" },
  applyFlowSecondaryQuestionsPage: { kind: "fill", code: "application_questions" },
  applyFlowSupplementaryQuestionsPage: { kind: "fill", code: "application_questions" },
  applyFlowMyAvailabilityPage: { kind: "candidate", code: "my_availability" },
  applyFlowVoluntaryDisclosuresPage: { kind: "candidate", code: "voluntary_disclosures" },
  applyFlowSelfIdentifyPage: { kind: "candidate", code: "self_identify" },
  applyFlowReviewPage: { kind: "end", code: "review" },
};
/** A step container this adapter was not written for: never filled (ADR-063 amendment 2026-12-11). */
const OTHER_STEP = '[data-automation-id^="applyFlow"][data-automation-id$="Page"]';
const SIGN_IN_STEP = "signInContent";
const MAX_STEP_NAME = 80;

/**
 * Repeating sections, never read by the ordinary fill. Work history and education are filled
 * apart, from the approved packet (history.ts).
 */
const REPEATING = /(?:^|[^a-z])(?:workExperience|education|language|certification|website|skill)/iu;

type FieldType =
  | "text"
  | "textarea"
  | "select"
  | "radio"
  | "checkbox"
  | "file"
  | "date"
  | "number"
  | "unknown";

export interface WorkdayEntry {
  field: { label: string; name: string; type: FieldType; required: boolean; options: string[] };
  controls: readonly Element[];
}

/** An application page of a posting only. The posting page itself is not the form. */
export function workdayApplicationIdentity(
  value: string,
): { tenant: string; jobId: string } | undefined {
  const posting = workdayPosting(value);
  return posting?.mode ? { tenant: posting.tenant, jobId: posting.posting } : undefined;
}

/** Whether `currentUrl` is still an application page of the posting `employerUrl` names. */
export function workdaySameApplication(employerUrl: string, currentUrl: string): boolean {
  return (
    workdayPosting(employerUrl)?.mode !== undefined &&
    workdayPosting(currentUrl)?.mode !== undefined &&
    sameWorkdayPosting(employerUrl, currentUrl)
  );
}

/** Shown to the candidate: not hidden by its own style or an ancestor's. */
function shown(element: Element, view: Window): boolean {
  for (let node: Element | null = element; node; node = node.parentElement) {
    const style = view.getComputedStyle(node);
    if (
      node.hasAttribute("hidden") ||
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.visibility === "collapse" ||
      style.opacity === "0"
    )
      return false;
  }
  return true;
}

export interface WorkdayStep {
  /** The step container and its place in the progress bar: one key per step of the application. */
  key: string;
  kind: "fill" | "candidate" | "end";
  root: Element;
  /** The step container's own name, e.g. `applyFlowMyInfoPage`. */
  id: string;
  /** A fixed short name for notes (`my_information`, `other`). Never page text. */
  code: string;
  /** The employer's own name for the step, from the progress bar; empty when it shows none. */
  name: string;
  /** The step's place in the progress bar, from 0, or -1 when the bar does not mark one. */
  index: number;
  /** How many steps the progress bar lists. */
  total: number;
}

/**
 * The step on screen, or undefined while the page shows none (loading). Exactly one shell and
 * exactly one step must be present. A step this adapter was not written for is reported as the
 * candidate's: it is never filled.
 */
export function workdayStep(document: Document): WorkdayStep | undefined {
  const shells = document.querySelectorAll(workdayShellSelector);
  const shell = shells[0];
  if (shells.length !== 1 || !shell) return undefined;
  const found: { id: string; root: Element }[] = [];
  for (const id of Object.keys(STEP_PAGES)) {
    for (const root of Array.from(shell.querySelectorAll(`[data-automation-id="${id}"]`)))
      found.push({ id, root });
  }
  if (found.length === 0) {
    for (const root of Array.from(shell.querySelectorAll(OTHER_STEP))) {
      if (root.parentElement?.closest(OTHER_STEP) !== shell) continue;
      found.push({ id: root.getAttribute("data-automation-id") ?? "", root });
    }
  }
  const step = found[0];
  if (found.length !== 1 || !step?.id) return undefined;
  const bar = Array.from(
    shell.querySelectorAll('[data-automation-id="progressBar"] > li[data-automation-id]'),
  );
  const marked = bar.filter(
    (item) => item.getAttribute("data-automation-id") === "progressBarActiveStep",
  );
  const active = marked.length === 1 && marked[0] ? bar.indexOf(marked[0]) : -1;
  const labels = active < 0 ? [] : Array.from(bar[active]?.querySelectorAll("label") ?? []);
  const name = (labels[labels.length - 1]?.textContent ?? "").replace(/\s+/gu, " ").trim();
  const page = STEP_PAGES[step.id];
  return {
    key: `${step.id}#${active}`,
    kind: page?.kind ?? "candidate",
    root: step.root,
    id: step.id,
    code: page?.code ?? "other",
    name: name.length > MAX_STEP_NAME ? "" : name,
    index: active,
    total: bar.length,
  };
}

/** The footer button that moves to the next step. On the last step the same button submits. */
export const workdayFooterSelector =
  'button[data-automation-id="pageFooterNextButton"], button[data-automation-id="bottom-navigation-next-button"]';
/**
 * The only wordings of that button the extension presses. Anything else (Submit, another language,
 * a tenant's own wording) is left to the candidate.
 */
const NEXT_WORDING = /^(?:save and continue|continue|next)$/iu;

/**
 * The button that moves from the step on screen to the next one, or undefined when pressing it
 * could be anything else (ADR-063 amendment 2026-12-11). Every condition must hold, and each fails
 * closed, because Workday uses the same button to submit on its last step:
 *
 * - the step is one this page shows alone, and is neither sign-in nor Review;
 * - nothing only the candidate may answer is on the page (password, one-time code, CAPTCHA);
 * - the progress bar marks exactly one step, and it is not the last one;
 * - there is exactly one such button, enabled, and it reads "Save and Continue", "Continue" or
 *   "Next".
 *
 * The button names were read from Workday's public page script, not from an observed application.
 */
export function workdayNextControl(document: Document): HTMLButtonElement | undefined {
  const view = document.defaultView;
  const step = workdayStep(document);
  if (!view || !step || step.kind === "end" || step.id === SIGN_IN_STEP) return undefined;
  if (step.index < 0 || step.total < 2 || step.index >= step.total - 1) return undefined;
  if (workdayChallengePresent(document)) return undefined;
  const buttons = document.querySelectorAll(workdayFooterSelector);
  const button = buttons[0];
  if (
    buttons.length !== 1 ||
    !(button instanceof view.HTMLButtonElement) ||
    button.disabled ||
    button.getAttribute("aria-disabled") === "true" ||
    !NEXT_WORDING.test((button.textContent ?? "").replace(/\s+/gu, " ").trim())
  )
    return undefined;
  return button;
}

/**
 * Whether the page says it did not accept the step: an error message it shows, or a control it
 * marks invalid. Read after the Next button was pressed; never reads a value.
 */
export function workdayStepRefused(document: Document): boolean {
  const view = document.defaultView;
  const shell = document.querySelector(workdayShellSelector);
  if (!view || !shell) return false;
  return Array.from(
    shell.querySelectorAll(
      '[data-automation-id="errorMessage"], [data-automation-id="errorBanner"], [data-automation-id="inputAlert"], [role="alert"], [aria-invalid="true"]',
    ),
  ).some(
    (node) =>
      shown(node, view) &&
      (node.getAttribute("aria-invalid") === "true" || (node.textContent ?? "").trim() !== ""),
  );
}

/**
 * Something only the candidate may act on: the sign-in step, a password or one-time-code prompt,
 * or a CAPTCHA frame that is shown. Nothing is ever solved, read or bypassed.
 */
export function workdayChallengePresent(document: Document): boolean {
  const walker = document.createTreeWalker(document, 1);
  let nodes = 0;
  while (walker.nextNode()) {
    if (++nodes > MAXIMUM_NODES) throw refused();
  }
  if (document.querySelector('[data-automation-id="signInContent"]') !== null) return true;
  if (document.querySelector(CREDENTIAL_PROMPT) !== null) return true;
  const view = document.defaultView;
  // Visibility cannot be told without a window, so treat any frame as a challenge (fail closed).
  return Array.from(document.querySelectorAll(CHALLENGE_FRAME)).some(
    (frame) => !view || shown(frame, view),
  );
}

function clean(value: string | null | undefined): string {
  const text = (value ?? "").replace(/\s+/gu, " ").trim();
  if (text.length > MAX_TEXT) throw refused();
  return text;
}

/**
 * The star of a required question. Most pages hide it from screen readers; the employer's own
 * questions carry `<abbr title="required" class="requiredAsterisk">*</abbr>` inside their rich
 * text instead (Workday's public page script, 2026-12-22).
 */
const isRequiredMark = (node: Element) =>
  (node.textContent ?? "").trim() === "*" && node.matches('[aria-hidden="true"], abbr');

/** Visible text, without what the page hides from screen readers and without a required star. */
function textOf(element: Element | null | undefined): string {
  if (!element) return "";
  const walker = element.ownerDocument.createTreeWalker(element, 4);
  const pieces: string[] = [];
  let node = walker.nextNode();
  while (node) {
    const parent = node.parentElement;
    const abbreviation = parent?.closest("abbr");
    if (!parent?.closest('[aria-hidden="true"]') && !(abbreviation && isRequiredMark(abbreviation)))
      pieces.push(node.textContent ?? "");
    node = walker.nextNode();
  }
  return pieces.join(" ").replace(/\s+/gu, " ").trim().slice(0, MAX_LABEL);
}

/** The text of one radio choice: the label bound to it, or the label around it. */
export function workdayOptionLabel(control: Element): string {
  const id = control.getAttribute("id");
  const bound = id
    ? Array.from(control.ownerDocument.querySelectorAll("label")).filter(
        (label) => label.getAttribute("for") === id,
      )
    : [];
  return textOf(bound.length === 1 ? bound[0] : control.closest("label"));
}

function inputType(control: Element): FieldType {
  if (control.getAttribute("role") === "combobox" || control.hasAttribute("aria-haspopup"))
    return "unknown";
  const type = (control.getAttribute("type") ?? "text").toLowerCase();
  if (["text", "email", "tel", "url"].includes(type)) return "text";
  if (type === "number") return "number";
  return "unknown";
}

/** One `formField-` wrapper: its label, type, requiredness and the controls that carry its answer. */
export function describeWorkdayEntry(entry: Element): WorkdayEntry {
  const heading = entry.querySelector("legend, label");
  const label = textOf(heading);
  const id = (entry.getAttribute("data-automation-id") ?? "").slice("formField-".length);
  const all = (selector: string) => Array.from(entry.querySelectorAll(selector));
  const radios = all('input[type="radio"]');
  const checkboxes = all('input[type="checkbox"]');
  const files = all('input[type="file"]');
  const textareas = all("textarea");
  const dropdowns = all(workdayDropdownSelector);
  // A dropdown keeps a copy of its value in a text input the page never shows.
  const inputs = all(
    'input:not([type="checkbox"]):not([type="radio"]):not([type="file"]):not([type="hidden"])',
  ).filter((input) => !(dropdowns.length > 0 && input.getAttribute("type") === "text"));
  const widget =
    entry.querySelector(
      '[data-automation-id="multiselectInputContainer"], [data-automation-id="multiSelectContainer"], [data-automation-id^="dateSection"], [data-automation-id="dateInputWrapper"]',
    ) !== null;
  let type: FieldType = "unknown";
  let controls: Element[] = [entry];
  let options: string[] = [];
  // A question inside a numbered panel of a repeating section (Work Experience 1, ...).
  const panel = entry.closest('[role="group"][aria-labelledby$="-panel"]') !== null;
  if (REPEATING.test(id) || widget || panel) {
    // Left to the candidate whatever it holds.
  } else if (radios.length > 0) {
    type = "radio";
    controls = radios;
    options = radios.map(workdayOptionLabel);
  } else if (checkboxes.length > 0) {
    // A lone checkbox is a checkbox; a group of options is a multi-select left to the candidate.
    if (checkboxes.length === 1) type = "checkbox";
    controls = checkboxes;
  } else if (files.length === 1) {
    type = "file";
    controls = files;
  } else if (dropdowns.length === 1 && textareas.length === 0 && inputs.length === 0) {
    // The options are not in the page until the list opens, so none are named here.
    type = "select";
    controls = dropdowns;
  } else if (textareas.length === 1 && inputs.length === 0 && dropdowns.length === 0) {
    type = "textarea";
    controls = textareas;
  } else if (inputs.length === 1 && inputs[0] && textareas.length === 0 && dropdowns.length === 0) {
    type = inputType(inputs[0]);
    controls = inputs;
  }
  if (options.length > MAX_OPTIONS) throw refused();
  const required =
    Array.from(heading?.querySelectorAll('[aria-hidden="true"], abbr') ?? []).some(
      isRequiredMark,
    ) ||
    controls.some(
      (control) =>
        control.hasAttribute("required") || control.getAttribute("aria-required") === "true",
    );
  // Workday leaves the property name of some questions empty (`formField-`, the Resume/CV upload
  // on My Experience): the control's own names stand in for it.
  const control = controls[0];
  const name = clean(
    id ||
      control?.getAttribute("id") ||
      control?.getAttribute("name") ||
      control?.getAttribute("data-automation-id"),
  );
  if (!name) throw refused();
  // An upload's own label can be generic ("Upload a file (5MB max)"): the heading of the section
  // around it ("Resume/CV") says what it takes.
  let named = label;
  if (type === "file") {
    const section = entry.closest('[role="group"][aria-labelledby$="-section"]');
    const headingId = section?.getAttribute("aria-labelledby");
    const sectionName = headingId ? textOf(entry.ownerDocument.getElementById(headingId)) : "";
    if (sectionName && sectionName !== label)
      named = clean(label ? `${sectionName}: ${label}` : sectionName);
  }
  return { field: { label: named, name, type, required, options }, controls };
}

/** The words that name an upload control: the nearest heading, legend or label above it. */
function uploadLabel(control: Element, root: Element): string {
  for (let node = control.parentElement; node; node = node.parentElement) {
    const heading = node.querySelector("h2, h3, h4, legend, label");
    const text = textOf(heading);
    if (text) return text;
    if (node === root) break;
  }
  return "";
}

/** The page of sensitive questions that may be read, to propose the candidate's own answers. */
const PROPOSED_STEP = "voluntary_disclosures";

function capture(document: Document, expectedUrl: string, proposing: boolean) {
  const identity = workdayApplicationIdentity(expectedUrl);
  const view = document.defaultView;
  if (
    !identity ||
    !workdaySameApplication(expectedUrl, document.location.href) ||
    !view ||
    view.top !== view
  )
    throw refused();
  const step = workdayStep(document);
  if (!step || (step.kind !== "fill" && !(proposing && step.code === PROPOSED_STEP)))
    throw refused();
  const container = step.root;
  if (container.querySelector("iframe")) throw refused();
  // A wrapper inside another wrapper belongs to the outer question.
  const wrappers = Array.from(container.querySelectorAll(workdayEntrySelector)).filter(
    (entry) => !entry.parentElement?.closest(workdayEntrySelector),
  );
  const uploads = Array.from(container.querySelectorAll(workdayUploadSelector)).filter(
    (control) => !control.closest(workdayEntrySelector),
  );
  if (wrappers.length + uploads.length === 0 || wrappers.length + uploads.length > MAX_ENTRIES)
    throw refused();
  const described: WorkdayEntry[] = wrappers.map(describeWorkdayEntry);
  uploads.forEach((control, index) => {
    described.push({
      field: {
        label: uploadLabel(control, container),
        name: `file-upload-${index}`,
        type: "file",
        required: false,
        options: [],
      },
      controls: [control],
    });
  });
  const fields: ({ ref: string } & WorkdayEntry["field"])[] = [];
  const handles = new Map<string, readonly Element[]>();
  const names = new Map<string, number>();
  described.forEach(({ field, controls }, index) => {
    // The same input id can repeat across a repeating section; keep names distinct and stable.
    const seen = names.get(field.name) ?? 0;
    names.set(field.name, seen + 1);
    const ref = `f${index}`;
    fields.push({ ref, ...field, name: seen === 0 ? field.name : `${field.name}#${seen}` });
    handles.set(ref, Object.freeze([...controls]));
  });
  const form = { fields, challengePresent: workdayChallengePresent(document) };
  return {
    identity,
    form,
    container,
    key: step.key,
    handles,
    structure: formStructureDigestInput(form),
  };
}

/**
 * Reads the step on screen for a run to start on it. The candidate may be on any page of the
 * application when they press Autofill, so a step the extension does not fill can be started on
 * too: it is read as a step with no questions, and only its name is bound. Never sign-in or Review.
 */
export function startWorkdayApplication(
  document: Document,
  expectedUrl: string,
): ApplicationInspection {
  const step = workdayStep(document);
  if (step?.kind !== "candidate" || step.id === SIGN_IN_STEP)
    return inspectWorkdayApplication(document, expectedUrl);
  const identity = workdayApplicationIdentity(expectedUrl);
  const view = document.defaultView;
  if (
    !identity ||
    !workdaySameApplication(expectedUrl, document.location.href) ||
    !view ||
    view.top !== view
  )
    throw refused();
  return {
    identity,
    form: { fields: [], challengePresent: workdayChallengePresent(document) },
    structure: `workday-step.v1\n${step.key}`,
    resolve() {
      throw refused();
    },
    dispose() {},
  };
}

/**
 * Inspect the step on screen of the exact top-frame document. Never enters an iframe or reads
 * entered values. Returned structure is a plan input, not authorization to fill or attach.
 *
 * `proposing` also reads Voluntary Disclosures (ADR-063 amendment 2026-12-22): only for answers the
 * candidate confirms one by one. The ordinary fill never sets it, so it never reads that page.
 */
export function inspectWorkdayApplication(
  document: Document,
  expectedUrl: string,
  proposing = false,
): ApplicationInspection {
  const first = capture(document, expectedUrl, proposing);
  const { identity, form, container, key, handles, structure } = first;
  let disposed = false;
  return {
    identity,
    form,
    structure,
    resolve(ref: string): readonly Element[] {
      if (disposed) throw refused();
      const fresh = capture(document, expectedUrl, proposing);
      if (fresh.structure !== structure || fresh.container !== container || fresh.key !== key)
        throw refused();
      const original = handles.get(ref);
      const current = fresh.handles.get(ref);
      if (
        !original ||
        !current ||
        original.length !== current.length ||
        original.some((control, index) => control !== current[index] || !control.isConnected)
      )
        throw refused();
      return original;
    },
    dispose() {
      disposed = true;
      handles.clear();
    },
  };
}
