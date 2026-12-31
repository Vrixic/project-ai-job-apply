// @vitest-environment jsdom

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearLastJobSearch } from "../lib/last-job-search";
import { JobSearchForm } from "./job-search-form";
import { SAVED_JOBS_CHANGED_EVENT } from "./saved-jobs-panel";

// Routing is not under test here, and the real link schedules its own prefetch timers, which these
// tests count. A plain anchor keeps them about the form.
vi.mock("next/link", async () => {
  const react = await import("react");
  return {
    default: ({ href, children, ...rest }: { href: string; children?: React.ReactNode }) =>
      react.createElement("a", { href, ...rest }, children),
  };
});

const firstJob = {
  id: "00000000-0000-7000-8000-000000000001",
  company: {
    id: "00000000-0000-7000-8000-000000000002",
    name: "Synthetic First Company",
  },
  title: "First-page Engineer",
  locations: ["Remote - US"],
  status: "active",
  firstObservedAt: "2026-08-10T12:00:00.000Z",
  lastVerifiedAt: "2026-08-12T12:00:00.000Z",
  expiresAt: "2026-09-12T12:00:00.000Z",
} as const;

const restartedJob = {
  ...firstJob,
  id: "00000000-0000-7000-8000-000000000003",
  company: { ...firstJob.company, id: "00000000-0000-7000-8000-000000000004" },
  title: "Restarted Catalog Engineer",
} as const;

const saveJobTimeoutCopy = "Saving timed out. Try again; nothing is saved twice.";

function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

function deferredResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

function deferredValue<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

function responseWithDeferredJson(value: Promise<unknown>, status = 201): Response {
  const response = new Response(null, { status });
  Object.defineProperty(response, "json", { value: () => value });
  return response;
}

describe("JobSearchForm", () => {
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
    clearLastJobSearch();
  });

  async function searchOnce(
    fetchMock: ReturnType<typeof vi.fn<typeof fetch>>,
    element = <JobSearchForm authenticated />,
  ) {
    vi.stubGlobal("fetch", fetchMock);
    await act(async () => root.render(element));
    await act(async () =>
      container
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
  }

  const shownTitles = () =>
    Array.from(
      container.querySelectorAll(".job-results article > h3"),
      (entry) => entry.textContent,
    );

  it("lists a job that only users shared exactly like any other (ADR-073)", async () => {
    await searchOnce(
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          jsonResponse({ items: [firstJob, { ...restartedJob, unconfirmedShare: true }] }),
        ),
    );
    expect(shownTitles()).toEqual([firstJob.title, restartedJob.title]);
    expect(container.querySelector(".job-row-note")).toBeNull();
    expect(container.innerHTML).not.toMatch(/shared by a user|not confirmed with/i);
  });

  describe("coming back from a job's own page", () => {
    it("restores the search it was left from, with no new read", async () => {
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          jsonResponse({ items: [firstJob, restartedJob], nextCursor: "more" }),
        );
      await searchOnce(fetchMock);
      expect(shownTitles()).toEqual([firstJob.title, restartedJob.title]);
      // Following a job's link unloads the page; coming back builds the form again.
      await act(async () => root.unmount());
      root = createRoot(container);
      await act(async () => root.render(<JobSearchForm authenticated />));
      expect(shownTitles()).toEqual([firstJob.title, restartedJob.title]);
      expect(container.textContent).toContain("2 jobs loaded.");
      expect(
        Array.from(container.querySelectorAll("button")).some(
          (entry) => entry.textContent === "Load more jobs",
        ),
      ).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("starts empty when there was no search", async () => {
      const fetchMock = vi.fn<typeof fetch>();
      vi.stubGlobal("fetch", fetchMock);
      await act(async () => root.render(<JobSearchForm authenticated />));
      expect(container.querySelector(".job-results")).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("drops the kept search when the next one finds nothing", async () => {
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(jsonResponse({ items: [firstJob] }))
        .mockResolvedValueOnce(jsonResponse({ items: [] }));
      await searchOnce(fetchMock);
      await act(async () =>
        container
          .querySelector("form")
          ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
      );
      expect(container.textContent).toContain("No jobs match these filters.");
      await act(async () => root.unmount());
      root = createRoot(container);
      await act(async () => root.render(<JobSearchForm authenticated />));
      expect(container.querySelector(".job-results")).toBeNull();
    });

    it("drops the kept search on sign-out", async () => {
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(jsonResponse({ items: [firstJob] }));
      await searchOnce(fetchMock);
      await act(async () => root.render(<JobSearchForm authenticated={false} />));
      await act(async () => root.unmount());
      root = createRoot(container);
      await act(async () => root.render(<JobSearchForm authenticated />));
      expect(container.querySelector(".job-results")).toBeNull();
    });
  });

  it("links each result to its job without changing order, saving, or reading anything in place", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ items: [firstJob, restartedJob] }));
    vi.stubGlobal("fetch", fetchMock);
    await act(async () => root.render(<JobSearchForm authenticated />));
    await act(async () =>
      container
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    // A link per result; match evidence and reporting belong to the open job, not to the rows.
    const links = Array.from(container.querySelectorAll(".job-results h3 a"));
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      `/jobs?job=${firstJob.id}`,
      `/jobs?job=${restartedJob.id}`,
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(container.querySelector(".job-detail")).toBeNull();
    expect(
      Array.from(
        container.querySelectorAll(".job-results article > h3"),
        (entry) => entry.textContent,
      ),
    ).toEqual([firstJob.title, restartedJob.title]);
    expect(
      Array.from(container.querySelectorAll("button")).filter(
        (entry) => entry.textContent === "Save job",
      ),
    ).toHaveLength(2);
    expect(
      Array.from(container.querySelectorAll("button")).filter(
        (entry) => entry.textContent === "Compare with my preferences",
      ),
    ).toHaveLength(0);
    expect(container.querySelectorAll(".job-report-control")).toHaveLength(0);
    expect(container.querySelectorAll('a[href^="/jobs/"]')).toHaveLength(0);
    await act(async () => root.render(<JobSearchForm authenticated={false} />));
    expect(container.querySelectorAll("a")).toHaveLength(0);
  });

  it("keeps rapid initial search activation single-flight and cleans up its deadline", async () => {
    vi.useFakeTimers();
    const pending = deferredResponse();
    let observedSignal: AbortSignal | undefined;
    const fetchMock = vi.fn<typeof fetch>((_input, init) => {
      observedSignal = init?.signal ?? undefined;
      return pending.promise;
    });
    vi.stubGlobal("fetch", fetchMock);

    await act(async () => root.render(<JobSearchForm authenticated />));
    const form = container.querySelector("form");
    await act(async () => {
      form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith("/api/platform/jobs/search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sort: "relevance", pageSize: 10 }),
      signal: expect.any(AbortSignal),
    });
    expect(observedSignal?.aborted).toBe(false);

    await act(async () => pending.resolve(jsonResponse({ items: [firstJob] })));

    expect(container.textContent).toContain(firstJob.title);
    await act(async () => vi.advanceTimersByTimeAsync(20_000));
    expect(observedSignal?.aborted).toBe(false);
  });

  it("keeps rapid continuation activation single-flight and safely restarts a changed catalog", async () => {
    const initial = deferredResponse();
    const restarted = deferredResponse();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(() => initial.promise)
      .mockResolvedValueOnce(
        jsonResponse(
          {
            type: "about:blank",
            title: "Job catalog changed",
            status: 409,
            code: "job_search_catalog_changed",
            detail: "The job catalog changed; restart the search from the first page",
          },
          409,
        ),
      )
      .mockImplementationOnce(() => restarted.promise);
    vi.stubGlobal("fetch", fetchMock);

    await act(async () => root.render(<JobSearchForm authenticated />));
    const form = container.querySelector("form");
    const submit = container.querySelector<HTMLButtonElement>('button[type="submit"]');
    expect(form).not.toBeNull();
    expect(submit?.disabled).toBe(false);

    await act(async () =>
      form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(submit?.disabled).toBe(true);
    expect(submit?.textContent).toBe("Searching…");

    await act(async () =>
      initial.resolve(jsonResponse({ items: [firstJob], nextCursor: "signed.body" })),
    );
    expect(container.querySelector('[aria-live="polite"]')?.textContent).toBe("1 job loaded.");
    expect(container.textContent).toContain(firstJob.title);

    const loadMore = Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Load more jobs"),
    );
    await act(async () => {
      loadMore?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      loadMore?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(container.querySelector('[aria-live="polite"]')?.textContent).toContain(
      "Restarting this search",
    );
    expect(container.textContent).not.toContain(firstJob.title);
    expect(submit?.disabled).toBe(true);

    await act(async () => restarted.resolve(jsonResponse({ items: [restartedJob] })));
    expect(container.textContent).toContain(restartedJob.title);
    expect(container.textContent).not.toContain(firstJob.title);
    expect(container.querySelector('[aria-live="polite"]')?.textContent).toBe("1 job loaded.");
    expect(submit?.disabled).toBe(false);
  });

  it("aborts a stalled component request and announces the timeout", async () => {
    vi.useFakeTimers();
    const pending = deferredResponse();
    let observedSignal: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>((_input, init) => {
        observedSignal = init?.signal ?? undefined;
        return pending.promise;
      }),
    );

    await act(async () => root.render(<JobSearchForm authenticated />));
    const form = container.querySelector("form");
    const submit = container.querySelector<HTMLButtonElement>('button[type="submit"]');
    await act(async () =>
      form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(submit?.disabled).toBe(true);

    await act(async () => vi.advanceTimersByTimeAsync(20_000));

    expect(observedSignal?.aborted).toBe(true);
    expect(container.querySelector('[aria-live="polite"]')?.textContent).toContain(
      "Job search timed out",
    );
    expect(submit?.disabled).toBe(false);
    await act(async () => pending.resolve(jsonResponse({ items: [firstJob] })));
    expect(container.textContent).not.toContain(firstJob.title);
  });

  it("renders a fixed failure without exposing upstream problem details", async () => {
    const privateCanary = "synthetic-private-upstream-detail-never-render";
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockResolvedValue(
        jsonResponse(
          {
            type: "urn:ai-job-apply:problem:job_search_unavailable",
            title: "Private upstream title",
            status: 503,
            code: "job_search_unavailable",
            detail: privateCanary,
          },
          503,
        ),
      ),
    );

    await act(async () => root.render(<JobSearchForm authenticated />));
    await act(async () =>
      container
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );

    expect(container.querySelector('[aria-live="polite"]')?.textContent).toContain(
      "Job search is temporarily unavailable.",
    );
    expect(container.textContent).not.toContain(privateCanary);
    expect(container.textContent).not.toContain("Private upstream title");
  });

  it("saves an active result with a dedicated idempotency key and drops stale completion on sign-out", async () => {
    const save = deferredResponse();
    const changed = vi.fn();
    window.addEventListener(SAVED_JOBS_CHANGED_EVENT, changed);
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ items: [firstJob] }))
      .mockImplementationOnce(() => save.promise);
    vi.stubGlobal("fetch", fetchMock);
    await act(async () => root.render(<JobSearchForm authenticated />));
    await act(async () =>
      container
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    const saveButton = Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Save job"),
    );
    await act(async () => saveButton?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    const [, init] = fetchMock.mock.calls[1] ?? [];
    expect(fetchMock.mock.calls[1]?.[0]).toBe("/api/platform/saved-jobs");
    expect(new Headers(init?.headers).get("idempotency-key")).toMatch(/^saved-job-/);
    const signal = init?.signal;

    await act(async () => root.render(<JobSearchForm authenticated={false} />));
    expect(signal?.aborted).toBe(true);
    await act(async () => save.resolve(jsonResponse({ id: "saved" }, 201)));
    expect(container.textContent).not.toContain("Job saved. It is in your Saved list.");
    expect(container.textContent).toContain("Sign in to search");
    expect(changed).not.toHaveBeenCalled();
    window.removeEventListener(SAVED_JOBS_CHANGED_EVENT, changed);
  });

  it("does not let a stale definitive response clear a newer session save intent", async () => {
    let resolveStaleProblem!: (value: unknown) => void;
    const staleProblem = new Promise<unknown>((resolve) => {
      resolveStaleProblem = resolve;
    });
    let rejectNewSave!: (reason: unknown) => void;
    const newSave = new Promise<Response>((_resolve, reject) => {
      rejectNewSave = reject;
    });
    const changed = vi.fn();
    window.addEventListener(SAVED_JOBS_CHANGED_EVENT, changed);
    const staleDefinitiveResponse = {
      ok: false,
      status: 409,
      json: () => staleProblem,
    } as unknown as Response;
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ items: [firstJob] }))
      .mockResolvedValueOnce(staleDefinitiveResponse)
      .mockResolvedValueOnce(jsonResponse({ items: [firstJob] }))
      .mockImplementationOnce(() => newSave)
      .mockResolvedValueOnce(jsonResponse({ id: "saved" }, 201));
    vi.stubGlobal("fetch", fetchMock);
    await act(async () => root.render(<JobSearchForm authenticated />));
    await act(async () =>
      container
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    const firstSessionSave = Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Save job"),
    );
    await act(async () =>
      firstSessionSave?.dispatchEvent(new MouseEvent("click", { bubbles: true })),
    );
    const [, firstSessionInit] = fetchMock.mock.calls[1] ?? [];

    await act(async () => root.render(<JobSearchForm authenticated={false} />));
    await act(async () => root.render(<JobSearchForm authenticated />));
    await act(async () =>
      container
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    const newSessionSave = Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Save job"),
    );
    await act(async () =>
      newSessionSave?.dispatchEvent(new MouseEvent("click", { bubbles: true })),
    );
    const [, newSessionInit] = fetchMock.mock.calls[3] ?? [];
    const newSessionKey = new Headers(newSessionInit?.headers).get("idempotency-key");
    expect(newSessionKey).toMatch(/^saved-job-/);
    expect(newSessionKey).not.toBe(new Headers(firstSessionInit?.headers).get("idempotency-key"));

    await act(async () => resolveStaleProblem({ code: "idempotency_conflict" }));

    expect(container.textContent).not.toContain("Job search is temporarily unavailable.");
    expect(changed).not.toHaveBeenCalled();
    expect(newSessionSave?.disabled).toBe(true);

    await act(async () => rejectNewSave(new Error("new-session-private-transport-canary")));

    expect(container.textContent).toContain(
      "The job could not be saved. Try again; nothing is saved twice.",
    );
    expect(container.textContent).not.toContain("new-session-private-transport-canary");
    await act(async () =>
      newSessionSave?.dispatchEvent(new MouseEvent("click", { bubbles: true })),
    );
    const [, newSessionRetryInit] = fetchMock.mock.calls[4] ?? [];
    expect(new Headers(newSessionRetryInit?.headers).get("idempotency-key")).toBe(newSessionKey);
    expect(newSessionRetryInit?.body).toBe(newSessionInit?.body);
    expect(changed).toHaveBeenCalledTimes(1);
    window.removeEventListener(SAVED_JOBS_CHANGED_EVENT, changed);
  });

  it("keeps rapid save activation single-flight and reuses the exact intent after timeout", async () => {
    vi.useFakeTimers();
    let firstSaveSignal: AbortSignal | undefined;
    const changed = vi.fn();
    window.addEventListener(SAVED_JOBS_CHANGED_EVENT, changed);
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ items: [firstJob] }))
      .mockImplementationOnce((_input, init) => {
        firstSaveSignal = init?.signal ?? undefined;
        return new Promise<Response>(() => undefined);
      })
      .mockResolvedValueOnce(jsonResponse({ id: "saved" }, 201));
    vi.stubGlobal("fetch", fetchMock);
    await act(async () => root.render(<JobSearchForm authenticated />));
    await act(async () =>
      container
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    const saveButton = Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Save job"),
    );

    await act(async () => {
      saveButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      saveButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [, firstInit] = fetchMock.mock.calls[1] ?? [];
    const firstKey = new Headers(firstInit?.headers).get("idempotency-key");
    expect(firstKey).toMatch(/^saved-job-/);
    expect(firstInit?.body).toBe(JSON.stringify({ jobId: firstJob.id }));

    await act(async () => vi.advanceTimersByTimeAsync(19_999));

    expect(firstSaveSignal?.aborted).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(saveButton?.disabled).toBe(true);
    expect(container.textContent).not.toContain("Saving timed out");

    await act(async () => vi.advanceTimersByTimeAsync(1));

    expect(firstSaveSignal?.aborted).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("Saving timed out. Try again; nothing is saved twice.");
    expect(saveButton?.disabled).toBe(false);
    expect(changed).not.toHaveBeenCalled();

    await act(async () => saveButton?.dispatchEvent(new MouseEvent("click", { bubbles: true })));

    expect(fetchMock).toHaveBeenCalledTimes(3);
    const [, retryInit] = fetchMock.mock.calls[2] ?? [];
    expect(new Headers(retryInit?.headers).get("idempotency-key")).toBe(firstKey);
    expect(retryInit?.body).toBe(firstInit?.body);
    expect(container.textContent).toContain("Job saved. It is in your Saved list.");
    expect(changed).toHaveBeenCalledTimes(1);
    window.removeEventListener(SAVED_JOBS_CHANGED_EVENT, changed);
  });

  it("settles a hostile problem body without letting late A clear retry B", async () => {
    vi.useFakeTimers();
    const staleProblem = deferredValue<unknown>();
    const retrySuccess = deferredValue<unknown>();
    let staleSignal: AbortSignal | undefined;
    let retrySignal: AbortSignal | undefined;
    const changed = vi.fn();
    window.addEventListener(SAVED_JOBS_CHANGED_EVENT, changed);
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ items: [firstJob] }))
      .mockImplementationOnce((_input, init) => {
        staleSignal = init?.signal ?? undefined;
        return Promise.resolve(responseWithDeferredJson(staleProblem.promise, 503));
      })
      .mockImplementationOnce((_input, init) => {
        retrySignal = init?.signal ?? undefined;
        return Promise.resolve(responseWithDeferredJson(retrySuccess.promise));
      });
    vi.stubGlobal("fetch", fetchMock);
    await act(async () => root.render(<JobSearchForm authenticated />));
    await act(async () =>
      container
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    const saveButton = Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Save job"),
    );
    await act(async () => saveButton?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    const [, staleInit] = fetchMock.mock.calls[1] ?? [];
    const key = new Headers(staleInit?.headers).get("idempotency-key");

    await act(async () => vi.advanceTimersByTimeAsync(20_000));
    expect(staleSignal?.aborted).toBe(true);
    expect(container.textContent).toContain(saveJobTimeoutCopy);

    await act(async () => saveButton?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    const [, retryInit] = fetchMock.mock.calls[2] ?? [];
    expect(new Headers(retryInit?.headers).get("idempotency-key")).toBe(key);
    expect(retryInit?.body).toBe(staleInit?.body);
    expect(retrySignal?.aborted).toBe(false);
    expect(saveButton?.disabled).toBe(true);

    await act(async () =>
      staleProblem.resolve({ code: "saved_jobs_unavailable", detail: "private-late-canary" }),
    );

    expect(saveButton?.disabled).toBe(true);
    expect(container.textContent).not.toContain("private-late-canary");
    expect(container.textContent).not.toContain(saveJobTimeoutCopy);
    expect(changed).not.toHaveBeenCalled();

    await act(async () => retrySuccess.resolve({ id: "saved" }));
    expect(container.textContent).toContain("Job saved. It is in your Saved list.");
    expect(changed).toHaveBeenCalledTimes(1);
    expect(retrySignal?.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    window.removeEventListener(SAVED_JOBS_CHANGED_EVENT, changed);
  });

  it("settles a hostile success body at the deadline and reuses the exact intent", async () => {
    vi.useFakeTimers();
    const staleSuccess = deferredValue<unknown>();
    let staleSignal: AbortSignal | undefined;
    const changed = vi.fn();
    window.addEventListener(SAVED_JOBS_CHANGED_EVENT, changed);
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ items: [firstJob] }))
      .mockImplementationOnce((_input, init) => {
        staleSignal = init?.signal ?? undefined;
        return Promise.resolve(responseWithDeferredJson(staleSuccess.promise));
      })
      .mockResolvedValueOnce(jsonResponse({ id: "saved" }, 201));
    vi.stubGlobal("fetch", fetchMock);
    await act(async () => root.render(<JobSearchForm authenticated />));
    await act(async () =>
      container
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    const saveButton = Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Save job"),
    );
    await act(async () => saveButton?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    const [, firstInit] = fetchMock.mock.calls[1] ?? [];

    await act(async () => vi.advanceTimersByTimeAsync(20_000));
    expect(staleSignal?.aborted).toBe(true);
    expect(container.textContent).toContain(saveJobTimeoutCopy);
    expect(changed).not.toHaveBeenCalled();

    await act(async () => saveButton?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    const [, retryInit] = fetchMock.mock.calls[2] ?? [];
    expect(new Headers(retryInit?.headers).get("idempotency-key")).toBe(
      new Headers(firstInit?.headers).get("idempotency-key"),
    );
    expect(retryInit?.body).toBe(firstInit?.body);
    expect(container.textContent).toContain("Job saved. It is in your Saved list.");
    expect(changed).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);

    await act(async () => staleSuccess.resolve({ id: "stale-saved" }));
    expect(changed).toHaveBeenCalledTimes(1);
    window.removeEventListener(SAVED_JOBS_CHANGED_EVENT, changed);
  });

  it("reuses one save intent across network and server ambiguity without leaking failures", async () => {
    const changed = vi.fn();
    window.addEventListener(SAVED_JOBS_CHANGED_EVENT, changed);
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ items: [firstJob] }))
      .mockRejectedValueOnce(new Error("private-transport-canary"))
      .mockResolvedValueOnce(
        jsonResponse(
          {
            title: "private-title-canary",
            detail: "private-detail-canary",
            type: "private-type-canary",
            traceId: "private-trace-canary",
            code: "private-code-canary",
          },
          503,
        ),
      )
      .mockResolvedValueOnce(jsonResponse({ id: "saved" }, 201));
    vi.stubGlobal("fetch", fetchMock);
    await act(async () => root.render(<JobSearchForm authenticated />));
    await act(async () =>
      container
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    const saveButton = Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Save job"),
    );

    await act(async () => saveButton?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    const [, firstInit] = fetchMock.mock.calls[1] ?? [];
    const firstKey = new Headers(firstInit?.headers).get("idempotency-key");
    expect(container.textContent).toContain(
      "The job could not be saved. Try again; nothing is saved twice.",
    );
    expect(container.textContent).not.toContain("private-transport-canary");
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await act(async () => saveButton?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    const [, serverRetryInit] = fetchMock.mock.calls[2] ?? [];
    expect(new Headers(serverRetryInit?.headers).get("idempotency-key")).toBe(firstKey);
    expect(serverRetryInit?.body).toBe(firstInit?.body);
    expect(container.textContent).not.toMatch(/private-(?:title|detail|type|trace|code)-canary/);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    await act(async () => saveButton?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    const [, finalRetryInit] = fetchMock.mock.calls[3] ?? [];
    expect(new Headers(finalRetryInit?.headers).get("idempotency-key")).toBe(firstKey);
    expect(finalRetryInit?.body).toBe(firstInit?.body);
    expect(changed).toHaveBeenCalledTimes(1);
    window.removeEventListener(SAVED_JOBS_CHANGED_EVENT, changed);
  });

  it("starts a fresh save intent after a definitive rejection", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ items: [firstJob] }))
      .mockResolvedValueOnce(
        jsonResponse(
          {
            title: "private-title-canary",
            detail: "private-detail-canary",
            type: "private-type-canary",
            traceId: "private-trace-canary",
            code: "idempotency_conflict",
          },
          409,
        ),
      )
      .mockResolvedValueOnce(jsonResponse({ id: "saved" }, 201));
    vi.stubGlobal("fetch", fetchMock);
    await act(async () => root.render(<JobSearchForm authenticated />));
    await act(async () =>
      container
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    const saveButton = Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Save job"),
    );

    await act(async () => saveButton?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    const [, rejectedInit] = fetchMock.mock.calls[1] ?? [];
    const rejectedKey = new Headers(rejectedInit?.headers).get("idempotency-key");
    expect(container.textContent).not.toMatch(/private-(?:title|detail|type|trace|code)-canary/);

    await act(async () => saveButton?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    const [, retryInit] = fetchMock.mock.calls[2] ?? [];
    expect(new Headers(retryInit?.headers).get("idempotency-key")).not.toBe(rejectedKey);
    expect(retryInit?.body).toBe(rejectedInit?.body);
    expect(container.textContent).toContain("Job saved. It is in your Saved list.");
  });

  it("aborts and clears a pending save on unmount without dispatching stale success", async () => {
    vi.useFakeTimers();
    const save = deferredResponse();
    const changed = vi.fn();
    window.addEventListener(SAVED_JOBS_CHANGED_EVENT, changed);
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ items: [firstJob] }))
      .mockImplementationOnce(() => save.promise);
    vi.stubGlobal("fetch", fetchMock);
    await act(async () => root.render(<JobSearchForm authenticated />));
    await act(async () =>
      container
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    const saveButton = Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Save job"),
    );
    const timersBeforeSave = vi.getTimerCount();
    await act(async () => saveButton?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    const saveSignal = fetchMock.mock.calls[1]?.[1]?.signal;

    expect(vi.getTimerCount()).toBe(timersBeforeSave + 1);
    await act(async () => root.unmount());

    expect(saveSignal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(timersBeforeSave);
    await act(async () => save.resolve(jsonResponse({ id: "saved" }, 201)));
    expect(container.textContent).toBe("");
    expect(changed).not.toHaveBeenCalled();
    window.removeEventListener(SAVED_JOBS_CHANGED_EVENT, changed);
    root = createRoot(container);
  });

  it("fails closed at render time for populated search fields, results, and save messages on sign-out", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ items: [firstJob] }))
      .mockResolvedValueOnce(jsonResponse({ id: "saved" }, 201));
    vi.stubGlobal("fetch", fetchMock);
    await act(async () => root.render(<JobSearchForm authenticated />));
    const keywords = container.querySelector<HTMLInputElement>('input[type="search"]');
    const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    await act(async () => {
      valueSetter?.call(keywords, "private candidate query");
      keywords?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      container
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    const saveButton = Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Save job"),
    );
    await act(async () => saveButton?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(container.textContent).toContain(firstJob.title);
    expect(container.textContent).toContain("Job saved. It is in your Saved list.");
    expect(keywords?.value).toBe("private candidate query");

    await act(async () => root.render(<JobSearchForm authenticated={false} />));
    expect(container.querySelector("form")).toBeNull();
    expect(container.textContent).not.toContain("private candidate query");
    expect(container.textContent).not.toContain(firstJob.title);
    expect(container.textContent).not.toContain("Job saved. It is in your Saved list.");
    expect(container.textContent).toContain("Sign in to search");
  });

  it("re-enables search after sign-out during a pending request and ignores its stale response", async () => {
    const pending = deferredResponse();
    let observedSignal: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>((_input, init) => {
        observedSignal = init?.signal ?? undefined;
        return pending.promise;
      }),
    );
    await act(async () => root.render(<JobSearchForm authenticated />));
    await act(async () =>
      container
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(container.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(
      true,
    );

    await act(async () => root.render(<JobSearchForm authenticated={false} />));
    expect(observedSignal?.aborted).toBe(true);
    await act(async () => root.render(<JobSearchForm authenticated />));
    expect(container.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(
      false,
    );
    await act(async () => pending.resolve(jsonResponse({ items: [firstJob] })));
    expect(container.textContent).not.toContain(firstJob.title);
  });

  it("aborts a pending search on unmount and drops an abort-ignoring completion", async () => {
    const pending = deferredResponse();
    let observedSignal: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>((_input, init) => {
        observedSignal = init?.signal ?? undefined;
        return pending.promise;
      }),
    );
    await act(async () => root.render(<JobSearchForm authenticated />));
    await act(async () =>
      container
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );

    await act(async () => root.unmount());
    expect(observedSignal?.aborted).toBe(true);
    await act(async () => pending.resolve(jsonResponse({ items: [firstJob] })));
    expect(container.textContent).not.toContain(firstJob.title);
    root = createRoot(container);
  });
});
