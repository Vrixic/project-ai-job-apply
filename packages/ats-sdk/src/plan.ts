import type { ApplicationFormModel, FormField } from "./form-model.js";
import { type FieldMapping, mapFormFields } from "./mapping.js";
import { chooseSalaryOption, isAnnualDollarText, salaryAnswer } from "./salary.js";
import { derivedAnswer, isDerivedField, listedForms } from "./saved-answers.js";
import { isWorkCountryField, mayAskAboutWorkCountry, workCountryAnswer } from "./work-country.js";

export type PlannedValue =
  | string
  | number
  | boolean
  | readonly (string | number | boolean)[]
  | null;

/** A packet field as the planner sees it. Values come only from the approved packet. */
export interface PacketValue {
  fieldKey: string;
  value: PlannedValue;
  /** True when the field needs direct candidate action and has no candidate-supplied value. */
  needsUserAction: boolean;
}

export type PlanAction =
  | { kind: "fill"; ref: string; fieldKey: string; value: string | number | boolean }
  | {
      kind: "select";
      ref: string;
      fieldKey: string;
      option: string;
      /** Salary ranges only: no range held the salary, so this is the closest one. */
      approximate?: true;
    }
  | {
      kind: "attach_artifact";
      ref: string;
      fieldKey: "documents.resume" | "documents.cover_letter";
    }
  | {
      kind: "require_user";
      ref: string;
      fieldKey: string | null;
      reason:
        | "unmapped_required"
        | "ambiguous_mapping"
        | "no_packet_value"
        | "needs_user_action"
        | "option_not_found"
        | "direct_action_field"
        | "unsupported_control"
        | "low_confidence"
        // Work authorization or sponsorship in a country no saved answer is certainly about.
        | "country_not_settled";
    }
  | { kind: "skip"; ref: string; reason: "unmapped_optional" | "ambiguous_optional" };

export interface FillPlan {
  actions: PlanAction[];
  /** A challenge (CAPTCHA/MFA) is present: the candidate must take over; it is never bypassed. */
  requiresTakeover: boolean;
  /** Required controls the candidate still has to complete. */
  unresolvedRequired: string[];
}

// Consent, signatures and challenges are never automated, whatever the packet holds. Answers the
// candidate set (work authorization, sponsorship, disclosures, voluntary self-identification) are
// ordinary answers: the planner fills them when the approved packet carries a value. The owner
// removed the restricted-answer rule on 2026-11-05; this supersedes D3-013's threshold for them.
const DIRECT_ACTION_PREFIXES = ["attestation.", "signature.", "challenge.", "captcha.", "mfa."];
const MIN_CONFIDENCE = 0.8;

function optionMatch(field: FormField, fieldKey: string, value: string): string | undefined {
  for (const form of listedForms(fieldKey, value)) {
    const wanted = form.trim().toLowerCase();
    const matches = field.options.filter((option) => option.trim().toLowerCase() === wanted);
    if (matches.length) return matches.length === 1 ? matches[0] : undefined;
  }
  return undefined;
}

/**
 * The packet's answer to a mapped control. A work authorization or sponsorship question is answered
 * by the country it asks about (ADR-062 amendment 2026-12-28), so it is never read by key alone:
 * every reader of these values uses this.
 */
export function packetAnswer(
  field: FormField,
  fieldKey: string,
  values: ReadonlyMap<string, PacketValue>,
): PacketValue | undefined | "not_settled" {
  if (isDerivedField(fieldKey)) return derivedAnswer(fieldKey, values);
  return isWorkCountryField(fieldKey)
    ? workCountryAnswer(field, fieldKey, values)
    : values.get(fieldKey);
}

/** Whether a choice question left open may be sent to AI: see {@link mayAskAboutWorkCountry}. */
export function mayAskAi(field: FormField, packet: readonly PacketValue[]): boolean {
  // Mapped alone, as the Gateway does: beside a second such question the form's mapping is ambiguous.
  const [mapping] = mapFormFields({ fields: [field], challengePresent: false });
  const fieldKey = mapping?.fieldKey;
  if (!fieldKey || !isWorkCountryField(fieldKey)) return true;
  return mayAskAboutWorkCountry(
    field,
    fieldKey,
    new Map(packet.map((entry) => [entry.fieldKey, entry])),
  );
}

/**
 * Builds the actions an extension may perform on the page. It only ever plans a value that is in
 * the approved packet, matches a control exactly, and is not a direct-action field. Anything else
 * is handed back to the candidate; nothing is guessed, coerced to a nearest option, or bypassed.
 */
export function buildFillPlan(
  form: ApplicationFormModel,
  packet: readonly PacketValue[],
  artifacts: { resume: boolean; coverLetter: boolean },
): FillPlan {
  const mappings = new Map(mapFormFields(form).map((mapping) => [mapping.ref, mapping]));
  const values = new Map(packet.map((entry) => [entry.fieldKey, entry]));
  const actions: PlanAction[] = [];
  const unresolved: string[] = [];

  for (const field of form.fields) {
    const mapping = mappings.get(field.ref) as FieldMapping;
    const requireUser = (
      reason: Extract<PlanAction, { kind: "require_user" }>["reason"],
      fieldKey: string | null,
    ) => {
      actions.push({ kind: "require_user", ref: field.ref, fieldKey, reason });
      if (field.required) unresolved.push(field.ref);
    };

    // A challenge never blocks preparing the form: ordinary fills and attachments are still planned
    // (ADR-046 amendment). It only forces takeover, so the candidate completes the challenge and
    // submits themselves; `requiresTakeover` below forbids any automated submission.

    if (mapping.reason === "unmapped" || mapping.reason === "ambiguous") {
      if (field.required) {
        requireUser(
          mapping.reason === "ambiguous" ? "ambiguous_mapping" : "unmapped_required",
          null,
        );
      } else {
        actions.push({
          kind: "skip",
          ref: field.ref,
          reason: mapping.reason === "ambiguous" ? "ambiguous_optional" : "unmapped_optional",
        });
      }
      continue;
    }
    const fieldKey = mapping.fieldKey as string;
    if (DIRECT_ACTION_PREFIXES.some((prefix) => fieldKey.startsWith(prefix))) {
      requireUser("direct_action_field", fieldKey);
      continue;
    }
    if (mapping.confidence < MIN_CONFIDENCE) {
      requireUser("low_confidence", fieldKey);
      continue;
    }
    const saved = packetAnswer(field, fieldKey, values);
    if (saved === "not_settled") {
      requireUser("country_not_settled", fieldKey);
      continue;
    }
    if (field.type === "file") {
      const available =
        (fieldKey === "documents.resume" && artifacts.resume) ||
        (fieldKey === "documents.cover_letter" && artifacts.coverLetter);
      if (available) {
        actions.push({
          kind: "attach_artifact",
          ref: field.ref,
          fieldKey: fieldKey as "documents.resume" | "documents.cover_letter",
        });
      } else {
        requireUser("no_packet_value", fieldKey);
      }
      continue;
    }
    if (field.type === "unknown") {
      requireUser("unsupported_control", fieldKey);
      continue;
    }
    let entry = saved;
    if (fieldKey === "job.salary_acceptable") {
      // "Does the posted salary meet your expectations?" is answered from the candidate's desired
      // salary and the range the question itself posts; the packet holds only the salary.
      const desired = values.get("job.salary_expectation");
      const answer = salaryAnswer(
        fieldKey,
        field.label,
        desired?.needsUserAction ? undefined : desired?.value,
      );
      entry =
        typeof answer === "boolean"
          ? { fieldKey, value: answer, needsUserAction: false }
          : undefined;
    }
    if (!entry) {
      requireUser("no_packet_value", fieldKey);
      continue;
    }
    if (entry.needsUserAction || entry.value === null) {
      requireUser("needs_user_action", fieldKey);
      continue;
    }
    const value = entry.value;
    if (fieldKey === "job.salary_expectation") {
      // Only annual dollars are understood; an hourly or other-currency question is the candidate's.
      if (
        typeof value !== "number" ||
        !isAnnualDollarText(field.label) ||
        // An unknown website may mean any currency: the question has to name dollars (ADR-071).
        (form.labelsOnly && !/\$|\b(?:usd|dollars?)\b/iu.test(field.label))
      ) {
        requireUser("needs_user_action", fieldKey);
        continue;
      }
      if (field.type === "select" || field.type === "radio") {
        // The range that holds the salary, else the closest one: the explicit exception to "never
        // coerced to a nearest option" (owner direction 2026-11-06).
        const choice = chooseSalaryOption(field.options, value);
        if (!choice) requireUser("option_not_found", fieldKey);
        else
          actions.push({
            kind: "select",
            ref: field.ref,
            fieldKey,
            option: choice.option,
            ...(choice.within ? {} : { approximate: true as const }),
          });
        continue;
      }
    }
    if (field.type === "select" || field.type === "radio") {
      // A Yes/No answer is a boolean in the packet and the words Yes and No on the page.
      const wanted = typeof value === "boolean" ? (value ? "Yes" : "No") : value;
      const option = typeof wanted === "string" ? optionMatch(field, fieldKey, wanted) : undefined;
      if (option === undefined) requireUser("option_not_found", fieldKey);
      else actions.push({ kind: "select", ref: field.ref, fieldKey, option });
      continue;
    }
    if (field.type === "checkbox") {
      if (typeof value === "boolean")
        actions.push({ kind: "fill", ref: field.ref, fieldKey, value });
      else requireUser("unsupported_control", fieldKey);
      continue;
    }
    if (Array.isArray(value)) {
      requireUser("unsupported_control", fieldKey);
      continue;
    }
    actions.push({
      kind: "fill",
      ref: field.ref,
      fieldKey,
      // A Yes/No answer typed into a plain field is the words, not "true" or "false".
      value: typeof value === "boolean" ? (value ? "Yes" : "No") : (value as string | number),
    });
  }
  return { actions, requiresTakeover: form.challengePresent, unresolvedRequired: unresolved };
}

export interface AssistedPlan {
  mode: "assisted_manual";
  /** No page action is performed. Suggestions are shown for the candidate to apply themselves. */
  performsPageActions: false;
  submissionAllowed: false;
  requiresTakeover: boolean;
  suggestions: Array<{ ref: string; fieldKey: string }>;
  unmatched: string[];
}

/**
 * Conservative fallback for an unknown or custom site: recognize what can be recognized, act on
 * nothing, allow no automated submission, and leave the candidate in control.
 */
export function planAssistedManual(form: ApplicationFormModel): AssistedPlan {
  const mappings = mapFormFields(form);
  return {
    mode: "assisted_manual",
    performsPageActions: false,
    submissionAllowed: false,
    requiresTakeover: form.challengePresent,
    suggestions: mappings
      .filter((mapping) => mapping.reason === "matched" && mapping.confidence >= MIN_CONFIDENCE)
      .map((mapping) => ({ ref: mapping.ref, fieldKey: mapping.fieldKey as string })),
    unmatched: mappings
      .filter((mapping) => mapping.reason !== "matched")
      .map((mapping) => mapping.ref),
  };
}
