import { describe, expect, it, vi } from "vitest";
import {
  createNativeMemorySession,
  type NativeMemorySessionOptions,
  nativeMaterialLifetime,
} from "./native-memory-session.js";

describe("native material process admission", () => {
  it("defaults off before kernel/evidence/control access", () => {
    const shortenBoot = vi.fn();
    const options = { kernel: { shortenBoot } } as unknown as NativeMemorySessionOptions;
    expect(() => createNativeMemorySession(options)).toThrow("NativeMemorySessionUnavailable");
    expect(shortenBoot).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform === "linux")(
    "rejects an enabled session outside Linux before kernel access",
    () => {
      const shortenBoot = vi.fn();
      const options = {
        enabled: () => true,
        kernel: { shortenBoot },
      } as unknown as NativeMemorySessionOptions;
      expect(() => createNativeMemorySession(options)).toThrow("NativeMemorySessionUnavailable");
      expect(shortenBoot).not.toHaveBeenCalled();
    },
  );
});

describe("a cover letter ends with its resume", () => {
  const MINUTE = 60_000;
  it("keeps the full 30 minutes when no resume is open or the resume lasts longer", () => {
    expect(nativeMaterialLifetime(30 * MINUTE, 1_000, undefined)).toBe(30 * MINUTE);
    expect(nativeMaterialLifetime(30 * MINUTE, 1_000, 1_000 + 45 * MINUTE)).toBe(30 * MINUTE);
  });
  it("ends when the resume ends, and leaves nothing when the resume is already over", () => {
    expect(nativeMaterialLifetime(30 * MINUTE, 1_000, 1_000 + 12 * MINUTE)).toBe(12 * MINUTE);
    expect(nativeMaterialLifetime(30 * MINUTE, 1_000, 500)).toBe(0);
    expect(nativeMaterialLifetime(30 * MINUTE, 1_000, Number.NaN)).toBe(0);
  });
});
