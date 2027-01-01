import type { ApplicationSubmissionResultRequest } from "@ai-job-apply/api-contracts";
import { mayAskAi, type PacketValue } from "@ai-job-apply/ats-sdk/plan";
import type { AdapterRegistry } from "@ai-job-apply/ats-sdk/registry";
import { isActionable } from "./actionable";
import { STEPPED_BUDGET_MS } from "./execution-budget";
import { buildFillPlan } from "./fill-plan";
import {
  applyFillProgress,
  type FillProgressEvent,
  type FillProgressState,
  type FillStepState,
  INITIAL_FILL_PROGRESS,
  MAXIMUM_STEP_NAMES,
  progressItems,
} from "./fill-progress";
import type { TransferredNativeFile } from "./native-material-transfer";
import type {
  ApplicationInspection,
  ApplicationProvider,
  ExecutionProfile,
  StepQuestion,
} from "./providers/types";
import { revealControl } from "./reveal";
import { type GivenAnswer, MAXIMUM_ANSWERS, savableQuestion } from "./saved-answers";
import {
  askableChoice,
  MAXIMUM_CHOICE_OPTIONS,
  MAXIMUM_STEP_QUESTIONS,
  type StepDecisions,
} from "./step-choices";

const keyOf = (field: { name: string; type: string; label: string }) =>
  JSON.stringify([field.name, field.type, field.label]);
const unavailable = () => Error("ApplicationExecutionUnavailable");

/** The run reports before its lease ends, so its result is recorded and not lost to a timeout. */
const END_MARGIN_MS = 20_000;
const STEP_POLL_MS = 400;
const UPLOAD_WAIT_MS = 15_000;
/** How long the page may take to show the next step, or say why not, after the press. */
const ADVANCE_WAIT_MS = 15_000;
/** How many times one step is read and filled while the page keeps changing under the fill. */
const FILL_PASSES = 20;
/** How many times AI is asked about one step: more than ten questions, or ones an answer reveals. */
const CHOICE_ROUNDS = 6;
/** A page the candidate has just finished answering is left alone this long before it is left. */
const SETTLE_MS = 2_000;
/** The answer engine writes a few answers a minute: how long, and how often, the run waits for it. */
const DRAFT_LIMIT_WAIT_MS = 15_000;
const DRAFT_LIMIT_WAITS = 5;

/**
 * One approved attempt on an application that is several steps in one document (ADR-063).
 *
 * The run fills the step on screen and then moves to the next one with the page's own button, up
 * to the provider's last step (Review), where it stops (ADR-063 amendment 2026-12-11). It never
 * submits: the provider names the button only where pressing it cannot submit, and the last step
 * is never touched. Every step is read afresh and the approval, job, packet and materials are
 * proved again before it is filled and again before the press. A step is filled, and moved on
 * from, at most once, unless the candidate presses Autofill on a page: the run then starts again
 * from that page. A question that holds an answer is never written over either way.
 *
 * A step that needs the candidate (a required question with no answer, an upload the page did not
 * show, a step the page refused to leave, or a step whose button cannot be proved safe) is not
 * moved on from: the run waits there, and carries on when the candidate moves to the next step.
 * The run ends at the last step, when the page leaves the application, or shortly before its lease
 * ends, and always leaves the application to the candidate: the result is never "confirmed".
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
  /** Live progress for the candidate: page and field labels and states only, never any value. */
  onProgress?(event: FillProgressEvent): void;
  /**
   * Decides the employer's own choice questions the fill left open (ADR-061), on the steps the
   * provider names. Absent: they are the candidate's.
   */
  choices?: {
    decide(
      questions: readonly { ref: string; question: string; options: readonly string[] }[],
      /** Every answer is a proposal: only the candidate's saved answers on sensitive topics. */
      proposeOnly?: boolean,
    ): Promise<StepDecisions>;
    /** The answers the page now shows chosen. */
    applied(refs: readonly string[]): Promise<void>;
    /** Who acts when the candidate confirms (with the option) or skips a restricted proposal. */
    onAnswer(
      handler: ((ref: string, option: string | undefined) => Promise<boolean>) | undefined,
    ): void;
  };
  /** The answers the candidate gave to the questions a page left to them, once it is behind. */
  onAnswered?(answers: readonly GivenAnswer[]): void;
  /** Writes one of the employer's open text questions from the candidate's profile (ADR-057). */
  draft?(control: Element): Promise<"written" | "left" | "limit">;
  /** Whether the candidate pressed Autofill again since this was last asked. */
  restarted?(): boolean;
  /** How long a page the candidate finished must stay unchanged. Tests shorten it. */
  settleMs?: number;
  /** How often the run looks for another step. Tests shorten it. */
  pollMs?: number;
  /** How long the page may take to show the next step after the press. Tests shorten it. */
  advanceWaitMs?: number;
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
  /** Whether the step the run started on is behind it: from then on no one step ends the run. */
  let begun = false;
  /** Why the run is waiting on the step on screen, as one note. Cleared when the step changes. */
  let pending = "";
  /** The steps the run stopped on, so one shown again still names why. */
  const stops = new Map<string, string>();
  let reachedEnd = false;
  const notes: string[] = [];
  /** What the panel shows, so a later list can keep what is already on it. */
  let shown: FillProgressState = INITIAL_FILL_PROGRESS;
  const progress = (event: FillProgressEvent) => {
    shown = applyFillProgress(shown, event);
    try {
      options.onProgress?.(event);
    } catch {
      /* Progress is shown to the candidate only; it never decides the run. */
    }
  };
  type Step = NonNullable<ReturnType<NonNullable<typeof steps>["current"]>>;
  const code = (step: Step) => (/^[a-z_]{1,40}$/u.test(step.code ?? "") ? step.code : "other");
  /** Where the fill of the step on screen stopped, if it did: `halt:<where>:<field key>`. */
  let stepHalt = "";
  /** Whether the step on screen took every approved file it asked for. */
  let attachedStep = true;
  const showStep = (step: Step, state: FillStepState, open = 0, names: readonly string[] = []) =>
    progress({
      kind: "step",
      ...(state === "waiting" && names.length
        ? { names: names.slice(0, MAXIMUM_STEP_NAMES).map((name) => name.slice(0, 1000)) }
        : {}),
      // Also once everything is answered, until the run moves on.
      ...(state === "waiting" && pending.startsWith("waits:") && resumes(step)
        ? { resumes: true as const }
        : {}),
      ...(state === "waiting" && stepHalt ? { detail: stepHalt.slice(0, 80) } : {}),
      name: (step.name ?? "").slice(0, 200),
      index: step.index !== undefined && step.index >= 0 ? Math.min(step.index + 1, 50) : 0,
      total: step.total !== undefined && step.total > 0 ? Math.min(step.total, 50) : 0,
      state,
      open: Math.min(Math.max(open, 0), 999),
    });
  /** Whether the run moves on by itself once the candidate has answered what was left. */
  const resumes = (step: Step) =>
    options.choices !== undefined && steps?.resumes?.includes(step.code ?? "") === true;
  const done = new Set<string>();
  const attached = new Set<string>();

  /** The name the page sees for an approved file. */
  const nameOf = (file: TransferredNativeFile) =>
    file.fileName ??
    `${file.kind === "cover_letter" ? "cover_letter" : "resume"}${file.format === "pdf" ? ".pdf" : ".docx"}`;

  /**
   * Takes away the copies an earlier run attached, known by the exact name ApplyDash gives the
   * file, so the current one is attached once and alone. An upload that also lists a file of
   * another name is the candidate's or the employer's and is not touched.
   */
  const clearEarlier = async () => {
    for (const file of options.files) {
      if (attached.has(kindOf(file))) continue;
      const earlier = () => {
        const listed = steps?.uploads?.(document) ?? [];
        return listed.filter(
          (upload) =>
            upload.name === nameOf(file) &&
            listed.every((other) => other.list !== upload.list || other.name === upload.name),
        );
      };
      for (let turn = 0; turn < 20; turn++) {
        const before = earlier();
        if (!before.length) break;
        const shownButton = before[0]?.remove;
        if (!view || !shownButton || !isActionable(shownButton, view)) break;
        await revealControl(shownButton, options.paceMs ?? 0, stopped);
        await fresh();
        // Read again after the proof: the button must still belong to that same file.
        const button = earlier()[0]?.remove;
        if (!button || button !== shownButton) continue;
        button.click();
        const until = Math.min(deadline - END_MARGIN_MS, Date.now() + 2_000);
        while (earlier().length >= before.length && Date.now() < until) await sleep(50);
        if (earlier().length >= before.length) break;
      }
    }
  };

  /**
   * Attaches one approved file to the step's upload control, once per run, and only where the page
   * lists no file yet. Answers "kept" when it holds one that is not from ApplyDash.
   */
  const attach = async (
    inspection: ApplicationInspection,
    ref: string,
    fieldKey: string,
  ): Promise<"attached" | "kept"> => {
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
    const listed = () =>
      (steps?.uploads?.(document, control) ?? []).filter((upload) => !upload.failed);
    const present = listed();
    if (present.length === 1 && present[0]?.name !== nameOf(file)) return "kept";
    if (present.length) {
      notes.push(`several:${fieldKey}`);
      return "kept";
    }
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
      transfer.items.add(new view.File([copy], nameOf(file), { type: file.mediaType }));
    } finally {
      copy.fill(0);
    }
    const intended = transfer.files[0];
    if (!intended) throw unavailable();
    if (inspection.resolve(ref)[0] !== control || listed().length) throw unavailable();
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
    return "attached";
  };

  /**
   * Reads, proves and fills the step on screen. Throws when the step cannot be read. Answers
   * whether the step was filled through, with every approved file it asked for attached and shown.
   *
   * A page may change under the fill: an answer shows further questions, or the page draws a
   * section again. The fill then stops where it is, and the step is read and filled again, for as
   * long as each pass still writes something. A box that already holds text is never written
   * over, so a second pass only fills what is still empty.
   */
  const fillStep = async (step: Step): Promise<boolean> => {
    let attachedAll = true;
    let halt = "";
    stepHalt = "";
    // The questions written so far, by the page's own field name: a pass that writes nothing new
    // is the last one, so a box the page keeps emptying is not written again and again.
    const written = new Set<string>();
    // Before the step is read: a full upload list has no upload control until one is taken away.
    await clearEarlier();
    for (let pass = 0; pass < FILL_PASSES; pass++) {
      await fresh();
      let inspection: ApplicationInspection;
      try {
        inspection = provider.inspect(document, options.employerUrl);
      } catch (error) {
        // The first read decides whether the step is one the run fills at all. Past the run's
        // first step, a step whose questions cannot be read is left to the candidate, but its
        // work history and education are still filled: that pass reads the page on its own.
        if (pass === 0 && !begun) throw error;
        if (pass === 0) {
          notes.push("step_left");
          attachedAll = false;
        } else halt ||= "halt:reread:none";
        break;
      }
      try {
        const plan = buildFillPlan(inspection.form, options.packet, {
          resume: options.files.some(
            (file) => file.kind !== "cover_letter" && !attached.has("documents.resume"),
          ),
          coverLetter: options.files.some(
            (file) => file.kind === "cover_letter" && !attached.has("documents.cover_letter"),
          ),
        });
        progress({
          kind: "plan",
          items: progressItems(plan, inspection.form.fields, (ref) => {
            try {
              return provider.controlsSatisfied(inspection.resolve(ref), true);
            } catch {
              return false;
            }
          }),
        });
        showStep(step, "filling");
        const filled = await provider.fill(inspection, options.packet, {
          registry: options.registry,
          variantId: profile.variantId,
          deadline,
          maximumMs: STEPPED_BUDGET_MS,
          signal: controller.signal,
          revalidateApproval: fresh,
          onField: (fieldKey, ref) => {
            detail = fieldKey;
            progress({ kind: "field", ref });
          },
          onFilled: (ref) => progress({ kind: "filled", ref }),
          onLeft: (ref) => progress({ kind: "left", ref }),
          reveal: (control) => revealControl(control, options.paceMs ?? 0, stopped),
        });
        for (const ref of [...filled.filled, ...(filled.selected ?? [])])
          progress({ kind: "filled", ref });
        halt = "";
        for (const note of filled.notes ?? []) {
          if (note.startsWith("halt:")) halt ||= note;
          else notes.push(note);
        }
        current();
        let wrote = 0;
        for (const ref of [...filled.filled, ...(filled.selected ?? [])]) {
          const name = inspection.form.fields.find((field) => field.ref === ref)?.name ?? ref;
          if (!written.has(name)) wrote++;
          written.add(name);
        }
        if (
          halt &&
          wrote > 0 &&
          pass < FILL_PASSES - 1 &&
          steps?.current(document)?.key === step.key
        )
          continue;
        const seen = new Set<string>();
        for (const action of plan.actions) {
          if (action.kind !== "attach_artifact" || seen.has(action.fieldKey)) continue;
          seen.add(action.fieldKey);
          detail = action.fieldKey;
          progress({ kind: "field", ref: action.ref });
          const checks = notes.length;
          let outcome: "attached" | "kept" | undefined;
          try {
            outcome = await attach(inspection, action.ref, action.fieldKey);
          } catch {
            current();
            // The upload control was not usable: the file stays with the candidate to attach.
            if (!attached.has(action.fieldKey)) notes.push(`check:${action.fieldKey}`);
          }
          if (notes.length > checks) {
            attachedAll = false;
            progress({ kind: "left", ref: action.ref });
          } else {
            progress({ kind: "filled", ref: action.ref });
            if (outcome === "kept") notes.push(`kept:${action.fieldKey}`);
          }
        }
        break;
      } finally {
        inspection.dispose();
      }
    }
    // Work history and education, last: adding a panel changes the step's questions, so nothing
    // read before it may be used after it (ADR-063 amendment 2026-12-14).
    if (!halt && steps?.history && steps.current(document)?.key === step.key) {
      const refs = new Map<string, string>();
      try {
        const result = await steps.history(
          document,
          options.packet,
          {
            current: () => {
              try {
                current();
                return true;
              } catch {
                return false;
              }
            },
            wait: sleep,
            revalidate: fresh,
            reveal: (control) => revealControl(control, options.paceMs ?? 0, stopped),
          },
          (entry) => {
            let ref = refs.get(entry.id);
            if (!ref) {
              ref = `h${refs.size}`;
              refs.set(entry.id, ref);
              const item = { ref, label: entry.label, required: false, status: "waiting" as const };
              progress({ kind: "plan", items: [...shown.items, item] });
            }
            progress({ kind: entry.status === "filling" ? "field" : entry.status, ref });
          },
        );
        notes.push(...result.notes);
      } catch {
        // A stopped run stops here; anything else leaves the rest of the entries to the candidate.
        current();
        notes.push("history:error");
      }
    }
    // Where the fill stopped, as a fixed word and a field key: never a value.
    if (halt) notes.push(halt);
    stepHalt = halt;
    attachedStep = attachedAll;
    return attachedAll && !halt;
  };

  /**
   * Has the answer engine write the open text questions of this step into their empty boxes, from
   * the candidate's own profile (ADR-057, owner decision 2026-12-22). One it will not write, or an
   * employer wants written without AI, stays the candidate's and is named to them.
   */
  const writeAnswers = async (step: Step) => {
    const draft = options.draft;
    if (!draft || !view) return;
    const tried = new Set<string>();
    let waits = 0;
    for (let turn = 0; turn < 20 && steps?.current(document)?.key === step.key; turn++) {
      await fresh();
      const inspection = provider.inspect(document, options.employerUrl);
      try {
        const next = inspection.form.fields.flatMap((field) => {
          if (!field.required || field.type !== "textarea" || tried.has(field.name)) return [];
          const box = inspection.resolve(field.ref)[0];
          return box instanceof view.HTMLTextAreaElement && box.value.trim() === ""
            ? [{ field, box }]
            : [];
        })[0];
        if (!next) return;
        const { ref, name } = next.field;
        progress({ kind: "field", ref });
        await revealControl(next.box, options.paceMs ?? 0, stopped);
        const outcome = await Promise.race([draft(next.box), stopped]);
        current();
        if (outcome === "limit" && ++waits <= DRAFT_LIMIT_WAITS) {
          // The same question again, once the engine takes more.
          await sleep(DRAFT_LIMIT_WAIT_MS);
          continue;
        }
        tried.add(name);
        progress({ kind: outcome === "written" ? "filled" : "left", ref });
        if (outcome === "written") drafted++;
        if (outcome === "limit") return;
      } finally {
        inspection.dispose();
      }
    }
  };

  /**
   * What the candidate answers on a page the run waits on (ADR-063 amendment 2026-12-22): only the
   * questions the run left open, read while it waits and handed on once the page is behind, for the
   * panel to offer to save. An answer already there, or given by AI, is never taken for theirs.
   */
  const theirs = new Map<string, GivenAnswer | undefined>();
  const readTheirs = (first: boolean) => {
    const answered = steps?.choices?.answered;
    if (!answered || !options.onAnswered) return;
    try {
      const inspection = provider.inspect(document, options.employerUrl);
      try {
        for (const field of inspection.form.fields) {
          const key = keyOf(field);
          if (!field.required || (!first && !theirs.has(key))) continue;
          const answer = answered(inspection, field.ref);
          if (first) {
            if (!answer) theirs.set(key, undefined);
          } else theirs.set(key, answer ? { question: field.label, answer } : undefined);
        }
      } finally {
        inspection.dispose();
      }
    } catch {
      // The page is changing: it is read again on the next turn.
    }
  };
  const handTheirs = () => {
    const answers = [...theirs.values()].flatMap((answer) =>
      // A sensitive answer, or one true for this employer only, never leaves the page.
      answer && savableQuestion(answer.question) ? [answer] : [],
    );
    theirs.clear();
    if (answers.length) options.onAnswered?.(answers.slice(0, MAXIMUM_ANSWERS));
  };

  /** The candidate's name and today's date, where the page asks for just that. */
  const writeDetails = async (hooks: { current(): boolean; wait(ms: number): Promise<void> }) => {
    if (!steps?.details || !hooks.current()) return;
    await fresh();
    const inspection = provider.inspect(document, options.employerUrl);
    try {
      const filled = await steps.details(inspection, options.packet, {
        ...hooks,
        revalidate: fresh,
        reveal: (control) => revealControl(control, options.paceMs ?? 0, stopped),
      });
      for (const ref of filled) progress({ kind: "filled", ref });
      if (filled.length) notes.push("own_details");
    } catch {
      // What could not be written stays the candidate's and is named to them.
      current();
    } finally {
      inspection.dispose();
    }
  };

  let drafted = 0;
  let choiceRefs = 0;
  /**
   * Has AI decide the employer's own choice questions this step still leaves open (ADR-061).
   * Standard answers are chosen on the page and listed for the candidate to check. A restricted one
   * is chosen only when the candidate confirms that one, and the run waits here for their answer.
   * Each question is asked about once, is found again on the page before it is answered, and is
   * never touched when it holds an answer. Answers whether the step is filled through.
   *
   * On a page of sensitive questions every answer is such a proposal, from what the candidate saved
   * in their Profile; nothing else is filled there (ADR-063 amendment 2026-12-22).
   */
  const answerChoices = async (step: Step, filled: boolean): Promise<boolean> => {
    const pages = steps?.choices;
    const choices = options.choices;
    if (!pages || !choices || !step.code) return filled;
    const proposed = pages.proposed?.pages.includes(step.code) ? pages.proposed : undefined;
    if (!proposed && !pages.pages.includes(step.code)) return filled;
    const inspect = () => (proposed ?? provider).inspect(document, options.employerUrl);
    const onStep = () => steps.current(document)?.key === step.key;
    const hooks = {
      current: () => {
        try {
          current();
          return onStep();
        } catch {
          return false;
        }
      },
      wait: sleep,
    };
    const asked = new Set<string>();
    /** What this run chose for each question that takes several answers. */
    const given = new Map<string, string[]>();
    /** Chooses one answer on the page as it is now: the same question, still open. */
    const choose = async (key: string, option: string): Promise<boolean> => {
      await fresh();
      if (!onStep()) return false;
      const inspection = inspect();
      let ref = "";
      let chosen = false;
      try {
        const matches = inspection.form.fields.filter((field) => keyOf(field) === key);
        const control = matches[0] ? inspection.resolve(matches[0].ref)[0] : undefined;
        if (matches.length !== 1 || !matches[0] || !control) return false;
        ref = matches[0].ref;
        progress({ kind: "field", ref });
        await revealControl(control, options.paceMs ?? 0, stopped);
        current();
        const before = given.get(key) ?? [];
        chosen = await pages.choose(inspection, ref, option, before, hooks);
        if (chosen) given.set(key, [...before, option]);
        return chosen;
      } catch {
        current();
        return false;
      } finally {
        if (ref) progress({ kind: chosen ? "filled" : "left", ref });
        inspection.dispose();
      }
    };
    let through = filled;
    interface Asked {
      ref: string;
      key: string;
      question: string;
      options: readonly string[];
      /** The answer this Yes or No is about, for a question that takes several. */
      box?: string;
    }
    const backlog: Asked[] = [];
    /** Acts on a decided option. "No" to one of several answers leaves it as it is. */
    const act = async (item: Asked, option: string) =>
      item.box === undefined
        ? await choose(item.key, option)
        : option !== "Yes" || (await choose(item.key, item.box));
    for (let round = 0; round < CHOICE_ROUNDS && hooks.current(); round++) {
      await fresh();
      const inspection = inspect();
      const before = inspection.structure;
      try {
        for (const field of inspection.form.fields) {
          if (backlog.length >= MAXIMUM_STEP_QUESTIONS) break;
          const key = keyOf(field);
          if (!field.required || asked.has(key)) continue;
          let found: StepQuestion | undefined;
          try {
            found = await pages.unanswered(inspection, field.ref, hooks);
          } catch {
            current();
          }
          if (!found) continue;
          asked.add(key);
          // A saved answer about the United States is never proposed for another country.
          if (!mayAskAi({ ...field, options: [...found.options] }, options.packet)) continue;
          const question = field.label;
          // The one saved answer picks one of them; an ordinary question may have several.
          if (found.answers === "several" && !proposed) {
            // Each answer is asked about on its own: does it apply to the candidate?
            const boxes = found.options;
            if (boxes.length > MAXIMUM_CHOICE_OPTIONS || new Set(boxes).size !== boxes.length)
              continue;
            const parts = boxes.map((box) => ({
              ref: `c${choiceRefs++}`,
              key,
              box,
              question: `${question} (Several answers may apply.) Does this one apply: "${box}"?`,
              options: ["Yes", "No"],
            }));
            if (parts.every((part) => part.box && askableChoice(part.question, part.options)))
              backlog.push(...parts);
            continue;
          }
          // One the Gateway would not take (too long, too many options) stays the candidate's.
          if (askableChoice(question, found.options))
            backlog.push({ ref: `c${choiceRefs++}`, key, question, options: found.options });
        }
      } finally {
        inspection.dispose();
      }
      const questions = backlog.splice(0, MAXIMUM_STEP_QUESTIONS);
      if (!questions.length) break;
      mark(`choices-${done.size}`);
      const decided = await Promise.race([
        choices.decide(
          questions.map(({ ref, question, options: labels }) => ({
            ref,
            question,
            options: labels,
          })),
          proposed !== undefined,
        ),
        stopped,
      ]);
      const items = new Map(questions.map((question) => [question.ref, question]));
      const applied: string[] = [];
      const waiting = new Set(decided.proposed.filter((ref) => items.has(ref)));
      // Listening before the panel can show the proposals: an answer is never lost.
      let queue: Promise<unknown> = Promise.resolve();
      choices.onAnswer((ref, option) => {
        const work = queue.then(async () => {
          const item = items.get(ref);
          if (!item || !waiting.has(ref)) return false;
          try {
            return option !== undefined && (await act(item, option));
          } finally {
            waiting.delete(ref);
          }
        });
        queue = work.catch(() => undefined);
        return work;
      });
      try {
        // Proposals wait behind the standard answers: one hand on the page at a time.
        const standard = queue.then(async () => {
          for (const { ref, option } of proposed ? [] : decided.standard) {
            const item = items.get(ref);
            if (item && !waiting.has(ref) && (await act(item, option))) applied.push(ref);
          }
        });
        queue = standard.catch(() => undefined);
        await standard;
        await choices.applied(applied);
        let shownOpen = -1;
        let quiet = 0;
        while (waiting.size && onStep() && Date.now() < deadline - END_MARGIN_MS) {
          if (waiting.size !== shownOpen) {
            shownOpen = waiting.size;
            showStep(step, "confirming", shownOpen);
          }
          await sleep(options.pollMs ?? 100);
          current();
          // The candidate may answer on the page instead: a proposal then has nothing to wait for.
          if (steps.advance?.(document)?.open !== 0) quiet = 0;
          else if (!quiet) quiet = Date.now();
          else if (Date.now() - quiet >= (options.settleMs ?? SETTLE_MS)) break;
        }
        await queue;
      } finally {
        choices.onAnswer(undefined);
      }
      if (!onStep()) return false;
      showStep(step, "filling");
      // An answer may show further questions: the packet answers what it can before AI is asked.
      const after = inspect();
      const changed = after.structure !== before;
      after.dispose();
      if (changed && !proposed) through = await fillStep(step);
    }
    if (proposed) return through;
    await writeDetails(hooks);
    await writeAnswers(step);
    // A dropdown the saved answer did not fit is no reason to stay once it holds an answer.
    if (!through && stepHalt.startsWith("halt:dropdown-") && attachedStep) {
      if (steps.advance?.(document)?.open === 0) {
        for (let at = notes.length - 1; at >= 0; at--)
          if (notes[at] === stepHalt) notes.splice(at, 1);
        stepHalt = "";
        through = true;
      }
    }
    return through;
  };

  /**
   * Moves from the step on screen to the next one, once, when nothing on it needs the candidate.
   * Otherwise it says why in `pending` and leaves the step exactly as it is. The provider names
   * the button only where pressing it cannot submit; a step it gives none for is never left.
   * Answers whether the page showed another step after the press.
   */
  const advance = async (step: Step, handled: boolean): Promise<boolean> => {
    const read = steps?.advance?.(document);
    // A step the run never moves on from (sign-in), or a provider whose candidate moves on.
    if (!view || !read) return false;
    const wait = (note: string, open = 0) => {
      pending = note;
      showStep(step, "waiting", open, steps?.advance?.(document)?.names);
      return false;
    };
    if (read.open > 0) return wait(`waits:${code(step)}:${Math.min(read.open, 999)}`, read.open);
    if (!handled || !read.control) return wait(`manual:${code(step)}`);
    mark(`advance-${done.size}`);
    await revealControl(read.control, options.paceMs ?? 0, stopped);
    await fresh();
    // Everything is read again after the proof: the same step, the same button, nothing open.
    const again = steps?.advance?.(document);
    if (
      steps?.current(document)?.key !== step.key ||
      !again?.control ||
      again.control !== read.control ||
      again.open > 0 ||
      !isActionable(again.control, view, { hitTest: true })
    )
      return wait(`manual:${code(step)}`);
    showStep(step, "moving");
    again.control.click();
    const until = Math.min(
      deadline - END_MARGIN_MS,
      Date.now() + (options.advanceWaitMs ?? ADVANCE_WAIT_MS),
    );
    while (Date.now() < until) {
      await sleep(Math.min(options.pollMs ?? 100, 100));
      current();
      const now = steps?.current(document);
      // Another step: the main loop takes it from here.
      if (now && now.key !== step.key) return true;
      if (now && steps?.advanceRefused?.(document) === true) return wait(`blocked:${code(step)}`);
    }
    // Still the same step and no message, or no step at all yet: the candidate looks.
    if (steps?.current(document)?.key === step.key) wait(`blocked:${code(step)}`);
    return false;
  };

  const takeover = (): ApplicationSubmissionResultRequest => {
    handTheirs();
    const summary = [
      `steps:${filledSteps}`,
      ...(reachedEnd ? ["review"] : pending ? [pending] : []),
      ...(drafted ? [`drafted:${Math.min(drafted, 99)}`] : []),
      ...notes,
    ];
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
    if (!first || first.kind === "end") throw unavailable();
    {
      const inspection = steps.start
        ? steps.start(document, options.employerUrl)
        : provider.inspect(document, options.employerUrl);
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
    let onScreen = "";
    /** Since when the page the run waits on has had nothing left open. */
    let settled = 0;
    let shownList: string | undefined;
    while (Date.now() < deadline - END_MARGIN_MS) {
      const step = steps.current(document);
      if (step?.kind === "end") {
        // The last step is never read, filled or pressed: the candidate reviews and submits.
        reachedEnd = true;
        progress({ kind: "plan", items: [] });
        showStep(step, "review");
        break;
      }
      if (step && options.restarted?.()) {
        // From here on, every page is filled again as if the run had started on this one. What
        // already holds an answer stays, and a copy of the resume is replaced, never added.
        done.clear();
        stops.clear();
        attached.clear();
        pending = "";
        stepHalt = "";
      }
      if (step && step.key !== onScreen) {
        // Whatever the run waited for on the step before is behind the candidate now. A step the
        // run stopped on earlier, shown again, is still theirs: its question count is read again.
        // The questions of the step before leave the panel with it, before anything else is shown.
        if (onScreen) progress({ kind: "plan", items: [] });
        handTheirs();
        onScreen = step.key;
        pending = stops.get(step.key) ?? "";
        if (pending.startsWith("waits:")) {
          const open = steps.advance?.(document)?.open ?? 0;
          pending =
            open > 0 ? `waits:${code(step)}:${Math.min(open, 999)}` : `manual:${code(step)}`;
        }
        const read = steps.advance?.(document);
        // A page the run is done with, opened again by the candidate, is shown as the one on screen.
        if (pending || done.has(step.key)) showStep(step, "waiting", read?.open ?? 0, read?.names);
      }
      if (step && !done.has(step.key)) {
        // Spent before the first effect: this step is never filled, or moved on from, twice.
        done.add(step.key);
        let handled = true;
        if (step.kind === "fill") {
          mark(`step-${done.size}`);
          try {
            handled = await fillStep(step);
            filledSteps++;
            try {
              handled = await answerChoices(step, handled);
            } catch {
              // The questions AI could not be asked about stay the candidate's.
              current();
            }
          } catch {
            // Past the first step a step that cannot be read or proved is left to the candidate,
            // and so is the first one when they went to another page while it was being filled.
            if (!begun && steps.current(document)?.key === step.key) throw unavailable();
            current();
            notes.push("step_left");
            handled = false;
          }
        } else {
          // A step the extension never fills (sensitive questions, or one it was not written
          // for): it is moved on from only when the page shows nothing required left open.
          progress({ kind: "plan", items: [] });
          const proposes =
            options.choices && steps.choices?.proposed?.pages.includes(step.code ?? "") === true;
          showStep(step, proposes ? "filling" : "waiting");
          try {
            handled = await answerChoices(step, handled);
          } catch {
            // What could not be proposed stays the candidate's.
            current();
          }
        }
        try {
          // A step the run left without filling it is named, so the candidate goes back to it.
          if ((await advance(step, handled)) && step.kind !== "fill")
            notes.push(`skipped:${code(step)}`);
        } catch {
          current();
          pending = `manual:${code(step)}`;
          showStep(step, "waiting");
        }
        begun = true;
        if (pending) stops.set(step.key, pending);
        // Never on a page of sensitive questions: what the candidate answers there is not read.
        if (step.kind === "fill" && pending.startsWith("waits:") && resumes(step)) readTheirs(true);
        settled = 0;
        shownList = undefined;
        // Nothing on this page leads to another one: what is left on it is the candidate's.
        if (steps.last?.(document) && steps.current(document)?.key === step.key) {
          for (const file of options.files) {
            const key = kindOf(file);
            if (notes.some((note) => note.endsWith(`:${key}`))) continue;
            if (!attached.has(key)) notes.push(`unplaced:${key}`);
            // The page may turn an upload down a moment after it showed the file.
            else if (!provider.attachmentAccepted?.(provider.root(document), nameOf(file)))
              notes.push(`check:${key}`);
          }
          break;
        }
      } else if (step && pending.startsWith("waits:") && resumes(step)) {
        // The questions left to the candidate: the run goes on by itself once they are answered
        // and nobody is typing. Until then the panel names what is still open.
        if (step.kind === "fill") readTheirs(false);
        const read = steps.advance?.(document);
        const open = read?.open ?? 0;
        const at = document.activeElement;
        const typing =
          at instanceof view.HTMLTextAreaElement ||
          (at instanceof view.HTMLInputElement && !["radio", "checkbox"].includes(at.type));
        // Which ones, not only how many: one may be answered as another is cleared.
        const list = [open, ...(read?.names ?? [])].join("\n");
        if (list !== shownList) {
          if (shownList !== undefined) {
            if (open > 0) pending = `waits:${code(step)}:${Math.min(open, 999)}`;
            showStep(step, "waiting", open, read?.names);
          }
          shownList = list;
        }
        if (open > 0 || !read?.control || typing) settled = 0;
        else if (!settled) settled = Date.now();
        else if (Date.now() - settled >= (options.settleMs ?? SETTLE_MS)) {
          pending = "";
          try {
            await advance(step, true);
          } catch {
            current();
            pending = `manual:${code(step)}`;
            showStep(step, "waiting");
          }
          if (pending) stops.set(step.key, pending);
          settled = 0;
          shownList = undefined;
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
    if (filledSteps > 0 || begun) return takeover();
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
