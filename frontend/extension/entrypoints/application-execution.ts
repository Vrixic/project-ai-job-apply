import type { ApplicationExecutionCommand } from "@ai-job-apply/api-contracts";
import {
  validateApplicationExecutionCancel,
  validateApplicationExecutionChoicesApply,
  validateApplicationExecutionCommand,
  validateApplicationExecutionDraft,
  validateApplicationExecutionInspect,
  validateApplicationExecutionProofResult,
} from "@ai-job-apply/api-contracts/browser-validators";
import { mayAskAi } from "@ai-job-apply/ats-sdk/plan";
import { executeApplication, incompleteCandidateQuestions } from "../lib/application-run";
import { FILL_ONLY_BUDGET_MS, runBudgetMs, STEPPED_BUDGET_MS } from "../lib/execution-budget";
import { buildFillPlan } from "../lib/fill-plan";
import { FILL_PROGRESS, type FillEndOutcome, type FillProgressEvent } from "../lib/fill-progress";
import { draftableQuestion, writeValue } from "../lib/narrative-answer-page";
import {
  NARRATIVE_ANSWER_REQUEST,
  type NarrativeAnswerReply,
} from "../lib/narrative-answer-protocol";
import type { TransferredNativeFile } from "../lib/native-material-transfer";
import { applicationExecutionRegistry, fillProviderForUrl } from "../lib/providers";
import { questionLabels } from "../lib/question-labels";
import { createStepChoicePage } from "../lib/step-choices";
import { isStepRestart } from "../lib/step-restart";
import { revealStepQuestion } from "../lib/step-reveal";
import { executeSteppedApplication } from "../lib/stepped-run";
import { SUBMIT_PRESSED } from "../lib/submission-watch-protocol";
import { answerWebsiteFormCheck } from "../lib/website/check";

/** Drafting several questions takes a few seconds each; the whole step is bounded. */
const DRAFT_BUDGET_MS = 120_000;
const MAXIMUM_DRAFTS = 5;
/** Reading the unanswered choices, or choosing the decided ones, is bounded to a minute. */
const CHOICE_BUDGET_MS = 60_000;

async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  bytes.fill(0);
  const hex = [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  digest.fill(0);
  return hex;
}

// Isolated-world lifetime only. Reinjection/restart cannot create a second effect listener.
const installed = "__applyDashApplicationExecutionV1";
if (!Object.hasOwn(globalThis, installed)) {
  Object.defineProperty(globalThis, installed, { value: true });
  // One submitting run for this document, ever. A stepped run never submits, so another may follow
  // it on the same page: each still needs an attempt of its own from the platform.
  let spent = false;
  let drafting = false;
  let choosing = false;
  const stepChoices = createStepChoicePage();
  let active:
    | {
        nonce: string;
        attemptId: string;
        controller: AbortController;
        files: TransferredNativeFile[];
        payload: ApplicationExecutionCommand;
        /** The candidate pressed Cancel in the panel (through the extension worker). */
        cancelled: boolean;
        /** The candidate pressed Autofill again on the page now on screen. */
        restart: boolean;
      }
    | undefined;
  /** Live progress for the panel: field labels and states only, never any value. */
  const sendProgress = (event: FillProgressEvent) => {
    try {
      void chrome.runtime.sendMessage({ schema: FILL_PROGRESS, event }).catch(() => undefined);
    } catch {
      /* No panel is listening: progress is only shown, never required. */
    }
  };
  const clear = () => {
    const prior = active;
    active = undefined;
    prior?.controller.abort();
    for (const file of prior?.payload.files ?? []) file.contentBase64 = "";
    if (prior) prior.payload.fields.length = 0;
    for (const file of prior?.files ?? []) file.bytes.fill(0);
    if (prior) prior.files.length = 0;
  };
  window.addEventListener("pagehide", clear);
  /** Has the answer engine write one open text question (ADR-057) into its empty box. */
  const draftAnswer = async (control: Element): Promise<"written" | "left" | "limit"> => {
    const target = draftableQuestion(control, window);
    // An employer that asks for an answer written without AI gets none: it is the candidate's.
    if (!target || target.noAi) return "left";
    let reply: NarrativeAnswerReply;
    try {
      reply = (await chrome.runtime.sendMessage({
        schema: NARRATIVE_ANSWER_REQUEST,
        question: target.question,
        ...(target.guidance ? { guidance: target.guidance } : {}),
      })) as NarrativeAnswerReply;
    } catch {
      return "left";
    }
    if (reply?.status === "error" && reply.reason === "limit") return "limit";
    if (reply?.status !== "ready" || !target.box.isConnected || target.box.value.trim() !== "")
      return "left";
    writeValue(target.box, reply.text);
    return "written";
  };
  chrome.runtime.onMessage.addListener((message: unknown, sender, respond) => {
    if (sender.id !== chrome.runtime.id || sender.tab) return false;
    const confirmed = stepChoices.handle(message);
    if (confirmed) {
      void confirmed.then(respond);
      return true;
    }
    const page = answerWebsiteFormCheck(message, document);
    if (page) {
      respond(page);
      return false;
    }
    const revealed = revealStepQuestion(message, document);
    if (revealed) {
      respond(revealed);
      return false;
    }
    if (isStepRestart(message)) {
      if (active) active.restart = true;
      respond({ restarting: active !== undefined });
      return false;
    }
    if (validateApplicationExecutionCancel(message)) {
      if (active?.nonce === message.nonce && active.attemptId === message.attemptId) {
        active.cancelled = true;
        clear();
      }
      respond({ ok: true });
      return false;
    }
    if (validateApplicationExecutionInspect(message)) {
      void (async () => {
        const provider = fillProviderForUrl(message.employerUrl);
        if (
          !provider ||
          spent ||
          active ||
          message.deadline <= Date.now() ||
          // Inspection only reads the page; the run's own mode is checked when its command arrives.
          message.deadline > Date.now() + (provider.steps ? STEPPED_BUDGET_MS : FILL_ONLY_BUDGET_MS)
        )
          throw Error("ApplicationExecutionUnavailable");
        const inspection = provider.steps?.start
          ? provider.steps.start(document, message.employerUrl)
          : provider.inspect(document, message.employerUrl);
        try {
          const encoded = new TextEncoder().encode(inspection.structure);
          const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoded));
          encoded.fill(0);
          const formHash = [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
          digest.fill(0);
          if (
            location.href !== message.employerUrl ||
            Date.now() >= message.deadline ||
            spent ||
            active
          )
            throw Error("ApplicationExecutionUnavailable");
          // Before any attempt exists, how many required questions only the candidate can answer
          // are still incomplete. The page is only read. A challenge page is filled and left to the
          // candidate whatever this says, so it is not counted.
          let waiting: string[] | undefined;
          let draftable = 0;
          let draftNoAi = false;
          let choices: { ref: string; question: string; options: string[] }[] | undefined;
          if (message.readiness) {
            const kinds = message.readiness.fileKinds;
            const plan = buildFillPlan(inspection.form, message.readiness.fields, {
              resume: kinds.some(
                (kind) => kind === "tailored_resume" || kind === "uploaded_resume",
              ),
              coverLetter: kinds.includes("cover_letter"),
            });
            const questions = plan.requiresTakeover
              ? []
              : incompleteCandidateQuestions(provider, inspection, plan);
            waiting = questions.map((question) => question.label);
            // Of those, the ones the answer icon can draft, and whether the employer asked for a
            // hand-written answer to any of them (the candidate is told and decides).
            for (const question of questions) {
              const only = question.controls.length === 1 ? question.controls[0] : undefined;
              const draft = only ? draftableQuestion(only, window) : undefined;
              if (!draft) continue;
              draftable++;
              draftNoAi ||= draft.noAi;
            }
            // And the required choice questions (radio, Yes/No, dropdown) the fill will leave
            // unanswered, for a provider that can choose an option: the candidate's own to answer, or
            // AI's with their review (ADR-061). Nothing the packet answers is among them.
            if (provider.chooseOption && !plan.requiresTakeover) {
              const unansweredChoice = provider.unansweredChoice;
              let offered: { ref: string; label: string; options: readonly string[] }[];
              if (unansweredChoice) {
                // A provider that reads dropdowns too. A dropdown the fill itself sets from the
                // packet (a saved answer, or the salary questions) is not offered.
                const answered = new Set(
                  message.readiness.fields
                    .filter(
                      (entry) =>
                        !entry.needsUserAction &&
                        (typeof entry.value === "boolean" ||
                          (typeof entry.value === "string" && entry.value.trim() !== "")),
                    )
                    .map((entry) => entry.fieldKey),
                );
                offered = [];
                const seen = new Set<string>();
                for (const action of plan.actions) {
                  if (action.kind !== "require_user" || seen.has(action.ref)) continue;
                  seen.add(action.ref);
                  if (
                    action.fieldKey &&
                    // The packet holds an answer, but not one about this question's country.
                    action.reason !== "country_not_settled" &&
                    (answered.has(action.fieldKey) || action.fieldKey.startsWith("job.salary"))
                  )
                    continue;
                  const field = inspection.form.fields.find(
                    (candidate) => candidate.ref === action.ref,
                  );
                  const options = await unansweredChoice(inspection, action.ref);
                  if (field && options)
                    offered.push({ ref: action.ref, label: field.label, options });
                }
              } else {
                offered = questions.flatMap((question) => {
                  const field = inspection.form.fields.find(
                    (candidate) => candidate.ref === question.ref,
                  );
                  return field?.type === "radio"
                    ? [{ ref: question.ref, label: question.label, options: field.options }]
                    : [];
                });
              }
              const packet = message.readiness.fields;
              choices = offered
                .flatMap(({ ref, label, options }) => {
                  const field = inspection.form.fields.find((candidate) => candidate.ref === ref);
                  const text = label.replace(/\s+/gu, " ").trim().slice(0, 1000);
                  // One that AI may not be asked goes on only when its words alone say so: the
                  // extension then keeps it from AI and may suggest the saved answer.
                  const asked = field && { ...field, options: [...options] };
                  return asked?.required &&
                    (mayAskAi(asked, packet) ||
                      !mayAskAi({ ...asked, name: "", label: text }, packet)) &&
                    options.length >= 2 &&
                    options.length <= 300 &&
                    new Set(options).size === options.length &&
                    options.every((option) => option.length >= 1 && option.length <= 200) &&
                    text.length >= 3
                    ? [{ ref, question: text, options: [...options] }]
                    : [];
                })
                .slice(0, 30);
            }
          }
          return {
            schema: "application-execution-inspection.v1",
            nonce: message.nonce,
            formHash,
            challengePresent: inspection.form.challengePresent,
            ...(waiting === undefined
              ? {}
              : {
                  needs: Math.min(waiting.length, 200),
                  waiting: questionLabels(waiting),
                  draftable: Math.min(draftable, 200),
                  draftNoAi,
                  ...(choices?.length ? { choices } : {}),
                }),
          };
        } finally {
          // The approved answers the readiness question carried are not kept.
          if (message.readiness) message.readiness.fields.length = 0;
          inspection.dispose();
        }
      })().then(respond, () => respond({ error: "ApplicationExecutionUnavailable" }));
      return true;
    }
    if (validateApplicationExecutionDraft(message)) {
      void (async () => {
        if (
          spent ||
          active ||
          drafting ||
          message.deadline <= Date.now() ||
          message.deadline > Date.now() + DRAFT_BUDGET_MS ||
          location.href !== message.employerUrl
        )
          throw Error("ApplicationExecutionUnavailable");
        const provider = fillProviderForUrl(message.employerUrl);
        if (!provider) throw Error("ApplicationExecutionUnavailable");
        drafting = true;
        const inspection = provider.inspect(document, message.employerUrl);
        try {
          // The required, empty, open questions the answer icon would draft: nothing else is touched.
          const targets = inspection.form.fields
            .filter((field) => field.required)
            .flatMap((field) => {
              const controls = inspection.resolve(field.ref);
              const only = controls.length === 1 ? controls[0] : undefined;
              const draft = only ? draftableQuestion(only, window) : undefined;
              return draft ? [draft] : [];
            })
            .slice(0, MAXIMUM_DRAFTS);
          let drafted = 0;
          let declined = 0;
          let failed = 0;
          // One at a time, as the extension's own answer session allows.
          for (const target of targets) {
            if (Date.now() >= message.deadline || location.href !== message.employerUrl) {
              failed++;
              continue;
            }
            let reply: NarrativeAnswerReply;
            try {
              reply = (await chrome.runtime.sendMessage({
                schema: NARRATIVE_ANSWER_REQUEST,
                question: target.question,
                ...(target.guidance ? { guidance: target.guidance } : {}),
              })) as NarrativeAnswerReply;
            } catch {
              reply = { status: "error", reason: "failed" };
            }
            if (reply?.status === "ready") {
              // Never over what the candidate typed in the meantime.
              if (target.box.isConnected && target.box.value.trim() === "") {
                writeValue(target.box, reply.text);
                drafted++;
              } else failed++;
            } else if (reply?.status === "declined") declined++;
            else failed++;
          }
          return {
            schema: "application-execution-draft-result.v1",
            nonce: message.nonce,
            drafted,
            declined,
            failed,
          };
        } finally {
          inspection.dispose();
          drafting = false;
        }
      })().then(respond, () => respond({ error: "ApplicationExecutionUnavailable" }));
      return true;
    }
    if (validateApplicationExecutionChoicesApply(message)) {
      void (async () => {
        if (
          spent ||
          active ||
          drafting ||
          choosing ||
          message.deadline <= Date.now() ||
          message.deadline > Date.now() + CHOICE_BUDGET_MS ||
          location.href !== message.employerUrl
        )
          throw Error("ApplicationExecutionUnavailable");
        const provider = fillProviderForUrl(message.employerUrl);
        if (!provider?.chooseOption) throw Error("ApplicationExecutionUnavailable");
        choosing = true;
        const inspection = provider.inspect(document, message.employerUrl);
        const controller = new AbortController();
        const timer = setTimeout(
          () => controller.abort(),
          Math.max(0, message.deadline - Date.now()),
        );
        try {
          // The refs mean what they meant when the questions were read, or nothing is touched.
          if ((await sha256Hex(inspection.structure)) !== message.formHash)
            throw Error("ApplicationExecutionUnavailable");
          const applied: string[] = [];
          let skipped = 0;
          for (const answer of message.answers) {
            const field = inspection.form.fields.find((candidate) => candidate.ref === answer.ref);
            if (
              !field?.required ||
              applied.includes(answer.ref) ||
              Date.now() >= message.deadline ||
              location.href !== message.employerUrl
            ) {
              skipped++;
              continue;
            }
            const done = await provider
              .chooseOption(inspection, answer.ref, answer.option, {
                signal: controller.signal,
                deadline: message.deadline,
              })
              .catch(() => false);
            if (done) applied.push(answer.ref);
            else skipped++;
          }
          return {
            schema: "application-execution-choices-apply-result.v1",
            nonce: message.nonce,
            applied,
            skipped,
          };
        } finally {
          clearTimeout(timer);
          inspection.dispose();
          choosing = false;
        }
      })().then(respond, () => respond({ error: "ApplicationExecutionUnavailable" }));
      return true;
    }
    if (!validateApplicationExecutionCommand(message)) return false;
    void (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let state: NonNullable<typeof active> | undefined;
      // Set once the run has listed its fields to the panel, until it says how the run ended.
      let progressOpen = false;
      let progressEnd: FillEndOutcome = "stopped";
      try {
        const hasUploaded = message.files.some((file) => file.kind === "uploaded_resume");
        let wire = JSON.stringify(message);
        if (new TextEncoder().encode(wire).byteLength > (hasUploaded ? 3_700_000 : 850_000))
          throw Error("ApplicationExecutionUnavailable");
        wire = "";
        const provider = fillProviderForUrl(message.employerUrl);
        const profile = provider?.profile(message.variantId, message.adapterVersion);
        if (
          !provider ||
          !profile ||
          spent ||
          active ||
          message.deadline <= Date.now() ||
          message.deadline > Date.now() + runBudgetMs(message.fillOnly, !!provider.steps) ||
          location.href !== message.employerUrl
        )
          throw Error("ApplicationExecutionUnavailable");
        const controller = new AbortController();
        state = {
          nonce: message.nonce,
          attemptId: message.attemptId,
          controller,
          files: [],
          payload: message,
          cancelled: false,
          restart: false,
        };
        active = state;
        const stopped = new Promise<never>((_, reject) => {
          controller.signal.addEventListener(
            "abort",
            () => reject(Error("ApplicationExecutionUnavailable")),
            { once: true },
          );
        });
        void stopped.catch(() => undefined);
        timer = setTimeout(clear, Math.max(0, message.deadline - Date.now()));
        const current = () => {
          if (
            active !== state ||
            controller.signal.aborted ||
            Date.now() >= message.deadline ||
            (location.href !== message.employerUrl &&
              provider.isConfirmationUrl?.(message.employerUrl, location.href) !== true &&
              provider.steps?.sameApplication(message.employerUrl, location.href) !== true)
          )
            throw Error("ApplicationExecutionUnavailable");
        };
        let ran = "";
        let notes: readonly string[] = [];
        let pressed = false;
        let total = 0;
        let claimed = false;
        const kinds = new Set<string>();
        for (const file of message.files) {
          current();
          if (kinds.has(file.kind)) throw Error("ApplicationExecutionUnavailable");
          kinds.add(file.kind);
          const bytes = Uint8Array.from(atob(file.contentBase64), (character) =>
            character.charCodeAt(0),
          );
          // Generated files are PDF only; only the candidate's own original keeps its format.
          if (file.kind !== "uploaded_resume" && file.format !== "pdf")
            throw Error("ApplicationExecutionUnavailable");
          state.files.push({
            kind: file.kind,
            ...(file.generationId ? { generationId: file.generationId } : {}),
            ...(file.fileName ? { fileName: file.fileName } : {}),
            format: file.format,
            mediaType: file.mediaType,
            sha256: file.sha256,
            bytes,
          });
          file.contentBase64 = "";
          total += bytes.byteLength;
          if (
            bytes.byteLength < 1 ||
            bytes.byteLength > (file.kind === "uploaded_resume" ? 2 * 1024 * 1024 : 300_000) ||
            total > (hasUploaded ? 2 * 1024 * 1024 + 300_000 : 600_000) ||
            (file.format === "pdf"
              ? new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-" ||
                file.mediaType !== "application/pdf"
              : bytes[0] !== 0x50 ||
                bytes[1] !== 0x4b ||
                file.mediaType !==
                  "application/vnd.openxmlformats-officedocument.wordprocessingml.document")
          )
            throw Error("ApplicationExecutionUnavailable");
          const digest = new Uint8Array(
            await Promise.race([crypto.subtle.digest("SHA-256", bytes), stopped]),
          );
          const hash = [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
          digest.fill(0);
          current();
          if (hash !== file.sha256) throw Error("ApplicationExecutionUnavailable");
        }
        const shared = {
          provider,
          document,
          employerUrl: message.employerUrl,
          formHash: message.formHash,
          packet: message.fields,
          files: state.files,
          paceMs: 450,
          onNotes: (list: readonly string[]) => {
            notes = list;
          },
          onStage: (stage: string) => {
            ran = stage;
          },
          profile,
          registry: applicationExecutionRegistry,
          deadline: message.deadline,
          signal: controller.signal,
          claim() {
            current();
            if (spent || claimed) return false;
            claimed = true;
            if (!provider.steps) spent = true;
            return true;
          },
          async revalidateDispatched() {
            current();
            const response: unknown = await chrome.runtime.sendMessage({
              schema: "application-execution-proof.v1",
              nonce: message.nonce,
              attemptId: message.attemptId,
            });
            current();
            if (
              !validateApplicationExecutionProofResult(response) ||
              response.nonce !== message.nonce ||
              response.attemptId !== message.attemptId
            )
              throw Error("ApplicationExecutionUnavailable");
          },
        };
        const onProgress = (event: FillProgressEvent) => {
          if (event.kind === "plan") progressOpen = true;
          if (progressOpen) sendProgress(event);
        };
        // An application of several steps is followed by one run that never submits (ADR-063).
        const result = provider.steps
          ? await executeSteppedApplication({
              ...shared,
              onProgress,
              choices: stepChoices,
              restarted: () => {
                const asked = active === state && state?.restart === true;
                if (state) state.restart = false;
                return asked;
              },
              onAnswered: stepChoices.answered,
              draft: draftAnswer,
            })
          : await executeApplication({
              ...shared,
              documentId: message.documentId,
              packetHash: message.packetHash,
              attemptId: message.attemptId,
              ...(message.fillOnly ? { fillOnly: true } : {}),
              onProgress,
              onSubmitPress: () => {
                pressed = true;
              },
            });
        progressEnd =
          result.kind === "confirmed" || result.kind === "challenge_required" ? "done" : "stopped";
        return {
          schema: "application-execution-result.v1",
          nonce: message.nonce,
          attemptId: message.attemptId,
          result,
          // The extension worker reads and removes the last one: the panel never sees it.
          ...(notes.length || pressed
            ? { notes: [...notes.slice(0, 19), ...(pressed ? [SUBMIT_PRESSED] : [])] }
            : {}),
          ...(result.kind !== "confirmed" && result.kind !== "challenge_required" && ran
            ? { stage: ran }
            : {}),
        };
      } finally {
        for (const file of message.files) file.contentBase64 = "";
        message.fields.length = 0;
        clearTimeout(timer);
        if (active === state) clear();
        if (progressOpen)
          sendProgress({ kind: "end", outcome: state?.cancelled ? "cancelled" : progressEnd });
      }
    })().then(respond, () => respond({ error: "ApplicationExecutionUnavailable" }));
    return true;
  });
}
