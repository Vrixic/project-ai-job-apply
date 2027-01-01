// @vitest-environment jsdom

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { minutesToTime, NotificationSettings, timeToMinutes } from "./notification-settings";

const preferences = (overrides: Record<string, unknown> = {}) => ({
  version: 1,
  inAppEnabled: true,
  emailEnabled: false,
  quietHours: { enabled: false, startMinute: 1320, endMinute: 420, timeZone: "UTC" },
  updatedAt: "2026-10-23T12:00:00.000Z",
  ...overrides,
});
const delivery = (overrides: Record<string, unknown> = {}) => ({
  ...overrides,
});

describe("NotificationSettings", () => {
  let container: HTMLDivElement;
  let root: Root;
  let calls: { method: string; path: string; body?: unknown }[];
  let state: { delivery: unknown; preferences: unknown };

  beforeEach(() => {
    vi.stubGlobal("React", React);
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    calls = [];
    state = { delivery: delivery(), preferences: preferences() };
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  function stubFetch(
    handler: (method: string, path: string, body: unknown) => Response | undefined = () =>
      undefined,
  ) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).replace("/api/platform/notifications", "");
        const method = init?.method ?? "GET";
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        calls.push({ method, path, ...(body === undefined ? {} : { body }) });
        const custom = handler(method, path, body);
        if (custom) return custom;
        if (method === "GET" && path === "/delivery") return Response.json(state.delivery);
        if (method === "GET" && path === "/preferences") return Response.json(state.preferences);
        if (method === "PUT" && path === "/delivery/email")
          return new Response(null, { status: 204 });
        return new Response(null, { status: 204 });
      }),
    );
  }

  async function render() {
    await act(async () => root.render(<NotificationSettings authenticated />));
    await act(async () => {});
  }

  const button = (label: RegExp) =>
    Array.from(container.querySelectorAll("button")).find((item) =>
      label.test(item.textContent ?? ""),
    );
  const click = async (label: RegExp) => {
    const target = button(label);
    expect(target, String(label)).toBeTruthy();
    await act(async () => target?.click());
    await act(async () => {});
  };
  async function type(input: HTMLInputElement | null, value: string) {
    if (!input) throw new Error("input missing");
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  const checkbox = (label: RegExp) =>
    Array.from(container.querySelectorAll("label"))
      .find((item) => label.test(item.textContent ?? ""))
      ?.querySelector("input") as HTMLInputElement | null;

  it("renders nothing when the platform serves no notifications", async () => {
    stubFetch(() => Response.json({}, { status: 404 }));
    await render();
    expect(container.textContent).toBe("");
  });

  it("shows a retry when the settings cannot be loaded", async () => {
    stubFetch(() => Response.json({}, { status: 503 }));
    await render();
    expect(container.textContent).toContain("temporarily unavailable");
    expect(button(/try again/i)).toBeTruthy();
  });

  it("records the account email before reading the status and asks for no address", async () => {
    stubFetch();
    await render();
    expect(container.textContent).toContain("only tells you to open the inbox");
    expect(calls[0]).toEqual({ method: "PUT", path: "/delivery/email" });
    expect(
      calls.findIndex((call) => call.path === "/delivery" && call.method === "GET"),
    ).toBeGreaterThan(0);
    expect(container.querySelector('input[type="email"]')).toBeNull();
    expect(button(/send confirmation code/i)).toBeUndefined();
    expect(container.textContent).toContain("could not confirm it yet");
  });

  it("still shows the settings when the account email cannot be recorded", async () => {
    stubFetch((method, path) =>
      method === "PUT" && path === "/delivery/email"
        ? Response.json({}, { status: 401 })
        : undefined,
    );
    await render();
    expect(container.textContent).toContain("How you hear about updates");
    expect(container.textContent).toContain("could not confirm it yet");
  });

  it("names the account address and explains an address that could not be delivered to", async () => {
    state.delivery = delivery({ email: { address: "person@example.com", state: "verified" } });
    stubFetch();
    await render();
    expect(container.textContent).toContain("person@example.com");
    expect(checkbox(/email me at/i)).toBeTruthy();

    await act(async () => root.unmount());
    root = createRoot(container);
    state.delivery = delivery({ email: { address: "person@example.com", state: "suppressed" } });
    await render();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "could not deliver to person@example.com",
    );
    expect(checkbox(/email me at/i)).toBeFalsy();
  });

  const verified = { email: { address: "person@example.com", state: "verified" } };
  const puts = () => calls.filter((call) => call.method === "PUT" && call.path === "/preferences");
  /** A server that keeps what it is sent, like the real one. */
  const keeping = (method: string, path: string, body: unknown) => {
    if (method !== "PUT" || path !== "/preferences") return undefined;
    const held = state.preferences as ReturnType<typeof preferences>;
    const sent = body as { emailEnabled: boolean; quietHours: typeof held.quietHours };
    state.preferences = { ...held, ...preferences({ ...sent, version: held.version + 1 }) };
    return Response.json(state.preferences);
  };
  async function leave(input: Element | undefined) {
    await act(async () => input?.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    await act(async () => {});
  }
  async function toggle(label: RegExp) {
    await act(async () => checkbox(label)?.click());
    await act(async () => {});
  }

  it("saves each switch by itself, each from the version before it", async () => {
    state.delivery = verified;
    stubFetch(keeping);
    await render();
    expect(button(/^save/i)).toBeUndefined();
    await act(async () => {
      checkbox(/email me at/i)?.click();
      checkbox(/hold email/i)?.click();
    });
    await act(async () => {});
    await vi.waitFor(() => expect(puts()).toHaveLength(2));
    await act(async () => {});
    expect(puts().map(({ body }) => body)).toMatchObject([
      { expectedVersion: 1, emailEnabled: true, quietHours: { enabled: false } },
      {
        expectedVersion: 2,
        emailEnabled: true,
        quietHours: { enabled: true, startMinute: 1320, endMinute: 420 },
      },
    ]);
    expect(container.querySelector(".notification-note")?.textContent).toBe("Saved.");
  });

  it.each([
    ["the server refuses", () => Response.json({}, { status: 503 })],
    [
      "the connection fails",
      () => {
        throw new TypeError("offline");
      },
    ],
  ])("puts the switch back and says so when %s", async (_name, answer) => {
    state.delivery = verified;
    stubFetch((method, path) =>
      method === "PUT" && path === "/preferences" ? answer() : undefined,
    );
    await render();
    for (const label of [/email me at/i, /hold email/i]) {
      await toggle(label);
      expect(checkbox(label)?.checked).toBe(false);
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(
        "Could not save, so nothing changed.",
      );
    }
  });

  it("shows how the settings are now when they were changed somewhere else", async () => {
    state.delivery = verified;
    stubFetch((method, path) => {
      if (method !== "PUT" || path !== "/preferences") return undefined;
      state.preferences = preferences({
        version: 5,
        quietHours: { enabled: true, startMinute: 60, endMinute: 120, timeZone: "UTC" },
      });
      return Response.json({}, { status: 409 });
    });
    await render();
    await toggle(/email me at/i);
    expect(checkbox(/email me at/i)?.checked).toBe(false);
    expect(checkbox(/hold email/i)?.checked).toBe(true);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("somewhere else");
  });

  it("saves the times only as a valid pair, when a field is left", async () => {
    state.delivery = verified;
    state.preferences = preferences({
      quietHours: { enabled: true, startMinute: 1320, endMinute: 420, timeZone: "UTC" },
    });
    stubFetch(keeping);
    await render();
    const times = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="time"]'));
    await leave(times[0]);
    await type(times[0] ?? null, "07:00");
    await leave(times[0]);
    expect(container.textContent).toContain("Choose two different times");
    expect(puts()).toHaveLength(0);
    await type(times[0] ?? null, "21:30");
    expect(puts()).toHaveLength(0);
    await leave(times[0]);
    expect(puts().map(({ body }) => body)).toMatchObject([
      { quietHours: { enabled: true, startMinute: 1290, endMinute: 420 } },
    ]);
  });

  it("keeps typed times and offers to send them again when saving fails", async () => {
    state.preferences = preferences({
      quietHours: { enabled: true, startMinute: 1320, endMinute: 420, timeZone: "UTC" },
    });
    let failing = true;
    stubFetch((method, path, body) => {
      if (method !== "PUT" || path !== "/preferences") return undefined;
      return failing ? Response.json({}, { status: 503 }) : keeping(method, path, body);
    });
    await render();
    const first = container.querySelector<HTMLInputElement>('input[type="time"]');
    await type(first, "21:30");
    await leave(first ?? undefined);
    expect(first?.value).toBe("21:30");
    expect(container.textContent).toContain("Could not save the times.");
    failing = false;
    await click(/try again/i);
    expect(container.textContent).toContain("Saved.");
  });

  it("never saves email on without a confirmed address", async () => {
    stubFetch(keeping);
    await render();
    await toggle(/hold email/i);
    expect(puts()[0]?.body).toMatchObject({ emailEnabled: false });
  });
});

describe("quiet hour time helpers", () => {
  it("converts between minutes and clock times", () => {
    expect(minutesToTime(1320)).toBe("22:00");
    expect(minutesToTime(5)).toBe("00:05");
    expect(timeToMinutes("22:00")).toBe(1320);
    expect(timeToMinutes("23:59")).toBe(1439);
    expect(timeToMinutes("24:00")).toBeUndefined();
    expect(timeToMinutes("7:5")).toBeUndefined();
    expect(timeToMinutes("")).toBeUndefined();
  });
});
