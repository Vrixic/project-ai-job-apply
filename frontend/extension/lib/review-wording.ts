import type { AtsProvider } from "./job-capture";

/**
 * What happens to a shared job before it is published, in words that are true for its provider.
 * The server reads most providers' public job data itself. It cannot read Workday's, so a Workday
 * job is checked against the live page by a reviewer instead (ADR-064).
 */
export function reviewStepText(provider: AtsProvider | undefined): string {
  return provider === "workday"
    ? "A reviewer checks it against the live Workday page before publication."
    : "Provider verification happens before publication.";
}

/**
 * A receipt does not record its provider, and the server names the same processing state
 * `independently_verified` for a provider read and for a recorded Workday page. The label says only
 * what is true of both.
 */
export function contributionStateText(state: string): string {
  return state === "independently_verified"
    ? "recorded, waiting for review"
    : state.replaceAll("_", " ");
}
