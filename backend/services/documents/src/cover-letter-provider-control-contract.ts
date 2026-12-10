import {
  type ProviderBackgroundTerminal,
  validateProviderBackgroundTerminal,
} from "@ai-job-apply/ai-sdk/gateway";
import { coverLetterProviderTimestamp } from "./cover-letter-provider-contract.js";
import type { CoverLetterWorkReference } from "./cover-letter-work-store.js";

export class CoverLetterProviderControlError extends Error {
  constructor() {
    super("CoverLetterProviderControlUnavailable");
  }
}
export type CoverLetterProviderControlInput =
  | {
      schemaVersion: 1;
      action: "claim";
      documentId: string;
      requestSha256: string;
      consentExpiresAt: string;
    }
  | {
      schemaVersion: 1;
      action: "settle" | "settle_rejected" | "settle_undispatched";
      documentId: string;
      reference: CoverLetterWorkReference;
      /** Content-free codes saying why a fulfilled draft was withheld. Only with "settle". */
      findings?: CoverLetterDraftFinding[];
    }
  | {
      schemaVersion: 1;
      action: "settle_terminal";
      documentId: string;
      reference: CoverLetterWorkReference;
      termination: ProviderBackgroundTerminal;
    };
export type CoverLetterProviderControlOutput =
  | {
      schemaVersion: 1;
      action: "claim";
      documentId: string;
      outcome: "claimed";
      reference: CoverLetterWorkReference;
    }
  | {
      schemaVersion: 1;
      action: "claim" | "settle" | "settle_rejected" | "settle_undispatched";
      documentId: string;
      outcome: "unavailable";
    }
  | {
      schemaVersion: 1;
      action: "settle" | "settle_rejected" | "settle_undispatched";
      documentId: string;
      outcome: "settled";
      reference: CoverLetterWorkReference;
    }
  | {
      schemaVersion: 1;
      action: "settle_terminal";
      documentId: string;
      reference: CoverLetterWorkReference;
      termination: ProviderBackgroundTerminal;
      outcome: "settled" | "unavailable";
    };

/** Fixed vocabulary only: no text, no fact identifier, no paragraph position. */
export const COVER_LETTER_DRAFT_FINDINGS = [
  "model_mismatch",
  "schema_invalid",
  "empty_output",
  "too_many_paragraphs",
  "paragraph_too_long",
  "no_evidence",
  "unknown_fact",
  "unusable_fact",
  "ungrounded_number",
  "ungrounded_entity",
  "ungrounded_entity_job_posting",
  "sensitive_content",
  "document_invalid",
] as const;
export type CoverLetterDraftFinding = (typeof COVER_LETTER_DRAFT_FINDINGS)[number];
export function validateCoverLetterDraftFindings(
  value: unknown,
): value is CoverLetterDraftFinding[] {
  return (
    Array.isArray(value) &&
    value.length >= 1 &&
    value.length <= COVER_LETTER_DRAFT_FINDINGS.length &&
    new Set(value).size === value.length &&
    value.every((code) => (COVER_LETTER_DRAFT_FINDINGS as readonly unknown[]).includes(code))
  );
}

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const HASH = /^[a-f0-9]{64}$/u;
const id = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
function record(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  if (![Object.prototype, null].includes(Object.getPrototypeOf(value))) return false;
  const own = Reflect.ownKeys(value);
  return (
    own.length === keys.length &&
    own.every((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return (
        typeof key === "string" &&
        keys.includes(key) &&
        descriptor?.enumerable === true &&
        Object.hasOwn(descriptor, "value")
      );
    })
  );
}
export function validateProviderControlReference(
  value: unknown,
): value is CoverLetterWorkReference {
  return (
    record(value, ["id", "documentId", "purpose", "requestSha256"]) &&
    id(value.id) &&
    id(value.documentId) &&
    value.purpose === "provider_dispatch" &&
    typeof value.requestSha256 === "string" &&
    HASH.test(value.requestSha256)
  );
}
export function validateProviderControlInput(
  value: unknown,
): value is CoverLetterProviderControlInput {
  if (record(value, ["schemaVersion", "action", "documentId", "reference", "termination"]))
    return (
      value.schemaVersion === 1 &&
      value.action === "settle_terminal" &&
      id(value.documentId) &&
      validateProviderControlReference(value.reference) &&
      value.reference.documentId === value.documentId &&
      validateProviderBackgroundTerminal(value.termination)
    );
  if (record(value, ["schemaVersion", "action", "documentId", "requestSha256", "consentExpiresAt"]))
    return (
      value.schemaVersion === 1 &&
      value.action === "claim" &&
      id(value.documentId) &&
      typeof value.requestSha256 === "string" &&
      HASH.test(value.requestSha256) &&
      coverLetterProviderTimestamp(value.consentExpiresAt) !== undefined
    );
  if (record(value, ["schemaVersion", "action", "documentId", "reference", "findings"]))
    return (
      value.schemaVersion === 1 &&
      value.action === "settle" &&
      id(value.documentId) &&
      validateProviderControlReference(value.reference) &&
      value.reference.documentId === value.documentId &&
      validateCoverLetterDraftFindings(value.findings)
    );
  return (
    record(value, ["schemaVersion", "action", "documentId", "reference"]) &&
    value.schemaVersion === 1 &&
    (value.action === "settle" ||
      value.action === "settle_rejected" ||
      value.action === "settle_undispatched") &&
    id(value.documentId) &&
    validateProviderControlReference(value.reference) &&
    value.reference.documentId === value.documentId
  );
}
export function validateProviderControlOutput(
  value: unknown,
): value is CoverLetterProviderControlOutput {
  if (
    record(value, ["schemaVersion", "action", "documentId", "reference", "termination", "outcome"])
  )
    return (
      value.schemaVersion === 1 &&
      value.action === "settle_terminal" &&
      id(value.documentId) &&
      validateProviderControlReference(value.reference) &&
      value.reference.documentId === value.documentId &&
      validateProviderBackgroundTerminal(value.termination) &&
      (value.outcome === "settled" || value.outcome === "unavailable")
    );
  if (record(value, ["schemaVersion", "action", "documentId", "outcome", "reference"]))
    return (
      value.schemaVersion === 1 &&
      ((value.action === "claim" && value.outcome === "claimed") ||
        ((value.action === "settle" ||
          value.action === "settle_rejected" ||
          value.action === "settle_undispatched") &&
          value.outcome === "settled")) &&
      id(value.documentId) &&
      validateProviderControlReference(value.reference) &&
      value.reference.documentId === value.documentId
    );
  return (
    record(value, ["schemaVersion", "action", "documentId", "outcome"]) &&
    value.schemaVersion === 1 &&
    id(value.documentId) &&
    (value.action === "claim" ||
      value.action === "settle" ||
      value.action === "settle_rejected" ||
      value.action === "settle_undispatched") &&
    value.outcome === "unavailable"
  );
}
export function providerControlVersion(arn: string): string {
  const match =
    /^arn:aws:lambda:us-east-2:[0-9]{12}:function:[A-Za-z0-9_-]{1,64}:([1-9][0-9]{0,8})$/u.exec(
      arn,
    );
  if (!match?.[1]) throw new CoverLetterProviderControlError();
  return match[1];
}
