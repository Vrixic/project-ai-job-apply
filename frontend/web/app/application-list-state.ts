import type { Application } from "@ai-job-apply/api-contracts";
import { expiresInMinutes, generationView } from "../lib/apply-flow";
import { reviewGroups } from "./application-review-state";

export interface ApplicationWaiting {
  /** What is waiting, in a few words, from what the application itself says. */
  text: string;
  /** Lower needs the person sooner. */
  order: number;
  /** Nobody but the candidate can say what happened, and applying again could send it twice. */
  outcomeNeeded?: boolean;
}

/** It may have been sent: only the candidate can still say, even when its posting is gone. */
export const mayHaveBeenSent = ({ status }: Application): boolean =>
  status === "submitting" || status === "takeover" || status === "reconciliation_required";

const OUTSTANDING_ATTEMPTS: readonly string[] = [
  "started",
  "dispatched",
  "ambiguous",
  "taken_over",
];

/**
 * Whether an application can be taken off the list. Never while it may have been sent: from Apply on
 * the employer's page is open and "Did you submit it?" is asked, so an approval that still stands
 * counts as unknown too. The server refuses any other status as well.
 */
export function canRemove(application: Application): boolean {
  if (application.attempts.some((attempt) => OUTSTANDING_ATTEMPTS.includes(attempt.status)))
    return false;
  if (application.status === "approved")
    return (
      application.currentAction === "re_review" && application.packetAvailability !== "withheld"
    );
  return application.status === "preparing" || application.status === "review_required";
}

/** What an application that is not submitted is waiting for. */
export function applicationWaiting(
  application: Application,
  nativeMaterials: boolean,
  nowMs: number,
): ApplicationWaiting {
  switch (application.status) {
    case "reconciliation_required":
      return { text: "Did you submit it?", order: 0, outcomeNeeded: true };
    case "submitting":
    case "takeover":
      return { text: "Finish on the employer's page", order: 1 };
  }
  if (application.packetAvailability === "withheld")
    return { text: "Your saved answers changed", order: 4 };
  if (!application.currentPacket) return { text: "Started", order: 6 };

  const questions = reviewGroups(application).needsInput.length;
  const resume = generationView(application, nativeMaterials, nowMs);
  const minutes =
    resume.kind === "ready" && resume.material
      ? `${expiresInMinutes(resume.material, nowMs)} min left`
      : undefined;
  if (resume.kind === "preparing") return { text: "Tailoring your resume", order: 7 };
  if (questions > 0)
    return {
      text: `${questions} question${questions === 1 ? "" : "s"} to answer${
        minutes ? `, resume has ${minutes}` : ""
      }`,
      order: 2,
    };
  if (minutes) return { text: `Resume ready, ${minutes}`, order: 3 };
  if (resume.kind === "expired") return { text: "Resume timed out", order: 5 };
  if (resume.kind === "failed") return { text: "Resume could not be made", order: 5 };
  if (application.currentAction === "ready_to_submit") return { text: "Ready to submit", order: 4 };
  return { text: "Ready to check", order: 4 };
}

/** When the submission was confirmed, if it was. */
export function confirmedAt(application: Application): string | undefined {
  return application.attempts.findLast((attempt) => attempt.confirmation)?.confirmation?.observedAt;
}
