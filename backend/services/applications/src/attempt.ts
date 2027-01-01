import { sha256Hex } from "./canonical.js";
import type { ApprovalInvalidReason, ApprovalValidity } from "./packet.js";
import type { ApplicationStatus } from "./state-machine.js";

/**
 * A submission attempt is write-ahead: `dispatched` is committed before any irreversible provider
 * effect. After that point the outcome is unknown until confirmed, so nothing may dispatch again
 * for the same packet scope until the result is confirmed or explicitly reconciled as not sent.
 */
export const attemptStatuses = [
  "started",
  "dispatched",
  "confirmed",
  "ambiguous",
  "failed_no_effect",
  "failed_requires_review",
  "taken_over",
  "abandoned",
  "reconciled_not_submitted",
] as const;
export type AttemptStatus = (typeof attemptStatuses)[number];

/** Statuses that occupy the (user, application, packet) submission scope. */
export const scopeHoldingStatuses: readonly AttemptStatus[] = [
  "started",
  "dispatched",
  "ambiguous",
  "confirmed",
  "taken_over",
];

export type ConfirmationEvidenceKind =
  | "provider_confirmation_page"
  | "provider_api_response"
  | "user_attested";

export interface ConfirmationEvidence {
  kind: ConfirmationEvidenceKind;
  observedAt: Date;
  /** SHA-256 of the observed confirmation signal. The page body itself is never stored. */
  fingerprintSha256: string;
  adapterId?: string;
  adapterVersion?: string;
  providerReference?: string;
}

export interface ApplicationAttempt {
  id: string;
  applicationId: string;
  packetId: string;
  packetHash: string;
  sequence: number;
  scopeKey: string;
  status: AttemptStatus;
  adapterId: string;
  adapterVersion: string;
  startedAt: Date;
  dispatchedAt?: Date;
  resolvedAt?: Date;
  evidence?: ConfirmationEvidence;
}

export class AttemptRefusedError extends Error {
  readonly code:
    | "NOT_APPROVED"
    | "APPROVAL_INVALID"
    | "APPROVAL_STILL_VALID"
    | "ATTEMPT_IN_FLIGHT"
    | "AMBIGUOUS_UNRECONCILED"
    | "ALREADY_SUBMITTED"
    | "ALREADY_DISPATCHED"
    | "ILLEGAL_ATTEMPT_TRANSITION"
    | "EVIDENCE_INVALID"
    | "RECONCILIATION_REFUSED"
    | "RUN_MAY_BE_LIVE";

  constructor(code: AttemptRefusedError["code"]) {
    super(`Attempt refused: ${code}`);
    this.name = "AttemptRefusedError";
    this.code = code;
  }
}

export function submissionScopeKey(
  userId: string,
  applicationId: string,
  packetHash: string,
): string {
  return sha256Hex(`submission-scope.v1\n${userId}\n${applicationId}\n${packetHash}`);
}

export interface AttemptStartContext {
  applicationStatus: ApplicationStatus;
  approval: ApprovalValidity;
  /** Existing attempts for the same application. Other packets never block a new packet. */
  attempts: readonly Pick<ApplicationAttempt, "packetHash" | "status" | "sequence">[];
  packetHash: string;
}

/** Throws unless a new attempt may start; otherwise returns the next attempt sequence number. */
export function planAttemptStart(context: AttemptStartContext): number {
  if (context.applicationStatus !== "approved") throw new AttemptRefusedError("NOT_APPROVED");
  if (!context.approval.valid) throw new AttemptRefusedError("APPROVAL_INVALID");
  return nextAttemptSequence(context);
}

/**
 * The candidate says they already submitted an application whose approval can no longer start one:
 * its job left the catalog, the approval ran out, or something it was bound to changed (ADR-077).
 * Nothing is started, so the lapse does not matter; what was approved still has to be intact, and
 * an attempt that holds the packet still refuses. While the approval is good the ordinary manual
 * path applies. A missing or different form is not a lapse: that path asks for the form check.
 */
export function planSubmissionRecord(context: AttemptStartContext): {
  sequence: number;
  lapse: ApprovalInvalidReason;
} {
  if (context.applicationStatus !== "approved") throw new AttemptRefusedError("NOT_APPROVED");
  const reasons = context.approval.valid ? [] : context.approval.reasons;
  if (reasons.includes("packet_hash_mismatch")) throw new AttemptRefusedError("APPROVAL_INVALID");
  const lapse = reasons.find((reason) => reason !== "form_changed");
  if (!lapse) throw new AttemptRefusedError("APPROVAL_STILL_VALID");
  return { sequence: nextAttemptSequence(context), lapse };
}

/** Refuses while an attempt holds this exact packet; otherwise numbers the next one. */
function nextAttemptSequence(
  context: Pick<AttemptStartContext, "attempts" | "packetHash">,
): number {
  for (const attempt of context.attempts) {
    if (attempt.packetHash !== context.packetHash) continue;
    if (attempt.status === "confirmed") throw new AttemptRefusedError("ALREADY_SUBMITTED");
    if (attempt.status === "ambiguous") throw new AttemptRefusedError("AMBIGUOUS_UNRECONCILED");
    if (scopeHoldingStatuses.includes(attempt.status)) {
      throw new AttemptRefusedError("ATTEMPT_IN_FLIGHT");
    }
  }
  return context.attempts.reduce((max, attempt) => Math.max(max, attempt.sequence), 0) + 1;
}

export function markDispatched(attempt: ApplicationAttempt, now: Date): ApplicationAttempt {
  if (attempt.status === "dispatched" || attempt.dispatchedAt) {
    throw new AttemptRefusedError("ALREADY_DISPATCHED");
  }
  if (attempt.status !== "started") throw new AttemptRefusedError("ILLEGAL_ATTEMPT_TRANSITION");
  return { ...attempt, status: "dispatched", dispatchedAt: new Date(now.getTime()) };
}

export type AdapterSubmissionResult =
  | { kind: "confirmed"; evidence: ConfirmationEvidence }
  /** The provider explicitly rejected the form, so fields need review before any retry. */
  | { kind: "validation_rejected" }
  /** CAPTCHA/MFA or another direct-user challenge stopped the flow. */
  | { kind: "challenge_required" }
  /** Adapter refused before contacting the provider, for example a kill switch. */
  | { kind: "precondition_failed" }
  | { kind: "timeout" }
  | { kind: "transport_error" }
  | { kind: "unrecognized_response" }
  | { kind: "adapter_crashed" };

export type AttemptOutcome = Extract<
  AttemptStatus,
  "confirmed" | "ambiguous" | "failed_no_effect" | "failed_requires_review" | "taken_over"
>;

/**
 * Maps an adapter result to an outcome. Anything that could have reached the provider after
 * dispatch and is not an explicit rejection is ambiguous, never a plain failure.
 */
export function classifySubmissionResult(
  attempt: Pick<ApplicationAttempt, "status">,
  result: AdapterSubmissionResult,
): AttemptOutcome {
  const dispatched = attempt.status === "dispatched";
  switch (result.kind) {
    case "confirmed":
      assertEvidence(result.evidence);
      return dispatched ? "confirmed" : "ambiguous";
    case "validation_rejected":
      return dispatched ? "failed_requires_review" : "failed_no_effect";
    case "challenge_required":
      return "taken_over";
    case "precondition_failed":
      return dispatched ? "ambiguous" : "failed_no_effect";
    case "timeout":
    case "transport_error":
    case "unrecognized_response":
    case "adapter_crashed":
      return dispatched ? "ambiguous" : "failed_no_effect";
  }
}

const HASH = /^[a-f0-9]{64}$/;
function hasControlCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 32 || code === 127) return true;
  }
  return false;
}

export function assertEvidence(evidence: ConfirmationEvidence): void {
  if (!HASH.test(evidence.fingerprintSha256) || Number.isNaN(evidence.observedAt.getTime())) {
    throw new AttemptRefusedError("EVIDENCE_INVALID");
  }
  const reference = evidence.providerReference;
  if (reference !== undefined && (reference.length > 200 || hasControlCharacter(reference))) {
    throw new AttemptRefusedError("EVIDENCE_INVALID");
  }
}

/** Crash/replay recovery: a stale attempt is resolved conservatively and never re-dispatched. */
export function recoverStaleAttempt(
  attempt: ApplicationAttempt,
  now: Date,
  staleAfterMs: number,
): ApplicationAttempt {
  if (attempt.status === "dispatched") {
    const since = (attempt.dispatchedAt ?? attempt.startedAt).getTime();
    if (now.getTime() - since >= staleAfterMs) {
      return { ...attempt, status: "ambiguous", resolvedAt: new Date(now.getTime()) };
    }
  } else if (attempt.status === "started") {
    if (now.getTime() - attempt.startedAt.getTime() >= staleAfterMs) {
      return { ...attempt, status: "failed_no_effect", resolvedAt: new Date(now.getTime()) };
    }
  }
  return attempt;
}

/**
 * How long after dispatch a page run could still press the employer's submit button. The only run
 * that submits holds a 60-second lease from before its dispatch (ADR-053); the rest is margin for a
 * click already on its way. Longer runs fill only and never submit.
 */
export const SUBMIT_RUN_HOLD_MS = 75_000;

/**
 * The candidate answers for an attempt whose page run has not reported back (owner direction
 * 2026-12-11, ADR-053 amendment). The run loses the attempt at that moment: the attempt leaves
 * `started`/`dispatched` in the same transaction, so the run's later dispatch, freshness check or
 * result is refused. Only the candidate's own attestation may do this. "Submitted" is taken at
 * once. "Not submitted" is refused while a submitting run could still click, so the record can
 * never say not submitted for an application ApplyDash then submits.
 */
export function takeOverInFlightAttempt(
  attempt: Pick<ApplicationAttempt, "status" | "dispatchedAt">,
  reconciliation: ReconciliationEvidence,
  now: Date,
): Extract<AttemptStatus, "ambiguous" | "taken_over"> {
  if (attempt.status !== "started" && attempt.status !== "dispatched") {
    throw new AttemptRefusedError("ILLEGAL_ATTEMPT_TRANSITION");
  }
  if (
    reconciliation.kind !== "user_attested_submitted" &&
    reconciliation.kind !== "user_attested_not_submitted"
  ) {
    throw new AttemptRefusedError("RECONCILIATION_REFUSED");
  }
  // Nothing was dispatched, and nothing can be once the attempt is taken over.
  if (attempt.status === "started") return "taken_over";
  const since = attempt.dispatchedAt?.getTime() ?? Number.NaN;
  const elapsed = now.getTime() - since;
  if (
    reconciliation.kind === "user_attested_not_submitted" &&
    !(Number.isFinite(elapsed) && elapsed >= SUBMIT_RUN_HOLD_MS)
  ) {
    throw new AttemptRefusedError("RUN_MAY_BE_LIVE");
  }
  return "ambiguous";
}

export type ReconciliationEvidence =
  | { kind: "provider_confirmation"; evidence: ConfirmationEvidence }
  | { kind: "provider_absence_verified"; observedAt: Date; fingerprintSha256: string }
  | { kind: "user_attested_submitted"; evidence: ConfirmationEvidence }
  | { kind: "user_attested_not_submitted"; acknowledgesDuplicateRisk: boolean };

/** How far the browser's clock may be from the platform's. */
const EVIDENCE_CLOCK_SKEW_MS = 5 * 60_000;

/**
 * Provider evidence for a page the candidate submitted themselves (ADR-053 amendment 2026-12-23)
 * belongs to an attempt that reached an employer page, and was seen after that. A manual attempt
 * has no page run, so nothing but the candidate's own word can settle it.
 */
function assertProviderEvidence(
  attempt: Pick<ApplicationAttempt, "dispatchedAt">,
  evidence: ConfirmationEvidence,
  now: Date,
): void {
  const observedAt = evidence.observedAt.getTime();
  if (
    evidence.kind === "user_attested" ||
    !attempt.dispatchedAt ||
    observedAt < attempt.dispatchedAt.getTime() - EVIDENCE_CLOCK_SKEW_MS ||
    observedAt > now.getTime() + EVIDENCE_CLOCK_SKEW_MS
  ) {
    throw new AttemptRefusedError("EVIDENCE_INVALID");
  }
}

export function reconcileAttempt(
  attempt: ApplicationAttempt,
  reconciliation: ReconciliationEvidence,
  now: Date,
): ApplicationAttempt {
  if (attempt.status !== "ambiguous" && attempt.status !== "taken_over") {
    throw new AttemptRefusedError("ILLEGAL_ATTEMPT_TRANSITION");
  }
  const resolvedAt = new Date(now.getTime());
  switch (reconciliation.kind) {
    case "provider_confirmation":
      assertEvidence(reconciliation.evidence);
      assertProviderEvidence(attempt, reconciliation.evidence, now);
      return { ...attempt, status: "confirmed", resolvedAt, evidence: reconciliation.evidence };
    case "user_attested_submitted":
      assertEvidence(reconciliation.evidence);
      if (reconciliation.evidence.kind !== "user_attested") {
        throw new AttemptRefusedError("EVIDENCE_INVALID");
      }
      return { ...attempt, status: "confirmed", resolvedAt, evidence: reconciliation.evidence };
    case "provider_absence_verified":
      if (!HASH.test(reconciliation.fingerprintSha256)) {
        throw new AttemptRefusedError("EVIDENCE_INVALID");
      }
      return { ...attempt, status: "reconciled_not_submitted", resolvedAt };
    case "user_attested_not_submitted":
      if (!reconciliation.acknowledgesDuplicateRisk) {
        throw new AttemptRefusedError("RECONCILIATION_REFUSED");
      }
      return { ...attempt, status: "reconciled_not_submitted", resolvedAt };
  }
}
