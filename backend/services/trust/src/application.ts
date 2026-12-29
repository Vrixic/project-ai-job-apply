import { createHash } from "node:crypto";
import {
  type AutomatedReviewRecord,
  automatedReviewAccepts,
  type TrustCase,
  type TrustPolicy,
  TrustPolicyError,
  type TrustReasonCode,
} from "./policy.js";
import { parseTrustReviewQueue, trustReviewQueueCursor } from "./review-queue.js";
import {
  type OwnerTrustCaseView,
  type PostgresTrustStore,
  TrustVersionConflictError,
} from "./store.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;

export const contributorTrustActions = Object.freeze(["read", "withdraw", "appeal"] as const);
export const trustReviewerRoles = Object.freeze([
  "case_reader",
  "case_opener",
  "initial_reviewer",
  "takedown_reviewer",
  "appeal_reviewer",
] as const);
export const trustEvidencePurposes = Object.freeze([
  "independent_verification",
  "initial_review",
  "takedown",
  "appeal_resolution",
] as const);

export type ContributorTrustAction = (typeof contributorTrustActions)[number];
export type TrustReviewerRole = (typeof trustReviewerRoles)[number];
export type TrustEvidencePurpose = (typeof trustEvidencePurposes)[number];
export type InitialReviewReasonCode = Extract<
  TrustReasonCode,
  | "independently_verified"
  | "reviewer_checked_public_page"
  | "reviewer_self_checked_public_page"
  | "insufficient_evidence"
  | "content_mismatch"
  | "malicious_or_deceptive"
  | "license_or_policy_block"
>;
export type TakedownReasonCode = Extract<
  TrustReasonCode,
  | "verified_requester_takedown"
  | "credible_safety_risk"
  | "rights_or_policy_violation"
  | "development_test_removal"
>;

export type TrustApplicationErrorCode =
  | "access_denied"
  | "dependency_unavailable"
  | "evidence_not_verified"
  | "invalid_request"
  | "invalid_state"
  | "not_found"
  | "policy_unavailable"
  | "version_conflict";

const safeErrorMessages: Readonly<Record<TrustApplicationErrorCode, string>> = Object.freeze({
  access_denied: "The Trust operation is not authorized",
  dependency_unavailable: "A required Trust dependency is unavailable",
  evidence_not_verified: "The required evidence could not be verified",
  invalid_request: "The Trust request is invalid",
  invalid_state: "The Trust case does not allow this operation",
  not_found: "The Trust case was not found",
  policy_unavailable: "No approved Trust policy is available",
  version_conflict: "The Trust case version changed",
});

export class TrustApplicationError extends Error {
  constructor(readonly code: TrustApplicationErrorCode) {
    super(safeErrorMessages[code]);
    this.name = "TrustApplicationError";
  }
}

export interface ContributorAccountAuthorityPort {
  authorize(input: { contributorUserId: string; action: ContributorTrustAction }): Promise<boolean>;
}

export interface ReviewerAuthorityPort {
  authorize(input: { reviewerId: string; role: TrustReviewerRole }): Promise<boolean>;
}

/**
 * A reviewer id and a contributor's account id are different kinds of id and are never equal, so
 * "is this reviewer the contributor" is answered by the owner of managed identities: the account
 * the reviewer's own sign-in belongs to, or null when that identity has no candidate account.
 */
export interface ReviewerAccountPort {
  userId(input: { reviewerId: string }): Promise<string | null>;
}

export interface VerifiedRequesterTakedownAuthorityPort {
  authorize(input: {
    reviewerId: string;
    contributionId: string;
    evidenceDigestSha256: string;
  }): Promise<boolean>;
}

export interface ContributionEligibilityEvidence {
  contributionId: string;
  contributorUserId: string;
  eligibleForTrustReview: boolean;
}

export interface ContributionEligibilityEvidencePort {
  readReviewEvidence?(input: {
    contributionId: string;
    contributorUserId: string;
  }): Promise<ReviewerContributionEvidence | null>;
  readEligibility(contributionId: string): Promise<ContributionEligibilityEvidence | null>;
  verifyEvidence(input: {
    contributionId: string;
    evidenceDigestSha256: string;
    purpose: TrustEvidencePurpose;
    /** Present for new acceptance (initial or reversed appeal); historical reads stay available. */
    freshAt?: string;
  }): Promise<boolean>;
}

export interface ReviewerContributionEvidence {
  contributionId: string;
  evidenceDigestSha256: string;
  verifiedAt: string;
  /**
   * What backs the evidence (ADR-064): the server's own read of the provider, or the page the
   * contributor's browser showed, which only a person's check of the live address can accept.
   */
  origin: "independent_provider_fetch" | "contributed_page";
  provider: "greenhouse" | "lever" | "ashby" | "workday" | "other";
  sourceUrl: string;
  title: string;
  companyName: string;
  description: string;
  locations: string[];
  department?: string;
  workMode?: "remote" | "hybrid" | "on_site" | "unknown";
  employmentType?: "full_time" | "part_time" | "contract" | "internship" | "unknown";
}

export interface ApprovedTrustPolicyPort {
  readApprovedPolicy(): Promise<TrustPolicy | null>;
}

export interface TrustApplicationStore {
  open(input: Parameters<PostgresTrustStore["open"]>[0]): Promise<TrustCase>;
  review(
    caseId: string,
    expectedVersion: number,
    input: Parameters<PostgresTrustStore["review"]>[2],
  ): Promise<TrustCase>;
  listAutomatedAcceptances?(
    ...input: Parameters<PostgresTrustStore["listAutomatedAcceptances"]>
  ): ReturnType<PostgresTrustStore["listAutomatedAcceptances"]>;
  reviewAutomatically?(
    caseId: string,
    expectedVersion: number,
    input: Parameters<PostgresTrustStore["reviewAutomatically"]>[2],
  ): Promise<TrustCase>;
  withdraw(
    caseId: string,
    expectedVersion: number,
    input: Parameters<PostgresTrustStore["withdraw"]>[2],
  ): Promise<TrustCase>;
  takeDown(
    caseId: string,
    expectedVersion: number,
    input: Parameters<PostgresTrustStore["takeDown"]>[2],
  ): Promise<TrustCase>;
  appeal(
    caseId: string,
    expectedVersion: number,
    input: Parameters<PostgresTrustStore["appeal"]>[2],
  ): Promise<TrustCase>;
  resolveAppeal(
    caseId: string,
    expectedVersion: number,
    input: Parameters<PostgresTrustStore["resolveAppeal"]>[2],
  ): Promise<TrustCase>;
  readOwnerCase(ownerUserId: string, caseId: string): Promise<OwnerTrustCaseView | null>;
  readOwnerCaseByContribution(
    ownerUserId: string,
    contributionId: string,
  ): Promise<OwnerTrustCaseView | null>;
  readReviewerCase(caseId: string): Promise<TrustCase | null>;
  listReviewerCases?: PostgresTrustStore["listReviewerCases"];
}

export interface TrustApplicationDependencies {
  store?: TrustApplicationStore;
  contributorAccountAuthority?: ContributorAccountAuthorityPort;
  reviewerAuthority?: ReviewerAuthorityPort;
  /**
   * Unavailable by default, which refuses every acceptance of a contributed page: without it
   * nothing can show that the reviewer is not the contributor (ADR-064).
   */
  reviewerAccount?: ReviewerAccountPort;
  verifiedRequesterTakedownAuthority?: VerifiedRequesterTakedownAuthorityPort;
  /** Deny by default; runtime must bind development, exact contribution and test evidence. */
  developmentTestTakedownAuthority?: VerifiedRequesterTakedownAuthorityPort;
  contributionEvidence?: ContributionEligibilityEvidencePort;
  approvedPolicy?: ApprovedTrustPolicyPort;
  /**
   * Deny by default. Development alone may let a contributor accept their own contributed page,
   * so the owner can test without a second person; the decision records it as a self-check.
   */
  allowContributorSelfCheck?: () => boolean;
  /**
   * The one identity that may record AI review decisions (ADR-066). Absent by default, which
   * refuses every one of them. A host that serves people must never set it.
   */
  automatedReviewerId?: string;
  systemActorId?: string;
  now?: () => Date;
}

const denyContributorAuthority: ContributorAccountAuthorityPort = {
  authorize: async () => false,
};
const denyReviewerAuthority: ReviewerAuthorityPort = { authorize: async () => false };
const denyVerifiedRequesterAuthority: VerifiedRequesterTakedownAuthorityPort = {
  authorize: async () => false,
};
const unavailableContributionEvidence: ContributionEligibilityEvidencePort = {
  readEligibility: async () => {
    throw new Error("unavailable");
  },
  verifyEvidence: async () => {
    throw new Error("unavailable");
  },
};
const unavailableReviewerAccount: ReviewerAccountPort = {
  userId: async () => {
    throw new Error("unavailable");
  },
};
const unavailableApprovedPolicy: ApprovedTrustPolicyPort = {
  readApprovedPolicy: async () => {
    throw new Error("unavailable");
  },
};
const unavailableStore: TrustApplicationStore = {
  open: async () => {
    throw new Error("unavailable");
  },
  review: async () => {
    throw new Error("unavailable");
  },
  withdraw: async () => {
    throw new Error("unavailable");
  },
  takeDown: async () => {
    throw new Error("unavailable");
  },
  appeal: async () => {
    throw new Error("unavailable");
  },
  resolveAppeal: async () => {
    throw new Error("unavailable");
  },
  readOwnerCase: async () => {
    throw new Error("unavailable");
  },
  readOwnerCaseByContribution: async () => {
    throw new Error("unavailable");
  },
  readReviewerCase: async () => {
    throw new Error("unavailable");
  },
};

/** How long AI review may keep trying one share before it is closed (ADR-066). */
export const automatedReviewWindowMilliseconds = 24 * 60 * 60_000;

/** One undo call stays well inside a request's time limit. */
const undoBatchSize = 25;

/** Evidence backs an acceptance only when it is exactly dated, not from the future, and under a day old. */
export function isTrustEvidenceFresh(verifiedAt: unknown, at: Date): boolean {
  const parsed = typeof verifiedAt === "string" ? Date.parse(verifiedAt) : Number.NaN;
  const age = at.getTime() - parsed;
  return (
    Number.isFinite(parsed) &&
    new Date(parsed).toISOString() === verifiedAt &&
    age >= 0 &&
    age <= 24 * 60 * 60_000
  );
}

function invalidRequest(): never {
  throw new TrustApplicationError("invalid_request");
}

function uuid(value: string): string {
  if (!UUID_PATTERN.test(value)) invalidRequest();
  return value;
}

function digest(value: string): string {
  if (!SHA256_PATTERN.test(value)) invalidRequest();
  return value;
}

function version(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) invalidRequest();
  return value;
}

function instant(value: Date): Date {
  const timestamp = Date.prototype.getTime.call(value);
  if (!Number.isFinite(timestamp)) {
    throw new TrustApplicationError("dependency_unavailable");
  }
  return new Date(timestamp);
}

async function dependency<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof TrustApplicationError) throw error;
    throw new TrustApplicationError("dependency_unavailable");
  }
}

async function storeOperation<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof TrustApplicationError) throw error;
    if (error instanceof TrustVersionConflictError) {
      throw new TrustApplicationError("version_conflict");
    }
    if (error instanceof TrustPolicyError) {
      throw new TrustApplicationError("invalid_state");
    }
    throw new TrustApplicationError("dependency_unavailable");
  }
}

export class TrustApplicationService {
  private readonly store: TrustApplicationStore;
  private readonly contributorAccountAuthority: ContributorAccountAuthorityPort;
  private readonly reviewerAuthority: ReviewerAuthorityPort;
  private readonly reviewerAccount: ReviewerAccountPort;
  private readonly verifiedRequesterTakedownAuthority: VerifiedRequesterTakedownAuthorityPort;
  private readonly developmentTestTakedownAuthority: VerifiedRequesterTakedownAuthorityPort;
  private readonly contributionEvidence: ContributionEligibilityEvidencePort;
  private readonly approvedPolicy: ApprovedTrustPolicyPort;
  private readonly allowContributorSelfCheck: () => boolean;
  private readonly automatedReviewerId: string | null;
  private readonly systemActorId: string | null;
  private readonly now: () => Date;

  constructor(dependencies: TrustApplicationDependencies = {}) {
    this.store = dependencies.store ?? unavailableStore;
    this.contributorAccountAuthority =
      dependencies.contributorAccountAuthority ?? denyContributorAuthority;
    this.reviewerAuthority = dependencies.reviewerAuthority ?? denyReviewerAuthority;
    this.reviewerAccount = dependencies.reviewerAccount ?? unavailableReviewerAccount;
    this.verifiedRequesterTakedownAuthority =
      dependencies.verifiedRequesterTakedownAuthority ?? denyVerifiedRequesterAuthority;
    this.developmentTestTakedownAuthority =
      dependencies.developmentTestTakedownAuthority ?? denyVerifiedRequesterAuthority;
    this.contributionEvidence =
      dependencies.contributionEvidence ?? unavailableContributionEvidence;
    this.approvedPolicy = dependencies.approvedPolicy ?? unavailableApprovedPolicy;
    this.allowContributorSelfCheck = dependencies.allowContributorSelfCheck ?? (() => false);
    this.automatedReviewerId = dependencies.automatedReviewerId ?? null;
    this.systemActorId = dependencies.systemActorId ?? null;
    this.now = dependencies.now ?? (() => new Date());
  }

  async readOwnerCase(input: {
    contributorUserId: string;
    contributionId: string;
  }): Promise<OwnerTrustCaseView> {
    const contributorUserId = uuid(input.contributorUserId);
    const contributionId = uuid(input.contributionId);
    await this.authorizeContributor(contributorUserId, "read");
    const trustCase = await storeOperation(() =>
      this.store.readOwnerCaseByContribution(contributorUserId, contributionId),
    );
    if (!trustCase) throw new TrustApplicationError("not_found");
    return trustCase;
  }

  async withdrawOwnerContribution(input: {
    contributorUserId: string;
    contributionId: string;
    expectedVersion: number;
  }): Promise<OwnerTrustCaseView> {
    const contributorUserId = uuid(input.contributorUserId);
    const contributionId = uuid(input.contributionId);
    const expectedVersion = version(input.expectedVersion);
    await this.authorizeContributor(contributorUserId, "withdraw");
    const current = await this.requireOwnerContribution(
      contributorUserId,
      contributionId,
      expectedVersion,
    );
    await storeOperation(() =>
      this.store.withdraw(current.id, expectedVersion, {
        contributorUserId,
        occurredAt: this.occurredAt(),
      }),
    );
    return this.requireOwnerContribution(contributorUserId, contributionId);
  }

  async appealOwnerDecision(input: {
    contributorUserId: string;
    contributionId: string;
    expectedVersion: number;
    evidenceDigestSha256: string;
  }): Promise<OwnerTrustCaseView> {
    const contributorUserId = uuid(input.contributorUserId);
    const contributionId = uuid(input.contributionId);
    const expectedVersion = version(input.expectedVersion);
    const evidenceDigestSha256 = digest(input.evidenceDigestSha256);
    await this.authorizeContributor(contributorUserId, "appeal");
    const current = await this.requireOwnerContribution(
      contributorUserId,
      contributionId,
      expectedVersion,
    );
    await storeOperation(() =>
      this.store.appeal(current.id, expectedVersion, {
        contributorUserId,
        evidenceDigestSha256,
        occurredAt: this.occurredAt(),
      }),
    );
    return this.requireOwnerContribution(contributorUserId, contributionId);
  }

  async openReview(input: { reviewerId: string; contributionId: string }): Promise<TrustCase> {
    const reviewerId = uuid(input.reviewerId);
    const contributionId = uuid(input.contributionId);
    const caseId = trustCaseIdForContribution(contributionId);
    await this.authorizeReviewer(reviewerId, "case_opener");
    const eligibility = await dependency(() =>
      this.contributionEvidence.readEligibility(contributionId),
    );
    if (!eligibility) throw new TrustApplicationError("not_found");
    this.validateEligibility(eligibility, contributionId);
    if (!eligibility.eligibleForTrustReview) {
      throw new TrustApplicationError("invalid_state");
    }
    const policy = await dependency(() => this.approvedPolicy.readApprovedPolicy());
    if (!policy) throw new TrustApplicationError("policy_unavailable");
    if (
      !/^[a-z0-9][a-z0-9._-]{2,99}$/.test(policy.version) ||
      !Number.isSafeInteger(policy.appealWindowMilliseconds) ||
      policy.appealWindowMilliseconds < 1 ||
      policy.appealWindowMilliseconds > 365 * 24 * 60 * 60 * 1_000
    ) {
      throw new TrustApplicationError("policy_unavailable");
    }
    if (!this.systemActorId) throw new TrustApplicationError("dependency_unavailable");
    if (!UUID_PATTERN.test(this.systemActorId)) {
      throw new TrustApplicationError("dependency_unavailable");
    }
    const systemActorId = this.systemActorId;
    return storeOperation(() =>
      this.store.open({
        caseId,
        contributionId,
        contributorUserId: eligibility.contributorUserId,
        systemActorId,
        policy,
        occurredAt: this.occurredAt(),
      }),
    );
  }

  async readReviewerCase(input: { reviewerId: string; caseId: string }): Promise<TrustCase> {
    const reviewerId = uuid(input.reviewerId);
    const caseId = uuid(input.caseId);
    await this.authorizeReviewer(reviewerId, "case_reader");
    const trustCase = await storeOperation(() => this.store.readReviewerCase(caseId));
    if (!trustCase) throw new TrustApplicationError("not_found");
    return trustCase;
  }

  async listReviewerCases(input: {
    reviewerId: string;
    state?: string;
    pageSize?: number;
    cursor?: string;
  }): Promise<{ items: TrustCase[]; nextCursor?: string }> {
    const reviewerId = uuid(input.reviewerId);
    await this.authorizeReviewer(reviewerId, "case_reader");
    let query: ReturnType<typeof parseTrustReviewQueue>;
    try {
      query = parseTrustReviewQueue(input);
    } catch {
      throw new TrustApplicationError("invalid_request");
    }
    const listReviewerCases = this.store.listReviewerCases?.bind(this.store);
    if (!listReviewerCases) throw new TrustApplicationError("dependency_unavailable");
    const rows = await storeOperation(() => listReviewerCases(query));
    if (rows.length > query.pageSize + 1 || rows.some((row) => row.state !== query.state))
      throw new TrustApplicationError("dependency_unavailable");
    const items = rows.slice(0, query.pageSize);
    const last = items.at(-1);
    return {
      items,
      ...(rows.length > query.pageSize && last
        ? { nextCursor: trustReviewQueueCursor(query, last) }
        : {}),
    };
  }

  async readReviewerEvidence(input: {
    reviewerId: string;
    caseId: string;
  }): Promise<{ caseId: string; caseVersion: number; evidence: ReviewerContributionEvidence }> {
    const current = await this.readReviewerCase(input);
    const readReviewEvidence = this.contributionEvidence.readReviewEvidence?.bind(
      this.contributionEvidence,
    );
    if (!readReviewEvidence) throw new TrustApplicationError("dependency_unavailable");
    const evidence = await dependency(() =>
      readReviewEvidence({
        contributionId: current.contributionId,
        contributorUserId: current.contributorUserId,
      }),
    );
    if (!evidence) throw new TrustApplicationError("not_found");
    if (
      evidence.contributionId !== current.contributionId ||
      !SHA256_PATTERN.test(evidence.evidenceDigestSha256)
    )
      throw new TrustApplicationError("dependency_unavailable");
    await this.verifyEvidence(
      current.contributionId,
      evidence.evidenceDigestSha256,
      "independent_verification",
    );
    await this.requireReviewerCase(current.id, current.version);
    return { caseId: current.id, caseVersion: current.version, evidence };
  }

  async decideInitialReview(input: {
    reviewerId: string;
    caseId: string;
    expectedVersion: number;
    outcome: "accepted" | "rejected";
    reasonCode: InitialReviewReasonCode;
    evidenceDigestSha256: string;
  }): Promise<TrustCase> {
    const reviewerId = uuid(input.reviewerId);
    const caseId = uuid(input.caseId);
    const expectedVersion = version(input.expectedVersion);
    const evidenceDigestSha256 = digest(input.evidenceDigestSha256);
    this.validateInitialDecision(input.outcome, input.reasonCode);
    await this.authorizeReviewer(reviewerId, "initial_reviewer");
    const current = await this.requireReviewerCase(caseId, expectedVersion);
    await this.requireEligibleContribution(current);
    const decisionAt = this.occurredAt();
    const basis =
      input.outcome === "accepted"
        ? await this.acceptedProviderBasis(current, decisionAt, {
            reviewerId,
            expectedDigest: evidenceDigestSha256,
            reasonCode: input.reasonCode,
          })
        : undefined;
    const independentEvidenceDigestSha256 = basis?.evidenceDigestSha256;
    if (input.outcome === "rejected") {
      await this.verifyEvidence(current.contributionId, evidenceDigestSha256, "initial_review");
    }
    return storeOperation(() =>
      this.store.review(caseId, expectedVersion, {
        // A self-check is the contributor's own act and is recorded as theirs, which is what the
        // case policy and the database guard both require of the self-check reason. Authority for
        // the decision was already established on the reviewer's own identity above.
        reviewerId: basis?.selfCheck ? current.contributorUserId : reviewerId,
        outcome: input.outcome,
        reasonCode: input.reasonCode,
        evidenceDigestSha256,
        ...(independentEvidenceDigestSha256 ? { independentEvidenceDigestSha256 } : {}),
        occurredAt: decisionAt,
      }),
    );
  }

  /**
   * Records an AI review decision (ADR-066). The caller passes the model's answer, never the
   * outcome: the fixed acceptance bar decides. A null review closes a case whose review window
   * ended without a usable answer, and can only reject.
   */
  async decideAutomatedReview(input: {
    reviewerId: string;
    caseId: string;
    expectedVersion: number;
    evidenceDigestSha256: string;
    review: AutomatedReviewRecord | null;
  }): Promise<TrustCase> {
    const reviewerId = uuid(input.reviewerId);
    const caseId = uuid(input.caseId);
    const expectedVersion = version(input.expectedVersion);
    const evidenceDigestSha256 = digest(input.evidenceDigestSha256);
    if (reviewerId !== this.automatedReviewerId) throw new TrustApplicationError("access_denied");
    const reviewAutomatically = this.store.reviewAutomatically?.bind(this.store);
    if (!reviewAutomatically) throw new TrustApplicationError("dependency_unavailable");
    let accepts = false;
    try {
      accepts = input.review !== null && automatedReviewAccepts(input.review);
    } catch {
      invalidRequest();
    }
    const current = await this.requireReviewerCase(caseId, expectedVersion);
    await this.requireEligibleContribution(current);
    const occurredAt = this.occurredAt();
    if (
      input.review === null &&
      occurredAt.getTime() - current.createdAt.getTime() < automatedReviewWindowMilliseconds
    )
      throw new TrustApplicationError("invalid_state");
    const proof = await this.freshProof(current, occurredAt, evidenceDigestSha256, accepts);
    await this.verifyEvidence(
      current.contributionId,
      evidenceDigestSha256,
      "independent_verification",
      accepts ? occurredAt.toISOString() : undefined,
    );
    return storeOperation(() =>
      reviewAutomatically(caseId, expectedVersion, {
        reviewerId,
        review: input.review,
        origin: proof.origin,
        evidenceDigestSha256,
        occurredAt,
      }),
    );
  }

  async takeDownAcceptedContribution(input: {
    reviewerId: string;
    caseId: string;
    expectedVersion: number;
    reasonCode: TakedownReasonCode;
    evidenceDigestSha256: string;
  }): Promise<TrustCase> {
    const reviewerId = uuid(input.reviewerId);
    const caseId = uuid(input.caseId);
    const expectedVersion = version(input.expectedVersion);
    const evidenceDigestSha256 = digest(input.evidenceDigestSha256);
    this.validateTakedownReason(input.reasonCode);
    await this.authorizeReviewer(reviewerId, "takedown_reviewer");
    const current = await this.requireReviewerCase(caseId, expectedVersion);
    if (input.reasonCode === "development_test_removal") {
      const authorized = await dependency(() =>
        this.developmentTestTakedownAuthority.authorize({
          reviewerId,
          contributionId: current.contributionId,
          evidenceDigestSha256,
        }),
      );
      if (!authorized) throw new TrustApplicationError("access_denied");
    } else if (input.reasonCode === "verified_requester_takedown") {
      const authorized = await dependency(() =>
        this.verifiedRequesterTakedownAuthority.authorize({
          reviewerId,
          contributionId: current.contributionId,
          evidenceDigestSha256,
        }),
      );
      if (!authorized) throw new TrustApplicationError("access_denied");
    } else {
      await this.verifyEvidence(current.contributionId, evidenceDigestSha256, "takedown");
    }
    return storeOperation(() =>
      this.store.takeDown(caseId, expectedVersion, {
        reviewerId,
        reasonCode: input.reasonCode,
        evidenceDigestSha256,
        occurredAt: this.occurredAt(),
      }),
    );
  }

  /**
   * Undoes a bad batch of AI acceptances (ADR-066 decision 8). Without `confirmMatched` nothing
   * changes and only the count comes back. With it the count must still be exact. At most 25 are
   * taken down per call, each through the ordinary takedown with its own case event, so the caller
   * repeats until none remain. The digest is the one each case was accepted on.
   */
  async undoAutomatedAcceptances(input: {
    reviewerId: string;
    acceptedFrom: string;
    acceptedUntil: string;
    model?: string;
    promptVersion?: string;
    reasonCode: Extract<TakedownReasonCode, "credible_safety_risk" | "rights_or_policy_violation">;
    confirmMatched?: number;
  }): Promise<{ matched: number; takenDown: number; remaining: number }> {
    const reviewerId = uuid(input.reviewerId);
    const occurredAt = this.occurredAt();
    const acceptedFrom = new Date(input.acceptedFrom);
    const acceptedUntil = new Date(input.acceptedUntil);
    if (
      !Number.isFinite(acceptedFrom.getTime()) ||
      !Number.isFinite(acceptedUntil.getTime()) ||
      acceptedFrom >= acceptedUntil ||
      acceptedUntil > occurredAt ||
      !["credible_safety_risk", "rights_or_policy_violation"].includes(input.reasonCode) ||
      (input.confirmMatched !== undefined &&
        (!Number.isInteger(input.confirmMatched) || input.confirmMatched < 1))
    )
      invalidRequest();
    await this.authorizeReviewer(reviewerId, "takedown_reviewer");
    const list = this.store.listAutomatedAcceptances?.bind(this.store);
    if (!list) throw new TrustApplicationError("dependency_unavailable");
    const batch = {
      acceptedFrom,
      acceptedUntil,
      ...(input.model === undefined ? {} : { model: input.model }),
      ...(input.promptVersion === undefined ? {} : { promptVersion: input.promptVersion }),
    };
    const { matched, cases } = await storeOperation(() => list(batch, undoBatchSize));
    if (input.confirmMatched === undefined) return { matched, takenDown: 0, remaining: matched };
    if (input.confirmMatched !== matched) throw new TrustApplicationError("invalid_state");
    let takenDown = 0;
    for (const current of cases) {
      const evidenceDigestSha256 = current.independentEvidenceDigestSha256;
      if (!evidenceDigestSha256) throw new TrustApplicationError("dependency_unavailable");
      try {
        await storeOperation(() =>
          this.store.takeDown(current.id, current.version, {
            reviewerId,
            reasonCode: input.reasonCode,
            evidenceDigestSha256,
            occurredAt,
          }),
        );
        takenDown += 1;
      } catch (error) {
        // Its owner withdrew it, or another reviewer acted, since it was listed.
        if (!(error instanceof TrustApplicationError && error.code === "version_conflict"))
          throw error;
      }
    }
    const after = await storeOperation(() => list(batch, 1));
    return { matched, takenDown, remaining: after.matched };
  }

  async resolveAppeal(input: {
    reviewerId: string;
    caseId: string;
    expectedVersion: number;
    outcome: "upheld" | "reversed";
    evidenceDigestSha256: string;
  }): Promise<TrustCase> {
    const reviewerId = uuid(input.reviewerId);
    const caseId = uuid(input.caseId);
    const expectedVersion = version(input.expectedVersion);
    const evidenceDigestSha256 = digest(input.evidenceDigestSha256);
    await this.authorizeReviewer(reviewerId, "appeal_reviewer");
    const current = await this.requireReviewerCase(caseId, expectedVersion);
    if (current.adverseDecision?.reviewerId === reviewerId) {
      throw new TrustApplicationError("access_denied");
    }
    await this.verifyEvidence(current.contributionId, evidenceDigestSha256, "appeal_resolution");
    const decisionAt = this.occurredAt();
    const independentEvidenceDigestSha256 =
      input.outcome === "reversed"
        ? (await this.acceptedProviderBasis(current, decisionAt, { reviewerId }))
            .evidenceDigestSha256
        : undefined;
    return storeOperation(() =>
      this.store.resolveAppeal(caseId, expectedVersion, {
        reviewerId,
        outcome: input.outcome,
        evidenceDigestSha256,
        ...(independentEvidenceDigestSha256 ? { independentEvidenceDigestSha256 } : {}),
        occurredAt: decisionAt,
      }),
    );
  }

  /** The stored evidence, exactly as named, and less than 24 hours old when it must back a decision. */
  private async freshProof(
    current: TrustCase,
    decisionAt: Date,
    expectedDigest: string | undefined,
    requireFresh: boolean,
  ): Promise<ReviewerContributionEvidence> {
    const read = this.contributionEvidence.readReviewEvidence?.bind(this.contributionEvidence);
    if (!read) throw new TrustApplicationError("dependency_unavailable");
    const proof = await dependency(() =>
      read({
        contributionId: current.contributionId,
        contributorUserId: current.contributorUserId,
      }),
    );
    if (
      !proof ||
      proof.contributionId !== current.contributionId ||
      typeof proof.evidenceDigestSha256 !== "string" ||
      !SHA256_PATTERN.test(proof.evidenceDigestSha256) ||
      (expectedDigest !== undefined && proof.evidenceDigestSha256 !== expectedDigest) ||
      (requireFresh && !isTrustEvidenceFresh(proof.verifiedAt, decisionAt))
    ) {
      throw new TrustApplicationError("evidence_not_verified");
    }
    if (proof.origin !== "independent_provider_fetch" && proof.origin !== "contributed_page")
      throw new TrustApplicationError("evidence_not_verified");
    return proof;
  }

  private async acceptedProviderBasis(
    current: TrustCase,
    decisionAt: Date,
    decision: { reviewerId: string; expectedDigest?: string; reasonCode?: InitialReviewReasonCode },
  ): Promise<{ evidenceDigestSha256: string; selfCheck: boolean }> {
    const proof = await this.freshProof(current, decisionAt, decision.expectedDigest, true);
    const selfCheck = await this.requireAcceptanceMatchesOrigin(current, proof.origin, decision);
    const independentEvidenceDigestSha256 = proof.evidenceDigestSha256;
    await this.verifyEvidence(
      current.contributionId,
      independentEvidenceDigestSha256,
      "independent_verification",
      decisionAt.toISOString(),
    );
    return { evidenceDigestSha256: independentEvidenceDigestSha256, selfCheck };
  }

  /**
   * The acceptance reason must say what kind of check backs the evidence (ADR-064). A server fetch
   * is `independently_verified`. A contributed page is accepted only on a person's own check, by
   * someone other than the contributor unless development explicitly allows a recorded self-check.
   * The automated reviewer only ever claims `independently_verified`, so it can never accept a
   * contributed page.
   *
   * Returns whether the decision is the contributor's own check. The reviewer is the contributor
   * when the reviewer's own sign-in belongs to the contributor's account; a reviewer id is never
   * itself an account id, so comparing the two directly would call every reviewer someone else.
   */
  private async requireAcceptanceMatchesOrigin(
    current: TrustCase,
    origin: unknown,
    decision: { reviewerId: string; reasonCode?: InitialReviewReasonCode },
  ): Promise<boolean> {
    if (origin === "independent_provider_fetch") {
      if (decision.reasonCode !== undefined && decision.reasonCode !== "independently_verified") {
        throw new TrustApplicationError("evidence_not_verified");
      }
      return false;
    }
    if (origin !== "contributed_page") throw new TrustApplicationError("evidence_not_verified");
    if (
      decision.reasonCode !== undefined &&
      decision.reasonCode !== "reviewer_checked_public_page" &&
      decision.reasonCode !== "reviewer_self_checked_public_page"
    ) {
      throw new TrustApplicationError("evidence_not_verified");
    }
    const reviewerUserId = await dependency(() =>
      this.reviewerAccount.userId({ reviewerId: decision.reviewerId }),
    );
    if (reviewerUserId !== null && !UUID_PATTERN.test(reviewerUserId)) {
      throw new TrustApplicationError("dependency_unavailable");
    }
    const selfCheck =
      decision.reviewerId === current.contributorUserId ||
      reviewerUserId === current.contributorUserId;
    if (selfCheck) {
      let allowed = false;
      try {
        allowed = this.allowContributorSelfCheck() === true;
      } catch {
        allowed = false;
      }
      if (!allowed) throw new TrustApplicationError("access_denied");
    }
    if (
      decision.reasonCode !== undefined &&
      decision.reasonCode !==
        (selfCheck ? "reviewer_self_checked_public_page" : "reviewer_checked_public_page")
    ) {
      throw new TrustApplicationError("evidence_not_verified");
    }
    return selfCheck;
  }

  private occurredAt(): Date {
    try {
      return instant(this.now());
    } catch (error) {
      if (error instanceof TrustApplicationError) throw error;
      throw new TrustApplicationError("dependency_unavailable");
    }
  }

  private async authorizeContributor(
    contributorUserId: string,
    action: ContributorTrustAction,
  ): Promise<void> {
    const authorized = await dependency(() =>
      this.contributorAccountAuthority.authorize({ contributorUserId, action }),
    );
    if (!authorized) throw new TrustApplicationError("access_denied");
  }

  private async authorizeReviewer(reviewerId: string, role: TrustReviewerRole): Promise<void> {
    const authorized = await dependency(() =>
      this.reviewerAuthority.authorize({ reviewerId, role }),
    );
    if (!authorized) throw new TrustApplicationError("access_denied");
  }

  private async requireOwnerContribution(
    contributorUserId: string,
    contributionId: string,
    expectedVersion?: number,
  ): Promise<OwnerTrustCaseView> {
    const trustCase = await storeOperation(() =>
      this.store.readOwnerCaseByContribution(contributorUserId, contributionId),
    );
    if (!trustCase) throw new TrustApplicationError("not_found");
    if (expectedVersion !== undefined && trustCase.version !== expectedVersion) {
      throw new TrustApplicationError("version_conflict");
    }
    return trustCase;
  }

  private async requireReviewerCase(caseId: string, expectedVersion: number): Promise<TrustCase> {
    const trustCase = await storeOperation(() => this.store.readReviewerCase(caseId));
    if (!trustCase) throw new TrustApplicationError("not_found");
    if (trustCase.version !== expectedVersion) {
      throw new TrustApplicationError("version_conflict");
    }
    return trustCase;
  }

  private validateEligibility(
    eligibility: ContributionEligibilityEvidence,
    contributionId: string,
  ): void {
    if (
      eligibility.contributionId !== contributionId ||
      !UUID_PATTERN.test(eligibility.contributorUserId)
    ) {
      throw new TrustApplicationError("dependency_unavailable");
    }
  }

  private async requireEligibleContribution(trustCase: TrustCase): Promise<void> {
    const eligibility = await dependency(() =>
      this.contributionEvidence.readEligibility(trustCase.contributionId),
    );
    if (!eligibility) throw new TrustApplicationError("not_found");
    this.validateEligibility(eligibility, trustCase.contributionId);
    if (
      !eligibility.eligibleForTrustReview ||
      eligibility.contributorUserId !== trustCase.contributorUserId
    ) {
      throw new TrustApplicationError("invalid_state");
    }
  }

  private validateInitialDecision(
    outcome: "accepted" | "rejected",
    reasonCode: InitialReviewReasonCode,
  ): void {
    const validRejectedReasons: readonly InitialReviewReasonCode[] = [
      "insufficient_evidence",
      "content_mismatch",
      "malicious_or_deceptive",
      "license_or_policy_block",
    ];
    if (
      (outcome === "accepted" &&
        reasonCode !== "independently_verified" &&
        reasonCode !== "reviewer_checked_public_page" &&
        reasonCode !== "reviewer_self_checked_public_page") ||
      (outcome === "rejected" && !validRejectedReasons.includes(reasonCode))
    ) {
      invalidRequest();
    }
  }

  private validateTakedownReason(reasonCode: TakedownReasonCode): void {
    const valid: readonly TakedownReasonCode[] = [
      "verified_requester_takedown",
      "credible_safety_risk",
      "rights_or_policy_violation",
      "development_test_removal",
    ];
    if (!valid.includes(reasonCode)) invalidRequest();
  }

  private async verifyEvidence(
    contributionId: string,
    evidenceDigestSha256: string,
    purpose: TrustEvidencePurpose,
    freshAt?: string,
  ): Promise<void> {
    const verified = await dependency(() =>
      this.contributionEvidence.verifyEvidence({
        contributionId,
        evidenceDigestSha256,
        purpose,
        ...(freshAt ? { freshAt } : {}),
      }),
    );
    if (!verified) throw new TrustApplicationError("evidence_not_verified");
  }
}

export function trustCaseIdForContribution(contributionId: string): string {
  uuid(contributionId);
  const bytes = createHash("sha256")
    .update("ai-job-apply/trust-case/v1\0")
    .update(contributionId)
    .digest()
    .subarray(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x80;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
