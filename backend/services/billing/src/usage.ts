import type { EntitlementPlan } from "@ai-job-apply/domain";
import { EntitlementUnavailableError } from "./cache.js";
import type { EntitlementAuthorizer } from "./types.js";

/** AI features a plan allows a number of times a day (ADR-032 amendment 2026-12-01). */
export const meteredFeatures = Object.freeze(["narrative_answer", "choice_answer"] as const);
export type MeteredFeature = (typeof meteredFeatures)[number];

/**
 * How many times a day each plan may use each metered feature. Billing owns this table, like
 * `planLimits`; changing a value is a one-line change with a test. Both plans carry the limits the
 * features launched with until paid plans are decided.
 */
export const planDailyUsage: Readonly<
  Record<EntitlementPlan, Readonly<Record<MeteredFeature, number>>>
> = Object.freeze({
  free: Object.freeze({ narrative_answer: 60, choice_answer: 60 }),
  pro: Object.freeze({ narrative_answer: 60, choice_answer: 60 }),
});

/** Counts one use on a UTC day, atomically, unless the day's limit is already reached. */
export interface MeteredUsageStore {
  /** True when the use was counted; false when `limit` uses were already counted for that day. */
  takeMeteredUsage(input: {
    userId: string;
    feature: MeteredFeature;
    /** The UTC day, `YYYY-MM-DD`. */
    day: string;
    limit: number;
  }): Promise<boolean>;
}

/** For local runs and tests only: it does not survive a restart or span instances. */
export class InMemoryMeteredUsage implements MeteredUsageStore {
  private readonly counts = new Map<string, number>();

  async takeMeteredUsage(input: {
    userId: string;
    feature: MeteredFeature;
    day: string;
    limit: number;
  }): Promise<boolean> {
    const key = [input.userId, input.feature, input.day].join("|");
    const used = this.counts.get(key) ?? 0;
    if (used >= input.limit) return false;
    this.counts.set(key, used + 1);
    return true;
  }
}

export interface MeteredQuota {
  /** Zero when the use was counted; otherwise the seconds until the day's limit resets. */
  take(userId: string, feature: MeteredFeature): Promise<number>;
}

/**
 * The durable daily quota. The limit comes from the plan the candidate is evaluated on now, and the
 * count is taken in one atomic statement, so concurrent requests on any number of instances cannot
 * pass it together. It fails closed: when the entitlement or the store cannot answer, it throws
 * `EntitlementUnavailableError` and the caller refuses the request.
 */
export function createMeteredQuota(options: {
  entitlements: Pick<EntitlementAuthorizer, "evaluate">;
  usage: MeteredUsageStore;
  clock?: () => Date;
}): MeteredQuota {
  const clock = options.clock ?? (() => new Date());
  return {
    async take(userId, feature) {
      const now = clock();
      const at = now.getTime();
      if (!Number.isFinite(at)) throw new EntitlementUnavailableError();
      let counted: boolean;
      try {
        const evaluation = await options.entitlements.evaluate(userId, now);
        if (!evaluation.valid) throw new EntitlementUnavailableError();
        const limit = planDailyUsage[evaluation.plan]?.[feature];
        if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 0)
          throw new EntitlementUnavailableError();
        counted =
          limit > 0 &&
          (await options.usage.takeMeteredUsage({
            userId,
            feature,
            day: now.toISOString().slice(0, 10),
            limit,
          }));
      } catch {
        throw new EntitlementUnavailableError();
      }
      if (counted) return 0;
      const nextDay = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
      return Math.max(1, Math.ceil((nextDay - at) / 1000));
    },
  };
}
