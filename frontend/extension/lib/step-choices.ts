import {
  type ChoiceAnswerFailure,
  type ChoiceQuestion,
  decideChoiceAnswers,
  tooUnsure,
} from "./choice-answer-api";
import { type ChoiceResult, isChoiceResult } from "./choice-results";
import {
  type AnswerOffer,
  type createSavedAnswers,
  type GivenAnswer,
  parseAnswerOffers,
  parseGivenAnswers,
  savedOption,
} from "./saved-answers";

/**
 * Choice questions met in the middle of an application of several pages (ADR-061, ADR-063). The
 * page run asks for decisions, the extension's worker asks the Gateway with the candidate's own
 * session, and the panel shows what was chosen and asks about each restricted proposal.
 *
 * The worker never hands a restricted answer to the page before the candidate confirms that one:
 * the page is told only that one is waiting. Questions and options are the employer's own text; all
 * of it stays in memory, for the exact page of the run in progress, and goes when the run ends.
 */

/** Page run to worker: decide these questions. */
const STEP_CHOICES_REQUEST = "application-step-choices.v1";
/** Page run to worker: these standard answers are now chosen on the page. */
const STEP_CHOICES_APPLIED = "application-step-choices-applied.v1";
/** Page run to worker: what the candidate answered on a page that is now behind. */
const STEP_ANSWERS = "application-step-answers.v1";
/** Worker to panel: those answers, offered to be saved. */
const STEP_ANSWERS_OFFER = "application-step-answers-offer.v1";
/** Worker to panel: what AI chose, and what waits for the candidate. */
export const STEP_CHOICES_RESULT = "application-step-choices-result.v1";
/** Worker to page run: the candidate's own answer to one restricted proposal. */
const STEP_CHOICE_CONFIRM = "application-step-choice-confirm.v1";

export const MAXIMUM_STEP_QUESTIONS = 10;
export const MAXIMUM_CHOICE_OPTIONS = 12;
/** The Gateway decides at most six requests a minute; one run never asks more than this. */
const MAXIMUM_REQUESTS = 8;
const REF = /^[A-Za-z0-9_-]{1,40}$/u;

export interface StepDecisions {
  /** Answers the run may choose now; the candidate checks them. */
  standard: readonly { ref: string; option: string }[];
  /** Restricted questions with a proposal: nothing is chosen until the candidate confirms it. */
  proposed: readonly string[];
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
const text = (value: unknown, minimum: number, maximum: number): value is string =>
  typeof value === "string" && value.length >= minimum && value.length <= maximum;
const isRef = (value: unknown): value is string => typeof value === "string" && REF.test(value);

/** Whether a question may be asked: the Gateway's own limits. Anything else stays the candidate's. */
export function askableChoice(question: string, options: readonly string[]): boolean {
  return (
    text(question, 3, 1000) &&
    options.length >= 2 &&
    options.length <= MAXIMUM_CHOICE_OPTIONS &&
    new Set(options).size === options.length &&
    options.every((option) => text(option, 1, 200))
  );
}

function parseQuestions(value: unknown): ChoiceQuestion[] | undefined {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAXIMUM_STEP_QUESTIONS)
    return undefined;
  const questions: ChoiceQuestion[] = [];
  for (const raw of value) {
    const item = record(raw);
    if (
      !item ||
      !isRef(item.ref) ||
      questions.some((question) => question.ref === item.ref) ||
      typeof item.question !== "string" ||
      !Array.isArray(item.options) ||
      !askableChoice(item.question, item.options)
    )
      return undefined;
    questions.push({ ref: item.ref, question: item.question, options: [...item.options] });
  }
  return questions;
}

/** True for any message of this family, so the main listener leaves it alone. */
export function isStepChoiceMessage(value: unknown): boolean {
  const schema = record(value)?.schema;
  return (
    schema === STEP_CHOICES_REQUEST || schema === STEP_CHOICES_APPLIED || schema === STEP_ANSWERS
  );
}

/** The panel's reading of a result message. */
export function parseStepChoiceResult(value: unknown): ChoiceResult | undefined {
  const message = record(value);
  return message?.schema === STEP_CHOICES_RESULT && isChoiceResult(message.result)
    ? message.result
    : undefined;
}

/** The panel's reading of an offer to save answers. */
export function parseStepAnswersOffer(value: unknown): AnswerOffer[] | undefined {
  const message = record(value);
  return message?.schema === STEP_ANSWERS_OFFER ? parseAnswerOffers(message.offers) : undefined;
}

/** The page run's side: asks the worker, and hears the candidate's confirmations from it. */
export function createStepChoicePage() {
  let answer: ((ref: string, option: string | undefined) => Promise<boolean>) | undefined;
  return {
    async decide(
      questions: readonly ChoiceQuestion[],
      proposeOnly = false,
    ): Promise<StepDecisions> {
      const none: StepDecisions = { standard: [], proposed: [] };
      let reply: Record<string, unknown> | undefined;
      try {
        reply = record(
          await chrome.runtime.sendMessage({
            schema: STEP_CHOICES_REQUEST,
            questions,
            ...(proposeOnly ? { proposeOnly: true } : {}),
          }),
        );
      } catch {
        return none;
      }
      if (!reply || !Array.isArray(reply.standard) || !Array.isArray(reply.proposed)) return none;
      const asked = new Map(questions.map((question) => [question.ref, question.options]));
      return {
        standard: reply.standard.flatMap((raw) => {
          const item = record(raw);
          return isRef(item?.ref) &&
            typeof item?.option === "string" &&
            asked.get(item.ref)?.includes(item.option)
            ? [{ ref: item.ref, option: item.option }]
            : [];
        }),
        proposed: reply.proposed.filter(isRef).filter((ref) => asked.has(ref)),
      };
    },
    async applied(refs: readonly string[]): Promise<void> {
      try {
        await chrome.runtime.sendMessage({ schema: STEP_CHOICES_APPLIED, applied: refs });
      } catch {
        /* The panel only shows it. */
      }
    },
    /** Hands on what the candidate answered; the panel only offers to save it. */
    answered(answers: readonly GivenAnswer[]): void {
      try {
        void Promise.resolve(chrome.runtime.sendMessage({ schema: STEP_ANSWERS, answers })).catch(
          () => undefined,
        );
      } catch {
        /* Nothing is offered. */
      }
    },
    /** Who acts on a confirmation while the run waits for one. Undefined: nobody. */
    onAnswer(handler: typeof answer) {
      answer = handler;
    },
    /** Handles the worker's confirmation message; undefined for any other message. */
    handle(message: unknown): Promise<{ applied: boolean }> | undefined {
      const value = record(message);
      if (value?.schema !== STEP_CHOICE_CONFIRM) return undefined;
      const option = value.option;
      if (!answer || !isRef(value.ref) || (option !== undefined && !text(option, 1, 200)))
        return Promise.resolve({ applied: false });
      return answer(value.ref, option).then(
        (applied) => ({ applied }),
        () => ({ applied: false }),
      );
    },
  };
}

interface Run {
  tabId: number;
  documentId: string;
  applicationId: string;
  origin: string;
  controller: AbortController;
  requests: number;
  /** The decisions of the last request, until the page says which it chose. */
  open?: {
    questions: readonly ChoiceQuestion[];
    standard: ReadonlyMap<string, string>;
    /** The refs answered from the candidate's saved answers. */
    saved: ReadonlySet<string>;
    result: Omit<ChoiceResult, "applied" | "left">;
  };
  proposals: Map<string, string>;
}

/** The worker's side, bound to the exact page of the run in progress and to nothing else. */
export function createStepChoiceSession(options: {
  apiOrigin: string;
  identity(signal: AbortSignal): Promise<{ accessToken: string; identityFence: string }>;
  fetchImplementation?: typeof fetch;
  savedAnswers: Pick<ReturnType<typeof createSavedAnswers>, "list" | "offers">;
}) {
  let run: Run | undefined;

  const senderMatches = (sender: chrome.runtime.MessageSender, bound: Run) => {
    let origin: string | undefined;
    try {
      origin = sender.url ? new URL(sender.url).origin : undefined;
    } catch {
      origin = undefined;
    }
    return (
      sender.id === chrome.runtime.id &&
      sender.tab?.id === bound.tabId &&
      sender.tab.incognito !== true &&
      sender.frameId === 0 &&
      sender.documentId === bound.documentId &&
      (sender.documentLifecycle === undefined || sender.documentLifecycle === "active") &&
      origin === bound.origin
    );
  };

  const tell = (message: object) => {
    try {
      void Promise.resolve(chrome.runtime.sendMessage(message)).catch(() => undefined);
    } catch {
      /* No panel is open. */
    }
  };
  const show = (result: ChoiceResult) => tell({ schema: STEP_CHOICES_RESULT, result });

  /**
   * `proposeOnly` is for a page of sensitive questions: only an answer grounded in the candidate's
   * saved statement on that topic is kept, as a proposal. One AI worked out from anything else is
   * dropped, and the question stays the candidate's.
   */
  async function decide(
    bound: Run,
    asked: readonly ChoiceQuestion[],
    proposeOnly: boolean,
  ): Promise<StepDecisions> {
    const none: StepDecisions = { standard: [], proposed: [] };
    const failed = (reason: ChoiceAnswerFailure) => {
      show({
        asked: asked.length,
        applied: [],
        proposals: [],
        left: asked.length,
        unavailable: reason,
      });
      return none;
    };
    delete bound.open;
    let session: Awaited<ReturnType<typeof options.identity>>;
    try {
      session = await options.identity(bound.controller.signal);
    } catch {
      return failed("signin");
    }
    // The candidate's own saved answer to the very same question comes first; AI gets the rest.
    const standard = new Map<string, string>();
    try {
      const stored = proposeOnly
        ? []
        : await options.savedAnswers.list(session.accessToken, bound.controller.signal);
      for (const { ref, question, options: labels } of asked) {
        const option = savedOption(question, labels, stored);
        if (option !== undefined) standard.set(ref, option);
      }
    } catch {
      /* Without them every question goes to AI. */
    }
    if (run !== bound || bound.controller.signal.aborted) return none;
    const saved = new Set(standard.keys());
    const questions = asked.filter(({ ref }) => !saved.has(ref));
    const fromSaved = (unavailable?: ChoiceAnswerFailure): StepDecisions => {
      bound.open = {
        questions: asked,
        standard,
        saved,
        result: { asked: asked.length, proposals: [], ...(unavailable ? { unavailable } : {}) },
      };
      return {
        standard: [...standard].map(([ref, option]) => ({ ref, option })),
        proposed: [],
      };
    };
    if (!questions.length) return fromSaved();
    if (++bound.requests > MAXIMUM_REQUESTS)
      return saved.size ? fromSaved("limit") : failed("limit");
    const decided = await decideChoiceAnswers({
      apiOrigin: options.apiOrigin,
      accessToken: session.accessToken,
      applicationId: bound.applicationId,
      questions,
      signal: bound.controller.signal,
      ...(options.fetchImplementation ? { fetchImplementation: options.fetchImplementation } : {}),
    });
    // The run ended, or another began, while the Gateway was deciding.
    if (run !== bound || bound.controller.signal.aborted) return none;
    if (!decided.ok) return saved.size ? fromSaved(decided.reason) : failed(decided.reason);
    const proposals: { ref: string; question: string; option: string; probability: number }[] = [];
    decided.answers.answers.forEach((answer, index) => {
      if (answer.status !== "decided" || tooUnsure(answer)) return;
      if (answer.category === "standard") {
        if (!proposeOnly) standard.set(answer.ref, answer.option);
      } else {
        bound.proposals.set(answer.ref, answer.option);
        proposals.push({
          ref: answer.ref,
          question: questions[index]?.question ?? "",
          option: answer.option,
          probability: Math.round(answer.probability * 100) / 100,
        });
      }
    });
    bound.open = {
      questions: asked,
      standard,
      saved,
      result: { asked: asked.length, proposals },
    };
    return {
      standard: [...standard].map(([ref, option]) => ({ ref, option })),
      proposed: proposals.map((proposal) => proposal.ref),
    };
  }

  return {
    /** Binds to the page of a run that is starting. The returned function ends the binding. */
    begin(page: {
      tabId: number;
      documentId: string;
      applicationId: string;
      employerUrl: string;
    }): () => void {
      run?.controller.abort();
      const bound: Run = {
        tabId: page.tabId,
        documentId: page.documentId,
        applicationId: page.applicationId,
        origin: new URL(page.employerUrl).origin,
        controller: new AbortController(),
        requests: 0,
        proposals: new Map(),
      };
      run = bound;
      return () => {
        bound.controller.abort();
        bound.proposals.clear();
        if (run === bound) run = undefined;
      };
    },
    /** Answers the page run's messages; undefined for any other message. */
    handle(message: unknown, sender: chrome.runtime.MessageSender): Promise<unknown> | undefined {
      if (!isStepChoiceMessage(message)) return undefined;
      const bound = run;
      const value = record(message);
      const refused = Promise.resolve({ error: "ApplicationStepChoicesUnavailable" });
      if (!bound || !value || !senderMatches(sender, bound)) return refused;
      if (value.schema === STEP_CHOICES_REQUEST) {
        const questions = parseQuestions(value.questions);
        return questions ? decide(bound, questions, value.proposeOnly === true) : refused;
      }
      if (value.schema === STEP_ANSWERS) {
        const given = parseGivenAnswers(value.answers);
        if (!given) return refused;
        // The run may be over before the stored answers are read: the offer stands all the same.
        return options.savedAnswers.offers(given).then((offers) => {
          if (offers.length) tell({ schema: STEP_ANSWERS_OFFER, offers });
          return { ok: true };
        });
      }
      const open = bound.open;
      if (!open || !Array.isArray(value.applied)) return refused;
      delete bound.open;
      const applied = open.questions.flatMap(({ ref, question }) => {
        const option = open.standard.get(ref);
        return option !== undefined && (value.applied as unknown[]).includes(ref)
          ? [{ question, option, ...(open.saved.has(ref) ? { saved: true } : {}) }]
          : [];
      });
      show({
        ...open.result,
        applied,
        left: open.result.asked - applied.length - open.result.proposals.length,
      });
      return Promise.resolve({ ok: true });
    },
    /** The candidate's own answer to one proposal, once. Declining only tells the run to go on. */
    async confirm(ref: string, accept: boolean): Promise<{ ok: true; applied: boolean }> {
      const bound = run;
      const option = bound?.proposals.get(ref);
      if (!bound || option === undefined) return { ok: true, applied: false };
      bound.proposals.delete(ref);
      const reply = record(
        await chrome.tabs.sendMessage(
          bound.tabId,
          { schema: STEP_CHOICE_CONFIRM, ref, ...(accept ? { option } : {}) },
          { documentId: bound.documentId, frameId: 0 },
        ),
      );
      return { ok: true, applied: accept && reply?.applied === true };
    },
  };
}
