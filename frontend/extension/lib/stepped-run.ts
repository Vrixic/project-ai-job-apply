import type { ApplicationSubmissionResultRequest } from "@ai-job-apply/api-contracts";
import { buildFillPlan, type PacketValue } from "@ai-job-apply/ats-sdk/plan";
import type { AdapterRegistry } from "@ai-job-apply/ats-sdk/registry";
import { isActionable } from "./actionable";
import { STEPPED_BUDGET_MS } from "./execution-budget";
import type { TransferredNativeFile } from "./native-material-transfer";
import type {
  ApplicationInspection,
  ApplicationProvider,
  ExecutionProfile,
} from "./providers/types";
import { revealControl } from "./reveal";

const unavailable = () => Error("ApplicationExecutionUnavailable");

/** The run reports before its lease ends, so its result is recorded and not lost to a timeout. */
const END_MARGIN_MS = 20_000;
const STEP_POLL_MS = 400;
const UPLOAD_WAIT_MS = 15_000;

/**
 * One approved attempt on an application that is several steps in one document (ADR-063).
 *
 * The run fills the step on screen and then waits for the candidate to move on. It never presses a
 * control that moves between steps or submits. Every step is read afresh and the approval, job,
 * packet and materials are proved again before it is filled. A step is filled at most once, so a
 * correction the candidate makes is never written over. The run ends at the provider's last step,
 * when the page leaves the application, or shortly before its lease ends, and always leaves the
 * application to the candidate: the result is never "confirmed".
 */
export async function executeSteppedApplication(options: {
  provider: ApplicationProvider;
  document: Document;
  employerUrl: string;
  formHash: string;
  packet: readonly PacketValue[];
  files: readonly TransferredNativeFile[];
  profile: Readonly<ExecutionProfile>;
  registry: AdapterRegistry;
  deadline: number;
  signal: AbortSignal;
  /** Must atomically spend the document/attempt guard before the first employer effect. */
  claim(): boolean;
  /** Fresh protected owning attempt/job/packet/material/document proof; no approval reopening. */
  revalidateDispatched(): Promise<void>;
  /** Reports the step that is starting, so a refusal can say where it stopped. Never any content. */
  onStage?(stage: string): void;
  /** Pause after scrolling to each control being filled, so the candidate can watch. Default none. */
  paceMs?: number;
  /** Short codes for the candidate about what the fill left to them. Never any value. */
  onNotes?(notes: readonly string[]): void;
  /** How often the run looks for another step. Tests shorten it. */
  pollMs?: number;
}): Promise<ApplicationSubmissionResultRequest> {
  const { document, provider } = options;
  const steps = provider.steps;
  const profile = Object.freeze(structuredClone(options.profile));
  const view = document.defaultView;
  const deadline = options.deadline;
  let where = "";
  let detail = "";
  const mark = (stage: string) => {
    where = stage;
    detail = "";
    options.onStage?.(stage);
  };
  const controller = new AbortController();
  const abort = () => controller.abort();
  options.signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, Math.max(0, deadline - Date.now()));
  if (options.signal.aborted) abort();
  const stopped = new Promise<never>((_, reject) => {
    controller.signal.addEventListener("abort", () => reject(unavailable()), { once: true });
  });
  // An already aborted operation may never enter a race; keep its rejection handled.
  void stopped.catch(() => undefined);
  const sleep = (ms: number) =>
    Promise.race([new Promise<void>((resolve) => setTimeout(resolve, ms)), stopped]);
  const current = () => {
    if (
      !view ||
      !steps ||
      controller.signal.aborted ||
      !steps.sameApplication(options.employerUrl, document.location.href) ||
      !Number.isFinite(deadline) ||
      Date.now() >= deadline ||
      deadline > Date.now() + STEPPED_BUDGET_MS ||
      options.registry.executionStatus(
        provider.adapterId,
        profile.variantId,
        profile.adapterVersion,
        profile.implementationSha256,
        new Date(),
      ).mode !== "autofill"
    )
      throw unavailable();
  };
  const fresh = async () => {
    current();
    await Promise.race([options.revalidateDispatched(), stopped]);
    current();
  };
  const kindOf = (file: TransferredNativeFile) =>
    file.kind === "cover_letter" ? "documents.cover_letter" : "documents.resume";
  let claimed = false;
  let filledSteps = 0;
  let needs = 0;
  const notes: string[] = [];
  const done = new Set<string>();
  const attached = new Set<string>();

  /** Attaches one approved file to the step's upload control, once per run. */
  const attach = async (inspection: ApplicationInspection, ref: string, fieldKey: string) => {
    const file = options.files.find((candidate) => kindOf(candidate) === fieldKey);
    const controls = inspection.resolve(ref);
    const control = controls[0];
    if (
      !view ||
      !file ||
      attached.has(fieldKey) ||
      controls.length !== 1 ||
      !(control instanceof view.HTMLInputElement) ||
      control.type !== "file" ||
      control.files?.length
    )
      throw unavailable();
    // The input itself may never be shown; the candidate uses the surface the provider names.
    const surface = steps?.uploadSurface?.(control) ?? control;
    if (!isActionable(surface, view)) throw unavailable();
    await revealControl(surface, options.paceMs ?? 0, stopped);
    await fresh();
    // A generated file is at most 300 KB; the candidate's own original may be up to 2 MiB.
    const maximumBytes = file.kind === "uploaded_resume" ? 2 * 1024 * 1024 : 300_000;
    if (file.bytes.byteLength < 1 || file.bytes.byteLength > maximumBytes) throw unavailable();
    const suffix = file.format === "pdf" ? ".pdf" : ".docx";
    const accept = control.accept
      .split(",")
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean);
    if (accept.length && !accept.includes(suffix) && !accept.includes(file.mediaType.toLowerCase()))
      throw unavailable();
    const transfer = new view.DataTransfer();
    const copy = new Uint8Array(file.bytes);
    try {
      transfer.items.add(
        new view.File(
          [copy],
          file.fileName ?? `${file.kind === "cover_letter" ? "cover_letter" : "resume"}${suffix}`,
          { type: file.mediaType },
        ),
      );
    } finally {
      copy.fill(0);
    }
    const intended = transfer.files[0];
    if (!intended) throw unavailable();
    if (inspection.resolve(ref)[0] !== control) throw unavailable();
    // Spent before the page sees the file: it is never offered to the page a second time.
    attached.add(fieldKey);
    control.files = transfer.files;
    control.dispatchEvent(new view.Event("change", { bubbles: true }));
    const root = provider.root(document);
    const taken = () =>
      provider.attachmentAccepted?.(root, intended.name) === true ||
      (control.isConnected && control.files?.length === 1 && control.files[0] === intended);
    const until = Math.min(deadline - END_MARGIN_MS, Date.now() + UPLOAD_WAIT_MS);
    while (!taken() && Date.now() < until) await sleep(100);
    // An upload the page has not shown yet is the candidate's to check, not a reason to stop.
    if (!taken()) notes.push(`check:${fieldKey}`);
  };

  /** Reads, proves and fills the step on screen. Throws when the step cannot be read. */
  const fillStep = async () => {
    await fresh();
    const inspection = provider.inspect(document, options.employerUrl);
    try {
      const plan = buildFillPlan(inspection.form, options.packet, {
        resume: options.files.some(
          (file) => file.kind !== "cover_letter" && !attached.has("documents.resume"),
        ),
        coverLetter: options.files.some(
          (file) => file.kind === "cover_letter" && !attached.has("documents.cover_letter"),
        ),
      });
      const filled = await provider.fill(inspection, options.packet, {
        registry: options.registry,
        variantId: profile.variantId,
        deadline,
        maximumMs: STEPPED_BUDGET_MS,
        signal: controller.signal,
        revalidateApproval: fresh,
        onField: (fieldKey) => {
          detail = fieldKey;
        },
        reveal: (control) => revealControl(control, options.paceMs ?? 0, stopped),
      });
      for (const note of filled.notes ?? []) notes.push(note);
      const seen = new Set<string>();
      for (const action of plan.actions) {
        if (action.kind !== "attach_artifact" || seen.has(action.fieldKey)) continue;
        seen.add(action.fieldKey);
        detail = action.fieldKey;
        try {
          await attach(inspection, action.ref, action.fieldKey);
        } catch {
          current();
          // The upload control was not usable: the file stays with the candidate to attach.
          if (!attached.has(action.fieldKey)) notes.push(`check:${action.fieldKey}`);
        }
      }
      // What this step still needs from the candidate. Validity and emptiness only, never a value.
      const selectedRefs = new Set(filled.selected ?? []);
      try {
        needs += plan.unresolvedRequired.filter(
          (ref) =>
            !selectedRefs.has(ref) && !provider.controlsSatisfied(inspection.resolve(ref), true),
        ).length;
      } catch {
        // The step changed under the fill (an answer showed further questions): count none.
      }
    } finally {
      inspection.dispose();
    }
  };

  const takeover = (): ApplicationSubmissionResultRequest => {
    const summary = [`steps:${filledSteps}`, ...(needs > 0 ? [`needs:${needs}`] : []), ...notes];
    options.onNotes?.([...new Set(summary)].slice(0, 20));
    return { kind: "challenge_required" };
  };

  try {
    if (!steps || !view) throw unavailable();
    if (
      options.files.length < 1 ||
      options.files.length > 2 ||
      new Set(options.files.map(kindOf)).size !== options.files.length
    )
      throw unavailable();
    mark("revalidate");
    await fresh();
    mark("inspect");
    // The run starts on the step the background read: its structure must be exactly that one.
    const first = steps.current(document);
    if (first?.kind !== "fill") throw unavailable();
    {
      const inspection = provider.inspect(document, options.employerUrl);
      try {
        const bytes = new TextEncoder().encode(inspection.structure);
        const digest = new Uint8Array(
          await Promise.race([crypto.subtle.digest("SHA-256", bytes), stopped]),
        );
        const formHash = [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
        mark("form-hash");
        if (formHash !== options.formHash) throw unavailable();
      } finally {
        inspection.dispose();
      }
    }
    mark("claim");
    await fresh();
    if (!options.claim()) throw unavailable();
    claimed = true;
    while (Date.now() < deadline - END_MARGIN_MS) {
      const step = steps.current(document);
      if (step?.kind === "end") break;
      if (step?.kind === "fill" && !done.has(step.key)) {
        // Spent before the first effect: this step is never filled a second time.
        done.add(step.key);
        mark(`step-${done.size}`);
        try {
          await fillStep();
          filledSteps++;
        } catch {
          // Past the first step a step that cannot be read or proved is left to the candidate.
          if (filledSteps === 0) throw unavailable();
          current();
          notes.push("step_left");
        }
      }
      mark("wait");
      await sleep(Math.min(options.pollMs ?? STEP_POLL_MS, Math.max(1, deadline - Date.now())));
      current();
    }
    return takeover();
  } catch (error) {
    // Once a step was filled the application is the candidate's to finish, however the run ended
    // (the page moved on, the lease ran out, the candidate closed the panel).
    if (filledSteps > 0) return takeover();
    // The step, field name and error kind only: never a value.
    const kind =
      error instanceof Error ? error.message.replace(/[^A-Za-z0-9]/gu, "").slice(0, 40) : "";
    options.onStage?.(
      `${where}${detail ? `:${detail.replace(/[^A-Za-z0-9._-]/gu, "").slice(0, 40)}` : ""}${kind ? ` ${kind}` : ""}`,
    );
    return { kind: claimed ? "unrecognized_response" : "precondition_failed" };
  } finally {
    abort();
    clearTimeout(timer);
    options.signal.removeEventListener("abort", abort);
  }
}
