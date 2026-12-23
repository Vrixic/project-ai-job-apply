import {
  automatedReviewWindowMilliseconds,
  isTrustEvidenceFresh,
  type ReviewerContributionEvidence,
  TrustApplicationError,
  type TrustApplicationService,
} from "./application.js";
import type { AutomatedReviewRecord, TrustCase } from "./policy.js";

/**
 * AI review of shared jobs (ADR-066). A model answers; Trust applies the acceptance bar and records
 * the decision with the model's answer in one transaction. Every share ends accepted or rejected.
 * A model or dependency failure decides nothing: the case is tried again until its 24-hour review
 * window ends, and is then rejected. It never takes a job down or resolves an appeal, and it does
 * nothing while its kill switch is off.
 */

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The public posting only. No candidate data, contributor identity or evidence digest. */
export interface VettingPosting {
  provider: ReviewerContributionEvidence["provider"];
  confirmedWithEmployer: boolean;
  sourceUrl: string;
  title: string;
  companyName: string;
  description: string;
  locations: readonly string[];
  department?: string | undefined;
  workMode?: string | undefined;
  employmentType?: string | undefined;
}

export interface VettingAssessorPort {
  assess(posting: VettingPosting): Promise<AutomatedReviewRecord>;
}

export type AutomatedVettingOutcome =
  | "accepted"
  | "rejected"
  /** The review window ended without a usable answer, so the share was rejected. */
  | "expired"
  /** The evidence is too old to accept on. Jobs refreshes it, or the window ends. */
  | "waiting"
  | "conflict"
  | "unavailable"
  | "disabled"
  | "not_pending";

type TrustPort = Pick<
  TrustApplicationService,
  "readReviewerCase" | "readReviewerEvidence" | "decideAutomatedReview" | "listReviewerCases"
>;

export interface AutomatedVettingResult {
  caseId: string;
  outcome: AutomatedVettingOutcome;
}

export class AutomatedSourceVetting {
  private readonly now: () => Date;

  constructor(
    private readonly options: {
      application: TrustPort;
      assessor: VettingAssessorPort;
      /** The automated reviewer identity the Trust application was configured with. */
      reviewerId: string;
      /** Kill switch. Default-off composition must pass () => false. */
      enabled: () => boolean;
      now?: () => Date;
    },
  ) {
    if (!UUID_PATTERN.test(options.reviewerId))
      throw new TypeError("An explicit automated reviewer identity is required");
    this.now = options.now ?? (() => new Date());
  }

  /** Reviews one case. Never throws for an ordinary dependency or policy refusal. */
  async vet(caseId: string): Promise<AutomatedVettingResult> {
    if (!this.options.enabled()) return { caseId, outcome: "disabled" };
    const reviewerId = this.options.reviewerId;
    let trustCase: TrustCase;
    let evidence: ReviewerContributionEvidence;
    let caseVersion: number;
    try {
      trustCase = await this.options.application.readReviewerCase({ reviewerId, caseId });
      if (trustCase.state !== "needs_review") return { caseId, outcome: "not_pending" };
      const read = await this.options.application.readReviewerEvidence({ reviewerId, caseId });
      evidence = read.evidence;
      caseVersion = read.caseVersion;
    } catch {
      return { caseId, outcome: "unavailable" };
    }
    const now = this.now();
    const windowEnded =
      now.getTime() - trustCase.createdAt.getTime() >= automatedReviewWindowMilliseconds;
    let review: AutomatedReviewRecord | null = null;
    // Evidence too old to accept on is never sent to the model: the answer could not be used.
    if (isTrustEvidenceFresh(evidence.verifiedAt, now)) {
      try {
        review = await this.options.assessor.assess({
          provider: evidence.provider,
          confirmedWithEmployer: evidence.origin === "independent_provider_fetch",
          sourceUrl: evidence.sourceUrl,
          title: evidence.title,
          companyName: evidence.companyName,
          description: evidence.description,
          locations: evidence.locations,
          department: evidence.department,
          workMode: evidence.workMode,
          employmentType: evidence.employmentType,
        });
      } catch {
        if (!windowEnded) return { caseId, outcome: "unavailable" };
      }
    } else if (!windowEnded) return { caseId, outcome: "waiting" };
    // The switch may have been turned off while the model was answering.
    if (!this.options.enabled()) return { caseId, outcome: "disabled" };
    try {
      const decided = await this.options.application.decideAutomatedReview({
        reviewerId,
        caseId,
        expectedVersion: caseVersion,
        evidenceDigestSha256: evidence.evidenceDigestSha256,
        review,
      });
      if (decided.state === "accepted") return { caseId, outcome: "accepted" };
      return { caseId, outcome: review ? "rejected" : "expired" };
    } catch (error) {
      return {
        caseId,
        outcome:
          error instanceof TrustApplicationError && error.code === "version_conflict"
            ? "conflict"
            : "unavailable",
      };
    }
  }

  /** One bounded pass over the oldest pending cases. Sequential, so the model sees one at a time. */
  async vetPending(limit = 10): Promise<{
    examined: number;
    results: AutomatedVettingResult[];
  }> {
    if (!this.options.enabled()) return { examined: 0, results: [] };
    const bounded = Math.max(1, Math.min(25, Math.trunc(limit)));
    let items: TrustCase[];
    try {
      ({ items } = await this.options.application.listReviewerCases({
        reviewerId: this.options.reviewerId,
        state: "needs_review",
        pageSize: bounded,
      }));
    } catch {
      return { examined: 0, results: [] };
    }
    const results: AutomatedVettingResult[] = [];
    for (const item of items.slice(0, bounded)) {
      if (!this.options.enabled()) break;
      results.push(await this.vet(item.id));
    }
    return { examined: results.length, results };
  }
}
