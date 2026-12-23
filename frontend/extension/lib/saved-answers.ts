import { compareQuestions, isRestrictedQuestion } from "@ai-job-apply/domain/application-answer";
import { safeApiOrigin } from "./config";

/**
 * The candidate's own answers to an employer's questions, kept in their Profile for the next
 * application (ADR-052, ADR-063 amendment 2026-12-22). Nothing is saved until the candidate presses
 * Save, and one question is stored once: the same question again updates its answer, a similar one
 * is the candidate's to judge. Nothing here is logged or kept outside memory.
 */
export interface GivenAnswer {
  question: string;
  answer: string;
}
export interface SavedAnswer extends GivenAnswer {
  id: string;
  version: number;
}
/** One answer the panel offers to save, and what is stored already. */
export interface AnswerOffer extends GivenAnswer {
  /** The same question, stored with another answer: saving updates it. */
  updates?: string;
  /** A question that may be the same one in other words. */
  similar?: { id: string; question: string; answer: string };
}
/** What the candidate chose to save. `replaces` names the similar question to store it over. */
export interface AnswerToSave extends GivenAnswer {
  replaces?: string;
}

export const MAXIMUM_ANSWERS = 20;
const QUESTION_LIMIT = 300;
const ANSWER_LIMIT = 200;
const RESPONSE_LIMIT_BYTES = 2_000_000;
const REQUEST_TIMEOUT_MS = 15_000;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;

/** A statement the candidate signs each time. */
const STATEMENT =
  /\b(?:acknowledg\w*|certif(?:y|ies)|attest\w*|(?:i|you)\s+(?:agree|consent|confirm|declare|understand)|signature|truthful\w*)\b/iu;
/** Words that mean this employer or this job, so the answer is not true for another one. */
const THIS_EMPLOYER =
  /\b(?:our|ours|us(?!\s+(?:government|citizen))|we|here|this|the\s+(?:company|role|position|job|team|organi[sz]ation|employer|recruiter))\b/iu;

/** Asks about people or jobs at an employer; without a name in it, it means this one. */
const ABOUT_STAFF = /\bemploy(?:ee|ees|ed)\b|\brelated\s+to\b|\brelatives?\b/iu;
const NAMES_SOMETHING = /[^.!?:\s]\s+\p{Lu}[\p{L}.]+/u;

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
const text = (value: unknown, maximum: number): value is string =>
  typeof value === "string" && value.trim() !== "" && value.length <= maximum;

/**
 * Whether an answer may be kept for other applications: not a sensitive question (those live in
 * their own part of the Profile), not a statement to sign, and not about this employer only.
 */
export function savableQuestion(question: string): boolean {
  // "US" the country is not "us" the employer.
  const plain = question.replace(/\bU\.?\s?S\.?(?![\p{L}])/gu, "America");
  return (
    text(question, QUESTION_LIMIT) &&
    !isRestrictedQuestion(question) &&
    !STATEMENT.test(question) &&
    !THIS_EMPLOYER.test(plain) &&
    (!ABOUT_STAFF.test(question) || NAMES_SOMETHING.test(plain))
  );
}

const same = (left: string, right: string) =>
  left.trim().toLowerCase() === right.trim().toLowerCase();

/** The answers worth offering: savable, once each, and not already stored as they are. */
export function answerOffers(
  given: readonly GivenAnswer[],
  saved: readonly SavedAnswer[],
): AnswerOffer[] {
  const offers: AnswerOffer[] = [];
  for (const { question, answer } of given) {
    if (!savableQuestion(question) || !text(answer, ANSWER_LIMIT)) continue;
    const twice = offers.findIndex(
      (offer) => compareQuestions(offer.question, question) === "same",
    );
    // Asked twice in one application: the later answer stands.
    if (twice >= 0) offers.splice(twice, 1);
    const stored = saved.filter((entry) => compareQuestions(entry.question, question) === "same");
    if (stored.length) {
      const other = stored.find((entry) => !same(entry.answer, answer));
      if (other) offers.push({ question, answer, updates: other.answer });
      continue;
    }
    const like = saved.find((entry) => compareQuestions(entry.question, question) === "similar");
    offers.push({
      question,
      answer,
      ...(like
        ? { similar: { id: like.id, question: like.question, answer: like.answer.slice(0, 200) } }
        : {}),
    });
  }
  return offers.slice(0, MAXIMUM_ANSWERS);
}

/**
 * The option a stored answer gives a question: the same question only, and exactly one option with
 * that answer. Two stored answers that disagree give none.
 */
export function savedOption(
  question: string,
  options: readonly string[],
  saved: readonly SavedAnswer[],
): string | undefined {
  if (!savableQuestion(question)) return undefined;
  const stored = saved.filter((entry) => compareQuestions(entry.question, question) === "same");
  const first = stored[0];
  if (!first || stored.some((entry) => !same(entry.answer, first.answer))) return undefined;
  const matches = options.filter((option) => same(option, first.answer));
  return matches.length === 1 ? matches[0] : undefined;
}

export function parseGivenAnswers(value: unknown): GivenAnswer[] | undefined {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAXIMUM_ANSWERS) return undefined;
  const answers: GivenAnswer[] = [];
  for (const raw of value) {
    const item = record(raw);
    if (!item || !text(item.question, 4000) || !text(item.answer, ANSWER_LIMIT)) return undefined;
    answers.push({ question: item.question, answer: item.answer });
  }
  return answers;
}

export function parseAnswersToSave(value: unknown): AnswerToSave[] | undefined {
  const answers = parseGivenAnswers(value);
  if (!answers) return undefined;
  const items = value as Record<string, unknown>[];
  if (
    items.some(
      (item) =>
        item.replaces !== undefined &&
        !(typeof item.replaces === "string" && UUID.test(item.replaces)),
    )
  )
    return undefined;
  return answers.map((answer, index) => {
    const replaces = items[index]?.replaces;
    return typeof replaces === "string" ? { ...answer, replaces } : answer;
  });
}

export function parseAnswerOffers(value: unknown): AnswerOffer[] | undefined {
  const answers = parseGivenAnswers(value);
  if (!answers) return undefined;
  return answers.map((answer, index) => {
    const item = (value as Record<string, unknown>[])[index];
    const similar = record(item?.similar);
    return {
      ...answer,
      ...(text(item?.updates, 2000) ? { updates: item.updates } : {}),
      ...(similar &&
      typeof similar.id === "string" &&
      UUID.test(similar.id) &&
      text(similar.question, QUESTION_LIMIT) &&
      text(similar.answer, 200)
        ? { similar: { id: similar.id, question: similar.question, answer: similar.answer } }
        : {}),
    };
  });
}

/** The candidate's stored answers through the Gateway, with their own signed-in session. */
export function createSavedAnswers(options: {
  apiOrigin: string;
  identity(signal: AbortSignal): Promise<{ accessToken: string; identityFence: string }>;
  fetchImplementation?: typeof fetch;
}) {
  const origin = safeApiOrigin(options.apiOrigin);

  async function send(
    method: "GET" | "POST" | "PATCH",
    path: string,
    accessToken: string,
    signal: AbortSignal,
    body?: object,
  ): Promise<unknown> {
    if (!origin) throw Error("SavedAnswersUnavailable");
    const response = await (options.fetchImplementation ?? fetch)(
      new URL(`/v1/profile/application-answers${path}`, origin),
      {
        method,
        headers: {
          authorization: `Bearer ${accessToken}`,
          accept: "application/json",
          ...(body
            ? { "content-type": "application/json", "idempotency-key": crypto.randomUUID() }
            : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        cache: "no-store",
        credentials: "omit",
        redirect: "error",
        signal,
      },
    );
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw Error("SavedAnswersUnavailable");
    }
    const content = await response.text();
    if (content.length > RESPONSE_LIMIT_BYTES) throw Error("SavedAnswersUnavailable");
    return JSON.parse(content);
  }

  async function read(accessToken: string, signal: AbortSignal): Promise<SavedAnswer[]> {
    const answers = record(await send("GET", "", accessToken, signal))?.answers;
    if (!Array.isArray(answers)) throw Error("SavedAnswersUnavailable");
    return answers.flatMap((raw) => {
      const item = record(raw);
      return item &&
        typeof item.id === "string" &&
        UUID.test(item.id) &&
        typeof item.version === "number" &&
        text(item.question, QUESTION_LIMIT) &&
        text(item.answer, 2000)
        ? [{ id: item.id, version: item.version, question: item.question, answer: item.answer }]
        : [];
    });
  }

  const within = (signal?: AbortSignal) =>
    signal
      ? AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
      : AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  let saving: Promise<unknown> = Promise.resolve();

  async function store(answers: readonly AnswerToSave[]): Promise<{ saved: number }> {
    const signal = within();
    const { accessToken } = await options.identity(signal);
    let saved = 0;
    for (const { question, answer, replaces } of answers) {
      if (!savableQuestion(question)) continue;
      try {
        // Read again each time: what is stored now decides, so nothing is ever stored twice.
        const stored = await read(accessToken, signal);
        const own = stored.filter((entry) => compareQuestions(entry.question, question) === "same");
        const over = own.length ? own : stored.filter((entry) => entry.id === replaces);
        if (!over.length) await send("POST", "", accessToken, signal, { question, answer });
        for (const entry of over) {
          // A stored duplicate from before keeps the same answer as the rest.
          const words = own.length ? {} : { question };
          if (own.length && same(entry.answer, answer)) continue;
          await send("PATCH", `/${entry.id}`, accessToken, signal, {
            expectedVersion: entry.version,
            answer,
            ...words,
          });
        }
        saved++;
      } catch {
        /* The rest may still be saved; the panel says how many were. */
      }
    }
    return { saved };
  }

  return {
    async list(accessToken: string, signal: AbortSignal): Promise<SavedAnswer[]> {
      return read(accessToken, within(signal));
    },
    async offers(given: readonly GivenAnswer[]): Promise<AnswerOffer[]> {
      if (!given.some(({ question }) => savableQuestion(question))) return [];
      const signal = within();
      const { accessToken } = await options.identity(signal);
      return answerOffers(given, await read(accessToken, signal));
    },
    /** One save at a time, so two presses cannot store one question twice. */
    save(answers: readonly AnswerToSave[]): Promise<{ saved: number }> {
      const work = saving.then(() => store(answers));
      saving = work.catch(() => undefined);
      return work;
    },
  };
}
