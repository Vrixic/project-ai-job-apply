import { describe, expect, it } from "vitest";
import { EntitlementUnavailableError } from "./cache.js";
import { evaluateEntitlement } from "./evaluator.js";
import type { EntitlementEvaluation } from "./types.js";
import {
  createMeteredQuota,
  InMemoryMeteredUsage,
  type MeteredUsageStore,
  meteredFeatures,
  planDailyUsage,
} from "./usage.js";

const USER = "00000000-0000-7000-8000-000000000001";
const OTHER = "00000000-0000-7000-8000-000000000002";
const NOON = new Date("2026-12-01T12:00:00.000Z");
const free = (userId: string, now: Date): EntitlementEvaluation =>
  evaluateEntitlement({ userId, version: 0, plan: "free" }, now);

describe("metered AI usage (ADR-032 amendment 2026-12-01)", () => {
  it("gives every plan a whole, positive daily limit for every metered feature", () => {
    for (const plan of ["free", "pro"] as const)
      for (const feature of meteredFeatures) {
        const limit = planDailyUsage[plan][feature];
        expect(Number.isSafeInteger(limit) && limit > 0, `${plan} ${feature}`).toBe(true);
      }
    expect(Object.isFrozen(planDailyUsage) && Object.isFrozen(planDailyUsage.free)).toBe(true);
  });

  it("counts up to the plan's limit, then says when the day resets", async () => {
    let now = NOON;
    const quota = createMeteredQuota({
      entitlements: { evaluate: async (userId, at) => free(userId, at) },
      usage: new InMemoryMeteredUsage(),
      clock: () => now,
    });
    const limit = planDailyUsage.free.narrative_answer;
    for (let use = 0; use < limit; use++)
      expect(await quota.take(USER, "narrative_answer")).toBe(0);
    // Twelve hours to the next UTC day.
    expect(await quota.take(USER, "narrative_answer")).toBe(12 * 60 * 60);
    // Another feature and another candidate have their own counts.
    expect(await quota.take(USER, "choice_answer")).toBe(0);
    expect(await quota.take(OTHER, "narrative_answer")).toBe(0);
    // A new day starts a new count.
    now = new Date("2026-12-02T00:00:01.000Z");
    expect(await quota.take(USER, "narrative_answer")).toBe(0);
  });

  it("asks the store with the evaluated plan's limit and the UTC day", async () => {
    const asked: unknown[] = [];
    const usage: MeteredUsageStore = {
      takeMeteredUsage: async (input) => {
        asked.push(input);
        return true;
      },
    };
    const quota = createMeteredQuota({
      entitlements: { evaluate: async (userId, at) => free(userId, at) },
      usage,
      clock: () => new Date("2026-12-01T23:59:59.999Z"),
    });
    await quota.take(USER, "choice_answer");
    expect(asked).toEqual([
      {
        userId: USER,
        feature: "choice_answer",
        day: "2026-12-01",
        limit: planDailyUsage.free.choice_answer,
      },
    ]);
  });

  it("fails closed when the entitlement or the store cannot answer", async () => {
    const usage = new InMemoryMeteredUsage();
    const broken: MeteredUsageStore = {
      takeMeteredUsage: async () => {
        throw new Error("database unavailable");
      },
    };
    for (const quota of [
      createMeteredQuota({
        entitlements: {
          evaluate: async () => ({ valid: false, reason: "invalid_schedule", grants: [] }),
        },
        usage,
        clock: () => NOON,
      }),
      createMeteredQuota({
        entitlements: {
          evaluate: async () => {
            throw new Error("entitlements unavailable");
          },
        },
        usage,
        clock: () => NOON,
      }),
      createMeteredQuota({
        entitlements: { evaluate: async (userId, at) => free(userId, at) },
        usage: broken,
        clock: () => NOON,
      }),
      createMeteredQuota({
        entitlements: { evaluate: async (userId, at) => free(userId, at) },
        usage,
        clock: () => new Date(Number.NaN),
      }),
    ])
      await expect(quota.take(USER, "narrative_answer")).rejects.toBeInstanceOf(
        EntitlementUnavailableError,
      );
  });
});
