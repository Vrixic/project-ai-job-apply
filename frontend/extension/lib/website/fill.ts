import { formStructureDigestInput } from "@ai-job-apply/ats-sdk/observed-form";
import { type PacketValue, packetAnswer } from "@ai-job-apply/ats-sdk/plan";
import { RUN_BUDGET_MS } from "../execution-budget";
import { writtenValueMatches } from "../field-value";
import { buildFillPlan } from "../fill-plan";
import type { ApplicationInspection, FillAuthority } from "../providers/types";
import { chooseWebsiteOption, formsOf, tick, unchosen } from "./choice";
import { CANDIDATE_ONLY, isDropdown, modelOf, readWebsiteForm } from "./inspect";
import type { View } from "./page";

export const websiteAdapterId = "website-application-v1";
const unavailable = () => new Error("WebsiteFillUnavailable");
/** A page may put its own value back a moment after it is told about a new one. */
const SETTLE_MS = 120;
const OWN_PRESS_MS = 1_500;

/**
 * Stops a form that starts to send itself because a script reacted to the fill. The candidate's
 * own press or Enter goes through; it cannot stop a page that sends its data some other way, which
 * is why nothing that looks like a submit button is ever pressed either.
 */
export function guardSubmit(document: Document): () => void {
  let own = 0;
  const acted = (event: Event) => {
    if (event.isTrusted) own = Date.now();
  };
  const submitting = (event: Event) => {
    if (Date.now() - own < OWN_PRESS_MS) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const view = document.defaultView;
  const gestures = ["pointerdown", "click", "keydown"];
  for (const name of gestures) view?.addEventListener(name, acted, true);
  view?.addEventListener("submit", submitting, true);
  return () => {
    for (const name of gestures) view?.removeEventListener(name, acted, true);
    view?.removeEventListener("submit", submitting, true);
  };
}

/** Whether a text box holds nothing yet. A phone box may start with its country code. */
export const emptyText = (control: HTMLInputElement | HTMLTextAreaElement) =>
  control.value.trim() === "" ||
  (control.type === "tel" && /^\+?\d{0,4}$/u.test(control.value.trim()));

/** Writes one approved text and reads it back. A text the page refuses is taken away again. */
async function writeText(
  control: HTMLInputElement | HTMLTextAreaElement,
  text: string,
  view: View,
  hooks: { wait(ms: number): Promise<void> },
): Promise<boolean> {
  if (control.maxLength > 0 && text.length > control.maxLength) return false;
  if (control.type === "date" && !/^\d{4}-\d{2}-\d{2}$/u.test(text)) return false;
  if (control.type === "number" && !/^-?\d+(?:\.\d+)?$/u.test(text)) return false;
  const prototype =
    control instanceof view.HTMLTextAreaElement
      ? view.HTMLTextAreaElement.prototype
      : view.HTMLInputElement.prototype;
  const set = (value: string) => {
    // The native setter, so a framework that tracks the value sees a real change.
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(control, value);
    for (const event of ["input", "change"])
      control.dispatchEvent(new view.Event(event, { bubbles: true, composed: true }));
  };
  const before = control.value;
  control.focus({ preventScroll: true });
  set(text);
  control.blur();
  await hooks.wait(SETTLE_MS);
  if (writtenValueMatches(control, text) && control.validity.valid) return true;
  if (control.isConnected) set(before);
  return false;
}

/**
 * Fills what the approved packet answers with certainty. One field that cannot be written is left
 * to the candidate and the next one follows; nothing already on the page is written over.
 */
export async function fillWebsiteFields(
  inspection: ApplicationInspection,
  packet: readonly PacketValue[],
  authority: FillAuthority,
): Promise<{
  filled: readonly string[];
  selected: readonly string[];
  notes: readonly string[];
  reviewRequired: boolean;
}> {
  const filled: string[] = [];
  const selected: string[] = [];
  const notes: string[] = [];
  const { deadline } = authority;
  const current = () =>
    !authority.signal.aborted &&
    Number.isFinite(deadline) &&
    Date.now() < deadline &&
    deadline <= Date.now() + (authority.maximumMs ?? RUN_BUDGET_MS) &&
    authority.registry.status(websiteAdapterId, authority.variantId, new Date()).mode ===
      "autofill";
  if (!current()) return { filled, selected, notes, reviewRequired: true };
  const values = new Map(
    structuredClone(packet).map((entry) => [entry.fieldKey, entry as PacketValue]),
  );
  const plan = buildFillPlan(inspection.form, [...values.values()], {
    resume: false,
    coverLetter: false,
  });
  let stop: (() => void) | undefined;
  const stopped = new Promise<never>((_, reject) => {
    stop = () => reject(unavailable());
  });
  void stopped.catch(() => undefined);
  const abort = () => stop?.();
  const timer = setTimeout(abort, Math.max(0, deadline - Date.now()));
  authority.signal.addEventListener("abort", abort, { once: true });
  if (authority.signal.aborted) abort();
  const hooks = {
    current,
    wait: (ms: number) =>
      Promise.race([new Promise<void>((resolve) => setTimeout(resolve, ms)), stopped]),
  };
  let document: Document | undefined;
  let release: (() => void) | undefined;
  try {
    for (const action of plan.actions) {
      // A dropdown lists its options only once it is open, so the planner hands it back.
      const listed = action.kind === "require_user" && action.reason === "option_not_found";
      if (action.kind !== "fill" && action.kind !== "select" && !listed) continue;
      const fieldKey = action.fieldKey;
      const field = inspection.form.fields.find((candidate) => candidate.ref === action.ref);
      if (!fieldKey || !field || CANDIDATE_ONLY.test(field.label)) continue;
      authority.onField?.(fieldKey, action.ref);
      await Promise.race([authority.revalidateApproval(), stopped]);
      if (!current()) throw unavailable();
      let done = false;
      let wrote = false;
      try {
        const controls = inspection.resolve(action.ref);
        const first = controls[0];
        const view = first?.ownerDocument.defaultView as View | null;
        if (!first || !view) throw unavailable();
        document ??= first.ownerDocument;
        release ??= guardSubmit(document);
        if (authority.reveal) await Promise.race([authority.reveal(first), stopped]);
        if (!current()) throw unavailable();
        inspection.resolve(action.ref);
        if (action.kind === "fill") {
          if (first instanceof view.HTMLInputElement && first.type === "checkbox") {
            if (first.checked) done = true;
            // "No" to a lone box leaves it as it is.
            else if (action.value === true) done = wrote = tick(first, view);
            else done = action.value === false;
          } else if (
            controls.length === 1 &&
            (first instanceof view.HTMLInputElement || first instanceof view.HTMLTextAreaElement)
          ) {
            if (!emptyText(first)) done = true;
            else done = wrote = await writeText(first, String(action.value), view, hooks);
          }
        } else if (!unchosen(controls)) done = true;
        else {
          let forms: string[] = [];
          if (action.kind === "select") forms = [action.option];
          else if (isDropdown(first) && !fieldKey.startsWith("job.salary")) {
            const saved = packetAnswer(field, fieldKey, values);
            const value =
              saved && saved !== "not_settled" && !saved.needsUserAction ? saved.value : undefined;
            if (typeof value === "boolean") forms = [value ? "Yes" : "No"];
            else if (typeof value === "string") forms = formsOf(fieldKey, value);
          }
          if (forms.length)
            done = wrote = (await chooseWebsiteOption(controls, forms, hooks)) !== undefined;
          if (wrote) selected.push(action.ref);
        }
      } catch {
        // This field is the candidate's; a stopped run stops here.
        if (!current()) throw unavailable();
      }
      if (wrote) filled.push(action.ref);
      if (done) authority.onFilled?.(action.ref);
      else authority.onLeft?.(action.ref);
    }
    // An answer may have shown further questions: the run reads the page again for them.
    if (filled.length && document) {
      await hooks.wait(SETTLE_MS);
      const now = readWebsiteForm(document);
      if (!now || formStructureDigestInput(modelOf(now, document)) !== inspection.structure)
        notes.push("halt:changed:none");
    }
    return {
      filled,
      selected,
      notes,
      reviewRequired:
        plan.requiresTakeover || plan.actions.some((action) => action.kind === "require_user"),
    };
  } finally {
    release?.();
    clearTimeout(timer);
    authority.signal.removeEventListener("abort", abort);
  }
}
