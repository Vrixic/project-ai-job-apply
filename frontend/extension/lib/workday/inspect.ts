import { formStructureDigestInput } from "@ai-job-apply/ats-sdk/observed-form";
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

const HOST = /^[a-z0-9][a-z0-9-]{0,62}(?:\.wd\d{1,3})?\.myworkdayjobs\.com$/u;
const LOCALE = /^[a-z]{2}(?:-[A-Za-z]{2,4})?$/u;
const SITE = /^[A-Za-z0-9_.-]{1,100}$/u;
const SEGMENT = /^[A-Za-z0-9_.~%-]{1,300}$/u;
const MODES = ["applyManually", "autofillWithResume", "useMyLastApplication"];
const MAX_ENTRIES = 150;
const MAX_OPTIONS = 50;
const MAX_TEXT = 300;
const MAXIMUM_NODES = 20_000;
const CREDENTIAL_PROMPT = 'input[autocomplete="one-time-code"], input[type="password"]';
const CHALLENGE_FRAME =
  'iframe[src*="hcaptcha"], iframe[src*="recaptcha"], iframe[src*="turnstile"], .cf-turnstile';
const refused = () => new Error("WorkdayInspectionUnavailable");

/**
 * What the extension does on each step. A step that is not listed is left to the candidate, and so
 * is everything on the steps that ask sensitive questions.
 */
const STEP_PAGES: Readonly<Record<string, "fill" | "candidate" | "end">> = {
  signInContent: "candidate",
  applyFlowAutoFillPage: "fill",
  applyFlowMyInfoPage: "fill",
  applyFlowMyExpPage: "fill",
  applyFlowPrimaryQuestionsPage: "fill",
  applyFlowSecondaryQuestionsPage: "fill",
  applyFlowSupplementaryQuestionsPage: "fill",
  applyFlowMyAvailabilityPage: "candidate",
  applyFlowVoluntaryDisclosuresPage: "candidate",
  applyFlowSelfIdentifyPage: "candidate",
  applyFlowReviewPage: "end",
};

/** Sections the candidate's attached resume and Workday itself fill; never created or edited. */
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

export interface WorkdayPosting {
  origin: string;
  tenant: string;
  site: string;
  /** The posting's own last path segment: its title and requisition id. */
  posting: string;
  /** Present on an application page. */
  mode?: string;
}

/**
 * The posting a Workday URL names. The language and the location segments are not part of the
 * posting's identity: the same posting is served with and without them.
 */
export function workdayPosting(value: string): WorkdayPosting | undefined {
  try {
    const url = new URL(value);
    if (
      value.length > 2048 ||
      url.protocol !== "https:" ||
      !HOST.test(url.hostname) ||
      url.port ||
      url.username ||
      url.password ||
      url.hash
    )
      return undefined;
    const segments = url.pathname.split("/").filter(Boolean);
    if (segments[0] && LOCALE.test(segments[0]) && segments[1] !== "job") segments.shift();
    const site = segments.shift();
    if (!site || !SITE.test(site) || segments.shift() !== "job") return undefined;
    let mode: string | undefined;
    const apply = segments.indexOf("apply");
    if (apply >= 0) {
      mode = segments[apply + 1];
      if (segments.length !== apply + 2 || !mode || !MODES.includes(mode)) return undefined;
      segments.length = apply;
    }
    // At most two location segments come before the posting's own segment.
    const posting = segments.pop();
    if (!posting || segments.length > 2 || ![posting, ...segments].every((s) => SEGMENT.test(s)))
      return undefined;
    return {
      origin: url.origin,
      tenant: url.hostname.split(".")[0] ?? "",
      site,
      posting,
      ...(mode ? { mode } : {}),
    };
  } catch {
    return undefined;
  }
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
  const expected = workdayPosting(employerUrl);
  const current = workdayPosting(currentUrl);
  return (
    expected?.mode !== undefined &&
    current?.mode !== undefined &&
    expected.origin === current.origin &&
    expected.site === current.site &&
    expected.posting === current.posting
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
}

/**
 * The step on screen, or undefined while the page shows none it knows (loading, or a step this
 * adapter was not written for). Exactly one shell and exactly one known step must be present.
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
  const step = found[0];
  if (found.length !== 1 || !step) return undefined;
  const bar = Array.from(
    shell.querySelectorAll('[data-automation-id="progressBar"] > li[data-automation-id]'),
  );
  const active = bar.findIndex(
    (item) => item.getAttribute("data-automation-id") === "progressBarActiveStep",
  );
  return {
    key: `${step.id}#${active}`,
    kind: STEP_PAGES[step.id] ?? "candidate",
    root: step.root,
  };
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

/** Visible text, without what the page hides from screen readers (its required star). */
function textOf(element: Element | null | undefined): string {
  if (!element) return "";
  const walker = element.ownerDocument.createTreeWalker(element, 4);
  const pieces: string[] = [];
  let node = walker.nextNode();
  while (node) {
    if (!node.parentElement?.closest('[aria-hidden="true"]')) pieces.push(node.textContent ?? "");
    node = walker.nextNode();
  }
  return clean(pieces.join(" "));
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
  if (REPEATING.test(id) || widget) {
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
    Array.from(heading?.querySelectorAll('[aria-hidden="true"]') ?? []).some(
      (mark) => (mark.textContent ?? "").trim() === "*",
    ) ||
    controls.some(
      (control) =>
        control.hasAttribute("required") || control.getAttribute("aria-required") === "true",
    );
  const name = clean(id || controls[0]?.getAttribute("id") || controls[0]?.getAttribute("name"));
  if (!name) throw refused();
  return { field: { label, name, type, required, options }, controls };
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

function capture(document: Document, expectedUrl: string) {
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
  if (step?.kind !== "fill") throw refused();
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
 * Inspect the step on screen of the exact top-frame document. Never enters an iframe or reads
 * entered values. Returned structure is a plan input, not authorization to fill or attach.
 */
export function inspectWorkdayApplication(
  document: Document,
  expectedUrl: string,
): ApplicationInspection {
  const first = capture(document, expectedUrl);
  const { identity, form, container, key, handles, structure } = first;
  let disposed = false;
  return {
    identity,
    form,
    structure,
    resolve(ref: string): readonly Element[] {
      if (disposed) throw refused();
      const fresh = capture(document, expectedUrl);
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
