// @vitest-environment jsdom

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { replaceSavedJobs } from "../lib/known-saved-jobs";
import { clearLastJobSearch } from "../lib/last-job-search";
import { JobSearchForm } from "./job-search-form";

vi.mock("next/link", async () => {
  const react = await import("react");
  return {
    default: ({ href, children, ...rest }: { href: string; children?: React.ReactNode }) =>
      react.createElement("a", { href, ...rest }, children),
  };
});
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

const JOB = "00000000-0000-7000-8000-000000000001";
const SAVED = "00000000-0000-7000-8000-000000000009";
const job = {
  id: JOB,
  company: { id: "00000000-0000-7000-8000-000000000002", name: "Harbor Lane" },
  title: "Product Engineer",
  locations: ["Portland"],
  status: "active",
  firstObservedAt: "2026-12-30T12:00:00.000Z",
  lastVerifiedAt: "2026-12-30T12:00:00.000Z",
  expiresAt: "2027-02-12T12:00:00.000Z",
};

describe("the lists on the Jobs page", () => {
  let container: HTMLDivElement;
  let root: Root;
  let found: unknown[];
  let removeStatus: number;
  let requests: { url: string; method: string; body: Record<string, unknown> }[];

  beforeEach(() => {
    vi.stubGlobal("React", React);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    window.history.replaceState(null, "", "/jobs");
    found = [job];
    removeStatus = 204;
    requests = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        requests.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : {} });
        if (method === "DELETE")
          return removeStatus === 204
            ? new Response(null, { status: 204 })
            : Response.json({ code: "unavailable" }, { status: removeStatus });
        if (url.endsWith("/saved-jobs"))
          return Response.json({ id: SAVED, requestedJobId: JOB }, { status: 201 });
        return Response.json({ items: found });
      }),
    );
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    clearLastJobSearch();
    replaceSavedJobs([]);
  });

  const render = (detail = false) =>
    act(async () =>
      root.render(
        <JobSearchForm
          authenticated
          savedPanel={<p>Saved list</p>}
          appliedPanel={<p>Applications list</p>}
          {...(detail ? { detail: <p>Open job</p>, selectedJobId: JOB } : {})}
        />,
      ),
    );
  const tab = (name: string) =>
    Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
      (entry) => entry.textContent === name,
    ) as HTMLButtonElement;
  const button = (text: string) =>
    Array.from(container.querySelectorAll("button")).find((entry) => entry.textContent === text);
  const chosen = () => container.querySelector('[role="tab"][aria-selected="true"]')?.textContent;
  const searches = () => requests.filter(({ url }) => url.endsWith("/jobs/search"));
  const type = (input: HTMLInputElement, value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

  it.each([
    ["/jobs?view=saved", "Saved"],
    ["/jobs?view=applications", "Applications"],
    ["/jobs?view=other", "Search"],
  ])("opens %s on %s", async (address, name) => {
    window.history.replaceState(null, "", address);
    await render();
    expect(chosen()).toBe(name);
  });

  it("keeps the chosen list in the address and follows it back", async () => {
    await render();
    await act(async () => tab("Saved").click());
    expect(window.location.search).toBe("?view=saved");
    await act(async () => tab("Applications").click());
    expect(window.location.search).toBe("?view=applications");
    window.history.replaceState(null, "", "/jobs?view=saved");
    await render();
    expect(chosen()).toBe("Saved");
  });

  it("keeps the list beside an open job, whose address stays its own", async () => {
    window.history.replaceState(null, "", "/jobs?view=saved");
    await render();
    window.history.replaceState(null, "", `/jobs?job=${JOB}`);
    await render(true);
    expect(chosen()).toBe("Saved");
    const close = () => container.querySelector(".jobs-close")?.getAttribute("href");
    expect(close()).toBe("/jobs?view=saved");
    await act(async () => tab("Applications").click());
    expect(window.location.search).toBe(`?job=${JOB}`);
    expect(close()).toBe("/jobs?view=applications");
  });

  it("moves between the tabs with the arrow keys and ties each to its panel", async () => {
    await render();
    const press = (name: string, key: string) =>
      act(
        async () =>
          void tab(name).dispatchEvent(
            new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
          ),
      );
    await press("Search", "ArrowLeft");
    expect(chosen()).toBe("Applications");
    expect(document.activeElement).toBe(tab("Applications"));
    await press("Applications", "ArrowRight");
    expect(chosen()).toBe("Search");
    await press("Search", "End");
    await press("Applications", "Home");
    await press("Search", "ArrowRight");
    expect(chosen()).toBe("Saved");
    expect(tab("Search").tabIndex).toBe(-1);
    const panel = document.getElementById(tab("Saved").getAttribute("aria-controls") ?? "");
    expect(panel?.getAttribute("role")).toBe("tabpanel");
    expect(panel?.getAttribute("aria-labelledby")).toBe(tab("Saved").id);
    expect(panel?.hidden).toBe(false);
  });

  it("repeats a search that found nothing and clears it", async () => {
    await render();
    expect(button("Clear")).toBeUndefined();
    found = [];
    await type(
      container.querySelector('input[type="search"]') as HTMLInputElement,
      "underwater basket design",
    );
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[type="submit"]')?.click(),
    );
    expect(container.textContent).toContain("No jobs match “underwater basket design”");
    found = [job];
    await act(async () => button("Clear search")?.click());
    expect(searches().at(-1)?.body.query).toBeUndefined();
    expect(container.textContent).toContain("Product Engineer");
    expect(button("Clear")).toBeUndefined();
    expect(document.activeElement).toBe(container.querySelector('input[type="search"]'));
  });

  it("clears every filter at once but keeps the order", async () => {
    await render();
    const select = container.querySelector("select") as HTMLSelectElement;
    await act(async () => {
      select.value = "freshness";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    // The order applies at once.
    expect(searches()).toHaveLength(2);
    expect(searches().at(-1)?.body.sort).toBe("freshness");
    const company = container.querySelectorAll<HTMLInputElement>(".job-filter input")[1];
    await type(company as HTMLInputElement, "Harbor Lane");
    await act(async () => button("Clear")?.click());
    expect(searches().at(-1)?.body).toEqual({ sort: "freshness", pageSize: 10 });
  });

  it("saves a job and takes it off again with the same button", async () => {
    await render();
    await act(async () => button("Save job")?.click());
    const saved = button("Saved" /* the tab comes first */);
    expect(saved).toBe(tab("Saved"));
    const toggle = container.querySelector<HTMLButtonElement>(".save-toggle");
    expect(toggle?.getAttribute("aria-pressed")).toBe("true");
    expect(toggle?.disabled).toBe(false);

    removeStatus = 503;
    await act(async () => toggle?.click());
    expect(toggle?.getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelector("output")?.textContent).toContain("temporarily unavailable");

    removeStatus = 204;
    await act(async () => toggle?.click());
    expect(requests.at(-1)).toMatchObject({
      method: "DELETE",
      url: `/api/platform/saved-jobs/${SAVED}`,
    });
    expect(toggle?.getAttribute("aria-pressed")).toBe("false");
    expect(toggle?.textContent).toBe("Save job");
    expect(container.textContent).toContain("Job removed from your Saved list.");
  });
});
