import type { JobContribution } from "@ai-job-apply/api-contracts";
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
 * The server reads most providers' public job data itself. It cannot read Workday's, so a Workday
 * job is reviewed from the shared page and labelled when published (ADR-066).
 */
export function reviewStepText(provider: AtsProvider | undefined): string {
  return provider === "workday"
    ? "We cannot confirm Workday jobs with the employer, so it is reviewed first and labelled as shared by a user."
    : "Provider verification happens before publication.";
}

/**
 * Why a Workday job would be refused as shared, or undefined. The server reads other providers'
 * postings itself; for Workday it has only the page and needs all three (ADR-064). Workday puts the
 * employer in a page only when the page itself is loaded, so a job opened from the list has none
 * until it is refreshed.
 */
export function shareBlockedText(capture: SanitizedJobCapture): string | undefined {
  if (capture.provider !== "workday") return undefined;
  const missing = (["company", "location", "description"] as const).filter(
    (field) => !capture[field],
  );
  if (missing.length === 0) return undefined;
  // Refreshing cannot shorten a description that is over the limit.
  if (capture.descriptionUnavailableReason)
    return "This job cannot be shared because its description is too long.";
  return `This page does not show the job's ${missing.join(" or ")}. Refresh the page, then inspect it again. If it is still missing, this job cannot be shared.`;
}

/**
 * A receipt does not record its provider, and the server names the same processing state
 * `independently_verified` for a provider read and for a recorded Workday page. The label says only
 * what is true of both.
 */
export function contributionStateText(state: string, rejectionReason?: RejectionReason): string {
  if (state === "rejected" && rejectionReason)
    return `rejected. ${rejectionTexts[rejectionReason]}`;
  return state === "independently_verified"
    ? "recorded, waiting for review"
    : state.replaceAll("_", " ");
}
