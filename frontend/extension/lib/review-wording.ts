import type { JobContribution } from "@ai-job-apply/api-contracts";
import type { ContributionReceipt } from "./contribution-receipts";
import type { AtsProvider, SanitizedJobCapture } from "./job-capture";

export type RejectionReason = NonNullable<JobContribution["rejectionReason"]>;

const rejectionTexts: Record<RejectionReason, string> = {
  // The server does not say whether the copy it holds is listed or was taken out of search (ADR-067).
  duplicate: "We already have this job. If you cannot find it, it may be hidden from search.",
  previously_removed: "This job was removed from search before, so it cannot be shared again.",
  missing_details: "The posting did not have enough information.",
  posting_closed: "The posting has closed.",
  posting_mismatch: "What was shared did not match the employer's own posting.",
  posting_unconfirmed: "The posting could not be found or confirmed on the employer's job board.",
  review_rejected: "It did not pass review, or the review could not finish in time.",
};

export function isRejectionReason(value: unknown): value is RejectionReason {
  return typeof value === "string" && Object.hasOwn(rejectionTexts, value);
}

/**
 * What happens to a shared job before it is published, in words that are true for its provider.
 * The server reads some providers' public job data itself. It cannot read Workday's or another
 * website's, so such a job is reviewed from the shared page and labelled when published (ADR-066,
 * ADR-069).
 */
export function reviewStepText(provider: AtsProvider | undefined): string {
  return provider === "workday"
    ? "We cannot confirm Workday jobs with the employer, so it is reviewed first and labelled as shared by a user."
    : provider === "other"
      ? "We cannot confirm jobs from this website with the employer, so it is reviewed first and labelled as shared by a user."
      : "Provider verification happens before publication.";
}

/**
 * Why a job the server cannot read itself would be refused as shared, or undefined. For Workday and
 * other websites it has only the page and needs all three (ADR-064, ADR-069). Workday puts the
 * employer in a page only when the page itself is loaded, so a job opened from the list has none
 * until it is refreshed.
 */
export function shareBlockedText(capture: SanitizedJobCapture): string | undefined {
  if (capture.provider !== "workday" && capture.provider !== "other") return undefined;
  const missing = (["company", "location", "description"] as const).filter(
    (field) => !capture[field],
  );
  if (missing.length === 0) return undefined;
  // Refreshing cannot shorten a description that is over the limit.
  if (capture.descriptionUnavailableReason)
    return "This job cannot be shared because its description is too long.";
  return `This page does not show the job's ${missing.join(" or ")}. Refresh the page, then inspect it again. If it is still missing, this job cannot be shared.`;
}

type SharedJobReceipt = Pick<ContributionReceipt, "rejectionReason" | "state"> & {
  updatedAt?: string;
  trust?: Pick<NonNullable<ContributionReceipt["trust"]>, "appealed" | "state"> & {
    updatedAt?: string;
  };
};

const reviewRejected = `Rejected. ${rejectionTexts.review_rejected}`;

/**
 * The words do not name the provider check: a receipt does not record its provider, and the server
 * uses the same states for a provider read and for a page it could not confirm.
 */
const stateTexts: Record<ContributionReceipt["state"], string> = {
  queued: "Received. Waiting to be checked.",
  normalized: "Received. Waiting to be checked.",
  awaiting_independent_verification: "Received. Waiting to be checked.",
  independently_verified: "Being reviewed.",
  awaiting_trust: "Being reviewed.",
  rejected: "Rejected.",
  ready_for_publication: "Accepted. Waiting to be added to search.",
  published: "Accepted and added to search.",
  consent_invalid: "Stopped. Permission to share this job ended, so it will not be added.",
  withdrawn: "Withdrawn.",
  taken_down: "Taken down after a review.",
  removed: "Removed from search.",
};

/**
 * One status for a shared job. The server keeps the job's progress and its review apart, and either
 * saved answer can be the older one: a published job can be taken down later, and an appeal can
 * bring it back. Once the job has an outcome, the newer answer is shown.
 */
export function sharedJobStatusText(receipt: SharedJobReceipt): string {
  const { state, trust } = receipt;
  if (state === "consent_invalid") return stateTexts.consent_invalid;
  const reviewIsNewer =
    trust !== undefined && Date.parse(trust.updatedAt ?? "") > Date.parse(receipt.updatedAt ?? "");
  if (state === "rejected" && !(reviewIsNewer && trust?.state === "appeal_pending"))
    return receipt.rejectionReason
      ? `Rejected. ${rejectionTexts[receipt.rejectionReason]}`
      : trust?.state === "rejected"
        ? reviewRejected
        : stateTexts.rejected;
  const settled = ["published", "withdrawn", "taken_down", "removed"].includes(state);
  if (!trust || (settled && !reviewIsNewer)) return stateTexts[state];
  switch (trust.state) {
    case "appeal_pending":
      return "Appeal sent. Waiting for a decision.";
    case "withdrawn":
      return stateTexts.withdrawn;
    case "taken_down":
      return stateTexts.taken_down;
    case "rejected":
      return reviewRejected;
    case "accepted":
      return state === "published" ? stateTexts.published : stateTexts.ready_for_publication;
    case "needs_review":
      return settled ? stateTexts[state] : stateTexts.awaiting_trust;
  }
}
