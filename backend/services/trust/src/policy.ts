const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;

export const trustCaseStates = Object.freeze([
  "needs_review",
  "accepted",
  "rejected",
  "appeal_pending",
  "withdrawn",
  "taken_down",
] as const);

export const trustReasonCodes = Object.freeze([
  "queued_for_review",
  "independently_verified",
  "reviewer_checked_public_page",
  "reviewer_self_checked_public_page",
  "ai_checked_contributed_page",
  "insufficient_evidence",
  "content_mismatch",
  "malicious_or_deceptive",
  "license_or_policy_block",
  "review_window_expired",
  "contributor_withdrawal",
  "verified_requester_takedown",
  "credible_safety_risk",
  "rights_or_policy_violation",
  "development_test_removal",
  "new_or_corrected_evidence",
  "decision_upheld",
  "decision_reversed",
] as const);

export const trustSignalCodes = Object.freeze([
  "contributor_submission_verified",
  "contributor_submission_incorrect",
  "contributor_abuse_detected",
  "source_observation_corroborated",
  "source_content_conflict",
  "source_safety_risk",
  "adverse_decision_reversed",
] as const);

export type TrustCaseState = (typeof trustCaseStates)[number];
export type TrustReasonCode = (typeof trustReasonCodes)[number];
export type TrustSignalCode = (typeof trustSignalCodes)[number];
export type AdverseTrustState = Extract<TrustCaseState, "rejected" | "taken_down">;

export interface AdverseDecision {
  state: AdverseTrustState;
  reviewerId: string;
  decidedAt: Date;
  appealDeadlineAt: Date;
}

export interface TrustCase {
  id: string;
  contributionId: string;
  contributorUserId: string;
  policyVersion: string;
  appealWindowMilliseconds: number;
  state: TrustCaseState;
  version: number;
  appealCount: 0 | 1;
  adverseDecision: AdverseDecision | null;
  pendingAppealEvidenceDigestSha256: string | null;
  /** Last accepted independent provider proof; null for historical decisions without a basis. */
  independentEvidenceDigestSha256: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface TrustPolicy {
  version: string;
  appealWindowMilliseconds: number;
}

export interface TrustTransition {
  trustCase: TrustCase;
  action:
    | "opened"
    | "review_accepted"
    | "review_rejected"
    | "withdrawn"
    | "taken_down"
    | "appeal_filed"
    | "appeal_upheld"
    | "appeal_reversed";
  actorKind: "system" | "reviewer" | "contributor";
  actorId: string;
  reasonCode: TrustReasonCode;
  evidenceDigestSha256: string | null;
  /** Present only on a decision made by AI review (ADR-066); stored with the decision. */
  automatedReview?: AutomatedReviewRecord;
  /** True for every AI review decision, including an expired one that has no model answer. */
  automated?: true;
}

export const minimumAutomaticAcceptanceConfidence = 0.9;

/** The model's answer and what produced it. Codes and identifiers only, never posting text. */
export interface AutomatedReviewRecord {
  decision: "accept" | "reject";
  concerns: readonly string[];
  confidence: number;
  provider: string;
  model: string;
  modelVersion: string;
  promptId: string;
  promptVersion: string;
}

export class TrustPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TrustPolicyError";
  }
}

function uuid(value: string, field: string): string {
  if (!UUID_PATTERN.test(value)) throw new TrustPolicyError(`${field} must be a lowercase UUID`);
  return value;
}

function digest(value: string, field: string): string {
  if (!SHA256_PATTERN.test(value)) throw new TrustPolicyError(`${field} must be a SHA-256 digest`);
  return value;
}

function instant(value: Date, field: string): Date {
  if (!Number.isFinite(value.getTime())) throw new TrustPolicyError(`${field} must be valid`);
  return new Date(value.getTime());
}

function next(base: TrustCase, occurredAt: Date): TrustCase {
  const at = instant(occurredAt, "occurredAt");
  if (at < base.updatedAt) throw new TrustPolicyError("Trust case chronology cannot regress");
  if (!Number.isSafeInteger(base.version) || base.version < 1) {
    throw new TrustPolicyError("Trust case version is invalid");
  }
  return { ...base, version: base.version + 1, updatedAt: at };
}

function adverse(
  state: AdverseTrustState,
  reviewerId: string,
  decidedAt: Date,
  appealWindowMilliseconds: number,
): AdverseDecision {
  const at = instant(decidedAt, "decidedAt");
  return {
    state,
    reviewerId: uuid(reviewerId, "reviewerId"),
    decidedAt: at,
    appealDeadlineAt: new Date(at.getTime() + appealWindowMilliseconds),
  };
}

function policy(value: TrustPolicy): TrustPolicy {
  if (!/^[a-z0-9][a-z0-9._-]{2,99}$/.test(value.version)) {
    throw new TrustPolicyError("Trust policy version is invalid");
  }
  if (
    !Number.isSafeInteger(value.appealWindowMilliseconds) ||
    value.appealWindowMilliseconds < 1 ||
    value.appealWindowMilliseconds > 365 * 24 * 60 * 60 * 1_000
  ) {
    throw new TrustPolicyError("Trust appeal window is outside the technical bound");
  }
  return { ...value };
}

export function openTrustCase(input: {
  caseId: string;
  contributionId: string;
  contributorUserId: string;
  systemActorId: string;
  policy: TrustPolicy;
  occurredAt: Date;
}): TrustTransition {
  const occurredAt = instant(input.occurredAt, "occurredAt");
  const selectedPolicy = policy(input.policy);
  const trustCase: TrustCase = {
    id: uuid(input.caseId, "caseId"),
    contributionId: uuid(input.contributionId, "contributionId"),
    contributorUserId: uuid(input.contributorUserId, "contributorUserId"),
    policyVersion: selectedPolicy.version,
    appealWindowMilliseconds: selectedPolicy.appealWindowMilliseconds,
    state: "needs_review",
    version: 1,
    appealCount: 0,
    adverseDecision: null,
    pendingAppealEvidenceDigestSha256: null,
    independentEvidenceDigestSha256: null,
    createdAt: occurredAt,
    updatedAt: occurredAt,
  };
  return {
    trustCase,
    action: "opened",
    actorKind: "system",
    actorId: uuid(input.systemActorId, "systemActorId"),
    reasonCode: "queued_for_review",
    evidenceDigestSha256: null,
  };
}

export function decideContributionReview(
  current: TrustCase,
  input: {
    reviewerId: string;
    outcome: "accepted" | "rejected";
    reasonCode:
      | "independently_verified"
      | "reviewer_checked_public_page"
      | "reviewer_self_checked_public_page"
      | "insufficient_evidence"
      | "content_mismatch"
      | "malicious_or_deceptive"
      | "license_or_policy_block";
    evidenceDigestSha256: string;
    independentEvidenceDigestSha256?: string;
    occurredAt: Date;
  },
): TrustTransition {
  if (current.state !== "needs_review") {
    throw new TrustPolicyError("Only a case needing review can receive an initial decision");
  }
  const accepted = input.outcome === "accepted";
  const acceptanceReason =
    input.reasonCode === "independently_verified" ||
    input.reasonCode === "reviewer_checked_public_page" ||
    input.reasonCode === "reviewer_self_checked_public_page";
  if (accepted !== acceptanceReason) {
    throw new TrustPolicyError("Review outcome and fixed reason code do not match");
  }
  const reviewerId = uuid(input.reviewerId, "reviewerId");
  // A person's check of a contributed page (ADR-064) names honestly whether the reviewer is the
  // contributor: the ordinary reason never covers a self-check, and the self-check reason never
  // covers anyone else.
  const selfReview = reviewerId === current.contributorUserId;
  if (
    (input.reasonCode === "reviewer_checked_public_page" && selfReview) ||
    (input.reasonCode === "reviewer_self_checked_public_page" && !selfReview)
  ) {
    throw new TrustPolicyError("The reviewer check reason does not match who reviewed");
  }
  const independentEvidenceDigestSha256 = accepted
    ? digest(input.independentEvidenceDigestSha256 ?? "", "independentEvidenceDigestSha256")
    : null;
  if (accepted && independentEvidenceDigestSha256 !== input.evidenceDigestSha256) {
    throw new TrustPolicyError("Initial acceptance must bind the reviewed independent evidence");
  }
  if (!accepted && input.independentEvidenceDigestSha256 !== undefined) {
    throw new TrustPolicyError("A rejected review cannot establish independent evidence");
  }
  const updated = next(current, input.occurredAt);
  const trustCase: TrustCase = {
    ...updated,
    state: input.outcome,
    independentEvidenceDigestSha256,
    adverseDecision: accepted
      ? null
      : adverse("rejected", reviewerId, updated.updatedAt, current.appealWindowMilliseconds),
  };
  return {
    trustCase,
    action: accepted ? "review_accepted" : "review_rejected",
    actorKind: "reviewer",
    actorId: reviewerId,
    reasonCode: input.reasonCode,
    evidenceDigestSha256: digest(input.evidenceDigestSha256, "evidenceDigestSha256"),
  };
}

const maliciousConcerns: ReadonlySet<string> = new Set([
  "possible_scam",
  "requests_payment",
  "requests_sensitive_personal_data",
  "directs_applicants_off_site",
  "unsafe_or_deceptive_content",
  "embedded_instructions",
]);
const mismatchConcerns: ReadonlySet<string> = new Set([
  "not_a_job_posting",
  "content_unrelated_to_title",
]);

function automatedRejectionReason(
  concerns: readonly string[],
): Extract<
  TrustReasonCode,
  | "malicious_or_deceptive"
  | "license_or_policy_block"
  | "content_mismatch"
  | "insufficient_evidence"
> {
  if (concerns.some((concern) => maliciousConcerns.has(concern))) return "malicious_or_deceptive";
  if (concerns.includes("license_or_rights_concern")) return "license_or_policy_block";
  if (concerns.some((concern) => mismatchConcerns.has(concern))) return "content_mismatch";
  return "insufficient_evidence";
}

function automatedReviewRecord(value: AutomatedReviewRecord): AutomatedReviewRecord {
  const labels = [
    value.provider,
    value.model,
    value.modelVersion,
    value.promptId,
    value.promptVersion,
  ];
  if (
    (value.decision !== "accept" && value.decision !== "reject") ||
    !Array.isArray(value.concerns) ||
    value.concerns.some((code) => typeof code !== "string" || !/^[a-z][a-z_]{2,63}$/.test(code)) ||
    typeof value.confidence !== "number" ||
    !(value.confidence >= 0 && value.confidence <= 1) ||
    labels.some(
      (label) => typeof label !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/.test(label),
    )
  ) {
    throw new TrustPolicyError("The automated review record is invalid");
  }
  return {
    decision: value.decision,
    concerns: [...value.concerns],
    confidence: value.confidence,
    provider: value.provider,
    model: value.model,
    modelVersion: value.modelVersion,
    promptId: value.promptId,
    promptVersion: value.promptVersion,
  };
}

/** The whole bar for an AI acceptance. The model advises; this rule decides (ADR-066). */
export function automatedReviewAccepts(review: AutomatedReviewRecord): boolean {
  const { decision, concerns, confidence } = automatedReviewRecord(review);
  return (
    decision === "accept" &&
    concerns.length === 0 &&
    confidence >= minimumAutomaticAcceptanceConfidence
  );
}

/**
 * A decision made by AI review. Anything short of the acceptance bar is a rejection. A null review
 * means no usable answer arrived inside the review window, which can only ever be a rejection.
 */
export function decideAutomatedReview(
  current: TrustCase,
  input: {
    reviewerId: string;
    review: AutomatedReviewRecord | null;
    origin: "independent_provider_fetch" | "contributed_page";
    evidenceDigestSha256: string;
    occurredAt: Date;
  },
): TrustTransition {
  if (current.state !== "needs_review") {
    throw new TrustPolicyError("Only a case needing review can receive an initial decision");
  }
  const reviewerId = uuid(input.reviewerId, "reviewerId");
  if (reviewerId === current.contributorUserId) {
    throw new TrustPolicyError("The automated reviewer cannot be the contributor");
  }
  const evidenceDigestSha256 = digest(input.evidenceDigestSha256, "evidenceDigestSha256");
  const review = input.review ? automatedReviewRecord(input.review) : null;
  const accepted = review !== null && automatedReviewAccepts(review);
  const updated = next(current, input.occurredAt);
  return {
    trustCase: {
      ...updated,
      state: accepted ? "accepted" : "rejected",
      independentEvidenceDigestSha256: accepted ? evidenceDigestSha256 : null,
      adverseDecision: accepted
        ? null
        : adverse("rejected", reviewerId, updated.updatedAt, current.appealWindowMilliseconds),
    },
    action: accepted ? "review_accepted" : "review_rejected",
    actorKind: "reviewer",
    actorId: reviewerId,
    reasonCode: !review
      ? "review_window_expired"
      : accepted
        ? input.origin === "contributed_page"
          ? "ai_checked_contributed_page"
          : "independently_verified"
        : automatedRejectionReason(review.concerns),
    evidenceDigestSha256,
    automated: true,
    ...(review ? { automatedReview: review } : {}),
  };
}

export function withdrawContribution(
  current: TrustCase,
  input: { contributorUserId: string; occurredAt: Date },
): TrustTransition {
  if (uuid(input.contributorUserId, "contributorUserId") !== current.contributorUserId) {
    throw new TrustPolicyError("Only the contribution owner can withdraw it");
  }
  if (current.state === "withdrawn")
    throw new TrustPolicyError("Contribution is already withdrawn");
  const trustCase = {
    ...next(current, input.occurredAt),
    state: "withdrawn" as const,
    pendingAppealEvidenceDigestSha256: null,
    independentEvidenceDigestSha256: null,
  };
  return {
    trustCase,
    action: "withdrawn",
    actorKind: "contributor",
    actorId: current.contributorUserId,
    reasonCode: "contributor_withdrawal",
    evidenceDigestSha256: null,
  };
}

export function takeDownContribution(
  current: TrustCase,
  input: {
    reviewerId: string;
    reasonCode:
      | "verified_requester_takedown"
      | "credible_safety_risk"
      | "rights_or_policy_violation"
      | "development_test_removal";
    evidenceDigestSha256: string;
    occurredAt: Date;
  },
): TrustTransition {
  if (current.state !== "accepted") {
    throw new TrustPolicyError("Only an accepted contribution can receive a takedown decision");
  }
  const reviewerId = uuid(input.reviewerId, "reviewerId");
  const updated = next(current, input.occurredAt);
  const trustCase: TrustCase = {
    ...updated,
    state: "taken_down",
    adverseDecision: adverse(
      "taken_down",
      reviewerId,
      updated.updatedAt,
      current.appealWindowMilliseconds,
    ),
  };
  return {
    trustCase,
    action: "taken_down",
    actorKind: "reviewer",
    actorId: reviewerId,
    reasonCode: input.reasonCode,
    evidenceDigestSha256: digest(input.evidenceDigestSha256, "evidenceDigestSha256"),
  };
}

export function fileTrustAppeal(
  current: TrustCase,
  input: {
    contributorUserId: string;
    evidenceDigestSha256: string;
    occurredAt: Date;
  },
): TrustTransition {
  if (uuid(input.contributorUserId, "contributorUserId") !== current.contributorUserId) {
    throw new TrustPolicyError("Only the contribution owner can appeal");
  }
  if (current.appealCount !== 0) throw new TrustPolicyError("Only one appeal is allowed");
  if (
    (current.state !== "rejected" && current.state !== "taken_down") ||
    !current.adverseDecision
  ) {
    throw new TrustPolicyError("Only an adverse decision can be appealed");
  }
  const occurredAt = instant(input.occurredAt, "occurredAt");
  if (occurredAt > current.adverseDecision.appealDeadlineAt) {
    throw new TrustPolicyError("The configured appeal window has closed");
  }
  const evidenceDigestSha256 = digest(input.evidenceDigestSha256, "evidenceDigestSha256");
  const trustCase: TrustCase = {
    ...next(current, occurredAt),
    state: "appeal_pending",
    appealCount: 1,
    pendingAppealEvidenceDigestSha256: evidenceDigestSha256,
  };
  return {
    trustCase,
    action: "appeal_filed",
    actorKind: "contributor",
    actorId: current.contributorUserId,
    reasonCode: "new_or_corrected_evidence",
    evidenceDigestSha256,
  };
}

export function decideTrustAppeal(
  current: TrustCase,
  input: {
    reviewerId: string;
    outcome: "upheld" | "reversed";
    evidenceDigestSha256: string;
    independentEvidenceDigestSha256?: string;
    occurredAt: Date;
  },
): TrustTransition {
  if (input.outcome !== "upheld" && input.outcome !== "reversed") {
    throw new TrustPolicyError("Appeal outcome is invalid");
  }
  if (current.state !== "appeal_pending" || !current.adverseDecision) {
    throw new TrustPolicyError("No appeal is pending");
  }
  const reviewerId = uuid(input.reviewerId, "reviewerId");
  if (reviewerId === current.adverseDecision.reviewerId) {
    throw new TrustPolicyError("An appeal requires a different reviewer");
  }
  if (input.outcome === "upheld" && input.independentEvidenceDigestSha256 !== undefined) {
    throw new TrustPolicyError("An upheld appeal cannot establish independent evidence");
  }
  const trustCase: TrustCase = {
    ...next(current, input.occurredAt),
    state: input.outcome === "upheld" ? current.adverseDecision.state : "accepted",
    pendingAppealEvidenceDigestSha256: null,
    independentEvidenceDigestSha256:
      input.outcome === "reversed"
        ? digest(input.independentEvidenceDigestSha256 ?? "", "independentEvidenceDigestSha256")
        : current.independentEvidenceDigestSha256,
  };
  return {
    trustCase,
    action: input.outcome === "upheld" ? "appeal_upheld" : "appeal_reversed",
    actorKind: "reviewer",
    actorId: reviewerId,
    reasonCode: input.outcome === "upheld" ? "decision_upheld" : "decision_reversed",
    evidenceDigestSha256: digest(input.evidenceDigestSha256, "evidenceDigestSha256"),
  };
}

export function validateTrustSignal(input: {
  subjectKind: "contributor" | "source";
  signalCode: TrustSignalCode;
  referenceDigestSha256: string;
}): void {
  if (!(trustSignalCodes as readonly string[]).includes(input.signalCode)) {
    throw new TrustPolicyError("Trust signal code is invalid");
  }
  const contributorSignal = input.signalCode.startsWith("contributor_");
  const sourceSignal = input.signalCode.startsWith("source_");
  if (
    (input.subjectKind === "contributor" &&
      !contributorSignal &&
      input.signalCode !== "adverse_decision_reversed") ||
    (input.subjectKind === "source" && !sourceSignal)
  ) {
    throw new TrustPolicyError("Trust signal subject and fixed code do not match");
  }
  digest(input.referenceDigestSha256, "referenceDigestSha256");
}

export function validateTrustSignalForCase(
  trustCase: TrustCase,
  input: Parameters<typeof validateTrustSignal>[0],
): void {
  validateTrustSignal(input);
  if (input.subjectKind === "source") return;
  if (input.signalCode === "contributor_submission_verified" && trustCase.state !== "accepted") {
    throw new TrustPolicyError("Verified contributor evidence requires an accepted decision");
  }
  if (
    (input.signalCode === "contributor_submission_incorrect" ||
      input.signalCode === "contributor_abuse_detected") &&
    (!trustCase.adverseDecision ||
      trustCase.appealCount !== 0 ||
      (trustCase.state !== "rejected" && trustCase.state !== "taken_down"))
  ) {
    throw new TrustPolicyError("Adverse contributor evidence must remain eligible for appeal");
  }
  if (
    input.signalCode === "adverse_decision_reversed" &&
    (trustCase.state !== "accepted" || trustCase.appealCount !== 1)
  ) {
    throw new TrustPolicyError("Reversal evidence requires a completed reversal");
  }
}
