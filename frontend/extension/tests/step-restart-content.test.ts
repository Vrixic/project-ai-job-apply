// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://synthetic.wd5.myworkdayjobs.com/en-US/Careers/job/Remote/Platform-Engineer_JR-0000001/apply"}
import { expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ stepped: vi.fn(), steps: {} as object | undefined }));
vi.mock("../lib/providers", () => ({
  fillProviderForUrl: () => ({ profile: () => ({}), inspect: vi.fn(), steps: mocks.steps }),
  applicationExecutionRegistry: {},
}));
vi.mock("../lib/stepped-run", () => ({ executeSteppedApplication: mocks.stepped }));
vi.mock("../lib/application-run", () => ({ executeApplication: mocks.stepped }));

type Options = { claim(): boolean; restarted?(): boolean };

it("lets another stepped run follow on the same page, one claim each, and takes a restart", async () => {
  type Listener = Parameters<typeof chrome.runtime.onMessage.addListener>[0];
  let listener: Listener | undefined;
  const sender = { id: "a".repeat(32) };
  vi.stubGlobal("chrome", {
    runtime: {
      id: sender.id,
      onMessage: { addListener: (value: Listener) => (listener = value) },
      sendMessage: vi.fn(),
    },
  });
  await import("../entrypoints/application-execution");
  const bytes = new TextEncoder().encode("%PDF-SYNTHETIC");
  const sha256 = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  const send = (message: unknown) =>
    new Promise<Record<string, unknown>>((resolve) => listener?.(message, sender, resolve));
  const command = () => ({
    schema: "application-execution-command.v1",
    nonce: "a".repeat(64),
    attemptId: "00000000-0000-7000-8000-000000000008",
    documentId: "00000000-0000-7000-8000-000000000007",
    employerUrl: location.href,
    packetHash: "b".repeat(64),
    formHash: "c".repeat(64),
    variantId: "synthetic-only",
    adapterVersion: "0.1.0",
    deadline: Date.now() + 30_000,
    fields: [
      { fieldKey: "contact.email", value: "synthetic@example.test", needsUserAction: false },
    ],
    files: [
      {
        kind: "tailored_resume",
        generationId: "00000000-0000-7000-8000-000000000004",
        format: "pdf",
        mediaType: "application/pdf",
        sha256,
        contentBase64: btoa("%PDF-SYNTHETIC"),
      },
    ],
  });
  const restart = { schema: "application-step-restart.v1" };
  expect(await send(restart)).toEqual({ restarting: false });
  const claims: boolean[] = [];
  const restarts: (boolean | undefined)[] = [];
  mocks.stepped.mockImplementation(async (options: Options) => {
    claims.push(options.claim(), options.claim());
    if (options.restarted) {
      restarts.push(options.restarted());
      expect(await send(restart)).toEqual({ restarting: true });
      restarts.push(options.restarted(), options.restarted());
    }
    return { kind: "challenge_required" };
  });
  for (let turn = 0; turn < 2; turn++)
    expect(await send(command())).toMatchObject({ result: { kind: "challenge_required" } });
  expect(claims).toEqual([true, false, true, false]);
  expect(restarts).toEqual([false, true, false, false, true, false]);

  // An application that may be submitted keeps its one run for the whole document.
  mocks.steps = undefined;
  await send(command());
  expect(await send(command())).toEqual({ error: "ApplicationExecutionUnavailable" });
  expect(mocks.stepped).toHaveBeenCalledTimes(3);
});
