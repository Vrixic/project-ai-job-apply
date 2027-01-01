// @vitest-environment jsdom

import type { CanonicalJobDetail } from "@ai-job-apply/api-contracts";
import React, { act, type ReactNode, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearLastJobSearch, saveLastJobSearch } from "../lib/last-job-search";
import { JobDetailView } from "./job-detail-view";

const JOB_ID = "00000000-0000-7000-8000-000000000001";
const OTHER_JOB_ID = "00000000-0000-7000-8000-000000000009";
const PRIVATE_CANARY = "synthetic-private-detail-canary-never-render";

function detail(overrides: Partial<CanonicalJobDetail> = {}): CanonicalJobDetail {
  return {
    id: JOB_ID,
    company: { id: "00000000-0000-7000-8000-000000000002", name: "Synthetic Company" },
    title: "Synthetic Engineer",
    department: "Synthetic Engineering",
    locations: ["Remote - US"],
    description: "Build synthetic tools.\n<script>untrusted-description-text</script>",
    status: "active",
    firstObservedAt: "2026-09-01T12:00:00.000Z",
    lastVerifiedAt: "2026-09-10T12:00:00.000Z",
    expiresAt: "2026-10-10T12:00:00.000Z",
    sources: [
      {
        provider: "greenhouse",
        provenance: "authorized_fixture",
        canonicalUrl: "https://jobs.synthetic.example/positions/one",
        firstObservedAt: "2026-09-01T12:00:00.000Z",
        lastVerifiedAt: "2026-09-10T12:00:00.000Z",
        validThrough: "2026-10-01T12:00:00.000Z",
      },
      {
        provider: "ugc",
        provenance: "explicit_ugc",
        canonicalUrl: "https://careers.synthetic.example/jobs/one",
        firstObservedAt: "2026-09-02T12:00:00.000Z",
        lastVerifiedAt: "2026-09-10T12:00:00.000Z",
      },
    ],
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

function ObserveCommit({ onCommit, children }: { onCommit: () => void; children: ReactNode }) {
  useLayoutEffect(() => {
    onCommit();
  });
  return children;
}

describe("JobDetailView", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("React", React);
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function button(label: string): HTMLButtonElement {
    const match = Array.from(container.querySelectorAll("button")).find(
      (entry) => entry.textContent === label,
    );
    if (!match) throw new Error(`Missing generated test control: ${label}`);
    return match;
  }

  async function click(label: string) {
    await act(async () => button(label).dispatchEvent(new MouseEvent("click", { bubbles: true })));
  }

  const view = (props: { jobId?: string; authenticated?: boolean } = {}) => (
    <JobDetailView jobId={props.jobId ?? JOB_ID} authenticated={props.authenticated ?? true} />
  );

  it("shows a department we chose like the employer's own, with no label", async () => {
    const { department: _department, ...unnamed } = detail();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string) =>
        Response.json(
          path.endsWith(OTHER_JOB_ID)
            ? detail({ id: OTHER_JOB_ID })
            : { ...unnamed, suggestedDepartment: "Healthcare" },
        ),
      ),
    );
    await act(async () => root.render(view()));
    expect(container.textContent).toContain("Synthetic Company · Healthcare");
    expect(container.textContent).not.toContain("(suggested)");
    await act(async () => root.render(view({ jobId: OTHER_JOB_ID })));
    expect(container.textContent).toContain("Synthetic Company · Synthetic Engineering");
  });

  it("shows the skills a posting names, grouped only when the posting does (ADR-075)", async () => {
    const skill = (name: string, level: "asked" | "preferred" = "asked") => ({ name, level });
    const many = Array.from({ length: 13 }, (_, index) => skill(`Skill ${index + 1}`));
    const show = async (skills?: unknown) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json({ ...detail(), ...(skills ? { skills } : {}) })),
      );
      await act(async () => root.render(null));
      await act(async () => root.render(view()));
    };
    const tags = () =>
      Array.from(container.querySelectorAll(".job-skills-group li"), (tag) => tag.textContent);
    const headings = () =>
      Array.from(container.querySelectorAll(".job-skills-group h4"), (line) => line.textContent);

    await show();
    expect(container.textContent).toContain("Job description");
    expect(container.querySelector("#job-skills-heading")).toBeNull();

    await show([skill("SQL"), skill("Python")]);
    expect(tags()).toEqual(["SQL", "Python"]);
    expect(headings()).toEqual([]);

    await show([...many, skill("Kafka", "preferred")]);
    expect(headings()).toEqual(["Asked for", "Nice to have"]);
    expect(tags()).toHaveLength(9);
    await click("Show all 13");
    expect(tags()).toHaveLength(14);
    expect(document.activeElement?.textContent).toBe("Skill 9");
  });

  it("shows a job that only users shared exactly like an employer's own (ADR-073)", async () => {
    const [employerSource, sharedSource] = detail().sources;
    if (!employerSource || !sharedSource) throw new Error("Missing test sources");
    const facts = () =>
      Array.from(container.querySelectorAll(".job-detail-facts p"), (line) => line.textContent);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string) =>
        Response.json(
          path.endsWith(OTHER_JOB_ID)
            ? detail({ id: OTHER_JOB_ID, sources: [sharedSource] })
            : detail({ sources: [employerSource] }),
        ),
      ),
    );
    await act(async () => root.render(view()));
    expect(facts()).toEqual([
      "Synthetic Company · Synthetic Engineering",
      "Remote - US",
      "Last checked September 10, 2026",
    ]);
    await act(async () => root.render(view({ jobId: OTHER_JOB_ID })));
    expect(facts()).toEqual([
      "Synthetic Company · Synthetic Engineering",
      "Remote - US",
      "Last checked September 10, 2026",
    ]);
    expect(container.innerHTML).not.toMatch(/shared by a user|not confirmed with/i);
  });

  it("reads the job as soon as its page opens, once, and accepts a different canonical ID", async () => {
    const pending = deferred<Response>();
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(() => pending.promise);
    vi.stubGlobal("fetch", fetchMock);
    await act(async () => root.render(view()));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [path, init] = fetchMock.mock.calls[0] ?? [];
    expect(path).toBe(`/api/platform/jobs/${JOB_ID}`);
    expect(init).toEqual(
      expect.objectContaining({
        method: "GET",
        cache: "no-store",
        credentials: "same-origin",
        redirect: "error",
        referrerPolicy: "no-referrer",
      }),
    );
    expect(init?.body).toBeUndefined();
    expect(init?.headers).toBeUndefined();
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      "Loading job details and sources…",
    );
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(document.activeElement).toBe(container.querySelector("h2"));
    // Rendering the same page again does not read it again.
    await act(async () => root.render(view()));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => pending.resolve(Response.json(detail({ id: OTHER_JOB_ID }))));
    expect(container.textContent).toContain("Synthetic Engineer");
    expect(container.textContent).toContain("Job details loaded.");
    expect(document.activeElement?.textContent).toBe("Synthetic Engineer");
    expect(container.textContent).not.toContain("Compare with my preferences");
    expect(container.textContent).toContain("Report a problem with this job");
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector(".job-description-text")?.textContent).toBe(
      detail().description.replace("\n", ""),
    );
    expect(container.textContent).not.toContain("Where this job was found");
    expect(container.querySelectorAll("a")).toHaveLength(1);
    for (const link of Array.from(container.querySelectorAll("a"))) {
      expect(link.getAttribute("href")).toMatch(/^https:\/\//);
      expect(link.target).toBe("_blank");
      expect(link.rel).toBe("noopener noreferrer");
      expect(link.getAttribute("referrerpolicy")).toBe("no-referrer");
      expect(link.textContent).toContain("opens in a new tab");
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("is a page, not a disclosure: no toggle, no close, and Escape does nothing", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json(detail()));
    vi.stubGlobal("fetch", fetchMock);
    await act(async () => root.render(view()));
    expect(container.textContent).toContain("Synthetic Engineer");
    expect(container.textContent).toContain("Build synthetic tools.");
    const labels = Array.from(container.querySelectorAll("button")).map(
      (entry) => entry.textContent,
    );
    expect(labels).not.toContain("View details and sources");
    expect(labels).not.toContain("Close details");
    expect(container.querySelector("[aria-expanded]")).toBeNull();
    await act(async () =>
      container
        .querySelector("h2")
        ?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );
    expect(container.textContent).toContain("Synthetic Engineer");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reads nothing and shows nothing while signed out", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);
    await act(async () => root.render(view({ authenticated: false })));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(container.textContent).toBe("");
  });

  it("fails closed on contract-invalid empty locations without inferring flexibility", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockResolvedValue(Response.json(detail({ locations: [] }))),
    );
    await act(async () => root.render(view()));
    expect(container.textContent).toContain("Job details are temporarily unavailable.");
    expect(container.textContent).not.toContain("Location flexible");
  });

  it.each([
    [401, "Sign in again to view job details and sources."],
    [403, "Your session is not allowed to view job details and sources."],
    [503, "Job details are temporarily unavailable. Try again."],
  ])(
    "uses fixed error copy for %s without reading private problem fields",
    async (status, message) => {
      const response = Response.json(
        { detail: PRIVATE_CANARY, title: PRIVATE_CANARY, code: PRIVATE_CANARY },
        { status },
      );
      const readBody = vi.spyOn(response, "json");
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(response)
        .mockResolvedValueOnce(Response.json(detail()));
      vi.stubGlobal("fetch", fetchMock);
      await act(async () => root.render(view()));
      expect(container.querySelector('[role="alert"]')?.textContent).toBe(message);
      expect(readBody).not.toHaveBeenCalled();
      expect(container.textContent).not.toContain(PRIVATE_CANARY);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await click("Try again");
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(container.textContent).toContain("Job details loaded.");
    },
  );

  it("says calmly that a job is gone, with somewhere to go and nothing to try again", async () => {
    const gone = Response.json({ detail: PRIVATE_CANARY }, { status: 404 });
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValue(gone));
    saveLastJobSearch({
      fields: {} as never,
      items: [{ id: JOB_ID, title: "Product & Design Engineer" }] as never,
    });
    await act(async () => root.render(view()));
    clearLastJobSearch();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector("button")).toBeNull();
    expect(container.querySelector("h3[data-job-gone]")?.textContent).toMatch(/is no longer on /u);
    expect(container.textContent).not.toContain(PRIVATE_CANARY);
    expect(
      Array.from(container.querySelectorAll("a"), (link) => [
        link.textContent,
        link.getAttribute("href"),
      ]),
    ).toEqual([
      ["Find similar jobs", "/jobs?query=Product+%26+Design+Engineer"],
      ["Back to my list", "/jobs"],
    ]);
  });

  it.each([
    ["reconciliation_required", true],
    ["takeover", true],
    ["approved", false],
    ["review_required", false],
  ])(
    "for an earlier application that is %s on a posting that is gone, asks whether it was submitted: %s",
    async (status, asked) => {
      vi.stubEnv("NEXT_PUBLIC_APPLICATIONS_UI", "enabled");
      vi.resetModules();
      const { JobDetailView: Fresh } = await import("./job-detail-view");
      const earlier = {
        id: "00000000-0000-7000-8000-000000000041",
        canonicalJobId: JOB_ID,
        status,
        revision: 3,
        currentAction: "none",
        attempts: [
          {
            id: "00000000-0000-7000-8000-000000000042",
            sequence: 1,
            status: "ambiguous",
            adapterId: "manual",
            adapterVersion: "none",
            startedAt: "2026-09-18T12:00:00.000Z",
          },
        ],
        createdAt: "2026-09-18T12:00:00.000Z",
        updatedAt: "2026-09-18T12:00:00.000Z",
      };
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url.endsWith("/applications/search")) return Response.json({ items: [earlier] });
          if (url.includes("/platform/applications/")) return Response.json(earlier);
          return Response.json({}, { status: 404 });
        }),
      );
      await act(async () => root.render(<Fresh jobId={JOB_ID} authenticated />));
      await act(async () => {
        for (let index = 0; index < 20; index += 1) await Promise.resolve();
      });
      const text = container.textContent ?? "";
      expect(text.includes("Did you submit it?")).toBe(asked);
      expect(text).not.toContain("Apply to this job");
      expect(text).not.toContain("Open the employer's page");
      vi.unstubAllEnvs();
    },
  );

  it.each([
    "javascript:alert(1)",
    "http://jobs.synthetic.example/one",
    "https://user:secret@jobs.synthetic.example/one",
    "//jobs.synthetic.example/one",
  ])("rejects unsafe source URL %s before rendering", async (canonicalUrl) => {
    const value = detail();
    const source = value.sources[0];
    if (!source) throw new Error("Missing generated source fixture");
    source.canonicalUrl = canonicalUrl;
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValue(Response.json(value)));
    await act(async () => root.render(view()));
    expect(container.querySelector("a")).toBeNull();
    expect(container.textContent).not.toContain(value.description);
    expect(container.textContent).toContain("Job details are temporarily unavailable.");
  });

  it("redacts transport failures and rejects malformed successful detail payloads", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error(PRIVATE_CANARY))
      .mockResolvedValueOnce(Response.json({ ...detail(), privateInternalField: PRIVATE_CANARY }));
    vi.stubGlobal("fetch", fetchMock);
    await act(async () => root.render(view()));
    expect(container.textContent).not.toContain(PRIVATE_CANARY);
    await click("Try again");
    expect(container.querySelector("a")).toBeNull();
    expect(container.textContent).not.toContain(PRIVATE_CANARY);
    expect(container.textContent).toContain("Job details are temporarily unavailable.");
  });

  it("discards old loaded content at commit time on job changes and on sign-out", async () => {
    const observations: string[] = [];
    const observed = (id: string, authenticated: boolean) => (
      <ObserveCommit onCommit={() => observations.push(container.textContent ?? "")}>
        {view({ jobId: id, authenticated })}
      </ObserveCommit>
    );
    const next = deferred<Response>();
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json(detail({ description: PRIVATE_CANARY })))
        .mockImplementationOnce(() => next.promise),
    );
    await act(async () => root.render(observed(JOB_ID, true)));
    expect(container.textContent).toContain(PRIVATE_CANARY);
    await act(async () => root.render(observed(OTHER_JOB_ID, true)));
    expect(observations.at(-1)).not.toContain(PRIVATE_CANARY);
    expect(container.textContent).not.toContain(PRIVATE_CANARY);
    await act(async () => root.render(observed(OTHER_JOB_ID, false)));
    expect(observations.at(-1)).toBe("");
    expect(container.textContent).toBe("");
  });

  it.each(["job", "session", "unmount"])(
    "aborts and fences late responses across %s changes",
    async (change) => {
      const pending = deferred<Response>();
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockImplementationOnce(() => pending.promise)
        .mockResolvedValueOnce(Response.json(detail({ id: OTHER_JOB_ID })));
      vi.stubGlobal("fetch", fetchMock);
      await act(async () => root.render(view()));
      const signal = fetchMock.mock.calls[0]?.[1]?.signal;
      if (change === "unmount") await act(async () => root.unmount());
      else
        await act(async () =>
          root.render(
            view({
              jobId: change === "job" ? OTHER_JOB_ID : JOB_ID,
              authenticated: change !== "session",
            }),
          ),
        );
      expect(signal?.aborted).toBe(true);
      await act(async () =>
        pending.resolve(Response.json(detail({ description: PRIVATE_CANARY }))),
      );
      expect(container.textContent).not.toContain(PRIVATE_CANARY);
      if (change === "unmount") {
        expect(fetchMock).toHaveBeenCalledTimes(1);
        root = createRoot(container);
        return;
      }
      if (change === "job") {
        // The new job is read at once, and shows its own details only.
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(fetchMock.mock.calls[1]?.[0]).toBe(`/api/platform/jobs/${OTHER_JOB_ID}`);
      } else {
        // Signed out reads nothing; signing back in reads again.
        expect(fetchMock).toHaveBeenCalledTimes(1);
        await act(async () => root.render(view()));
        expect(fetchMock).toHaveBeenCalledTimes(2);
      }
      expect(container.textContent).toContain("Job details loaded.");
      expect(container.textContent).not.toContain(PRIVATE_CANARY);
    },
  );

  it("settles a hostile success body at the deadline and protects a manual retry from its late body", async () => {
    // Something outside the app (the runtime or jsdom) keeps an interval; faking setInterval counts it.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const staleBody = deferred<unknown>();
    const retry = deferred<Response>();
    const response = new Response(null, { status: 200 });
    Object.defineProperty(response, "json", { value: () => staleBody.promise });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response)
      .mockImplementationOnce(() => retry.promise);
    vi.stubGlobal("fetch", fetchMock);
    await act(async () => root.render(view()));
    await act(async () => vi.advanceTimersByTimeAsync(19_999));
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(container.textContent).toContain("Job details timed out. Try again.");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await click("Try again");
    await act(async () => staleBody.resolve(detail({ description: PRIVATE_CANARY })));
    expect(container.textContent).not.toContain(PRIVATE_CANARY);
    expect(fetchMock.mock.calls[1]?.[1]?.signal?.aborted).toBe(false);
    await act(async () => retry.resolve(Response.json(detail())));
    expect(container.textContent).toContain("Job details loaded.");
    expect(vi.getTimerCount()).toBe(0);
  });
});
