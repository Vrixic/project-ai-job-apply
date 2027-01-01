// @vitest-environment jsdom

import type { Application, CanonicalJobDetail } from "@ai-job-apply/api-contracts";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APPLICATIONS_CHANGED_EVENT } from "../lib/applications-client";
import { AppliedJobsPanel } from "./applied-jobs-panel";

const APP_1 = "00000000-0000-7000-8000-000000000001";
const APP_2 = "00000000-0000-7000-8000-000000000002";
const JOB_1 = "00000000-0000-7000-8000-000000000011";
const JOB_2 = "00000000-0000-7000-8000-000000000012";
const AT = "2026-09-18T12:00:00.000Z";
const CONFIRMED_AT = "2026-09-20T09:00:00.000Z";

function application(overrides: Partial<Application> = {}): Application {
  return {
    id: APP_1,
    canonicalJobId: JOB_1,
    status: "applied",
    revision: 3,
    currentAction: "none",
    attempts: [
      {
        id: "00000000-0000-7000-8000-000000000021",
        sequence: 1,
        status: "confirmed",
        adapterId: "manual",
        adapterVersion: "none",
        startedAt: AT,
        confirmation: { kind: "user_attested", observedAt: CONFIRMED_AT },
      },
    ],
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  } as Application;
}

function jobDetail(overrides: Partial<CanonicalJobDetail> = {}): CanonicalJobDetail {
  return {
    id: JOB_1,
    company: { id: "00000000-0000-7000-8000-000000000031", name: "Atticus" },
    title: "Fullstack Engineer",
    locations: ["Remote"],
    description: "Build the tools.",
    status: "active",
    firstObservedAt: AT,
    lastVerifiedAt: AT,
    expiresAt: AT,
    sources: [
      {
        provider: "greenhouse",
        provenance: "authorized_fixture",
        canonicalUrl: "https://boards.example.test/jobs/1",
        firstObservedAt: AT,
        lastVerifiedAt: AT,
      },
    ],
    ...overrides,
  } as unknown as CanonicalJobDetail;
}

const respond = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function flush() {
  await act(async () => {
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
  });
}

describe("AppliedJobsPanel", () => {
  it("refreshes confirmed history after submission without reloading the page", async () => {
    let confirmed = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).endsWith("/search")
          ? respond({ items: confirmed ? [application()] : [] })
          : respond(jobDetail()),
      ),
    );
    act(() => root.render(<AppliedJobsPanel authenticated />));
    await flush();
    expect(container.textContent).toContain("No applications yet");
    confirmed = true;
    act(() => window.dispatchEvent(new Event(APPLICATIONS_CHANGED_EVENT)));
    await flush();
    expect(container.textContent).toContain("Fullstack Engineer");
  });
  it("reports incomplete history when the upstream cursor loops", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => respond({ items: [application()], nextCursor: "same-page" })),
    );
    act(() => root.render(<AppliedJobsPanel authenticated />));
    await flush();
    expect(container.textContent).toContain("Your applications could not be loaded");
    expect(container.textContent).not.toContain("No applications yet");
  });
  it("renders nothing when unauthenticated", () => {
    act(() => root.render(<AppliedJobsPanel authenticated={false} />));
    expect(container.textContent).toBe("");
  });

  it("shows how an empty list fills up", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => respond({ items: [] })),
    );
    act(() => root.render(<AppliedJobsPanel authenticated />));
    await flush();
    expect(container.textContent).toContain("No applications yet");
  });

  const renderList = async (items: Application[], jobs: unknown[] = []) => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) => respond({ items, jobs }));
    vi.stubGlobal("fetch", fetchMock);
    act(() => root.render(<AppliedJobsPanel authenticated />));
    await flush();
    return fetchMock;
  };
  const numbered = (n: number, overrides: Partial<Application>) =>
    application({
      id: `00000000-0000-7000-8000-0000000001${n}0`,
      canonicalJobId: `00000000-0000-7000-8000-0000000002${n}0`,
      attempts: [],
      ...overrides,
    });
  const copyOf = (entry: Application, title: string) => ({
    applicationId: entry.id,
    title,
    company: "Harbor Lane",
  });

  it("splits what is in progress from what is submitted, asking only whether an open posting still exists", async () => {
    const ready = numbered(1, { status: "review_required", currentAction: "review_and_approve" });
    const unsure = numbered(2, {
      status: "reconciliation_required",
      currentAction: "confirm_submission_status",
    });
    const cancelled = numbered(3, { status: "cancelled" });
    const done = application();
    const fetchMock = await renderList(
      [ready, cancelled, unsure, done],
      [
        copyOf(ready, "Design Systems Lead"),
        copyOf(unsure, "Product Engineer"),
        copyOf(cancelled, "Cancelled Role"),
        copyOf(done, "Data Analyst"),
      ],
    );
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
      "/api/platform/applications/search",
      `/api/platform/jobs/${ready.canonicalJobId}`,
    ]);
    expect(Array.from(container.querySelectorAll("h2"), (entry) => entry.textContent)).toEqual([
      "Applications",
      "In progress (2)",
      "Submitted (1)",
    ]);
    // What only the candidate can settle comes first; a cancelled application is not listed.
    expect(Array.from(container.querySelectorAll("h3"), (entry) => entry.textContent)).toEqual([
      "Product Engineer",
      "Design Systems Lead",
      "Data Analyst",
    ]);
    const [first, , last] = Array.from(container.querySelectorAll("li"));
    expect(first?.textContent).toContain("Did you submit it?");
    const answer = first?.querySelector(".job-row-action a");
    expect(answer?.textContent).toBe("Answer");
    expect(answer?.getAttribute("href")).toBe(`/jobs?job=${unsure.canonicalJobId}`);
    expect(last?.textContent).toContain("Submitted Sep 20");
    expect(last?.querySelector(".job-row-action")).toBeNull();
  });

  it("reads the posting only for an application that carries no name", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
      String(input).endsWith("/search")
        ? respond({
            items: [application(), application({ id: APP_2, canonicalJobId: JOB_2 })],
            jobs: [{ applicationId: APP_2, title: "Data Analyst", company: "Maple Transit" }],
          })
        : respond(jobDetail()),
    );
    vi.stubGlobal("fetch", fetchMock);
    act(() => root.render(<AppliedJobsPanel authenticated />));
    await flush();
    expect(container.textContent).toContain("Fullstack Engineer");
    expect(container.textContent).toContain("Data Analyst");
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
      "/api/platform/applications/search",
      `/api/platform/jobs/${JOB_1}`,
    ]);
  });

  it("keeps the list when a later read fails, and offers to try again", async () => {
    let fail = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        fail
          ? respond({ code: "applications_unavailable" }, 503)
          : respond({
              items: [application()],
              jobs: [{ applicationId: APP_1, title: "Data Analyst", company: "Maple Transit" }],
            }),
      ),
    );
    act(() => root.render(<AppliedJobsPanel authenticated />));
    await flush();
    fail = true;
    act(() => window.dispatchEvent(new Event(APPLICATIONS_CHANGED_EVENT)));
    await flush();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("could not be loaded");
    expect(container.textContent).toContain("Data Analyst");
    fail = false;
    await act(async () => container.querySelector("button")?.click());
    await flush();
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("shows a fixed message when the applied job's posting can no longer be read", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/api/platform/applications/search")) {
          return respond({ items: [application()] });
        }
        return respond({ code: "not_found" }, 404);
      }),
    );
    act(() => root.render(<AppliedJobsPanel authenticated />));
    await flush();
    expect(container.textContent).toContain("Posting no longer available");
    expect(container.textContent).toContain("This job can no longer be viewed.");
  });

  it.each([
    { status: "reconciliation_required" },
    { status: "approved", currentAction: "ready_to_submit" },
    { status: "approved", currentAction: "re_review" },
    { status: "approved", currentAction: "re_review", packetAvailability: "withheld" },
  ] as Partial<Application>[])(
    "still leads to the question whether it was submitted when the posting is gone: %o",
    async (state) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL) =>
          String(input).endsWith("/api/platform/applications/search")
            ? respond({ items: [application({ ...state, attempts: [] })] })
            : respond({ code: "not_found" }, 404),
        ),
      );
      act(() => root.render(<AppliedJobsPanel authenticated />));
      await flush();
      expect(container.querySelector(`a.button-link[href="/jobs?job=${JOB_1}"]`)?.textContent).toBe(
        "Answer",
      );
      expect(container.textContent).toContain("Did you submit it?");
      expect(container.querySelector("[data-remove]")).toBeNull();
    },
  );

  it("lists an unfinished application apart, with nothing to press, once its posting is gone", async () => {
    const kept = numbered(1, { status: "review_required", currentAction: "review_and_approve" });
    const lost = numbered(2, { status: "review_required", currentAction: "review_and_approve" });
    const unknown = numbered(3, { status: "review_required", currentAction: "review_and_approve" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/search"))
          return respond({
            items: [lost, kept, unknown],
            jobs: [
              copyOf(lost, "Backend Engineer"),
              copyOf(kept, "Data Analyst"),
              copyOf(unknown, "Product Engineer"),
            ],
          });
        if (url.endsWith(lost.canonicalJobId)) return respond({ code: "not_found" }, 404);
        return url.endsWith(unknown.canonicalJobId)
          ? respond({ code: "jobs_unavailable" }, 503)
          : respond(jobDetail());
      }),
    );
    act(() => root.render(<AppliedJobsPanel authenticated />));
    await flush();
    await flush();
    const open = container.querySelector('ol[aria-label="In progress"]');
    expect(open?.querySelectorAll("li")).toHaveLength(2);
    expect(open?.textContent).not.toContain("Backend Engineer");
    expect(open?.textContent).toContain("Product Engineer");
    const closed = container.querySelector('ol[aria-label="Posting gone"]');
    expect(closed?.textContent).toContain("Backend Engineer");
    expect(closed?.querySelector("a")).toBeNull();
    expect(container.textContent).toContain("Posting gone (1)");
  });

  describe("removing an application", () => {
    const open = (n: number, overrides: Partial<Application> = {}) =>
      numbered(n, { status: "review_required", currentAction: "review_and_approve", ...overrides });
    const press = (element: Element | null | undefined) =>
      act(async () => {
        (element as HTMLElement).click();
        for (let index = 0; index < 30; index += 1) await Promise.resolve();
      });
    const button = (name: string) =>
      Array.from(container.querySelectorAll("button")).find(
        (entry) => entry.textContent === name || entry.getAttribute("aria-label") === name,
      );
    /** `gone`: every posting is gone. `refuse`: what the server says to a cancel, by application. */
    const serve = (
      entries: Application[],
      { gone = false, refuse = {} }: { gone?: boolean; refuse?: Record<string, string> } = {},
    ) => {
      const cancelled = new Set<string>();
      const cancels: { id: string; body: unknown; key: string | null }[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url.endsWith("/search"))
            return respond({
              items: entries.filter(({ id }) => !cancelled.has(id)),
              jobs: entries.map((entry, index) => copyOf(entry, `Role ${index + 1}`)),
            });
          if (!url.endsWith("/cancel"))
            return gone ? respond({ code: "not_found" }, 404) : respond(jobDetail());
          const id = url.split("/").at(-2) as string;
          cancels.push({
            id,
            body: JSON.parse(String(init?.body)),
            key: new Headers(init?.headers).get("idempotency-key"),
          });
          const code = refuse[id];
          if (code) return respond({ code }, 409);
          cancelled.add(id);
          return respond({ ...entries.find((entry) => entry.id === id), status: "cancelled" });
        }),
      );
      return cancels;
    };
    const show = async () => {
      act(() => root.render(<AppliedJobsPanel authenticated />));
      await flush();
      await flush();
    };

    it("asks once, names the revision that was shown, and drops the row", async () => {
      const entry = open(1, { revision: 7 });
      const cancels = serve([entry]);
      await show();
      await press(button("Remove: Role 1"));
      expect(cancels).toHaveLength(0);
      expect(container.textContent).toContain("Remove your application for Role 1?");
      expect(document.activeElement).toBe(button("Keep it"));
      await press(button("Keep it"));
      expect(document.activeElement).toBe(button("Remove: Role 1"));
      await press(button("Remove: Role 1"));
      await press(button("Yes, remove it"));
      expect(cancels).toEqual([
        { id: entry.id, body: { expectedRevision: 7 }, key: `web-cancel-7-${entry.id}` },
      ]);
      expect(container.textContent).toContain("Application removed.");
      expect(container.querySelectorAll("li")).toHaveLength(0);
      expect(document.activeElement?.textContent).toBe("Applications");
    });

    it("never offers it while an application may have been sent, or once it was submitted", async () => {
      serve([
        open(1, { status: "reconciliation_required" }),
        open(2, { status: "takeover" }),
        open(3, { status: "approved", currentAction: "ready_to_submit" }),
        open(4, { status: "approved", currentAction: "re_review" }),
        application(),
      ]);
      await show();
      expect(container.querySelectorAll("li")).toHaveLength(5);
      expect(container.querySelector("[data-remove]")).toBeNull();
    });

    it("keeps the row and says why in plain words when the server refuses", async () => {
      const entry = open(1);
      serve([entry], { refuse: { [entry.id]: "application_state_conflict" } });
      await show();
      await press(button("Remove: Role 1"));
      await press(button("Yes, remove it"));
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(
        "It may have been sent, so it stays.",
      );
      expect(container.querySelectorAll("li")).toHaveLength(1);
    });

    it("removes all whose job is gone, skipping one that may have been sent, and counts honestly", async () => {
      const first = open(1);
      const second = open(2);
      const pressed = open(3, { status: "approved", currentAction: "re_review" });
      const cancels = serve([first, second, pressed], {
        gone: true,
        refuse: { [second.id]: "application_revision_conflict" },
      });
      await show();
      expect(container.textContent).toContain("Posting gone (2)");
      await press(button("Remove all 2"));
      await press(button("Yes, remove them"));
      expect(cancels.map(({ id }) => id)).toEqual([first.id, second.id]);
      expect(container.querySelector('[role="alert"]')?.textContent).toContain("1 of 2 removed.");
      expect(container.textContent).toContain("Posting gone (1)");
      expect(container.querySelector('ol[aria-label="In progress"]')?.textContent).toContain(
        "Role 3",
      );
    });
  });

  it("names the job from the application's own copy when its posting is gone", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).endsWith("/search")
          ? respond({
              items: [application(), application({ id: APP_2, canonicalJobId: JOB_2 })],
              jobs: [{ applicationId: APP_1, title: "Platform Engineer", company: "Meridian" }],
            })
          : respond({ code: "not_found" }, 404),
      ),
    );
    act(() => root.render(<AppliedJobsPanel authenticated />));
    await flush();
    const [named, unnamed] = Array.from(container.querySelectorAll("li"), (row) => row.textContent);
    expect(named).toContain("Platform Engineer");
    expect(named).toContain("Meridian");
    expect(unnamed).toContain("Posting no longer available");
    expect(unnamed).toContain("This job can no longer be viewed.");
    expect(container.querySelectorAll("a")).toHaveLength(1);
  });

  it("follows nextCursor to collect every confirmed application", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/platform/applications/search")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { cursor?: string };
        if (!body.cursor) {
          return respond({
            items: [application({ id: APP_1, canonicalJobId: JOB_1 })],
            nextCursor: "page-2",
          });
        }
        return respond({ items: [application({ id: APP_2, canonicalJobId: JOB_2 })] });
      }
      return respond(jobDetail());
    });
    vi.stubGlobal("fetch", fetchMock);

    act(() => root.render(<AppliedJobsPanel authenticated />));
    await flush();

    expect(container.querySelectorAll("li")).toHaveLength(2);
  });
});
