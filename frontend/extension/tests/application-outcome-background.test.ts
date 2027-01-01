import { afterEach, beforeEach, expect, it, vi } from "vitest";

const executor = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock("../lib/application-executor", () => ({ executeApprovedApplication: executor.run }));
const held = vi.hoisted(() => ({ link: "", release: () => undefined, dispose: () => undefined }));
vi.mock("../lib/native-material-transfer", async (original) => {
  const actual = await original<typeof import("../lib/native-material-transfer")>();
  return {
    ...actual,
    createNativeMaterialTransfer: (
      ...options: Parameters<typeof actual.createNativeMaterialTransfer>
    ) => ({
      ...actual.createNativeMaterialTransfer(...options),
      // The files and the page a selection would hold; what a run does with them is not tested here.
      consumeSelected: (reviewLink: string) => ({
        files: [],
        signal: new AbortController().signal,
        selection: {
          reviewLink,
          tabId: 7,
          documentId: "document",
          employerUrl: "https://boards.greenhouse.io/synthetic/jobs/123",
          provider: "greenhouse",
        },
        release: held.release,
        dispose: held.dispose,
      }),
    }),
  };
});

import { AdapterRegistry } from "@ai-job-apply/ats-sdk/registry";
import { installNativeTransferBackground } from "../lib/native-transfer-background";
import { APP, LINK, WEB } from "./application-handoff-fixture";

let session: Map<string, unknown>;
let identityChanged: (changes: Record<string, unknown>, area: string) => void;
const made: ReturnType<typeof installNativeTransferBackground>[] = [];
const start = () => {
  const composition = installNativeTransferBackground({
    webOrigin: WEB,
    apiOrigin: "https://api.example.invalid",
    registry: new AdapterRegistry(),
    identity: async () => ({ accessToken: "synthetic", identityFence: "SIMULATED" }),
  });
  made.push(composition);
  return composition;
};
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

beforeEach(() => {
  session = new Map();
  executor.run.mockReset();
  const listen = { addListener: vi.fn(), removeListener: vi.fn() };
  vi.stubGlobal("chrome", {
    runtime: {
      id: "me",
      sendMessage: vi.fn(async () => undefined),
      onMessage: listen,
      onMessageExternal: listen,
      getPlatformInfo: vi.fn(async () => ({})),
    },
    tabs: {
      query: vi.fn(async () => []),
      get: vi.fn(async () => ({})),
      sendMessage: vi.fn(async () => undefined),
      onUpdated: listen,
      onRemoved: listen,
    },
    storage: {
      session: {
        get: vi.fn(async (key: string) => (session.has(key) ? { [key]: session.get(key) } : {})),
        set: vi.fn(async (values: Record<string, unknown>) => {
          for (const [key, value] of Object.entries(values)) session.set(key, value);
        }),
        remove: vi.fn(async (key: string) => void session.delete(key)),
      },
      onChanged: {
        addListener: (listener: typeof identityChanged) => {
          identityChanged = listener;
        },
      },
    },
    scripting: { executeScript: vi.fn(async () => []) },
  });
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Network forbidden in this test")));
});
afterEach(() => {
  for (const composition of made.splice(0)) composition.clear();
  vi.unstubAllGlobals();
});

it("marks the application before anything can be submitted, also for a worker started again", async () => {
  let finish: (value: unknown) => void = () => undefined;
  executor.run.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
  const first = start();
  const run = first.apply(LINK);
  await flush();
  expect(executor.run).toHaveBeenCalledTimes(1);
  expect(await first.pendingIntent()).toMatchObject({ reviewLink: LINK, outcome: "running" });
  // The browser stopped the worker in the middle of it: nobody knows how it ended.
  expect(await start().pendingIntent()).toMatchObject({ reviewLink: LINK, outcome: "unknown" });
  finish({ ok: true, outcome: "confirmed" });
  await run;
  expect(await first.pendingIntent()).toMatchObject({ outcome: "submitted" });
});

it.each([
  ["submitted", { ok: true, outcome: "confirmed" }],
  ["unknown", { ok: true, result: "failed", submitPressed: true }],
  ["unknown", { ok: false, outcome: "unknown", stage: "attempt-recheck" }],
])("remembers %s after the run", async (outcome, result) => {
  executor.run.mockResolvedValue(result);
  const composition = start();
  await composition.apply(LINK);
  expect(await composition.pendingIntent()).toMatchObject({ reviewLink: LINK, outcome });
});

it.each([
  ["a page that was not ready", false, { ok: false, stage: "page-not-ready" }],
  ["a fill", true, { ok: true, result: "challenge_required", submitPressed: false }],
])("says nothing of %s", async (_name, fillOnly, result) => {
  executor.run.mockResolvedValue(result);
  const composition = start();
  await composition.apply(LINK, fillOnly);
  expect(await composition.pendingIntent()).not.toHaveProperty("outcome");
});

it("is told when the employer confirms what the candidate submitted, and only for that application", async () => {
  executor.run.mockResolvedValue({ ok: true, result: "challenge_required", submitPressed: false });
  const composition = start();
  await composition.apply(LINK, true);
  composition.confirmed("00000000-0000-7000-8000-0000000000ff");
  await flush();
  expect(await composition.pendingIntent()).not.toHaveProperty("outcome");
  composition.confirmed(APP);
  await flush();
  expect(await composition.pendingIntent()).toMatchObject({ outcome: "submitted" });
});

it("forgets it when the account changes, also when the run ends after that", async () => {
  let finish: (value: unknown) => void = () => undefined;
  executor.run.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
  const composition = start();
  const run = composition.apply(LINK).catch(() => undefined);
  await flush();
  identityChanged(
    { auth0Session: { oldValue: { identityFence: "A" }, newValue: { identityFence: "B" } } },
    "session",
  );
  composition.clear();
  finish({ ok: true, outcome: "confirmed" });
  await run;
  await flush();
  expect(await composition.pendingIntent()).not.toHaveProperty("outcome");
  expect(session.has("applicationOutcome")).toBe(false);
});
