import type { Application, ApplicationTemporaryMaterial } from "@ai-job-apply/api-contracts";
import { materialDeadline } from "./application-material-lifetime";

type Packet = NonNullable<Application["currentPacket"]>;

/** Generated resumes live 30 minutes; the UI shows the same fixed window. */
export const GENERATED_RESUME_LIFETIME_MINUTES = 30;
/** A cold start of the private generation workspace typically takes this long. */
export const GENERATION_TYPICAL_DURATION = "1 to 2 minutes";
/** The UI stops polling after this long and offers a retry; the server reports a timeout at 3 minutes. */
export const GENERATION_POLL_LIMIT_MS = 4 * 60_000;

export type GenerationView =
  | { kind: "idle" }
  | { kind: "preparing"; requestedAtMs?: number }
  | { kind: "ready"; material?: ApplicationTemporaryMaterial }
  | {
      kind: "failed";
      code: "no_resume" | "cover_letter_active" | "generation_failed" | "generation_timed_out";
    }
  | { kind: "expired" };

/** Which resume a packet is bound to. The packet, never the screen, is the authority. */
export function packetResumeSource(packet: Packet | undefined): "generated" | "uploaded" | "none" {
  if (!packet) return "none";
  if (packet.temporaryMaterials?.some((material) => material.kind === "tailored_resume"))
    return "generated";
  const resume = packet.fields.find((field) => field.fieldKey === "documents.resume");
  if (resume && resume.value !== null && resume.origin === "confirmed_fact") return "uploaded";
  return packet.artifactHashes.resume ? "generated" : "none";
}

/** One of the candidate's own uploaded resumes that can be sent. */
export interface OwnResume {
  id: string;
  fileName: string;
  createdAt: string;
  sha256: string;
}

/** The uploaded resume a packet carries, by its document. Nothing for a generated resume. */
export function packetResumeDocument(packet: Packet | undefined): string | undefined {
  if (packetResumeSource(packet) !== "uploaded") return undefined;
  return packet?.fields.find((field) => field.fieldKey === "documents.resume")?.sourceFactIds[0];
}

/**
 * Which of the candidate's own resumes this job's application uses: the one picked here, else the
 * one its packet carries, else the newest. `resumes` is newest first, or left out while unknown.
 * A resume that was chosen and is gone is `missing`: another one is never put in its place, except
 * that the only resume left, which the card names, stands in for one that was not picked here.
 */
export function ownResumeChoice(
  resumes: readonly OwnResume[] | undefined,
  picked: string | undefined,
  packet: Packet | undefined,
): { id?: string; missing: boolean } {
  const wanted = picked ?? packetResumeDocument(packet);
  if (!resumes || wanted === undefined) {
    const id = wanted ?? resumes?.[0]?.id;
    return { ...(id === undefined ? {} : { id }), missing: false };
  }
  if (resumes.some((resume) => resume.id === wanted)) return { id: wanted, missing: false };
  const [only, another] = resumes;
  return picked === undefined && only && !another
    ? { id: only.id, missing: false }
    : { missing: true };
}

/** True when the packet holds exactly this uploaded resume, by document and, if known, content. */
export function packetHoldsResume(
  packet: Packet | undefined,
  id: string,
  resumes: readonly OwnResume[] | undefined,
): boolean {
  const content = resumes?.find((resume) => resume.id === id)?.sha256;
  return (
    packetResumeDocument(packet) === id &&
    (content === undefined || packet?.artifactHashes.resume === content)
  );
}

/** What to name to the server: nothing for the newest resume, which it uses by itself. */
export function resumeToName(
  id: string | undefined,
  resumes: readonly OwnResume[] | undefined,
): string | undefined {
  return id === resumes?.[0]?.id ? undefined : id;
}

/** Margin before a generated resume's expiry under which a new packet no longer keeps it. */
const KEEP_RESUME_MARGIN_MS = 2 * 60_000;

/**
 * The resume setting for a packet prepared without the Generate button (saving answers, a refill).
 * Only Generate starts a resume generation, so this asks to keep the generated resume only while
 * the packet still carries one that will outlive the request; otherwise the uploaded resume.
 */
export function resumeToKeep(
  packet: Packet | undefined,
  nativeMaterials: boolean,
  nowMs: number,
): "generate" | "uploaded" {
  const material = packet?.temporaryMaterials?.find((item) => item.kind === "tailored_resume");
  if (material)
    return nowMs + KEEP_RESUME_MARGIN_MS < materialDeadline(material) ? "generate" : "uploaded";
  return !nativeMaterials && packetResumeSource(packet) === "generated" ? "generate" : "uploaded";
}

/**
 * The honest state of the generated resume. A generated resume the packet carries is ready until
 * its fixed expiry, judged on this device's clock too so an idle page never shows an expired file
 * as usable. Without one, the server's own generation status decides.
 */
export function generationView(
  application: Application | undefined,
  nativeMaterials: boolean,
  nowMs: number,
): GenerationView {
  const packet = application?.currentPacket;
  if (!application || !packet || application.packetAvailability === "withheld")
    return { kind: "idle" };
  const material = packet.temporaryMaterials?.find((item) => item.kind === "tailored_resume");
  if (material)
    return nowMs < materialDeadline(material) ? { kind: "ready", material } : { kind: "expired" };
  if (!nativeMaterials)
    return packetResumeSource(packet) === "generated" ? { kind: "ready" } : { kind: "idle" };
  const generation = application.resumeGeneration;
  switch (generation?.state) {
    case "preparing":
      return {
        kind: "preparing",
        ...(generation.requestedAt ? { requestedAtMs: Date.parse(generation.requestedAt) } : {}),
      };
    case "failed":
      return { kind: "failed", code: generation.errorCode ?? "generation_failed" };
    case "expired":
      return { kind: "expired" };
    default:
      return { kind: "idle" };
  }
}

export interface ApplyPlan {
  /** The resume the employer application will use. */
  resume: "generated" | "uploaded";
  /** The current packet is bound to a different resume, so a new packet is built first. */
  needsNewPacket: boolean;
}

/** What the candidate saved in their Profile that an application carries: field key to value. */
export type ProfileEntries = Readonly<Record<string, boolean | number | string>>;

type PacketValue = Packet["fields"][number]["value"];

/** One answer that differs: what it is now and, when the packet had one, what it was. */
export interface AnswerChange {
  fieldKey: string;
  value: PacketValue;
  previous?: PacketValue;
}

/**
 * The Profile answers the packet does not hold, as saved now, as the candidate's own entry. A packet
 * prepared before an answer was saved (or before it changed) lacks it, and the employer form would
 * then be filled without it. An answer the candidate chose from their vault for this one application
 * stands instead of the Profile's.
 */
export function profileChanges(
  packet: Packet | undefined,
  entries: ProfileEntries,
): AnswerChange[] {
  return Object.entries(entries).flatMap(([fieldKey, value]) => {
    const field = packet?.fields.find((item) => item.fieldKey === fieldKey);
    if (field?.origin === "answer_vault") return [];
    if (field?.origin === "user_entered" && field.value === value) return [];
    return [
      {
        fieldKey,
        value,
        ...(field && field.value !== null && field.value !== value
          ? { previous: field.value }
          : {}),
      },
    ];
  });
}

/** True when the packet holds every one of these Profile answers, with the value saved now. */
export function packetCarries(packet: Packet | undefined, entries: ProfileEntries): boolean {
  return profileChanges(packet, entries).length === 0;
}

/**
 * Every answer that differs between two packets, other than the files and the ones already shown.
 * An approval may only cover answers the candidate was shown, so these must be shown first.
 */
export function unseenChanges(
  before: Packet | undefined,
  after: Packet | undefined,
  shown: ReadonlySet<string>,
): AnswerChange[] {
  const values = (packet: Packet | undefined) =>
    new Map((packet?.fields ?? []).map((field) => [field.fieldKey, field.value] as const));
  const old = values(before);
  const now = values(after);
  return [...new Set([...now.keys(), ...old.keys()])].flatMap((fieldKey) => {
    if (fieldKey.startsWith("documents.") || shown.has(fieldKey)) return [];
    const previous = old.get(fieldKey) ?? null;
    const value = now.get(fieldKey) ?? null;
    if (JSON.stringify(previous) === JSON.stringify(value)) return [];
    return [{ fieldKey, value, ...(previous === null ? {} : { previous }) }];
  });
}

/** The cover letter the packet carries, if its fixed expiry has not passed. */
export function liveCoverLetter(
  application: Application | undefined,
  nowMs: number,
): ApplicationTemporaryMaterial | undefined {
  const letter = application?.currentPacket?.temporaryMaterials?.find(
    (item) => item.kind === "cover_letter",
  );
  return letter && nowMs < materialDeadline(letter) ? letter : undefined;
}

/**
 * Generated when a valid generated resume exists; otherwise the candidate's own uploaded resume.
 * A packet is prepared again when it lacks the Profile's saved answers, or carries a cover letter
 * that has expired, which the server would refuse.
 */
export function applyPlan(
  application: Application | undefined,
  view: GenerationView,
  profile: ProfileEntries = {},
  nowMs: number = Date.now(),
): ApplyPlan {
  const packet = application?.currentPacket;
  const outdated =
    !packetCarries(packet, profile) ||
    (packet?.temporaryMaterials?.some((item) => item.kind === "cover_letter") === true &&
      !liveCoverLetter(application, nowMs));
  if (view.kind === "ready") return { resume: "generated", needsNewPacket: outdated };
  return {
    resume: "uploaded",
    needsNewPacket: packetResumeSource(packet) !== "uploaded" || outdated,
  };
}

export function expiresInMinutes(material: ApplicationTemporaryMaterial, nowMs: number): number {
  return Math.max(0, Math.ceil((materialDeadline(material) - nowMs) / 60_000));
}

/** Elapsed whole seconds, never negative, for the honest "started N ago" line. */
export function elapsedSeconds(startedAtMs: number | undefined, nowMs: number): number {
  return startedAtMs === undefined ? 0 : Math.max(0, Math.floor((nowMs - startedAtMs) / 1000));
}

export function formatElapsed(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}

/** Fixed copy for a failed generation. Never shows upstream text. */
export function generationFailureCopy(
  code: "no_resume" | "cover_letter_active" | "generation_failed" | "generation_timed_out",
) {
  if (code === "no_resume")
    return "We could not find a resume to tailor. Add one on the Resume page, then try again.";
  if (code === "cover_letter_active")
    return "Your cover letter for this job is still open, so we cannot tailor your resume yet. Try again after the letter is deleted, or use your own resume.";
  if (code === "generation_timed_out")
    return "Your tailored resume was not ready within 3 minutes. Try again, or use your own resume.";
  return "We could not tailor your resume this time. Try again, or use your own resume.";
}
