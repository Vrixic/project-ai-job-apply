// @vitest-environment jsdom

import type { Application } from "@ai-job-apply/api-contracts";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MaterialReadyBar } from "./material-ready-bar";

let search = "";
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(search) }));

const ID = "018f92b0-4ad7-7b1d-8f44-000000000001";
const JOB = "018f92b0-4ad7-7b1d-8f44-000000000002";
const NOW = Date.parse("2027-01-01T12:00:00.000Z");
const MINUTE = 60_000;

const material = (minutesLeft: number, kind = "tailored_resume") => ({
  kind,
  generationId: `${kind}-1`,
  completedAtMs: NOW + (minutesLeft - 30) * MINUTE,
  expiresAtMs: NOW + minutesLeft * MINUTE,
});
const application = (overrides: Record<string, unknown> = {}, materials: unknown[] = []) =>
  ({
    id: ID,
    canonicalJobId: JOB,
    status: "review_required",
    attempts: [],
    currentPacket: { fields: [], artifactHashes: {}, temporaryMaterials: materials },
    ...overrides,
  }) as unknown as Application;
const preparing = () =>
  application({
    resumeGeneration: { state: "preparing", requestedAt: new Date(NOW).toISOString() },
  });

let container: HTMLDivElement;
let root: Root;
let current: Application;
let reads: string[];

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("NEXT_PUBLIC_NATIVE_MATERIAL_UI", "enabled");
  search = "";
  reads = [];
  window.sessionStorage.clear();
  window.localStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      reads.push(String(input));
      return String(input).endsWith("/search")
        ? Response.json({
            items: [current],
            jobs: [{ applicationId: ID, title: "Product Engineer", company: "Harbor Lane" }],
          })
        : Response.json(current);
    }),
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const render = () => act(async () => root.render(<MaterialReadyBar onDismissed={() => {}} />));
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const show = async () => {
  await render();
  await wait(1_500);
};
const bar = () => container.querySelector(".ready-bar");

describe("MaterialReadyBar", () => {
  it("follows what is being made and then names the job, the time left and the way there", async () => {
    current = preparing();
    await show();
    expect(bar()).toBeNull();
    current = application({}, [material(30)]);
    await wait(6_000);
    expect(bar()?.textContent).toContain("Resume ready: Product Engineer");
    expect(bar()?.textContent).toContain("Deleted in 30 min");
    expect(bar()?.querySelector("a")?.getAttribute("href")).toBe(`/jobs?job=${JOB}`);
    const settled = reads.length;
    await wait(5 * MINUTE);
    expect(reads).toHaveLength(settled);
    expect(bar()?.textContent).toContain("Deleted in 25 min");
  });

  it("goes away when the time is up", async () => {
    current = application({}, [material(1)]);
    await show();
    expect(bar()).not.toBeNull();
    await wait(MINUTE);
    expect(bar()).toBeNull();
  });

  it("stays hidden on that job's own page and looks again on leaving it", async () => {
    search = `job=${JOB}`;
    current = preparing();
    await show();
    await wait(30_000);
    expect(reads).toHaveLength(1);
    current = application({}, [material(20, "cover_letter")]);
    search = "";
    await render();
    await wait(0);
    expect(bar()?.textContent).toContain("Cover letter ready: Product Engineer");
  });

  it("stays dismissed", async () => {
    current = application({}, [material(20)]);
    await show();
    await act(async () => bar()?.querySelector("button")?.click());
    expect(bar()).toBeNull();
    act(() => root.unmount());
    root = createRoot(container);
    await show();
    expect(bar()).toBeNull();
  });

  it.each(["approved", "takeover", "reconciliation_required", "applied"])(
    "says nothing about an application that is %s",
    async (status) => {
      current = application({ status }, [material(20)]);
      await show();
      expect(bar()).toBeNull();
    },
  );

  it("stops asking about something that never finishes, and while the tab is hidden", async () => {
    current = preparing();
    await show();
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    const before = reads.length;
    await wait(30_000);
    expect(reads).toHaveLength(before);
    visibility.mockRestore();
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    await wait(10 * MINUTE);
    const after = reads.length;
    await wait(10 * MINUTE);
    expect(reads).toHaveLength(after);
  });
});
