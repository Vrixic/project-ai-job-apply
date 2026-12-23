import {
  buildChoiceContext,
  type ChoiceDisclosure,
  type ChoiceOutcome,
  type ChoiceQuestionInput,
  type ChoiceThresholds,
  JevChoiceDecider,
  JevUnavailableError,
} from "@ai-job-apply/ai-sdk";
import { selectPromptFacts } from "@ai-job-apply/ai-sdk/context";
import type { ChoiceAnswer, ChoiceAnswers } from "@ai-job-apply/api-contracts";
import {
  type ApplicationChoiceAnswers,
  ApplicationJobUnavailableError,
  ChoiceAnswerLimitError,
  ChoiceAnswersUnavailableError,
  defaultFieldDefinitions,
} from "@ai-job-apply/applications-service";
import { mapFormFields } from "@ai-job-apply/ats-sdk/mapping";
import {
  profileQuestionAnswers,
  profileQuestionFor,
} from "@ai-job-apply/ats-sdk/profile-questions";
import { createOutboundScrubberFromContactLines } from "@ai-job-apply/documents-service/outbound-pii";
import { FactGraph, type GraphFact } from "@ai-job-apply/domain";
import type { JobCatalogReader } from "@ai-job-apply/jobs-service";
import {
  type ChoicePrivacyReport,
  choicePrivacyReport,
  contactLines,
  isPersonalSavedAnswer,
  type OutboundQuestion,
  outboundQuestion,
  withoutJob,
} from "./choice-privacy.js";
import {
  classifyNarrativeQuestion,
  createProviderKeySource,
  type DailyQuota,
  memoryNarrativeLimiter,
  type NarrativeAnswerLimiter,
  quotaLimiter,
} from "./narrative-answers.js";

/**
 * Choice answers decided by Jev (ADR-061). The provider call happens here, in the Gateway
 * composition: kill switch, bounded input and output, fixed host, strict response validation. The
 * Gateway classifies each question itself and does not trust the client. Nothing the provider
 * returns, and none of the context sent to it, is stored, logged or cached by this code.
 *
 * Standard questions share one request over the candidate's confirmed Profile facts, preferences,
 * saved answers and the job. A restricted question (authorization, sponsorship, demographics,
 * disability, veteran status, attestations) gets its own request holding only the candidate's own
 * saved statement on that one topic: with none, it is left to the candidate and nothing is sent.
 * Statements are the answers the candidate chose for the Profile questions (ADR-062, amended
 * 2026-11-23). A saved answer on a restricted topic never joins the standard request.
 */

type Question = { ref: string; question: string; options: string[] };

export interface ChoiceAnswerDependencies {
  catalog: Pick<JobCatalogReader, "getActiveJob">;
  profile: {
    listGroundingFacts(userId: string): Promise<readonly GraphFact[]>;
    getPreferences?(userId: string): Promise<{
      workModes: readonly string[];
      locations: readonly string[];
      relocation?: boolean;
      noticePeriod?: string;
      availableStartDate?: string;
    } | null>;
    listApplicationAnswers?(
      userId: string,
    ): Promise<ReadonlyArray<{ question: string; answer: string }>>;
  };
  clock?: () => Date;
  /** Told what each request left out, in counts only, just before it is sent. */
  report?: (report: ChoicePrivacyReport) => void;
}

export interface ChoiceAnswerOptions extends ChoiceAnswerDependencies {
  decider: Pick<JevChoiceDecider, "decide">;
  enabled: () => boolean;
  /** Loads the provider credentials just before a call. A failure is "unavailable". */
  prepare?: () => Promise<void>;
  limiter: NarrativeAnswerLimiter;
  thresholds: { standard: ChoiceThresholds; restricted: ChoiceThresholds };
}

export const defaultChoiceThresholds = {
  standard: { probability: 0.8, confidence: 0.7, evidence: 0.7 },
  restricted: { probability: 0.9, confidence: 0.8, evidence: 0.85 },
} as const;

const definitions = defaultFieldDefinitions();

/**
 * Which restricted topic, if any, a question is about. The planner's own mapping decides the field;
 * a sensitive wording the mapping does not know is restricted with no topic, so it can only be left
 * to the candidate.
 */
export function classifyChoiceQuestion(question: Question): {
  restricted: boolean;
  fieldKey?: string;
} {
  const [mapping] = mapFormFields({
    fields: [
      {
        ref: "q",
        label: question.question,
        name: "",
        type: "radio",
        required: false,
        options: question.options,
      },
    ],
    challengePresent: false,
  });
  const fieldKey = mapping?.fieldKey ?? undefined;
  if (fieldKey && definitions.get(fieldKey)?.sensitivity === "restricted")
    return { restricted: true, fieldKey };
  if (classifyNarrativeQuestion(question.question) === "sensitive_question")
    return { restricted: true };
  return { restricted: false };
}

/** The provider chose among the options as sent; the answer names the employer's own option. */
function asAnswer(
  outcome: ChoiceOutcome,
  question: OutboundQuestion | undefined,
  category: "standard" | "restricted",
): ChoiceAnswer {
  if (outcome.status !== "decided")
    return { ref: outcome.ref, status: "left_to_candidate", reason: outcome.reason };
  const option = question?.original(outcome.option);
  if (option === undefined) throw new JevUnavailableError();
  return {
    ref: outcome.ref,
    status: "decided",
    option,
    probability: outcome.probability,
    confidence: outcome.confidence,
    category,
  };
}

/** Decides choices. Refusals are answers (`left_to_candidate`); a dark or failed provider is not. */
export function createChoiceAnswers(options: ChoiceAnswerOptions): ApplicationChoiceAnswers {
  const clock = options.clock ?? (() => new Date());
  const savedAnswersOf = async (userId: string) =>
    (await options.profile.listApplicationAnswers?.(userId)) ?? [];
  return {
    async decide({ ownerUserId, canonicalJobId, request }) {
      if (!options.enabled()) throw new ChoiceAnswersUnavailableError();
      let wait: number;
      try {
        wait = await options.limiter.take(ownerUserId);
      } catch {
        // The quota could not be read: refuse rather than decide without a limit.
        throw new ChoiceAnswersUnavailableError();
      }
      if (wait > 0) throw new ChoiceAnswerLimitError(wait);

      const at = new Date(clock().getTime());
      const job = await options.catalog.getActiveJob(canonicalJobId, at);
      if (
        job?.status !== "active" ||
        !Number.isFinite(job.expiresAt.getTime()) ||
        job.expiresAt.getTime() <= at.getTime()
      )
        throw new ApplicationJobUnavailableError();
      const jobContext = {
        title: job.title,
        company: job.company.name,
        description: job.description,
        locations: job.locations,
      };

      const results = new Map<string, ChoiceAnswer>();
      const standard: Question[] = [];
      const restricted: Array<{ question: Question; fieldKey: string }> = [];
      for (const question of request.questions) {
        const kind = classifyChoiceQuestion(question);
        if (!kind.restricted) standard.push(question);
        else if (kind.fieldKey) restricted.push({ question, fieldKey: kind.fieldKey });
        // A sensitive question the mapping cannot place has no statement to ground it.
        else results.set(question.ref, leftToCandidate(question.ref, "no_evidence"));
      }

      try {
        await options.prepare?.();
      } catch {
        throw new ChoiceAnswersUnavailableError();
      }
      const approvedAt = clock();
      const disclosure = (context: { categories: ChoiceDisclosure["categories"] }) =>
        ({ purpose: "choice_answer", categories: context.categories, approvedAt }) as const;

      try {
        if (!standard.length && !restricted.length)
          return {
            answers: request.questions.map((question) => results.get(question.ref)),
          } as ChoiceAnswers;
        // Personal details never reach the provider (owner condition 2026-12-10): the candidate's own
        // contact values, and anything shaped like an identifier, become tokens in every text the
        // candidate or the employer wrote, the questions and their options included. Nothing is sent
        // for a candidate whose name is not known, because it could not be recognized.
        const facts = await options.profile.listGroundingFacts(ownerUserId);
        const scrubber = createOutboundScrubberFromContactLines(contactLines(facts));
        if (!scrubber.candidateKnown) throw new JevUnavailableError();
        /** The questions as sent, by ref. One that cannot be cleaned is left to the candidate. */
        const sent = new Map<string, OutboundQuestion>();
        const clean = (question: Question, prepare?: (text: string) => string) => {
          const outbound = outboundQuestion(question, scrubber, prepare);
          if (outbound) sent.set(question.ref, outbound);
          else results.set(question.ref, leftToCandidate(question.ref, "no_evidence"));
          return outbound ? [outbound.sent] : [];
        };
        const standardSent = standard.flatMap((question) => clean(question));
        if (standardSent.length) {
          const graph = FactGraph.build(facts, at);
          const preferences = await options.profile.getPreferences?.(ownerUserId);
          const unrestricted = (await savedAnswersOf(ownerUserId)).filter(
            (entry) => !isRestrictedSavedAnswer(entry.question),
          );
          const savedAnswers = unrestricted.filter((entry) => !isPersonalSavedAnswer(entry));
          const context = buildChoiceContext({
            facts: selectPromptFacts(graph, facts).map((fact) => ({
              ...fact,
              value: scrubber.scrub(fact.value),
            })),
            workModes: preferences?.workModes,
            locations: preferences?.locations?.map((location) => scrubber.scrub(location)),
            relocation: preferences?.relocation,
            noticePeriod:
              preferences?.noticePeriod === undefined
                ? undefined
                : scrubber.scrub(preferences.noticePeriod),
            availableStartDate: preferences?.availableStartDate,
            // The country only: an identity fact, read here because prompt facts leave identity out.
            countryOfResidence: (() => {
              const country = facts.find(
                (fact) => fact.kind === "identity" && fact.key === "address.country",
              )?.value;
              return typeof country === "string" ? scrubber.scrub(country) : undefined;
            })(),
            savedAnswers: savedAnswers.map((entry) => ({
              question: scrubber.scrub(entry.question),
              answer: scrubber.scrub(entry.answer),
            })),
            job: {
              title: scrubber.scrub(jobContext.title),
              // A name that is also a company or a city would otherwise refuse every request.
              company: scrubber.scrub(jobContext.company),
              description: scrubber.scrub(jobContext.description),
              locations: jobContext.locations?.map((location) => scrubber.scrub(location)),
            },
          });
          // The exact text bound for the provider is judged again; a remaining identifier sends nothing.
          if (scrubber.leaks(context.text)) throw new JevUnavailableError();
          options.report?.(
            choicePrivacyReport(
              "standard",
              { context: context.text, questions: standardSent },
              unrestricted.length - savedAnswers.length,
            ),
          );
          const decided = await options.decider.decide({
            context,
            disclosure: disclosure(context),
            questions: standardSent as ChoiceQuestionInput[],
            thresholds: options.thresholds.standard,
          });
          for (const outcome of decided)
            results.set(outcome.ref, asAnswer(outcome, sent.get(outcome.ref), "standard"));
        }
        const statements = restricted.length
          ? profileQuestionAnswers(await savedAnswersOf(ownerUserId))
          : {};
        await Promise.all(
          restricted.map(async ({ question, fieldKey }) => {
            // A work-authorization question reads the countries the candidate may work in without
            // sponsorship, which answers it for the job's own country (ADR-062); the United States
            // answer is the fallback.
            const countries =
              fieldKey === "authorization.us_authorized"
                ? statementText(statements["authorization.work_countries"])
                : undefined;
            const topicKey = countries ? "authorization.work_countries" : fieldKey;
            const statement = countries ?? statementText(statements[fieldKey]);
            if (!statement) {
              results.set(question.ref, leftToCandidate(question.ref, "no_evidence"));
              return;
            }
            const [outbound] = clean(question, withoutJob(jobContext));
            if (!outbound) return;
            // Only a work-authorization topic depends on where the job is; no sensitive request
            // carries the title, company or description, so none can be matched to the request
            // above by its job.
            const context = buildChoiceContext({
              facts: [],
              job: {
                title: "",
                company: "",
                description: "",
                ...(fieldKey.startsWith("authorization.") && jobContext.locations
                  ? { locations: jobContext.locations }
                  : {}),
              },
              restrictedStatement: {
                topic: definitions.get(topicKey)?.label ?? topicKey,
                value: statement,
              },
            });
            options.report?.(
              choicePrivacyReport("restricted", { context: context.text, questions: [outbound] }),
            );
            const [outcome] = await options.decider.decide({
              context,
              disclosure: disclosure(context),
              questions: [outbound],
              thresholds: options.thresholds.restricted,
            });
            if (!outcome) throw new JevUnavailableError();
            results.set(question.ref, asAnswer(outcome, sent.get(question.ref), "restricted"));
          }),
        );
      } catch (error) {
        if (error instanceof JevUnavailableError) throw new ChoiceAnswersUnavailableError();
        throw error;
      }
      const answers = request.questions.map((question) => results.get(question.ref));
      if (answers.some((answer) => answer === undefined)) throw new ChoiceAnswersUnavailableError();
      return { answers: answers as ChoiceAnswer[] } satisfies ChoiceAnswers;
    },
  };
}

const leftToCandidate = (ref: string, reason: "no_evidence"): ChoiceAnswer => ({
  ref,
  status: "left_to_candidate",
  reason,
});

/** A chosen answer as the statement Jev reads; "I prefer not to say" is a statement too. */
function statementText(value: boolean | string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return value.trim() ? value : undefined;
}

/**
 * True for a saved answer on a restricted topic: one of the restricted Profile questions, or any
 * saved question the planner would treat as restricted. It is used only for its own topic.
 */
export function isRestrictedSavedAnswer(question: string): boolean {
  const item = profileQuestionFor(question);
  if (item) return definitions.get(item.fieldKey)?.sensitivity === "restricted";
  return classifyChoiceQuestion({ ref: "s", question, options: [] }).restricted;
}

const LIMITS = { perMinute: 6, perDay: 60 } as const;
const unit = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;

function thresholdsFromEnvironment(raw: string | undefined) {
  if (!raw) return defaultChoiceThresholds;
  try {
    const parsed = JSON.parse(raw) as Record<string, Record<string, unknown>>;
    const pick = (name: "standard" | "restricted"): ChoiceThresholds => {
      const entry = parsed[name];
      if (!entry || !unit(entry.probability) || !unit(entry.confidence) || !unit(entry.evidence))
        throw new Error("thresholds invalid");
      return {
        probability: entry.probability,
        confidence: entry.confidence,
        evidence: entry.evidence,
      };
    };
    return { standard: pick("standard"), restricted: pick("restricted") };
  } catch {
    // A bad value never lowers the bar: the conservative defaults apply.
    return defaultChoiceThresholds;
  }
}

/**
 * Composes the live provider from the environment. Off unless `CHOICE_ANSWERS_ENABLED=true` (the kill
 * switch) and a provider key is configured; the route then reports "unavailable".
 */
export function choiceAnswersFromEnvironment(
  env: Readonly<Record<string, string | undefined>>,
  dependencies: ChoiceAnswerDependencies & {
    /** The durable daily quota. Absent only in local runs and tests. */
    quota?: DailyQuota;
  },
): ApplicationChoiceAnswers | undefined {
  if (env.CHOICE_ANSWERS_ENABLED !== "true") return undefined;
  const keys = createProviderKeySource({
    inlineKey: env.TYPESAFE_API_KEY,
    secretId: env.TYPESAFE_API_KEY_SECRET_ID,
    sessionToken: env.AWS_SESSION_TOKEN,
  });
  if (!keys.configured) return undefined;
  const enabled = () => env.CHOICE_ANSWERS_ENABLED === "true";
  const { quota, ...rest } = dependencies;
  const burst = memoryNarrativeLimiter(LIMITS);
  return createChoiceAnswers({
    ...rest,
    decider: new JevChoiceDecider({ enabled, apiKey: () => keys.current(), timeoutMs: 8_000 }),
    enabled,
    prepare: () => keys.ensure(),
    limiter: quota ? quotaLimiter(burst, quota) : burst,
    thresholds: thresholdsFromEnvironment(env.CHOICE_ANSWER_THRESHOLDS),
  });
}
