import type { ApplicationSubmissionResultRequest } from "@ai-job-apply/api-contracts";
import type { PacketValue } from "@ai-job-apply/ats-sdk/plan";
import type { AdapterRegistry } from "@ai-job-apply/ats-sdk/registry";
import { isActionable } from "./actionable";
import { runBudgetMs } from "./execution-budget";
import { writtenValueMatches } from "./field-value";
import { buildFillPlan } from "./fill-plan";
import { type FillProgressEvent, progressItems } from "./fill-progress";
import type { TransferredNativeFile } from "./native-material-transfer";
import type {
  ApplicationInspection,
  ApplicationProvider,
  ExecutionProfile,
} from "./providers/types";
import { revealControl } from "./reveal";

const unavailable = () => Error("ApplicationExecutionUnavailable");

/**
 * The controls the extension may not fill (a question only the candidate can answer) that are not
 * complete yet, by the employer's own label and the page's controls for it, in page order. It reads
 * validity and emptiness only, never a value. The submit run refuses to start while any remain, and
 * the readiness check before an attempt uses the same list.
 */
export function incompleteCandidateQuestions(
  provider: ApplicationProvider,
  inspection: ApplicationInspection,
  plan: ReturnType<typeof buildFillPlan>,
): { ref: string; label: string; controls: readonly Element[] }[] {
  const incomplete: { ref: string; label: string; controls: readonly Element[] }[] = [];
  for (const action of plan.actions) {
    if (action.kind !== "require_user") continue;
    const field = inspection.form.fields.find((candidate) => candidate.ref === action.ref);
    const controls = inspection.resolve(action.ref);
    if (!provider.controlsSatisfied(controls, field?.required === true))
      incomplete.push({ ref: action.ref, label: field?.label ?? "", controls });
  }
  return incomplete;
}

/** The labels of {@link incompleteCandidateQuestions}. */
export function incompleteCandidateControls(
  provider: ApplicationProvider,
  inspection: ApplicationInspection,
  plan: ReturnType<typeof buildFillPlan>,
): string[] {
  return incompleteCandidateQuestions(provider, inspection, plan).map((question) => question.label);
}

/** One document/attempt command, already durably dispatched. No retry or navigation recovery. */
export async function executeApplication(options: {
  provider: ApplicationProvider;
  document: Document;
  employerUrl: string;
  documentId: string;
  formHash: string;
  packetHash: string;
  attemptId: string;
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
  /** Fill and attach for the candidate's own review and stop: nothing is submitted. */
  fillOnly?: boolean;
  /** Reports the step that is starting, so a refusal can say where it stopped. Never any content. */
  onStage?(stage: string): void;
  /** Pause after scrolling to each control being filled, so the candidate can watch. Default none. */
  paceMs?: number;
  /** Short codes for the candidate about what the fill left to them. Never any value. */
  onNotes?(notes: readonly string[]): void;
  /** Live progress for the candidate: field labels and states only, never any value. */
  onProgress?(event: FillProgressEvent): void;
  /** The run is about to press the submit control. Called at most once, just before the click. */
  onSubmitPress?(): void;
}): Promise<ApplicationSubmissionResultRequest> {
  const { document } = options;
  let where = "";
  let detail = "";
  const mark = (stage: string) => {
    where = stage;
    detail = "";
    options.onStage?.(stage);
  };
  const { provider } = options;
  const profile = Object.freeze(structuredClone(options.profile));
  const view = document.defaultView;
  const deadline = options.deadline;
  const attachments: { control: HTMLInputElement; file: File; ref: string }[] = [];
  const clearAttachments = () => {
    for (const { control } of attachments) {
      try {
        Object.getOwnPropertyDescriptor(view?.HTMLInputElement.prototype, "value")?.set?.call(
          control,
          "",
        );
      } catch {
        /* A detached document cannot authorize another effect. */
      }
    }
    attachments.length = 0;
  };
  const controller = new AbortController();
  const abort = () => {
    controller.abort();
    clearAttachments();
  };
  options.signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, Math.max(0, deadline - Date.now()));
  if (options.signal.aborted) abort();
  let inspection: ApplicationInspection | undefined;
  let submitted = false;
  let claimed = false;
  // A fill-only run leaves the attached files on the page for the candidate to review.
  let keepForReview = false;
  const stopped = new Promise<never>((_, reject) => {
    controller.signal.addEventListener("abort", () => reject(unavailable()), { once: true });
  });
  // An already aborted operation may never enter a race; keep its rejection handled.
  void stopped.catch(() => undefined);
  const atExpectedUrl = () =>
    document.location.href === options.employerUrl ||
    (submitted &&
      provider.isConfirmationUrl?.(options.employerUrl, document.location.href) === true);
  const current = () => {
    if (
      !view ||
      controller.signal.aborted ||
      !atExpectedUrl() ||
      Date.now() >= deadline ||
      deadline > Date.now() + runBudgetMs(options.fillOnly) ||
      !Number.isFinite(deadline) ||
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
  // Nothing here clicks: a control is only judged to be one the candidate could use.
  const actionable = (element: Element) => {
    if (!view || !isActionable(element, view)) throw unavailable();
  };
  const confirmationText = profile.confirmationText
    ? new RegExp(profile.confirmationText, "iu")
    : undefined;
  const confirmationNodes = () =>
    Array.from(document.querySelectorAll(profile.confirmationSelector)).filter(
      (node) =>
        (!profile.confirmationLeafOnly || node.childElementCount === 0) &&
        (!confirmationText || confirmationText.test(node.textContent ?? "")),
    );
  const confirmation = () => {
    const matches = confirmationNodes();
    if (matches.length !== 1) return undefined;
    const node = matches[0];
    if (!node?.isConnected) return undefined;
    actionable(node);
    if (!profile.confirmationReferenceAttribute) return { node, reference: undefined };
    const reference = node.getAttribute(profile.confirmationReferenceAttribute);
    return reference && /^[a-zA-Z0-9_-]{1,200}$/u.test(reference) ? { node, reference } : undefined;
  };
  try {
    mark("revalidate");
    await fresh();
    mark("inspect");
    if (!view || confirmationNodes().length !== 0) throw unavailable();
    inspection = provider.inspect(document, options.employerUrl);
    const bytes = new TextEncoder().encode(inspection.structure);
    const digest = new Uint8Array(
      await Promise.race([crypto.subtle.digest("SHA-256", bytes), stopped]),
    );
    bytes.fill(0);
    const formHash = [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    digest.fill(0);
    mark("form-hash");
    if (formHash !== options.formHash) throw unavailable();
    current();
    const files = options.files;
    if (
      files.length < 1 ||
      files.length > 2 ||
      new Set(files.map((file) => file.kind)).size !== files.length
    )
      throw unavailable();
    mark("plan");
    const plan = buildFillPlan(inspection.form, options.packet, {
      resume: files.some(
        (file) => file.kind === "tailored_resume" || file.kind === "uploaded_resume",
      ),
      coverLetter: files.some((file) => file.kind === "cover_letter"),
    });
    // An approved file is attached only where the page has exactly one upload control for it. A
    // page with no place for a file (many boards take no cover letter), or with more than one, is
    // not a reason to refuse the fill: that file is left to the candidate, the run says so, and
    // nothing is submitted for them.
    const plannedAttachments = plan.actions.filter((action) => action.kind === "attach_artifact");
    const unplaced = new Set<"documents.resume" | "documents.cover_letter">();
    for (const file of files) {
      const fieldKey = file.kind === "cover_letter" ? "documents.cover_letter" : "documents.resume";
      if (plannedAttachments.filter((action) => action.fieldKey === fieldKey).length !== 1)
        unplaced.add(fieldKey);
    }
    // A challenge page is prepared completely but never submitted: the candidate completes the
    // challenge and submits themselves (ADR-046 amendment). The click below is unreachable for it.
    // A fill-only run is the same preparation the candidate reviews and submits themselves.
    // A provider whose submit control starts a challenge is always the candidate's to submit.
    // So is a page that could not take every approved file.
    const takeover =
      plan.requiresTakeover ||
      options.fillOnly === true ||
      provider.candidateSubmits === true ||
      unplaced.size > 0;
    mark("root");
    const root = provider.root(document);
    // Required candidate-only controls may already be completed; inspect validity, never values.
    if (!takeover && incompleteCandidateControls(provider, inspection, plan).length > 0)
      return { kind: "precondition_failed" };
    mark("submit-control");
    const button = provider.submitControl(root, profile);
    actionable(button);
    mark("claim");
    await fresh();
    if (!options.claim()) throw unavailable();
    claimed = true;
    mark("fill");
    const progress = (event: FillProgressEvent) => {
      try {
        options.onProgress?.(event);
      } catch {
        /* Progress is shown to the candidate only; it never decides the run. */
      }
    };
    const holdsAnswer = (controls: readonly Element[]) =>
      provider.answered?.(controls) ?? provider.controlsSatisfied(controls, true);
    {
      const read = inspection;
      progress({
        kind: "plan",
        items: progressItems(plan, read.form.fields, (ref) => {
          try {
            return holdsAnswer(read.resolve(ref));
          } catch {
            return false;
          }
        }),
      });
    }
    const filled = await provider.fill(inspection, options.packet, {
      registry: options.registry,
      variantId: profile.variantId,
      deadline,
      maximumMs: runBudgetMs(options.fillOnly),
      signal: controller.signal,
      revalidateApproval: fresh,
      throwOnFailure: true,
      onField: (fieldKey, ref) => {
        detail = fieldKey;
        progress({ kind: "field", ref });
      },
      onFilled: (ref) => progress({ kind: "filled", ref }),
      reveal: (control) => revealControl(control, options.paceMs ?? 0, stopped),
    });
    for (const ref of [...filled.filled, ...(filled.selected ?? [])])
      progress({ kind: "filled", ref });
    // The page may answer one question from another (a phone's country from its number).
    for (const action of plan.actions) {
      if (action.kind !== "require_user") continue;
      try {
        if (holdsAnswer(inspection.resolve(action.ref)))
          progress({ kind: "filled", ref: action.ref });
      } catch {
        /* Shown to the candidate only; the checks below decide the run. */
      }
    }
    const expectedFills = plan.actions.filter(
      (action) => action.kind === "fill" || action.kind === "select",
    );
    {
      const notes = [...(filled.notes ?? [])];
      const selectedRefs = new Set(filled.selected ?? []);
      // Still needing the candidate: not chosen by the fill, and not already answered (by the
      // candidate, or by a draft they asked for). Validity and emptiness only, never a value.
      const answeredText = (controls: readonly Element[]) => {
        const only = controls.length === 1 ? controls[0] : undefined;
        return (
          view !== null &&
          view !== undefined &&
          ((only instanceof view.HTMLTextAreaElement && only.value.trim() !== "") ||
            (only instanceof view.HTMLInputElement &&
              ["text", "search", "email", "url", "tel", "number"].includes(only.type) &&
              only.getAttribute("role") !== "combobox" &&
              only.value.trim() !== ""))
        );
      };
      const needs = plan.unresolvedRequired.filter(
        (ref) =>
          !selectedRefs.has(ref) &&
          !answeredText(inspection?.resolve(ref) ?? []) &&
          !holdsAnswer(inspection?.resolve(ref) ?? []),
      ).length;
      if (needs > 0) notes.push(`needs:${needs}`);
      for (const fieldKey of unplaced) notes.push(`unplaced:${fieldKey}`);
      options.onNotes?.(notes);
    }
    mark("fill-check");
    if (filled.filled.length !== expectedFills.length) throw unavailable();
    const requireWrittenFields = () => {
      for (const action of expectedFills) {
        detail = action.fieldKey;
        const controls = inspection?.resolve(action.ref);
        if (action.kind === "select" && provider.selectionWritten) {
          // Buttons or radios, not one <select>: the provider says whether the option is chosen.
          if (!controls || controls.length === 0) throw unavailable();
          for (const member of controls) actionable(member);
          if (!provider.selectionWritten(controls, action.option)) throw unavailable();
          continue;
        }
        const control = controls?.[0];
        if (controls?.length !== 1 || !control) throw unavailable();
        actionable(control);
        if (action.kind === "select") {
          if (
            !(control instanceof view.HTMLSelectElement) ||
            control.multiple ||
            control.selectedOptions.length !== 1 ||
            control.selectedOptions[0]?.textContent?.replace(/\s+/gu, " ").trim() !==
              action.option ||
            control.selectedOptions[0]?.disabled ||
            control.selectedOptions[0]?.parentElement?.hasAttribute("disabled")
          )
            throw unavailable();
        } else if (control instanceof view.HTMLInputElement && control.type === "checkbox") {
          if (control.checked !== action.value) throw unavailable();
        } else if (
          !(
            control instanceof view.HTMLInputElement || control instanceof view.HTMLTextAreaElement
          ) ||
          !writtenValueMatches(control, String(action.value))
        )
          throw unavailable();
      }
      detail = "";
    };
    mark("written-fields");
    requireWrittenFields();
    const requireAttachments = () => {
      for (const { control, file, ref } of attachments) {
        if (inspection?.resolve(ref)[0] !== control) throw unavailable();
        actionable(control);
        if (
          control.files?.length !== 1 ||
          control.files[0] !== file ||
          control.files[0].size !== file.size ||
          control.files[0].type !== file.type ||
          control.files[0].name !== file.name ||
          !control.validity.valid
        )
          throw unavailable();
      }
    };
    mark("attach");
    for (const action of plan.actions) {
      if (action.kind !== "attach_artifact") continue;
      if (unplaced.has(action.fieldKey)) {
        progress({ kind: "left", ref: action.ref });
        continue;
      }
      await fresh();
      requireAttachments();
      requireWrittenFields();
      const controls = inspection.resolve(action.ref);
      const control = controls[0];
      if (
        controls.length !== 1 ||
        !(control instanceof view.HTMLInputElement) ||
        control.type !== "file" ||
        control.multiple ||
        control.files?.length
      )
        throw unavailable();
      actionable(control);
      progress({ kind: "field", ref: action.ref });
      await revealControl(control, options.paceMs ?? 0, stopped);
      current();
      const file = files.find((candidate) =>
        action.fieldKey === "documents.resume"
          ? candidate.kind === "tailored_resume" || candidate.kind === "uploaded_resume"
          : candidate.kind === "cover_letter",
      );
      const kind = file?.kind ?? "cover_letter";
      // A generated file is at most 300 KB; the candidate's own original may be up to 2 MiB.
      const maximumBytes = kind === "uploaded_resume" ? 2 * 1024 * 1024 : 300_000;
      if (!file || file.bytes.byteLength < 1 || file.bytes.byteLength > maximumBytes)
        throw unavailable();
      const suffix = file.format === "pdf" ? ".pdf" : ".docx";
      const accept = control.accept
        .split(",")
        .map((value) => value.trim().toLowerCase())
        .filter(Boolean);
      if (
        accept.length &&
        !accept.includes(suffix) &&
        !accept.includes(file.mediaType.toLowerCase())
      )
        throw unavailable();
      const transfer = new view.DataTransfer();
      const copy = new Uint8Array(file.bytes);
      try {
        transfer.items.add(
          new view.File(
            [copy],
            file.fileName ?? `${kind === "uploaded_resume" ? "resume" : kind}${suffix}`,
            {
              type: file.mediaType,
            },
          ),
        );
      } finally {
        copy.fill(0);
      }
      const intended = transfer.files[0];
      if (!intended) throw unavailable();
      attachments.push({ control, file: intended, ref: action.ref });
      current();
      inspection.resolve(action.ref);
      control.files = transfer.files;
      let swapped = false;
      for (const event of ["input", "change"]) {
        current();
        requireWrittenFields();
        requireAttachments();
        inspection.resolve(action.ref);
        actionable(control);
        if (
          control.files?.length !== 1 ||
          control.files[0]?.size !== file.bytes.byteLength ||
          !control.validity.valid
        )
          throw unavailable();
        control.dispatchEvent(new view.Event(event, { bubbles: true }));
      }
      if (provider.attachmentAccepted) {
        // Some boards replace the upload control with their own display once they take the file.
        const settleBy = Math.min(deadline, Date.now() + 2_000);
        while (control.isConnected && Date.now() < settleBy)
          await Promise.race([new Promise<void>((resolve) => setTimeout(resolve, 50)), stopped]);
        if (!control.isConnected) {
          // The board may show its upload progress first; give it a moment to show the file.
          const acceptedBy = Math.min(deadline, Date.now() + 8_000);
          while (!provider.attachmentAccepted(root, intended.name) && Date.now() < acceptedBy)
            await Promise.race([new Promise<void>((resolve) => setTimeout(resolve, 100)), stopped]);
          if (!provider.attachmentAccepted(root, intended.name)) throw unavailable();
          swapped = true;
          attachments.splice(
            attachments.findIndex((candidate) => candidate.control === control),
            1,
          );
        }
      }
      if (!swapped) {
        inspection.resolve(action.ref);
        if (control.files?.length !== 1 || !control.validity.valid) throw unavailable();
      }
      progress({ kind: "filled", ref: action.ref });
    }
    mark("final-check");
    await fresh();
    requireWrittenFields();
    requireAttachments();
    for (const field of inspection.form.fields)
      if (field.type !== "file") inspection.resolve(field.ref);
    if (
      !root.isConnected ||
      (!takeover && !provider.rootValid(root)) ||
      confirmationNodes().length !== 0 ||
      provider.submitControl(root, profile) !== button
    )
      throw unavailable();
    actionable(button);
    current();
    if (takeover) {
      keepForReview =
        options.fillOnly === true || provider.candidateSubmits === true || unplaced.size > 0;
      return { kind: "challenge_required" };
    }
    // Spend synchronously before click. No later code path invokes click again.
    submitted = true;
    const clickedAt = Date.now();
    options.onSubmitPress?.();
    button.click();
    while (Date.now() < deadline) {
      await fresh();
      if (provider.challengePresent(document)) return { kind: "challenge_required" };
      const observed = confirmation();
      if (observed) {
        const observedAt = Date.now();
        const encoded = new TextEncoder().encode(
          JSON.stringify({
            v: 1,
            attemptId: options.attemptId,
            packetHash: options.packetHash,
            adapterVersion: profile.adapterVersion,
            variantId: profile.variantId,
            documentUrl: options.employerUrl,
            documentId: options.documentId,
            clickedAt,
            observedAt,
            ...(observed.reference ? { reference: observed.reference } : {}),
          }),
        );
        const hash = new Uint8Array(
          await Promise.race([crypto.subtle.digest("SHA-256", encoded), stopped]),
        );
        encoded.fill(0);
        const fingerprintSha256 = [...hash]
          .map((byte) => byte.toString(16).padStart(2, "0"))
          .join("");
        hash.fill(0);
        await fresh();
        if (provider.challengePresent(document)) return { kind: "challenge_required" };
        const finalConfirmation = confirmation();
        if (
          finalConfirmation?.node !== observed.node ||
          finalConfirmation.reference !== observed.reference
        )
          throw unavailable();
        return {
          kind: "confirmed",
          confirmation: {
            kind: "provider_confirmation_page",
            observedAt: new Date(observedAt).toISOString(),
            fingerprintSha256,
            ...(observed.reference ? { providerReference: observed.reference } : {}),
          },
        };
      }
      // The form may be replaced by the confirmation message, so only the document-wide challenge
      // scan above applies here; a missing message ends in a timeout the candidate reconciles.
      await Promise.race([new Promise<void>((resolve) => setTimeout(resolve, 200)), stopped]);
    }
    return { kind: "timeout" };
  } catch (error) {
    // The step, field name and error kind only: never a value.
    const kind =
      error instanceof Error ? error.message.replace(/[^A-Za-z0-9]/gu, "").slice(0, 40) : "";
    options.onStage?.(
      `${where}${detail ? `:${detail.replace(/[^A-Za-z0-9._-]/gu, "").slice(0, 40)}` : ""}${kind ? ` ${kind}` : ""}`,
    );
    return { kind: submitted || claimed ? "unrecognized_response" : "precondition_failed" };
  } finally {
    if (keepForReview) controller.abort();
    else abort();
    clearTimeout(timer);
    options.signal.removeEventListener("abort", abort);
    inspection?.dispose();
    if (!keepForReview) clearAttachments();
  }
}
