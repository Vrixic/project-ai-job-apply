import { createHash } from "node:crypto";
import { isContributedPageProvider } from "./contributed-page-verification.js";
import type { JobContributionInput, JobContributionState } from "./contribution.js";
import {
  contributionCapabilityPolicyDigestInput,
  evaluateContributionCapability,
  type SignedD2ContributionCapabilityPolicy,
  verifySignedContributionCapabilityPolicy,
} from "./contribution-capability-policy.js";
import {
  type ContributionCapabilitySource,
  isDevelopmentContributionCapabilitySource,
} from "./contribution-capability-source.js";
import { isContributionEvidenceFresh } from "./contribution-evidence-freshness.js";
import { findListingRejection } from "./contribution-listing-checks.js";
import {
  type ContributionProviderProvenance,
  type NormalizedContributionProposal,
  normalizeContributionForProcessing,
} from "./contribution-processing-policy.js";
import { canonicalizeObservation } from "./domain/canonical-job.js";
import type { CatalogObservation } from "./persistence/catalog.js";
import { contributionPolicyDomain } from "./workday-posting.js";

const UUID_V7_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const POLICY_VERSION_PATTERN = /^[a-z0-9][a-z0-9._-]{2,99}$/u;

function createProcessingDigest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export type ContributionOwnerState = JobContributionState;

export type ContributionOwnerReasonCode =
  | "normalization_complete"
  | "consent_not_current"
  | "provider_temporarily_unavailable"
  | "provider_observation_mismatch"
  | "provider_posting_closed"
  | "provider_probable_duplicate"
  | "already_in_catalog"
  | "removed_from_catalog"
  | "required_details_missing"
  | "independent_verification_complete"
  | "trust_review_required"
  | "trust_policy_rejected"
  | "trust_withdrawal"
  | "trust_takedown"
  | "publication_gates_complete"
  | "publication_complete"
  | "appeal_reversal"
  | "terminal_reconciliation_complete";

export interface ContributionProcessingPolicy {
  version: string;
  /**
   * Reject a share whose provider never answered, once its last attempt is used, instead of holding
   * it for a person. Off by default: without it an unregistered employer's share waits.
   */
  rejectUnansweredProvider?: boolean;
}

export interface AuthorizedContributionCapability {
  status: "authorized";
  policyVersion: string;
  configurationDigestSha256: string;
  evaluatedAt: string;
  expiresAt: string;
}

export interface SignedContributionCapabilityPolicyPort {
  load(): Promise<{
    envelope: SignedD2ContributionCapabilityPolicy;
    publicKeys: Readonly<Record<string, string>>;
  } | null>;
}

export interface ContributionConsentBinding {
  ownerUserId: string;
  consentId: string;
  purpose: "ugc_contribution";
  clientSurface: "browser_extension";
  clientVersion: string;
  contributionId: string;
  consentVersion: "ugc-contribution-preview.v1";
  policyVersion: string;
  previewDigestSha256: string;
  approvedAt: string;
  checkedAt: string;
}

export interface CurrentContributionConsentPort {
  verifyCurrent(
    binding: Readonly<ContributionConsentBinding>,
  ): Promise<{ status: "current" | "invalid" | "unavailable" }>;
}

export const contributionVerificationOrigins = [
  "independent_provider_fetch",
  "contributed_page",
] as const;
export type ContributionVerificationOrigin = (typeof contributionVerificationOrigins)[number];

export interface IndependentVerificationEvidence {
  status: "verified";
  /**
   * `independent_provider_fetch`: the server read the provider itself. `contributed_page`: the
   * contributor's page, for a provider the server cannot read; it is published only on a human
   * reviewer's own check (ADR-064).
   */
  origin: ContributionVerificationOrigin;
  contributionId: string;
  verificationId: string;
  jobId?: string;
  sourceId?: string;
  providerObservation: CatalogObservation;
  provider: ContributionProviderProvenance["provider"];
  pageVariant: ContributionProviderProvenance["pageVariant"];
  canonicalSourceUrlSha256: string;
  evidenceDigestSha256: string;
  verifiedContentSha256: string;
  sourcePolicyVersion: string;
  verifiedAt: string;
}

export type IndependentProviderVerificationResult =
  | IndependentVerificationEvidence
  | {
      /** `incomplete`: the listing lacks a detail every catalog job needs. */
      status: "unavailable" | "mismatch" | "closed" | "incomplete";
      contributionId: string;
      provider: ContributionProviderProvenance["provider"];
      pageVariant: ContributionProviderProvenance["pageVariant"];
      canonicalSourceUrlSha256: string;
    };

export interface IndependentProviderVerificationPort {
  verify(input: {
    contributionId: string;
    normalizationId: string;
    proposal: NormalizedContributionProposal;
    /** The stored contribution, for a check that records the contributed page itself. */
    contribution?: JobContributionInput;
  }): Promise<IndependentProviderVerificationResult>;
}

/**
 * `live`: the job is already in the catalog and can be found. `similar`: a live job has the same
 * employer, title, places and text. `removed`: it was taken out and may not return through a share.
 */
export type ContributionDuplicateResult = "none" | "live" | "similar" | "removed";

export interface ContributionDuplicatePort {
  find(input: {
    /** A job this very verification already published is not its own duplicate. */
    verificationId: string;
    observation: CatalogObservation;
    now: Date;
  }): Promise<ContributionDuplicateResult>;
}

export type TrustContributionDecision =
  | { status: "unavailable" }
  | { status: "needs_review" }
  | {
      status: "accepted" | "rejected" | "withdrawn" | "taken_down";
      contributionId: string;
      decisionId: string;
      policyVersion: string;
      decidedAt: string;
      /** Actual review/appeal event evidence; not necessarily the provider proof. */
      evidenceDigestSha256?: string;
      /** Separately recorded provider basis. Missing bindings fail closed before publication. */
      independentEvidenceDigestSha256?: string;
    };

export interface ContributionTrustDecisionPort {
  /** Reads an existing initial review only; never opens a case or treats an appeal as initial review. */
  readForRefresh?(input: {
    contributionId: string;
    contributorUserId: string;
  }): Promise<TrustContributionDecision>;
  evaluate(input: {
    contributionId: string;
    contributorUserId: string;
    normalizationId: string;
    independentVerificationId: string;
    independentEvidenceDigestSha256: string;
  }): Promise<TrustContributionDecision>;
}

export interface PersistedNormalization {
  id: string;
  proposal: NormalizedContributionProposal;
}

export interface PersistedPublication {
  reconciliationId: string;
  jobId: string;
  sourceId: string;
  verificationId: string;
}

export interface LoadedContributionProcessing {
  contributionId: string;
  ownerUserId: string;
  input: JobContributionInput;
  /** Exact independently persisted client binding; absent historical intake remains unprocessable. */
  clientSurface?: "browser_extension";
  clientVersion?: string;
  ownerState: ContributionOwnerState;
  normalization?: PersistedNormalization;
  independentVerification?: IndependentVerificationEvidence;
  trustDecision?: Exclude<TrustContributionDecision, { status: "unavailable" | "needs_review" }>;
  publication?: PersistedPublication;
}

export interface PreparedPublicationReconciliation {
  reconciliationId: string;
  contributionId: string;
  normalizationId: string;
  independentVerificationId: string;
  trustDecisionId: string;
  processingPolicyVersion: string;
  capabilityPolicyVersion: string;
  capabilityConfigurationDigestSha256: string;
  capabilityEvaluatedAt: string;
  capabilityExpiresAt: string;
}

export interface PreparedTerminalReconciliation {
  reconciliationId: string;
  contributionId: string;
  jobId: string;
  sourceId: string;
  reason: "withdrawn" | "taken_down";
  trustDecisionId: string;
  processingPolicyVersion: string;
}

export interface ContributionPublicationReconciler {
  publish(
    command: Readonly<PreparedPublicationReconciliation>,
  ): Promise<
    | { status?: "published"; jobId: string; sourceId: string; verificationId: string }
    | { status: "probable_duplicate"; probableDuplicateJobIds: readonly string[] }
    | { status: "evidence_conflict" }
  >;
  remove(command: Readonly<PreparedTerminalReconciliation>): Promise<void>;
}

export interface ContributionVerificationRefreshReservation {
  attempt: number;
  claimedBy: string;
  claimedAt: string;
}

export interface ContributionProcessingStore {
  beginVerificationRefresh?(input: {
    contributionId: string;
    previousVerificationId: string;
    occurredAt: Date;
  }): Promise<ContributionVerificationRefreshReservation | null>;
  finishVerificationRefresh?(input: {
    contributionId: string;
    attempt: number;
    claimedBy: string;
    claimedAt: string;
    outcome: "unavailable" | "mismatch" | "closed" | "superseded";
    occurredAt: Date;
  }): Promise<void>;
  load(contributionId: string): Promise<LoadedContributionProcessing | null>;
  recordOwnerState(input: {
    contributionId: string;
    state: ContributionOwnerState;
    reasonCode: ContributionOwnerReasonCode;
    processingPolicyVersion: string;
    occurredAt: Date;
  }): Promise<LoadedContributionProcessing>;
  recordNormalization(input: {
    contributionId: string;
    proposal: NormalizedContributionProposal;
    processingPolicyVersion: string;
    occurredAt: Date;
  }): Promise<LoadedContributionProcessing>;
  recordIndependentVerification(input: {
    contributionId: string;
    evidence: IndependentVerificationEvidence;
    processingPolicyVersion: string;
    occurredAt: Date;
    refresh?: ContributionVerificationRefreshReservation & { previousVerificationId: string };
  }): Promise<LoadedContributionProcessing>;
  recordTrustDecision(input: {
    contributionId: string;
    decision: Exclude<TrustContributionDecision, { status: "unavailable" | "needs_review" }>;
    processingPolicyVersion: string;
    occurredAt: Date;
  }): Promise<LoadedContributionProcessing>;
  preparePublication(input: {
    contributionId: string;
    processingPolicyVersion: string;
    capabilityPolicyVersion: string;
    capabilityConfigurationDigestSha256: string;
    capabilityEvaluatedAt: string;
    capabilityExpiresAt: string;
    developmentOperationLease?: true;
    occurredAt: Date;
  }): Promise<PreparedPublicationReconciliation>;
  completePublication(input: {
    command: PreparedPublicationReconciliation;
    result: { status?: "published"; jobId: string; sourceId: string; verificationId: string };
    occurredAt: Date;
  }): Promise<LoadedContributionProcessing>;
  restorePublication(input: {
    contributionId: string;
    processingPolicyVersion: string;
    capabilityPolicyVersion: string;
    capabilityConfigurationDigestSha256: string;
    capabilityEvaluatedAt: string;
    capabilityExpiresAt: string;
    developmentOperationLease?: true;
    occurredAt: Date;
  }): Promise<LoadedContributionProcessing>;
  prepareTerminalReconciliation(input: {
    contributionId: string;
    reason: "withdrawn" | "taken_down";
    processingPolicyVersion: string;
    occurredAt: Date;
  }): Promise<PreparedTerminalReconciliation | null>;
  completeTerminalReconciliation(input: {
    command: PreparedTerminalReconciliation;
    occurredAt: Date;
  }): Promise<LoadedContributionProcessing>;
}

export type ContributionProcessingOutcome =
  | "not_found"
  | "awaiting_consent_dependency"
  | "capability_disabled"
  | "awaiting_capability_dependency"
  | "consent_invalid"
  | "awaiting_independent_verification"
  /** The provider did not answer. Tried again on a timer, then held. */
  | "provider_unavailable"
  | "awaiting_trust"
  | "rejected"
  | "published"
  | "withdrawn"
  | "taken_down"
  | "removed";

const unavailableConsent: CurrentContributionConsentPort = {
  verifyCurrent: async () => ({ status: "unavailable" }),
};
const unavailableVerifier: IndependentProviderVerificationPort = {
  verify: async (input) => ({
    status: "unavailable",
    contributionId: input.contributionId,
    provider: input.proposal.provenance.provider,
    pageVariant: input.proposal.provenance.pageVariant,
    canonicalSourceUrlSha256: input.proposal.provenance.canonicalSourceUrlSha256,
  }),
};
const unavailableDuplicates: ContributionDuplicatePort = {
  find: async () => {
    throw new Error("unavailable");
  },
};
const unavailableTrust: ContributionTrustDecisionPort = {
  evaluate: async () => ({ status: "unavailable" }),
};
const unavailableCapability: SignedContributionCapabilityPolicyPort = {
  load: async () => null,
};
const unavailableStore: ContributionProcessingStore = new Proxy({} as ContributionProcessingStore, {
  get() {
    return async () => {
      throw new Error("unavailable");
    };
  },
});
const unavailableReconciler: ContributionPublicationReconciler = {
  publish: async () => {
    throw new Error("unavailable");
  },
  remove: async () => {
    throw new Error("unavailable");
  },
};

export class ContributionProcessingDependencyUnavailableError extends Error {
  constructor() {
    super("A required contribution-processing dependency is unavailable");
    this.name = "ContributionProcessingDependencyUnavailableError";
  }
}

function exactInstant(value: string): string {
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== value) {
    throw new ContributionProcessingDependencyUnavailableError();
  }
  return value;
}

function exactDate(value: Date): Date {
  if (!Number.isFinite(value.getTime())) {
    throw new ContributionProcessingDependencyUnavailableError();
  }
  return new Date(value.getTime());
}

function uuid(value: string): string {
  if (!UUID_V7_PATTERN.test(value)) throw new ContributionProcessingDependencyUnavailableError();
  return value;
}

async function dependency<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof ContributionProcessingDependencyUnavailableError) throw error;
    throw new ContributionProcessingDependencyUnavailableError();
  }
}

function assertLoaded(value: LoadedContributionProcessing, contributionId: string): void {
  if (
    value.contributionId !== contributionId ||
    value.input.contributionId !== contributionId ||
    value.clientSurface !== value.input.client.surface ||
    value.clientVersion !== value.input.client.version ||
    !UUID_V7_PATTERN.test(value.ownerUserId)
  ) {
    throw new ContributionProcessingDependencyUnavailableError();
  }
}

function assertVerification(
  result: IndependentProviderVerificationResult,
  contribution: LoadedContributionProcessing,
): void {
  const provenance = contribution.normalization?.proposal.provenance;
  if (
    !provenance ||
    result.contributionId !== contribution.contributionId ||
    result.provider !== provenance.provider ||
    result.pageVariant !== provenance.pageVariant ||
    result.canonicalSourceUrlSha256 !== provenance.canonicalSourceUrlSha256
  ) {
    throw new ContributionProcessingDependencyUnavailableError();
  }
  if (result.status === "verified") {
    if (
      !contributionVerificationOrigins.includes(result.origin) ||
      // Only a provider the server cannot read may be recorded from the contributed page, and
      // that record is never provider evidence.
      (result.origin === "contributed_page") !==
        (result.providerObservation?.provenance === "explicit_ugc") ||
      (result.origin === "contributed_page" && !isContributedPageProvider(result.provider)) ||
      !UUID_V7_PATTERN.test(result.verificationId) ||
      Boolean(result.jobId) !== Boolean(result.sourceId) ||
      (result.jobId !== undefined && !UUID_V7_PATTERN.test(result.jobId)) ||
      (result.sourceId !== undefined && !UUID_V7_PATTERN.test(result.sourceId)) ||
      !SHA256_PATTERN.test(result.evidenceDigestSha256) ||
      !SHA256_PATTERN.test(result.verifiedContentSha256) ||
      !POLICY_VERSION_PATTERN.test(result.sourcePolicyVersion)
    ) {
      throw new ContributionProcessingDependencyUnavailableError();
    }
    exactInstant(result.verifiedAt);
    try {
      const canonical = canonicalizeObservation(result.providerObservation);
      if (
        result.providerObservation.rawSnapshot !== undefined ||
        canonical.provider !== result.provider ||
        canonical.canonicalUrlHash !== result.canonicalSourceUrlSha256 ||
        canonical.contentHash !== result.verifiedContentSha256 ||
        canonical.observedAt.toISOString() !== result.verifiedAt
      ) {
        throw new Error("provider observation mismatch");
      }
    } catch {
      throw new ContributionProcessingDependencyUnavailableError();
    }
  }
}

function assertTrust(result: TrustContributionDecision, contributionId: string): void {
  if (result.status === "unavailable" || result.status === "needs_review") return;
  if (
    result.contributionId !== contributionId ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[78][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
      result.decisionId,
    ) ||
    !POLICY_VERSION_PATTERN.test(result.policyVersion)
  ) {
    throw new ContributionProcessingDependencyUnavailableError();
  }
  exactInstant(result.decidedAt);
}

export interface ContributionProcessingDependencies {
  store?: ContributionProcessingStore;
  consent?: CurrentContributionConsentPort;
  independentVerifier?: IndependentProviderVerificationPort;
  duplicates?: ContributionDuplicatePort;
  trust?: ContributionTrustDecisionPort;
  capability?: ContributionCapabilitySource;
  reconciler?: ContributionPublicationReconciler;
  policy?: ContributionProcessingPolicy;
  now?: () => Date;
}

/** Durable, replay-safe application seam. Every port is unavailable/default-deny unless injected. */
export class ContributionProcessingService {
  private readonly store: ContributionProcessingStore;
  private readonly consent: CurrentContributionConsentPort;
  private readonly independentVerifier: IndependentProviderVerificationPort;
  private readonly duplicates: ContributionDuplicatePort;
  private readonly trust: ContributionTrustDecisionPort;
  private readonly capability: ContributionCapabilitySource;
  private readonly reconciler: ContributionPublicationReconciler;
  private readonly policy: ContributionProcessingPolicy;
  private readonly now: () => Date;

  constructor(dependencies: ContributionProcessingDependencies = {}) {
    this.store = dependencies.store ?? unavailableStore;
    this.consent = dependencies.consent ?? unavailableConsent;
    this.independentVerifier = dependencies.independentVerifier ?? unavailableVerifier;
    this.duplicates = dependencies.duplicates ?? unavailableDuplicates;
    this.trust = dependencies.trust ?? unavailableTrust;
    this.capability = dependencies.capability ?? unavailableCapability;
    this.reconciler = dependencies.reconciler ?? unavailableReconciler;
    if (!dependencies.policy || !POLICY_VERSION_PATTERN.test(dependencies.policy.version)) {
      throw new TypeError("An explicit contribution-processing policy version is required");
    }
    this.policy = Object.freeze({
      version: dependencies.policy.version,
      rejectUnansweredProvider: dependencies.policy.rejectUnansweredProvider === true,
    });
    this.now = dependencies.now ?? (() => new Date());
  }

  async process(
    contributionId: string,
    attempt: Readonly<{ last?: boolean }> = {},
  ): Promise<ContributionProcessingOutcome> {
    if (!UUID_V7_PATTERN.test(contributionId)) {
      throw new TypeError("The contribution identifier is invalid");
    }
    let contribution = await dependency(() => this.store.load(contributionId));
    if (!contribution) return "not_found";
    assertLoaded(contribution, contributionId);

    if (contribution.ownerState === "consent_invalid") return "consent_invalid";

    const terminal = await this.reconcileTerminal(contribution);
    if (terminal) return terminal;
    if (contribution.ownerState === "published") return "published";
    if (contribution.ownerState === "rejected") return "rejected";

    let capability = await this.authorizeCapability(contribution);
    if (capability === "unavailable") return "awaiting_capability_dependency";
    if (capability === "disabled") return "capability_disabled";

    const consent = await this.verifyConsent(contribution);
    if (consent === "unavailable") return "awaiting_consent_dependency";
    if (consent === "invalid") {
      await this.recordState(contributionId, "consent_invalid", "consent_not_current");
      return "consent_invalid";
    }

    // A reversed takedown restores only the contribution's public association. The original
    // provider-backed catalog publication remains intact, so do not rewrite it or silently bind
    // the appeal to a newer provider proof. Current consent and capability are still required.
    if (contribution.publication) {
      if (contribution.trustDecision?.status !== "accepted") return "awaiting_trust";
      const restorationCapability = capability;
      contribution = await dependency(() =>
        this.store.restorePublication({
          contributionId,
          processingPolicyVersion: this.policy.version,
          capabilityPolicyVersion: restorationCapability.policyVersion,
          capabilityConfigurationDigestSha256: restorationCapability.configurationDigestSha256,
          capabilityEvaluatedAt: restorationCapability.evaluatedAt,
          capabilityExpiresAt: restorationCapability.expiresAt,
          ...(isDevelopmentContributionCapabilitySource(this.capability)
            ? { developmentOperationLease: true as const }
            : {}),
          occurredAt: this.occurredAt(),
        }),
      );
      assertLoaded(contribution, contributionId);
      return "published";
    }

    if (!contribution.normalization) {
      const proposal = normalizeContributionForProcessing(contribution.input);
      contribution = await dependency(() =>
        this.store.recordNormalization({
          contributionId,
          proposal,
          processingPolicyVersion: this.policy.version,
          occurredAt: this.occurredAt(),
        }),
      );
      assertLoaded(contribution, contributionId);
    }
    const normalization = contribution.normalization;
    if (contribution.ownerState === "consent_invalid") return "consent_invalid";
    if (!normalization || !UUID_V7_PATTERN.test(normalization.id)) {
      throw new ContributionProcessingDependencyUnavailableError();
    }

    let refresh:
      | (ContributionVerificationRefreshReservation & { previousVerificationId: string })
      | undefined;
    if (
      contribution.independentVerification &&
      !isContributionEvidenceFresh(
        contribution.independentVerification.verifiedAt,
        this.occurredAt(),
      )
    ) {
      // A terminal decision is never silently rebound to a new proof. An accepted proof that
      // expires before publication stays held and requires a separate explicit decision design.
      if (contribution.trustDecision) return "awaiting_independent_verification";
      // A contributed page is only what the contributor's browser showed (ADR-064). Recording it
      // again would restart its clock with no new check, so a stale one stays held until the
      // contributor shares the page again.
      if (contribution.independentVerification.origin !== "independent_provider_fetch")
        return "awaiting_independent_verification";
      if (Date.parse(contribution.independentVerification.verifiedAt) > this.occurredAt().getTime())
        return "awaiting_independent_verification";
      const read = this.trust.readForRefresh?.bind(this.trust);
      const begin = this.store.beginVerificationRefresh?.bind(this.store);
      if (!read || !begin || !this.store.finishVerificationRefresh)
        return "awaiting_independent_verification";
      const contributorUserId = contribution.ownerUserId;
      const current = await dependency(() => read({ contributionId, contributorUserId }));
      assertTrust(current, contributionId);
      if (current.status !== "needs_review") {
        if (current.status !== "unavailable") {
          contribution = await dependency(() =>
            this.store.recordTrustDecision({
              contributionId,
              decision: current,
              processingPolicyVersion: this.policy.version,
              occurredAt: this.occurredAt(),
            }),
          );
          return (
            (await this.reconcileTerminal(contribution)) ??
            (current.status === "rejected" ? "rejected" : "awaiting_independent_verification")
          );
        }
        return "awaiting_trust";
      }
      const previousVerificationId = contribution.independentVerification.verificationId;
      const reservation = await dependency(() =>
        begin({ contributionId, previousVerificationId, occurredAt: this.occurredAt() }),
      );
      if (reservation === null) return "awaiting_independent_verification";
      refresh = { previousVerificationId, ...reservation };
    }
    if (!contribution.independentVerification || refresh) {
      const contributed = contribution.input;
      const result = await dependency(() =>
        this.independentVerifier.verify({
          contributionId,
          normalizationId: normalization.id,
          proposal: normalization.proposal,
          contribution: contributed,
        }),
      );
      assertVerification(result, contribution);
      if (result.status !== "verified") {
        if (refresh) {
          await this.store.finishVerificationRefresh?.({
            contributionId,
            ...refresh,
            outcome: result.status === "incomplete" ? "mismatch" : result.status,
            occurredAt: this.occurredAt(),
          });
          // The existing case remains awaiting review. Keep retry diagnostics on the bounded
          // queue instead of reusing immutable one-time milestone events as a refresh cycle.
          return "awaiting_independent_verification";
        }
        if (result.status === "unavailable") {
          if (attempt.last && this.policy.rejectUnansweredProvider)
            return this.reject(contributionId, "provider_temporarily_unavailable");
          await this.recordState(
            contributionId,
            "awaiting_independent_verification",
            "provider_temporarily_unavailable",
          );
          return "provider_unavailable";
        }
        return this.reject(
          contributionId,
          result.status === "mismatch"
            ? "provider_observation_mismatch"
            : result.status === "closed"
              ? "provider_posting_closed"
              : "required_details_missing",
        );
      }
      if (!isContributionEvidenceFresh(result.verifiedAt, this.occurredAt()))
        throw new ContributionProcessingDependencyUnavailableError();
      if (refresh) {
        const contributorUserId = contribution.ownerUserId;
        const read = this.trust.readForRefresh?.bind(this.trust);
        if (!read) throw new ContributionProcessingDependencyUnavailableError();
        const current = await dependency(() =>
          read({
            contributionId,
            contributorUserId,
          }),
        );
        if (current.status !== "needs_review") {
          await this.store.finishVerificationRefresh?.({
            contributionId,
            ...refresh,
            outcome: "superseded",
            occurredAt: this.occurredAt(),
          });
          return "awaiting_trust";
        }
      }
      contribution = await dependency(() =>
        this.store.recordIndependentVerification({
          contributionId,
          evidence: result,
          processingPolicyVersion: this.policy.version,
          occurredAt: this.occurredAt(),
          ...(refresh ? { refresh } : {}),
        }),
      );
      assertLoaded(contribution, contributionId);
    }
    const verification = contribution.independentVerification;
    if (contribution.ownerState === "consent_invalid") return "consent_invalid";
    if (!verification) throw new ContributionProcessingDependencyUnavailableError();

    if (!contribution.trustDecision) {
      // Settled by code before anyone or any model is asked (ADR-066 decision 1).
      const reason =
        findListingRejection(verification.providerObservation, this.occurredAt()) ??
        (await this.duplicateReason(verification));
      if (reason) return this.reject(contributionId, reason);
      const contributorUserId = contribution.ownerUserId;
      const trustDecision = await dependency(() =>
        this.trust.evaluate({
          contributionId,
          contributorUserId,
          normalizationId: normalization.id,
          independentVerificationId: verification.verificationId,
          independentEvidenceDigestSha256: verification.evidenceDigestSha256,
        }),
      );
      assertTrust(trustDecision, contributionId);
      if (trustDecision.status === "unavailable" || trustDecision.status === "needs_review") {
        await this.recordState(contributionId, "awaiting_trust", "trust_review_required");
        return "awaiting_trust";
      }
      contribution = await dependency(() =>
        this.store.recordTrustDecision({
          contributionId,
          decision: trustDecision,
          processingPolicyVersion: this.policy.version,
          occurredAt: this.occurredAt(),
        }),
      );
      assertLoaded(contribution, contributionId);
    }

    const terminalAfterTrust = await this.reconcileTerminal(contribution);
    if (terminalAfterTrust) return terminalAfterTrust;
    if (contribution.trustDecision?.status === "rejected") return "rejected";
    if (contribution.trustDecision?.status !== "accepted") return "awaiting_trust";
    if (
      !isContributionEvidenceFresh(verification.verifiedAt, this.occurredAt()) ||
      contribution.trustDecision.independentEvidenceDigestSha256 !==
        verification.evidenceDigestSha256
    )
      return "awaiting_independent_verification";

    // Consent can be revoked while normalization, verification, or Trust review is in progress.
    const finalConsent = await this.verifyConsent(contribution);
    if (finalConsent === "unavailable") return "awaiting_consent_dependency";
    if (finalConsent === "invalid") {
      await this.recordState(contributionId, "consent_invalid", "consent_not_current");
      return "consent_invalid";
    }

    capability = await this.authorizeCapability(contribution);
    if (capability === "unavailable") return "awaiting_capability_dependency";
    if (capability === "disabled") return "capability_disabled";

    // The same job may have been published by another share while this one was being decided.
    const duplicate = await this.duplicateReason(verification);
    if (duplicate) return this.reject(contributionId, duplicate);

    const command = await dependency(() =>
      this.store.preparePublication({
        contributionId,
        processingPolicyVersion: this.policy.version,
        capabilityPolicyVersion: capability.policyVersion,
        capabilityConfigurationDigestSha256: capability.configurationDigestSha256,
        capabilityEvaluatedAt: capability.evaluatedAt,
        capabilityExpiresAt: capability.expiresAt,
        ...(isDevelopmentContributionCapabilitySource(this.capability)
          ? { developmentOperationLease: true as const }
          : {}),
        occurredAt: this.occurredAt(),
      }),
    );
    this.assertPublicationCommand(command, contribution);
    const published = await dependency(() => this.reconciler.publish(command));
    if (published.status === "evidence_conflict") return "awaiting_independent_verification";
    if (published.status === "probable_duplicate") {
      if (
        published.probableDuplicateJobIds.length < 1 ||
        published.probableDuplicateJobIds.some((id) => !UUID_V7_PATTERN.test(id))
      ) {
        throw new ContributionProcessingDependencyUnavailableError();
      }
      return this.reject(contributionId, "provider_probable_duplicate");
    }
    uuid(published.jobId);
    uuid(published.sourceId);
    uuid(published.verificationId);
    if (published.verificationId !== command.independentVerificationId) {
      throw new ContributionProcessingDependencyUnavailableError();
    }
    contribution = await dependency(() =>
      this.store.completePublication({
        command,
        result: published,
        occurredAt: this.occurredAt(),
      }),
    );
    assertLoaded(contribution, contributionId);
    return "published";
  }

  private occurredAt(): Date {
    return exactDate(this.now());
  }

  private async verifyConsent(
    contribution: LoadedContributionProcessing,
  ): Promise<"current" | "invalid" | "unavailable"> {
    const approval = contribution.input.approval;
    const checkedAt = this.occurredAt().toISOString();
    const result = await dependency(() =>
      this.consent.verifyCurrent({
        ownerUserId: contribution.ownerUserId,
        consentId: approval.consentId,
        purpose: "ugc_contribution",
        clientSurface: "browser_extension",
        clientVersion: contribution.input.client.version,
        contributionId: contribution.contributionId,
        consentVersion: approval.consentVersion,
        policyVersion: approval.policyVersion,
        previewDigestSha256: approval.previewDigestSha256,
        approvedAt: approval.approvedAt,
        checkedAt,
      }),
    );
    if (!result || !["current", "invalid", "unavailable"].includes(result.status)) {
      throw new ContributionProcessingDependencyUnavailableError();
    }
    return result.status;
  }

  private async authorizeCapability(
    contribution: LoadedContributionProcessing,
  ): Promise<AuthorizedContributionCapability | "disabled" | "unavailable"> {
    let domain: string;
    try {
      domain = contributionPolicyDomain(
        contribution.input.source.provider,
        new URL(contribution.input.source.sourceUrl).hostname,
      );
    } catch {
      throw new ContributionProcessingDependencyUnavailableError();
    }
    if (
      contribution.clientSurface !== "browser_extension" ||
      !contribution.clientVersion ||
      contribution.clientVersion !== contribution.input.client.version
    ) {
      return "disabled";
    }
    const source = this.capability;
    if (isDevelopmentContributionCapabilitySource(source)) {
      try {
        const decision = await source.authorize({
          stage: "processing",
          clientVersion: contribution.clientVersion,
          provider: contribution.input.source.provider,
          pageVariant: contribution.input.source.pageVariant,
          domain,
          now: this.occurredAt(),
        });
        if (!decision.allowed) return "disabled";
        return Object.freeze({
          status: "authorized",
          policyVersion: decision.policyRevision,
          configurationDigestSha256: decision.configurationDigestSha256,
          evaluatedAt: decision.evaluatedAt,
          expiresAt: decision.expiresAt,
        });
      } catch {
        return "unavailable";
      }
    }
    const loaded = await dependency(() => source.load());
    if (!loaded) return "unavailable";
    let policy: ReturnType<typeof verifySignedContributionCapabilityPolicy>;
    try {
      policy = verifySignedContributionCapabilityPolicy(loaded.envelope, loaded.publicKeys);
    } catch {
      return "unavailable";
    }
    const checkedAt = this.occurredAt();
    const decision = evaluateContributionCapability(policy, {
      stage: "processing",
      clientVersion: contribution.clientVersion,
      provider: contribution.input.source.provider,
      pageVariant: contribution.input.source.pageVariant,
      domain,
      now: checkedAt,
    });
    if (!decision.allowed) return "disabled";
    return Object.freeze({
      status: "authorized",
      policyVersion: decision.policyRevision,
      configurationDigestSha256: createProcessingDigest(
        contributionCapabilityPolicyDigestInput(policy),
      ),
      evaluatedAt: checkedAt.toISOString(),
      expiresAt: policy.expiresAt,
    });
  }

  private async duplicateReason(
    verification: IndependentVerificationEvidence,
  ): Promise<ContributionOwnerReasonCode | null> {
    const result = await dependency(() =>
      this.duplicates.find({
        verificationId: verification.verificationId,
        observation: verification.providerObservation,
        now: this.occurredAt(),
      }),
    );
    switch (result) {
      case "none":
        return null;
      case "live":
        return "already_in_catalog";
      case "similar":
        return "provider_probable_duplicate";
      case "removed":
        return "removed_from_catalog";
      default:
        throw new ContributionProcessingDependencyUnavailableError();
    }
  }

  /** Final. The contributor may share the page again, which is a new contribution. */
  private async reject(
    contributionId: string,
    reasonCode: ContributionOwnerReasonCode,
  ): Promise<"rejected"> {
    await this.recordState(contributionId, "rejected", reasonCode);
    return "rejected";
  }

  private async recordState(
    contributionId: string,
    state: ContributionOwnerState,
    reasonCode: ContributionOwnerReasonCode,
  ): Promise<void> {
    const value = await dependency(() =>
      this.store.recordOwnerState({
        contributionId,
        state,
        reasonCode,
        processingPolicyVersion: this.policy.version,
        occurredAt: this.occurredAt(),
      }),
    );
    assertLoaded(value, contributionId);
  }

  private async reconcileTerminal(
    contribution: LoadedContributionProcessing,
  ): Promise<"withdrawn" | "taken_down" | "removed" | null> {
    if (contribution.trustDecision?.status === "accepted") return null;
    const terminal =
      contribution.trustDecision?.status === "withdrawn" ||
      contribution.trustDecision?.status === "taken_down"
        ? contribution.trustDecision.status
        : contribution.ownerState === "withdrawn" || contribution.ownerState === "taken_down"
          ? contribution.ownerState
          : null;
    if (!terminal) return contribution.ownerState === "removed" ? "removed" : null;
    if (!contribution.publication) return terminal;
    const command = await dependency(() =>
      this.store.prepareTerminalReconciliation({
        contributionId: contribution.contributionId,
        reason: terminal,
        processingPolicyVersion: this.policy.version,
        occurredAt: this.occurredAt(),
      }),
    );
    if (!command) return "removed";
    this.assertTerminalCommand(command, contribution, terminal);
    await dependency(() => this.reconciler.remove(command));
    const value = await dependency(() =>
      this.store.completeTerminalReconciliation({ command, occurredAt: this.occurredAt() }),
    );
    assertLoaded(value, contribution.contributionId);
    return "removed";
  }

  private assertPublicationCommand(
    command: PreparedPublicationReconciliation,
    contribution: LoadedContributionProcessing,
  ): void {
    const normalization = contribution.normalization;
    const verification = contribution.independentVerification;
    const trust = contribution.trustDecision;
    if (
      !normalization ||
      !verification ||
      trust?.status !== "accepted" ||
      command.contributionId !== contribution.contributionId ||
      command.normalizationId !== normalization.id ||
      command.independentVerificationId !== verification.verificationId ||
      command.trustDecisionId !== trust.decisionId ||
      command.processingPolicyVersion !== this.policy.version ||
      !POLICY_VERSION_PATTERN.test(command.capabilityPolicyVersion) ||
      !SHA256_PATTERN.test(command.capabilityConfigurationDigestSha256) ||
      exactInstant(command.capabilityEvaluatedAt) > exactInstant(command.capabilityExpiresAt)
    ) {
      throw new ContributionProcessingDependencyUnavailableError();
    }
    uuid(command.reconciliationId);
  }

  private assertTerminalCommand(
    command: PreparedTerminalReconciliation,
    contribution: LoadedContributionProcessing,
    reason: "withdrawn" | "taken_down",
  ): void {
    if (
      !contribution.publication ||
      command.contributionId !== contribution.contributionId ||
      command.jobId !== contribution.publication.jobId ||
      command.sourceId !== contribution.publication.sourceId ||
      command.reason !== reason ||
      command.trustDecisionId !== contribution.trustDecision?.decisionId ||
      command.processingPolicyVersion !== this.policy.version
    ) {
      throw new ContributionProcessingDependencyUnavailableError();
    }
    uuid(command.reconciliationId);
    uuid(command.jobId);
    uuid(command.sourceId);
  }
}
