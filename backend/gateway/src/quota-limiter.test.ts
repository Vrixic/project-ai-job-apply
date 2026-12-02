import { describe, expect, it, vi } from "vitest";
import { memoryNarrativeLimiter, quotaLimiter } from "./narrative-answers.js";

const USER = "00000000-0000-7000-8000-000000000001";

describe("quotaLimiter (ADR-032 amendment 2026-12-01)", () => {
  it("stops a burst in memory without asking the durable quota", async () => {
    const quota = vi.fn(async () => 0);
    const limiter = quotaLimiter(
      memoryNarrativeLimiter({ perMinute: 2, perDay: 100, clock: () => 1_000 }),
      quota,
    );
    expect(await limiter.take(USER)).toBe(0);
    expect(await limiter.take(USER)).toBe(0);
    expect(await limiter.take(USER)).toBeGreaterThan(0);
    expect(quota).toHaveBeenCalledTimes(2);
  });

  it("returns the durable quota's wait once the day's limit is reached", async () => {
    const limiter = quotaLimiter(
      memoryNarrativeLimiter({ perMinute: 10, perDay: 100, clock: () => 1_000 }),
      async () => 3_600,
    );
    expect(await limiter.take(USER)).toBe(3_600);
  });

  it("does not allow by default when the durable quota cannot answer", async () => {
    const limiter = quotaLimiter(
      memoryNarrativeLimiter({ perMinute: 10, perDay: 100, clock: () => 1_000 }),
      async () => {
        throw new Error("entitlement unavailable");
      },
    );
    await expect(limiter.take(USER)).rejects.toThrow();
  });
});
