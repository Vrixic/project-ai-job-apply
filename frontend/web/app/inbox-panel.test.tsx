// @vitest-environment jsdom

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InboxPanel } from "./inbox-panel";

const at = "2026-10-22T12:00:00.000Z";
const item = (id: string, overrides: Record<string, unknown> = {}) => ({
  id: `019d04cf-1f80-7000-8000-00000000a${id}`,
  kind: "application_review_needed",
  urgency: "normal",
  state: "unread",
  applicationId: "019d04cf-1f80-7000-8000-00000000b001",
  sourceRevision: 3,
  createdAt: at,
  updatedAt: at,
  expiresAt: "2026-11-22T12:00:00.000Z",
  ...overrides,
});

describe("InboxPanel (ADR-055)", () => {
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
    vi.unstubAllGlobals();
  });

  const render = async (authenticated = true) => {
    await act(async () => root.render(<InboxPanel authenticated={authenticated} />));
    await act(async () => {});
  };
  const button = (label: RegExp) =>
    Array.from(container.querySelectorAll("button")).find((entry) =>
      label.test(entry.textContent ?? ""),
    );

  it("shows nothing for a signed-out visitor and makes no request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await render(false);
    expect(container.textContent).toBe("");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("says the inbox is not available when the platform has no such route", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({}, { status: 404 })),
    );
    await render();
    expect(container.textContent).toContain("The inbox is not available yet.");
  });

  it("offers a retry when the inbox is temporarily unavailable", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ items: [], unreadCount: 0 }));
    vi.stubGlobal("fetch", fetchMock);
    await render();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "temporarily unavailable",
    );
    await act(async () => button(/try again/i)?.click());
    await act(async () => {});
    expect(container.textContent).toContain("Nothing here yet");
    expect(container.querySelector<HTMLAnchorElement>('a[href="/jobs"]')?.textContent).toBe(
      "Find jobs",
    );
  });

  it("refuses a response that is not a valid inbox page", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ items: [{ id: "x", kind: "hired" }], unreadCount: 1 })),
    );
    await render();
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
  });

  it("lists items with plain wording, flags the urgent one, and never names a hiring outcome", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          items: [
            item("1", { kind: "application_outcome_needed", urgency: "high" }),
            item("2", { kind: "application_confirmed", urgency: "low", state: "acknowledged" }),
          ],
          unreadCount: 1,
        }),
      ),
    );
    await render();
    const text = container.textContent ?? "";
    expect(text).toContain("Confirm whether it was submitted");
    expect(text).toContain("Needs attention");
    expect(text).toContain("Application submitted");
    expect(text).not.toMatch(/interview|offer|rejected|recruiter|hired/iu);
    expect(container.querySelectorAll("li")).toHaveLength(2);
  });

  it("marks an unread item as seen when it is opened, and dismisses another", async () => {
    const first = item("1");
    const second = item("2", { kind: "application_confirmed", urgency: "low" });
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (init?.method === "POST" && url.endsWith("/acknowledgement"))
        return Response.json({ ...first, state: "acknowledged" });
      if (init?.method === "POST" && url.endsWith("/dismissal"))
        return Response.json({ ...second, state: "dismissed" });
      return Response.json({ items: [first, second], unreadCount: 2 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const navigate = vi.fn();
    await act(async () => root.render(<InboxPanel authenticated navigate={navigate} />));
    await act(async () => {});
    await act(async () => button(/open application/i)?.click());
    await act(async () => {});
    expect(navigate).toHaveBeenCalledTimes(1);
    const dismissals = Array.from(container.querySelectorAll("button")).filter((b) =>
      /dismiss/i.test(b.textContent ?? ""),
    );
    await act(async () => dismissals[1]?.click());
    await act(async () => {});
    expect(container.querySelectorAll("li")).toHaveLength(1);
    const posts = fetchMock.mock.calls.filter(
      ([url, init]) => init?.method === "POST" && !String(url).endsWith("/search"),
    );
    expect(posts.map(([url]) => String(url))).toEqual([
      `/api/platform/notifications/${first.id}/acknowledgement`,
      `/api/platform/notifications/${second.id}/dismissal`,
    ]);
    // Commands carry no body.
    expect(posts.every(([, init]) => init?.body === undefined)).toBe(true);
  });

  const other = "019d04cf-1f80-7000-8000-00000000b002";
  const listed = [
    item("1"),
    item("2", { kind: "application_outcome_needed", urgency: "high", applicationId: other }),
    item("3", {
      kind: "application_confirmed",
      applicationId: "019d04cf-1f80-7000-8000-00000000b003",
    }),
  ];

  it("names the job and the action, and keeps the general wording for a job it cannot read", async () => {
    let answerSearch: (value: Response) => void = () => undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input) =>
        String(input).endsWith("/search")
          ? new Promise<Response>((resolve) => {
              answerSearch = resolve;
            })
          : Response.json({ items: listed, unreadCount: 3 }),
      ),
    );
    await render();
    // The list does not wait for the jobs.
    expect(container.querySelectorAll("li")).toHaveLength(3);
    expect(container.textContent).toContain("Review your application");
    await act(async () =>
      answerSearch(
        Response.json({
          items: [],
          jobs: [
            {
              applicationId: listed[0]?.applicationId,
              title: "Product Engineer",
              company: "Harbor Lane",
            },
            { applicationId: other, title: "Support Developer", company: "Northwind Atlas" },
          ],
        }),
      ),
    );
    await act(async () => {});
    const rows = Array.from(container.querySelectorAll("li"), (row) => ({
      title: row.querySelector("h3")?.textContent,
      detail: row.querySelector("p")?.textContent,
      buttons: Array.from(row.querySelectorAll("button"), (entry) => entry.textContent),
    }));
    expect(rows).toEqual([
      {
        title: "Product Engineer, Harbor Lane",
        detail: "Ready for you to check and apply.",
        buttons: ["Check and apply", "Dismiss"],
      },
      {
        title: "Support Developer, Northwind Atlas Needs attention",
        detail: "Did you submit this one?",
        buttons: ["Answer", "Dismiss"],
      },
      {
        title: "Application submitted",
        detail: "This application is recorded as submitted.",
        buttons: ["Open application", "Dismiss"],
      },
    ]);
  });

  it("keeps the whole list in its general wording when no job can be read", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input) =>
        String(input).endsWith("/search")
          ? Response.json({}, { status: 503 })
          : Response.json({ items: listed, unreadCount: 3 }),
      ),
    );
    await render();
    await act(async () => {});
    expect(container.textContent).toContain("Review your application");
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("loads the next page with the cursor and appends it", async () => {
    const pages: string[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith("/search")) return Response.json({ items: [] });
      pages.push(url);
      return pages.length === 1
        ? Response.json({ items: [item("1")], unreadCount: 2, nextCursor: "abc_1" })
        : Response.json({ items: [item("2")], unreadCount: 2 });
    });
    vi.stubGlobal("fetch", fetchMock);
    await render();
    await act(async () => button(/show more/i)?.click());
    await act(async () => {});
    expect(container.querySelectorAll("li")).toHaveLength(2);
    expect(pages[1]).toContain("cursor=abc_1");
    expect(button(/show more/i)).toBeUndefined();
  });
});
