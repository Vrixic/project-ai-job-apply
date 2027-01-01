import type { Application } from "@ai-job-apply/api-contracts";
import { materialDeadline } from "./application-material-lifetime";
import { GENERATION_POLL_LIMIT_MS, generationView, liveCoverLetter } from "./apply-flow";
import { pendingCoverLetter } from "./pending-cover-letter";

/** Made for an application the candidate has not applied with yet. Names and times, never content. */
export interface ReadyMaterial {
  /** The same as long as the files are the same. */
  id: string;
  resume: boolean;
  letter: boolean;
  /** When the first of them is deleted. */
  deadline: number;
}

const notAppliedYet = ({ status }: Application) =>
  status === "preparing" || status === "review_required";

/** What is ready for this application and not yet deleted. */
export function readyMaterial(application: Application, nowMs: number): ReadyMaterial | undefined {
  if (!notAppliedYet(application) || application.packetAvailability === "withheld")
    return undefined;
  const live = (application.currentPacket?.temporaryMaterials ?? []).filter(
    (material) => nowMs < materialDeadline(material),
  );
  if (live.length === 0) return undefined;
  return {
    id: live
      .map(({ generationId }) => generationId)
      .sort()
      .join(":"),
    resume: live.some(({ kind }) => kind === "tailored_resume"),
    letter: live.some(({ kind }) => kind === "cover_letter"),
    deadline: Math.min(...live.map(materialDeadline)),
  };
}

/** A resume or letter is being made, and recently enough that asking again is worth it. */
export function isBeingMade(
  application: Application,
  nativeMaterials: boolean,
  nowMs: number,
): boolean {
  if (!notAppliedYet(application)) return false;
  const recent = (requestedAtMs: number) => nowMs - requestedAtMs < GENERATION_POLL_LIMIT_MS;
  const resume = generationView(application, nativeMaterials, nowMs);
  if (resume.kind === "preparing" && recent(resume.requestedAtMs ?? nowMs)) return true;
  const letter = pendingCoverLetter(application.id);
  return (
    letter !== undefined && recent(letter.requestedAtMs) && !liveCoverLetter(application, nowMs)
  );
}
