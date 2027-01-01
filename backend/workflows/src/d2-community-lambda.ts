import { createHash } from "node:crypto";
import { applyLambdaSettingsFile } from "@ai-job-apply/config/lambda-settings-file";
import {
  eventTypes,
  type OutboxNudgeV1,
  outboxNudgeIntegrityInput,
  validateOutboxNudge,
} from "@ai-job-apply/event-contracts";
import {
  type ContributionProcessingRuntimeBatchInput,
  type ContributionProcessingRuntimeBatchMetrics,
  type ContributionProcessingRuntimeConfiguration,
  type ContributionRecoverySnapshot,
  type ContributionTrustDecisionSignalConsumer,
  type DepartmentChoicePass,
  type DepartmentChoiceSnapshot,
  type JobSkillsPass,
  type JobSkillsSnapshot,
  runContributionProcessingRuntimeBatch,
} from "@ai-job-apply/jobs-service";
import type {
  AutomatedVettingPass,
  TrustDecisionDeliveryBatchMetrics,
  TrustDecisionDeliveryRunner,
} from "@ai-job-apply/trust-service";
import type { Context, SQSBatchResponse, SQSEvent, SQSRecord } from "aws-lambda";
import { d2CommunityEmf } from "./d2-community-observability.js";
import {
  createConfiguredD2CommunityLambdaConfiguration,
  createConfiguredD2TrustSignalLambdaConfiguration,
} from "./d2-community-runtime.js";

const MAXIMUM_NUDGE_BYTES = 4_096;
/** One AI review can take 30 seconds to time out; never start one that could be cut off. */
const MINIMUM_REVIEW_MILLISECONDS = 40_000;
/** One department choice times out after 15 seconds. */
const MINIMUM_DEPARTMENT_MILLISECONDS = 25_000;
/** One reading for skills times out after 25 seconds. */
const MINIMUM_SKILLS_MILLISECONDS = 35_000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const QUEUE_ARN_PATTERN =
  /^arn:(aws|aws-us-gov|aws-cn):sqs:([a-z0-9-]+):([0-9]{12}):[A-Za-z0-9_-]{1,80}$/u;
const RULE_ARN_PATTERN =
  /^arn:(aws|aws-us-gov|aws-cn):events:([a-z0-9-]+):([0-9]{12}):rule\/[A-Za-z0-9_.-]{1,64}$/u;

export interface D2CommunityAggregateLogger {
  info(fields: Readonly<Record<string, unknown>>, message: string): void;
}

export interface D2CommunityLambdaBoundary {
  accountId: string;
  region: string;
  scheduleRuleArn: string;
  trustSignalQueueArn: string;
}

interface DisabledD2CommunityLambdaConfiguration {
  enabled?: false;
}

interface EnabledD2CommunityLambdaConfiguration {
  enabled: true;
  boundary: D2CommunityLambdaBoundary;
  jobs: Readonly<{
    input: ContributionProcessingRuntimeBatchInput;
    runtime: ContributionProcessingRuntimeConfiguration;
    runBatch?: typeof runContributionProcessingRuntimeBatch;
  }>;
  trustDelivery: Readonly<{
    runner: Pick<TrustDecisionDeliveryRunner, "runBatch">;
    workerId: string;
    limit: number;
  }>;
  /** AI review of waiting shares (ADR-066). Absent unless its own switch is on. */
  sourceReview?: Readonly<{
    run(mayContinue: () => boolean): Promise<AutomatedVettingPass>;
  }>;
  /** Departments for published postings that have none (ADR-072). Absent unless switched on. */
  departmentChoice?: Readonly<{
    run(mayContinue: () => boolean): Promise<DepartmentChoicePass>;
  }>;
  /** Operator commands that put postings already in the catalog in that queue. */
  departmentQueue?: {
    inspect(now: Date): Promise<DepartmentChoiceSnapshot>;
    queueMissing(fingerprint: string, now: Date): Promise<{ queued: number }>;
  };
  /** Skills named in published postings (ADR-075). Absent unless switched on. */
  jobSkills?: Readonly<{
    run(mayContinue: () => boolean): Promise<JobSkillsPass>;
  }>;
  /** Operator commands that put postings already in the catalog in that queue. */
  jobSkillsQueue?: {
    inspect(now: Date): Promise<JobSkillsSnapshot>;
    queueMissing(fingerprint: string, now: Date): Promise<{ queued: number }>;
  };
  trustSignal: Pick<ContributionTrustDecisionSignalConsumer, "consume">;
  providerRecovery?: {
    inspect(): Promise<ContributionRecoverySnapshot>;
    retry(fingerprint: string, now: Date): Promise<{ requeued: number }>;
  };
  now(): Date;
  logger: D2CommunityAggregateLogger;
}

export type D2CommunityLambdaConfiguration =
  | DisabledD2CommunityLambdaConfiguration
  | EnabledD2CommunityLambdaConfiguration;

export interface D2CommunityScheduledMetrics {
  enabled: boolean;
  jobs: ContributionProcessingRuntimeBatchMetrics;
  trustDelivery: TrustDecisionDeliveryBatchMetrics;
}

const zeroProcessing = Object.freeze({ claimed: 0, completed: 0, retried: 0, dead: 0, parked: 0 });
const zeroJobsDelivery = Object.freeze({ claimed: 0, published: 0, retried: 0, dead: 0 });
const zeroJobs = Object.freeze({
  enabled: false,
  processing: zeroProcessing,
  delivery: zeroJobsDelivery,
});
const zeroTrustDelivery = Object.freeze({ claimed: 0, published: 0, retried: 0, dead: 0 });

/** Counts only: no case, share or posting reaches a log line. */
async function runSourceReview(
  review: NonNullable<EnabledD2CommunityLambdaConfiguration["sourceReview"]>,
  mayContinue: () => boolean,
): Promise<Readonly<Record<string, number>>> {
  let pass: AutomatedVettingPass;
  try {
    pass = await review.run(mayContinue);
  } catch {
    pass = { examined: 0, results: [], queueUnavailable: true };
  }
  const count = (outcome: AutomatedVettingPass["results"][number]["outcome"]) =>
    pass.results.filter((result) => result.outcome === outcome).length;
  return Object.freeze({
    AiReviewAccepted: count("accepted"),
    AiReviewRejected: count("rejected"),
    AiReviewExpired: count("expired"),
    AiReviewWaiting: count("waiting"),
    AiReviewUnavailable: count("unavailable"),
    AiReviewQueueFailed: pass.queueUnavailable ? 1 : 0,
  });
}

/** Counts only. A failure is counted and goes no further: the run's other work is already done. */
async function runDepartmentChoice(
  choice: NonNullable<EnabledD2CommunityLambdaConfiguration["departmentChoice"]>,
  mayContinue: () => boolean,
): Promise<Readonly<Record<string, number>>> {
  try {
    const pass = await choice.run(mayContinue);
    return Object.freeze({
      DepartmentsChosen: pass.chosen,
      DepartmentsCaughtAll: pass.caughtAll,
      DepartmentsRetried: pass.retried,
      DepartmentChoiceFailed: 0,
    });
  } catch {
    return Object.freeze({ DepartmentChoiceFailed: 1 });
  }
}

/** Counts only. Like the department choice, a failure is counted and goes no further. */
async function runJobSkills(
  skills: NonNullable<EnabledD2CommunityLambdaConfiguration["jobSkills"]>,
  mayContinue: () => boolean,
): Promise<Readonly<Record<string, number>>> {
  try {
    const pass = await skills.run(mayContinue);
    return Object.freeze({
      JobSkillsRead: pass.read,
      JobSkillsNone: pass.none,
      JobSkillsDropped: pass.dropped,
      JobSkillsRetried: pass.retried,
      JobSkillsGaveUp: pass.gaveUp,
      JobSkillsFailed: 0,
    });
  } catch {
    return Object.freeze({ JobSkillsFailed: 1 });
  }
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).sort().join("\0") === [...keys].sort().join("\0");
}

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function assertBoundary(boundary: D2CommunityLambdaBoundary): void {
  const queue = QUEUE_ARN_PATTERN.exec(boundary.trustSignalQueueArn);
  const rule = RULE_ARN_PATTERN.exec(boundary.scheduleRuleArn);
  if (
    !validSignalBoundary(boundary, queue) ||
    !rule ||
    rule[2] !== boundary.region ||
    rule[3] !== boundary.accountId
  ) {
    throw new TypeError("The D2 community Lambda boundary is invalid");
  }
}

function validSignalBoundary(
  boundary: Pick<D2CommunityLambdaBoundary, "accountId" | "region" | "trustSignalQueueArn">,
  queue = QUEUE_ARN_PATTERN.exec(boundary.trustSignalQueueArn),
): boolean {
  return Boolean(
    /^[0-9]{12}$/u.test(boundary.accountId) &&
      /^[a-z0-9-]{3,32}$/u.test(boundary.region) &&
      queue &&
      queue[2] === boundary.region &&
      queue[3] === boundary.accountId,
  );
}

function exactDate(value: Date): Date {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    throw new TypeError("The D2 community Lambda clock is invalid");
  }
  return new Date(value.getTime());
}

function assertScheduledEvent(
  value: unknown,
  boundary: D2CommunityLambdaBoundary,
): asserts value is {
  schemaVersion: 1;
  action: "run-d2-community-batch";
  scheduleRuleArn: string;
} {
  if (
    !record(value) ||
    !exactKeys(value, ["schemaVersion", "action", "scheduleRuleArn"]) ||
    value.schemaVersion !== 1 ||
    value.action !== "run-d2-community-batch" ||
    value.scheduleRuleArn !== boundary.scheduleRuleArn
  ) {
    throw new Error("D2CommunityScheduleEventRejected");
  }
}

function parseTrustSignalRecord(
  item: SQSRecord,
  boundary: Pick<D2CommunityLambdaBoundary, "region" | "trustSignalQueueArn">,
): OutboxNudgeV1 {
  const region = QUEUE_ARN_PATTERN.exec(boundary.trustSignalQueueArn)?.[2];
  if (
    !item ||
    typeof item.messageId !== "string" ||
    !UUID_PATTERN.test(item.messageId) ||
    item.eventSource !== "aws:sqs" ||
    item.eventSourceARN !== boundary.trustSignalQueueArn ||
    item.awsRegion !== region ||
    typeof item.body !== "string" ||
    Buffer.byteLength(item.body, "utf8") < 1 ||
    Buffer.byteLength(item.body, "utf8") > MAXIMUM_NUDGE_BYTES ||
    typeof item.md5OfBody !== "string" ||
    createHash("md5").update(item.body, "utf8").digest("hex") !== item.md5OfBody ||
    Object.keys(item.messageAttributes ?? {}).length !== 0
  ) {
    throw new Error("D2CommunityTrustSignalEnvelopeRejected");
  }
  let value: unknown;
  try {
    value = JSON.parse(item.body);
  } catch {
    throw new Error("D2CommunityTrustSignalBodyRejected");
  }
  if (
    !validateOutboxNudge(value) ||
    value.eventType !== eventTypes.trustContributionDecisionChanged ||
    createHash("sha256").update(outboxNudgeIntegrityInput(value)).digest("hex") !==
      value.integrity.digest
  ) {
    throw new Error("D2CommunityTrustSignalBodyRejected");
  }
  return value;
}

function assertSqsEvent(value: unknown): asserts value is SQSEvent {
  if (
    !record(value) ||
    !exactKeys(value, ["Records"]) ||
    !Array.isArray(value.Records) ||
    value.Records.length < 1 ||
    value.Records.length > 10
  ) {
    throw new Error("D2CommunityTrustSignalBatchRejected");
  }
}

export type D2TrustSignalLambdaConfiguration =
  | { enabled?: false }
  | Readonly<{
      enabled: true;
      boundary: Pick<D2CommunityLambdaBoundary, "accountId" | "region" | "trustSignalQueueArn">;
      trustSignal: Pick<ContributionTrustDecisionSignalConsumer, "consume">;
      now(): Date;
      logger: D2CommunityAggregateLogger;
    }>;

export function createD2TrustSignalLambdaHandler(
  configuration: D2TrustSignalLambdaConfiguration = { enabled: false },
) {
  if (configuration.enabled !== true) {
    return async (): Promise<SQSBatchResponse> => {
      throw new Error("D2CommunityRuntimeDisabled");
    };
  }
  if (
    !validSignalBoundary(configuration.boundary) ||
    typeof configuration.now !== "function" ||
    typeof configuration.logger?.info !== "function" ||
    typeof configuration.trustSignal?.consume !== "function"
  ) {
    throw new TypeError("The D2 Trust-signal Lambda configuration is invalid");
  }
  return async (event: unknown): Promise<SQSBatchResponse> => {
    assertSqsEvent(event);
    const failures: SQSBatchResponse["batchItemFailures"] = [];
    const totals = { handled: 0, copied: 0, requeued: 0 };
    for (const item of event.Records) {
      try {
        const nudge = parseTrustSignalRecord(item, configuration.boundary);
        const metrics = await configuration.trustSignal.consume(
          nudge,
          exactDate(configuration.now()),
        );
        totals.handled += metrics.handled;
        totals.copied += metrics.copied;
        totals.requeued += metrics.requeued;
      } catch {
        failures.push({ itemIdentifier: item.messageId });
      }
    }
    configuration.logger.info(
      d2CommunityEmf(
        {
          TrustSignalRecords: event.Records.length,
          TrustSignalHandled: totals.handled,
          TrustSignalCopied: totals.copied,
          TrustSignalRequeued: totals.requeued,
          TrustSignalFailed: failures.length,
        },
        exactDate(configuration.now()),
      ),
      "d2_community_trust_signal_batch",
    );
    return { batchItemFailures: failures };
  };
}

export function createD2CommunityLambdaHandlers(
  configuration: D2CommunityLambdaConfiguration = { enabled: false },
) {
  if (configuration.enabled !== true) {
    return Object.freeze({
      scheduled: async (
        _event?: unknown,
        _context?: unknown,
      ): Promise<D2CommunityScheduledMetrics> =>
        Object.freeze({ enabled: false, jobs: zeroJobs, trustDelivery: zeroTrustDelivery }),
      trustSignal: createD2TrustSignalLambdaHandler(),
    });
  }
  assertBoundary(configuration.boundary);
  if (
    typeof configuration.now !== "function" ||
    typeof configuration.logger?.info !== "function" ||
    typeof configuration.trustDelivery.runner?.runBatch !== "function" ||
    (configuration.sourceReview !== undefined &&
      typeof configuration.sourceReview.run !== "function") ||
    (configuration.departmentChoice !== undefined &&
      typeof configuration.departmentChoice.run !== "function") ||
    (configuration.jobSkills !== undefined && typeof configuration.jobSkills.run !== "function") ||
    typeof configuration.trustSignal?.consume !== "function"
  ) {
    throw new TypeError("Every D2 community Lambda dependency must be injected");
  }
  const runJobsBatch = configuration.jobs.runBatch ?? runContributionProcessingRuntimeBatch;
  const trustSignal = createD2TrustSignalLambdaHandler({
    enabled: true,
    boundary: configuration.boundary,
    trustSignal: configuration.trustSignal,
    now: configuration.now,
    logger: configuration.logger,
  });

  // Operator commands for jobs already in the catalog: inspect, then queue exactly what was seen.
  const departments = { name: "Department", store: configuration.departmentQueue };
  const skills = { name: "JobSkill", store: configuration.jobSkillsQueue };
  const catalogQueues = new Map<
    string,
    {
      name: string;
      store: typeof configuration.departmentQueue | typeof configuration.jobSkillsQueue;
      /** Only a queue command has one. */
      confirmation?: string;
    }
  >([
    ["inspect-job-departments", departments],
    ["queue-job-departments", { ...departments, confirmation: "QUEUE-INSPECTED-JOB-DEPARTMENTS" }],
    ["inspect-job-skills", skills],
    ["queue-job-skills", { ...skills, confirmation: "QUEUE-INSPECTED-JOB-SKILLS" }],
  ]);

  return Object.freeze({
    scheduled: async (
      event: unknown,
      context?: Pick<Context, "getRemainingTimeInMillis">,
    ): Promise<
      | D2CommunityScheduledMetrics
      | ContributionRecoverySnapshot
      | DepartmentChoiceSnapshot
      | JobSkillsSnapshot
      | { requeued: number }
      | { queued: number }
    > => {
      const catalogQueue = record(event) ? catalogQueues.get(String(event.action)) : undefined;
      if (record(event) && catalogQueue) {
        const { name, store, confirmation } = catalogQueue;
        if (
          !exactKeys(event, [
            "schemaVersion",
            "action",
            "scheduleRuleArn",
            ...(confirmation ? ["expectedFingerprint", "confirmation"] : []),
          ]) ||
          event.schemaVersion !== 1 ||
          event.scheduleRuleArn !== configuration.boundary.scheduleRuleArn ||
          !store ||
          (confirmation &&
            (typeof event.expectedFingerprint !== "string" ||
              !/^[a-f0-9]{64}$/u.test(event.expectedFingerprint) ||
              event.confirmation !== confirmation))
        ) {
          throw new Error(`D2Community${name}CommandRejected`);
        }
        const at = exactDate(configuration.now());
        try {
          return confirmation
            ? await store.queueMissing(event.expectedFingerprint as string, at)
            : await store.inspect(at);
        } catch {
          // A driver error may retain bound identifiers: never propagate it to Lambda logs.
          throw new Error(`D2Community${name}sUnavailableOrSnapshotChanged`);
        }
      }
      if (
        record(event) &&
        (event.action === "inspect-provider-verification" ||
          event.action === "retry-provider-verification")
      ) {
        const retry = event.action === "retry-provider-verification";
        if (
          !exactKeys(
            event,
            retry
              ? [
                  "schemaVersion",
                  "action",
                  "scheduleRuleArn",
                  "expectedFingerprint",
                  "confirmation",
                ]
              : ["schemaVersion", "action", "scheduleRuleArn"],
          ) ||
          event.schemaVersion !== 1 ||
          event.scheduleRuleArn !== configuration.boundary.scheduleRuleArn ||
          !configuration.providerRecovery ||
          (retry &&
            (typeof event.expectedFingerprint !== "string" ||
              !/^[a-f0-9]{64}$/u.test(event.expectedFingerprint) ||
              event.confirmation !== "RETRY-REVIEWED-PROVIDER-VERIFICATION"))
        ) {
          throw new Error("D2CommunityRecoveryCommandRejected");
        }
        try {
          return retry
            ? await configuration.providerRecovery.retry(
                event.expectedFingerprint as string,
                exactDate(configuration.now()),
              )
            : await configuration.providerRecovery.inspect();
        } catch {
          // A driver error may retain bound identifiers: never propagate it to Lambda logs.
          throw new Error("D2CommunityRecoveryUnavailableOrSnapshotChanged");
        }
      }
      assertScheduledEvent(event, configuration.boundary);
      const now = exactDate(configuration.now());
      let jobs: ContributionProcessingRuntimeBatchMetrics;
      let trustDelivery: TrustDecisionDeliveryBatchMetrics;
      try {
        [jobs, trustDelivery] = await Promise.all([
          runJobsBatch(configuration.jobs.input, configuration.jobs.runtime),
          configuration.trustDelivery.runner.runBatch(
            configuration.trustDelivery.workerId,
            now,
            configuration.trustDelivery.limit,
          ),
        ]);
      } catch (error) {
        configuration.logger.info(
          d2CommunityEmf({ ScheduledBatchFailed: 1 }, now),
          "d2_community_scheduled_batch_failed",
        );
        throw error;
      }
      // After the batch, so a share recorded just now is reviewed in this run. Its decision goes out
      // with the next run's delivery. A failed review never fails work that is already done.
      const review = configuration.sourceReview
        ? await runSourceReview(
            configuration.sourceReview,
            () =>
              (context?.getRemainingTimeInMillis() ?? Number.POSITIVE_INFINITY) >=
              MINIMUM_REVIEW_MILLISECONDS,
          )
        : {};
      // Last, and only for postings already published, so it can hold nothing up.
      const departments = configuration.departmentChoice
        ? await runDepartmentChoice(
            configuration.departmentChoice,
            () =>
              (context?.getRemainingTimeInMillis() ?? Number.POSITIVE_INFINITY) >=
              MINIMUM_DEPARTMENT_MILLISECONDS,
          )
        : {};
      const skillsRead = configuration.jobSkills
        ? await runJobSkills(
            configuration.jobSkills,
            () =>
              (context?.getRemainingTimeInMillis() ?? Number.POSITIVE_INFINITY) >=
              MINIMUM_SKILLS_MILLISECONDS,
          )
        : {};
      configuration.logger.info(
        d2CommunityEmf(
          {
            ...review,
            ...departments,
            ...skillsRead,
            JobsClaimed: jobs.processing.claimed,
            JobsCompleted: jobs.processing.completed,
            JobsRetried: jobs.processing.retried,
            JobsDead: jobs.processing.dead,
            JobsParked: jobs.processing.parked,
            JobsDeliveryClaimed: jobs.delivery.claimed,
            JobsDeliveryPublished: jobs.delivery.published,
            JobsDeliveryRetried: jobs.delivery.retried,
            JobsDeliveryDead: jobs.delivery.dead,
            TrustDeliveryClaimed: trustDelivery.claimed,
            TrustDeliveryPublished: trustDelivery.published,
            TrustDeliveryRetried: trustDelivery.retried,
            TrustDeliveryDead: trustDelivery.dead,
            ScheduledBatchSucceeded: 1,
          },
          now,
        ),
        "d2_community_scheduled_batch",
      );
      return Object.freeze({ enabled: true, jobs, trustDelivery });
    },
    trustSignal,
  });
}

type D2CommunityLambdaHandlers = ReturnType<typeof createD2CommunityLambdaHandlers>;

/** Import-safe cold-start composition. A failed initialization is retryable on a later invoke. */
export function createLazyD2CommunityLambdaHandlers(
  initialize: () => Promise<D2CommunityLambdaConfiguration>,
): D2CommunityLambdaHandlers {
  let configured: D2CommunityLambdaHandlers | undefined;
  let initialization: Promise<D2CommunityLambdaHandlers> | undefined;
  const get = async (): Promise<D2CommunityLambdaHandlers> => {
    if (configured) return configured;
    initialization ??= initialize()
      .then((configuration) => createD2CommunityLambdaHandlers(configuration))
      .catch((error) => {
        initialization = undefined;
        throw error;
      });
    configured = await initialization;
    return configured;
  };
  return Object.freeze({
    scheduled: async (event: unknown, context?: Pick<Context, "getRemainingTimeInMillis">) =>
      (await get()).scheduled(event, context),
    trustSignal: async (event: unknown) => (await get()).trustSignal(event),
  });
}

// Importing the artifact performs no database, queue, secret, or provider work. The initializer
// returns the inert configuration unless D2_COMMUNITY_RUNTIME_ENABLED is exactly true.
// Structured settings arrive in the pinned settings file (ADR-065), read before the environment.
const runtimeHandlers = createLazyD2CommunityLambdaHandlers(async () => {
  applyLambdaSettingsFile();
  return createConfiguredD2CommunityLambdaConfiguration();
});
export const scheduled = runtimeHandlers.scheduled;

export function createLazyD2TrustSignalLambdaHandler(
  initialize: () => Promise<D2TrustSignalLambdaConfiguration>,
) {
  let configured: ReturnType<typeof createD2TrustSignalLambdaHandler> | undefined;
  let initialization: Promise<ReturnType<typeof createD2TrustSignalLambdaHandler>> | undefined;
  return async (event: unknown): Promise<SQSBatchResponse> => {
    if (!configured) {
      initialization ??= initialize()
        .then((configuration) => createD2TrustSignalLambdaHandler(configuration))
        .catch((error) => {
          initialization = undefined;
          throw error;
        });
      configured = await initialization;
    }
    return configured(event);
  };
}

export const trustSignal = createLazyD2TrustSignalLambdaHandler(async () => {
  applyLambdaSettingsFile();
  return createConfiguredD2TrustSignalLambdaConfiguration();
});
