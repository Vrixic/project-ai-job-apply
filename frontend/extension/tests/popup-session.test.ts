// @vitest-environment jsdom
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sanitizeSnapshot } from "../lib/job-capture";
import { createPendingIntent } from "../lib/pending-queue";

const popupHtml = await readFile(
  resolve(dirname(fileURLToPath(import.meta.url)), "../static/popup.html"),
  "utf8",
);

interface SessionStatus {
  apiConfigured: boolean;
  authenticated: boolean;
  configured: boolean;
  refreshAvailable: boolean;
}

const expiredSession: SessionStatus = {
  apiConfigured: true,
  authenticated: false,
  configured: true,
  refreshAvailable: true,
};

function button(id: string): HTMLButtonElement {
  const element = document.querySelector<HTMLButtonElement>(`#${id}`);
  if (!element) throw new Error("Missing generated fixture control");
  return element;
}

async function idle(): Promise<void> {
  await vi.waitFor(() => {
    expect(document.querySelector("main")?.getAttribute("aria-busy")).toBe("false");
  });
}

async function popup(status: SessionStatus) {
  const sendMessage = vi.fn(
    async (
      message: unknown,
    ): Promise<{ ok: boolean; status: SessionStatus; error?: string; cause?: string }> =>
      // An ended session is turned down when the panel renews it.
      (message as { action?: string }).action === "refresh" && !status.authenticated
        ? { ok: false, status, cause: "token_request_failed" }
        : { ok: true, status },
  );
  vi.stubGlobal("chrome", {
    runtime: {
      id: "me",
      sendMessage,
      getManifest: () => ({ version: "0.2.0" }),
      onMessage: { addListener: vi.fn() },
    },
    tabs: {
      query: vi.fn(async () => [{ id: 7 }]),
      onActivated: { addListener: vi.fn() },
      onUpdated: { addListener: vi.fn() },
    },
  });
  await import("../entrypoints/popup");
  await idle();
  expect(sendMessage).toHaveBeenCalledWith({ action: "status" });
  // It asked once whether the toolbar icon was clicked on the page in front; here it was not.
  await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledWith({ action: "capture_clicked" }));
  await idle();
  sendMessage.mockClear();
  return sendMessage;
}

describe("popup retained-session lifecycle", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
    document.body.innerHTML = new DOMParser().parseFromString(
      popupHtml,
      "text/html",
    ).body.innerHTML;
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Network forbidden in this test")));
  });

  it.each([
    // authenticated, refreshAvailable, login hidden, logout hidden, words
    [false, true, false, false, "Sign in again"],
    [true, true, true, false, "Signed in"],
    [true, false, true, false, "Signed in"],
    [false, false, false, true, "Signed out"],
  ] as const)(
    "offers only relevant controls for authenticated=%s and refreshAvailable=%s",
    async (authenticated, refreshAvailable, loginHidden, logoutHidden, words) => {
      await popup({ ...expiredSession, authenticated, refreshAvailable });
      expect(button("login").hidden).toBe(loginHidden);
      expect(button("logout").hidden).toBe(logoutHidden);
      expect(button("contribute").disabled).toBe(true);
      expect(button("inspect").getAttribute("aria-disabled")).toBe("false");
      expect(document.querySelector("#auth-status")?.textContent).toBe(words);
      expect(document.documentElement.hasAttribute("data-session-ended")).toBe(
        !authenticated && refreshAvailable,
      );
    },
  );

  it("keeps auth controls hidden when public identity configuration is absent", async () => {
    await popup({ ...expiredSession, configured: false, refreshAvailable: false });
    expect(button("login").hidden).toBe(true);
    expect(button("logout").hidden).toBe(true);
    expect(button("inspect").getAttribute("aria-disabled")).toBe("false");
  });

  it.each([
    ["acknowledged", "Job received for review."],
    ["pending", "it is not known yet whether it was shared"],
    ["stopped", "Sharing stopped, and it is not known"],
    ["blocked", "waits for the account that shared it"],
    ["unconfirmed", "It is not known whether the job was shared"],
    [undefined, "It is not known whether the job was shared"],
  ])(
    "runs the product add flow without diagnostic panels: %s",
    async (deliveryOutcome, expected) => {
      for (const selector of ["#queue-panel", "#contributions-panel", "#appeal-dialog"]) {
        document.querySelector(selector)?.remove();
      }
      const status = { ...expiredSession, authenticated: true };
      const sendMessage = await popup(status);
      const capture = sanitizeSnapshot(
        { canonicalUrl: "https://jobs.lever.co/example/123", title: "Engineer" },
        "lever",
        "lever-posting-v1",
      );
      sendMessage.mockResolvedValueOnce({
        ok: true,
        status,
        ...{
          capture,
          delivery: {
            contribution: { ready: true, reason: "ready" },
            privateSave: { ready: true, reason: "ready" },
          },
        },
      });
      button("inspect").click();
      await idle();
      expect(button("contribute").disabled).toBe(false);
      sendMessage.mockResolvedValueOnce({
        ok: true,
        status,
        ...{
          deliveryOutcome,
          queue: { pending: 3, stopped: 2, blocked: 1 },
          receipts: [
            { contributionId: "018f0000-0000-7000-8000-000000000004", state: "published" },
          ],
        },
      });
      button("contribute").click();
      await idle();
      expect(document.querySelector("#detail")?.textContent).toContain(expected);
      const outcome = document.querySelector<HTMLElement>("#contribute-outcome");
      expect(outcome?.hidden).toBe(false);
      expect(outcome?.textContent).toContain(expected);
      expect(button("contribute").disabled).toBe(true);
      expect(document.body.textContent).not.toContain("3 pending");
      expect(document.body.textContent).not.toContain("added to search");
      expect(document.querySelector("#queue-panel")).toBeNull();
      expect(document.querySelector("#contributions-panel")).toBeNull();
      expect(sendMessage).toHaveBeenLastCalledWith({
        action: "enqueue",
        intent: "contribute",
        approvedFields: [],
      });
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it("retains the product preview and reports an add failure without diagnostic panels", async () => {
    for (const selector of ["#queue-panel", "#contributions-panel", "#appeal-dialog"])
      document.querySelector(selector)?.remove();
    const status = { ...expiredSession, authenticated: true };
    const sendMessage = await popup(status);
    sendMessage.mockResolvedValueOnce({
      ok: true,
      status,
      ...{
        capture: sanitizeSnapshot(
          { canonicalUrl: "https://jobs.lever.co/example/123", title: "Engineer" },
          "lever",
          "lever-posting-v1",
        ),
        delivery: {
          contribution: { ready: true, reason: "ready" },
          privateSave: { ready: true, reason: "ready" },
        },
      },
    });
    button("inspect").click();
    await idle();
    sendMessage.mockResolvedValueOnce({ ok: false, status, error: "The action did not complete." });
    button("contribute").click();
    await idle();
    expect(document.querySelector("#detail")?.textContent).toBe("The action did not complete.");
    expect(document.querySelector<HTMLElement>("#preview")?.hidden).toBe(false);
    expect(document.querySelector("#contribute-outcome")?.textContent).toBe(
      "The action did not complete.",
    );
    expect(button("contribute").disabled).toBe(false);
    expect(document.body.textContent).not.toContain("Job received for review");
  });

  it("loads shared jobs only after its explicit button and distinguishes missing local history", async () => {
    const status = { ...expiredSession, authenticated: true };
    const sendMessage = await popup(status);
    sendMessage.mockResolvedValueOnce({
      ok: true,
      status,
      ...{ receipts: [], sharedJobsState: "cached" },
    });
    button("inspect").click();
    await idle();
    expect(document.querySelector("#contributions-status")?.textContent).toBe("History not loaded");
    expect(document.querySelector("#contribution-list")?.textContent).toContain(
      "does not mean your shared jobs were deleted",
    );
    expect(button("refresh-shared-jobs").disabled).toBe(false);
    sendMessage.mockResolvedValueOnce({
      ok: true,
      status,
      ...{
        receipts: [
          { contributionId: "018f0000-0000-7000-8000-000000000004", state: "awaiting_trust" },
        ],
        sharedJobsState: "refreshed",
      },
    });
    button("refresh-shared-jobs").click();
    await idle();
    expect(sendMessage).toHaveBeenLastCalledWith({ action: "shared_jobs_refresh" });
    expect(document.querySelector("#contributions-status")?.textContent).toBe("1 saved");
    expect(document.querySelector("#contribution-list")?.textContent).toContain("Being reviewed.");
    expect(document.querySelector("#shared-jobs-status")?.textContent).toContain(
      "Use Refresh status",
    );
    expect(document.activeElement?.id).toBe("shared-jobs-status");
    expect(sendMessage).toHaveBeenCalledTimes(2);
  });

  it("does not show a signed-out account as having no shared jobs", async () => {
    await popup(expiredSession);
    expect(button("refresh-shared-jobs").disabled).toBe(true);
    expect(document.querySelector("#contributions-status")?.textContent).toBe("Sign in required");
    expect(document.querySelector("#shared-jobs-status")?.textContent).toContain(
      "Sign in to load your shared jobs",
    );
    expect(document.querySelector("#contribution-list")?.textContent).not.toContain(
      "No shared jobs",
    );
  });

  it("shows a genuine empty account only after a successful owner history load", async () => {
    const status = { ...expiredSession, authenticated: true };
    const sendMessage = await popup(status);
    sendMessage.mockResolvedValueOnce({
      ok: true,
      status,
      ...{ receipts: [], sharedJobsState: "refreshed" },
    });
    button("refresh-shared-jobs").click();
    await idle();
    expect(document.querySelector("#contributions-status")?.textContent).toBe("No shared jobs");
    expect(document.querySelector("#contribution-list")?.textContent).toContain(
      "No shared jobs were returned for this account",
    );
  });

  it("keeps cancelled sign-in distinct from unavailable history", async () => {
    const status = { ...expiredSession, refreshAvailable: false };
    const sendMessage = await popup(status);
    sendMessage.mockResolvedValueOnce({
      ok: false,
      status,
      error: "Authentication action cancelled.",
      ...{ receipts: [], sharedJobsState: "sign_in_required" },
    });
    button("login").click();
    await idle();
    expect(sendMessage).toHaveBeenLastCalledWith({ action: "login" });
    expect(document.querySelector("#contributions-status")?.textContent).toBe("Sign in required");
    expect(document.querySelector("#detail")?.textContent).toBe("Authentication action cancelled.");
    expect(document.body.textContent).not.toContain("History unavailable");
    expect(button("refresh-shared-jobs").disabled).toBe(true);
    expect(button("login").hidden).toBe(false);
    expect(button("logout").hidden).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps a loaded withdrawn entry through offline failure and online recovery", async () => {
    const status = { ...expiredSession, authenticated: true };
    const sendMessage = await popup(status);
    for (const sharedJobsState of ["refreshed", "unavailable", "refreshed"] as const) {
      sendMessage.mockResolvedValueOnce({
        ok: sharedJobsState === "refreshed",
        status,
        ...{
          receipts: [
            { contributionId: "018f0000-0000-7000-8000-000000000004", state: "withdrawn" },
          ],
          sharedJobsState,
        },
      });
      button("refresh-shared-jobs").click();
      await idle();
      expect(document.querySelector("#contributions-status")?.textContent).toBe("1 saved");
      expect(document.querySelector("#contribution-list")?.textContent).toContain("Withdrawn.");
      expect(document.querySelector("#shared-jobs-status")?.textContent).toContain(
        sharedJobsState === "unavailable"
          ? "The saved list was kept"
          : "Your latest shared jobs were loaded",
      );
    }
    expect(sendMessage).toHaveBeenCalledTimes(3);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps saved receipt controls visible when history loading fails", async () => {
    const status = { ...expiredSession, authenticated: true };
    const sendMessage = await popup(status);
    sendMessage.mockResolvedValueOnce({
      ok: true,
      status,
      ...{
        receipts: [{ contributionId: "018f0000-0000-7000-8000-000000000004", state: "published" }],
        sharedJobsState: "unavailable",
      },
    });
    button("refresh-shared-jobs").click();
    await idle();
    expect(document.querySelector("#contributions-status")?.textContent).toBe("1 saved");
    expect(document.querySelector("#contribution-list")?.textContent).toContain("Refresh status");
    expect(document.querySelector("#shared-jobs-status")?.textContent).toContain(
      "The saved list was kept",
    );
    expect(button("refresh-shared-jobs").disabled).toBe(false);
  });

  /** The messages the panel sends from its first look on, with each answer given by its action. */
  async function opened(answer: (action: string) => object) {
    const actions: string[] = [];
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn(async ({ action }: { action: string }) => {
          actions.push(action);
          return answer(action);
        }),
        getManifest: () => ({ version: "0.2.0" }),
      },
    });
    await import("../entrypoints/popup");
    await vi.waitFor(() => expect(actions).toContain("capture_clicked"));
    await idle();
    return actions;
  }

  it("renews an ended session by itself, without sharing or reading anything", async () => {
    const actions = await opened((action) => ({
      ok: true,
      status: { ...expiredSession, authenticated: action !== "status" },
    }));
    expect(actions).toEqual(["status", "refresh", "capture_clicked"]);
    expect(document.querySelector("#auth-status")?.textContent).toBe("Signed in");
    expect(button("login").hidden).toBe(true);
    expect(document.documentElement.hasAttribute("data-session-ended")).toBe(false);
    expect(button("contribute").disabled).toBe(true);
  });

  it("tries to renew one time, then offers only Sign in, with Sign out below", async () => {
    const actions = await opened((action) => ({
      ok: action !== "refresh",
      status: expiredSession,
      ...(action === "refresh" ? { cause: "token_request_failed" } : {}),
    }));
    button("inspect").click();
    await idle();
    button("inspect").click();
    await idle();
    expect(actions.filter((action) => action === "refresh")).toHaveLength(1);
    const shown = [...document.querySelectorAll<HTMLButtonElement>(".session-card button")].filter(
      (one) => !one.hidden,
    );
    expect(shown.map((one) => one.id)).toEqual(["login", "logout"]);
    expect(button("login").classList.contains("quiet")).toBe(false);
    expect(document.querySelector("#detail")?.textContent).not.toMatch(/Auth0|refresh/iu);
  });

  it.each(["sign_in_not_reached", "invalid_token_response", undefined])(
    "does not call the session ended without an answer, and offers Try again (%s)",
    async (cause) => {
      let online = false;
      const actions = await opened((action) => ({
        ok: online || action !== "refresh",
        status: { ...expiredSession, authenticated: online && action === "refresh" },
        ...(action === "refresh" && !online ? { cause } : {}),
      }));
      const tries = () => actions.filter((action) => action === "refresh").length;
      button("inspect").click();
      await idle();
      expect(tries()).toBe(1);
      expect(document.documentElement.hasAttribute("data-session-ended")).toBe(false);
      expect(document.querySelector("#detail")?.textContent).toContain("cannot be reached");
      expect(document.body.textContent).not.toContain("You were signed out to keep");
      expect([button("login").hidden, button("retry-session").hidden]).toEqual([true, false]);
      // Back online it is tried once more by itself, however often that is reported.
      for (let report = 0; report < 3; report++) {
        window.dispatchEvent(new Event("online"));
        await idle();
      }
      await vi.waitFor(() => expect(tries()).toBe(2));
      await idle();
      online = true;
      button("retry-session").click();
      await vi.waitFor(() =>
        expect(document.querySelector("#auth-status")?.textContent).toBe("Signed in"),
      );
      expect(button("retry-session").hidden).toBe(true);
      expect(tries()).toBe(3);
    },
  );

  it("never signs in again after Sign out", async () => {
    const sendMessage = await popup({ ...expiredSession, authenticated: true });
    sendMessage.mockResolvedValueOnce({ ok: false, status: expiredSession, error: "Not now." });
    button("logout").click();
    await idle();
    expect(sendMessage.mock.calls).toEqual([[{ action: "logout" }]]);
  });

  it("lets the owner clear an expired retained session and shows unconfirmed revocation honestly", async () => {
    const sendMessage = await popup(expiredSession);
    expect(button("logout").hidden).toBe(false);
    const error = "You are signed out on this device, but not confirmed everywhere.";
    sendMessage.mockResolvedValueOnce({
      ok: false,
      status: { ...expiredSession, refreshAvailable: false },
      error,
      ...{ cause: "sign_out_not_confirmed" },
    });
    button("logout").click();
    await idle();
    expect(sendMessage).toHaveBeenLastCalledWith({ action: "logout" });
    expect(document.querySelector("#detail")?.textContent).toBe(error);
    const support = document.querySelector<HTMLDetailsElement>("#session-support");
    expect(support?.hidden).toBe(false);
    expect(support?.open).toBe(false);
    expect(support?.textContent).toContain("sign_out_not_confirmed");
    expect(button("logout").hidden).toBe(true);
    expect(button("inspect").getAttribute("aria-disabled")).toBe("false");
  });

  it("keeps clearing an ended session possible when the extension does not answer", async () => {
    const sendMessage = await popup(expiredSession);
    sendMessage.mockRejectedValueOnce(new Error("private-provider-error"));
    button("logout").click();
    await idle();
    expect(button("logout").hidden).toBe(false);
    expect(button("logout").disabled).toBe(false);
    expect(button("contribute").disabled).toBe(true);
    expect(document.querySelector("#detail")?.textContent).toBe(
      "The extension did not respond. Close and reopen it, then try again.",
    );
    expect(document.body.textContent).not.toContain("private-provider-error");
  });

  it.each([
    [undefined, "In person", true],
    ["unknown", "In person", true],
    ["on_site", "In person", false],
    ["remote", "Remote", false],
    ["hybrid", "Hybrid", false],
  ] as const)(
    "renders work type %s without sharing an assumption",
    async (workMode, label, assumed) => {
      const status = { ...expiredSession, authenticated: true };
      const sendMessage = await popup(status);
      const capture = sanitizeSnapshot(
        {
          canonicalUrl: "https://jobs.lever.co/example/123",
          title: "Engineer",
          ...(workMode === undefined ? {} : { workMode }),
        },
        "lever",
        "lever-posting-v1",
      );
      sendMessage.mockResolvedValueOnce({
        ok: true,
        status,
        ...{ capture, delivery: { contribution: { ready: true, reason: "ready" } } },
      });
      button("inspect").click();
      await idle();
      const row = [...document.querySelectorAll(".field-row")].find(
        (element) => element.querySelector(".field-label")?.textContent === "Work type",
      );
      expect(row?.textContent).toContain(label);
      expect(row?.textContent).not.toContain("Unavailable");
      expect(row?.getAttribute("data-field-kind")).toBe(assumed ? "display" : "included");
      expect(row?.querySelector("input")).toBeNull();
      if (assumed) expect(row?.textContent).toBe("Work typeIn person (the page does not say)");
      expect(document.querySelector("#selection-summary")?.textContent).not.toContain("assumed");
      button("contribute").click();
      await idle();
      expect(sendMessage).toHaveBeenLastCalledWith({
        action: "enqueue",
        approvedFields: assumed ? [] : ["workMode"],
        intent: "contribute",
      });
      expect(capture?.workMode).toBe(workMode);
    },
  );

  it("includes every available public field without per-field opt-outs or automatic delivery", async () => {
    const status = { ...expiredSession, authenticated: true };
    const sendMessage = await popup(status);
    const capture = sanitizeSnapshot(
      {
        canonicalUrl: "https://jobs.lever.co/example/123",
        title: "Engineer",
        company: "Example",
        location: "Example City",
        workMode: "remote",
        description: "Public job description",
        externalJobId: "123",
      },
      "lever",
      "lever-posting-v1",
    );
    sendMessage.mockResolvedValueOnce({
      ok: true,
      status,
      ...{ capture, delivery: { contribution: { ready: true, reason: "ready" } } },
    });
    button("inspect").click();
    await idle();
    expect(document.querySelectorAll('#field-list input[type="checkbox"]')).toHaveLength(0);
    expect(document.querySelector("#field-list")?.textContent).not.toContain("Optional");
    expect(sendMessage).toHaveBeenLastCalledWith({ action: "capture" });
    button("contribute").click();
    await idle();
    expect(sendMessage).toHaveBeenLastCalledWith({
      action: "enqueue",
      intent: "contribute",
      approvedFields: ["company", "location", "workMode", "description", "externalJobId"],
    });
  });

  it("shows unsupported optional text as unavailable and submits only visible selected fields", async () => {
    const status = { ...expiredSession, authenticated: true };
    const sendMessage = await popup(status);
    const capture = sanitizeSnapshot(
      {
        canonicalUrl: "https://jobs.lever.co/example/123",
        title: "Engineer",
        company: "Example Company",
        description: "<p>Synthetic threshold > 10</p>",
      },
      "lever",
      "lever-posting-v1",
    );
    expect(capture).toBeDefined();
    sendMessage.mockResolvedValueOnce({
      ok: true,
      status,
      ...{
        capture,
        delivery: {
          contribution: { ready: true, reason: "ready" },
          privateSave: { ready: true, reason: "ready" },
        },
      },
    });
    button("inspect").click();
    await idle();
    const row = document.querySelector('[data-field="description"]');
    expect(row?.querySelector("input")).toBeNull();
    expect(row?.getAttribute("data-field-kind")).toBe("unavailable");
    expect(row?.textContent).toContain("Not found on this page");
    expect(document.body.textContent).not.toContain("Synthetic threshold");
    expect(document.querySelector("#selection-summary")?.textContent).toContain(
      "not found on this page",
    );
    expect(button("contribute").disabled).toBe(false);
    button("contribute").click();
    await idle();
    expect(sendMessage).toHaveBeenLastCalledWith({
      action: "enqueue",
      approvedFields: ["company"],
      intent: "contribute",
    });
  });

  it("asks for a refresh instead of sending a Workday job that names no employer", async () => {
    const status = { ...expiredSession, authenticated: true };
    const sendMessage = await popup(status);
    const capture = sanitizeSnapshot(
      {
        canonicalUrl: "https://synthetic.wd5.myworkdayjobs.com/Careers/job/Engineer_JR-0101",
        title: "Engineer",
        location: "Example City",
        description: "Synthetic description",
      },
      "workday",
      "workday-job-posting-v1",
    );
    const ready = { ready: true, reason: "ready" };
    sendMessage.mockResolvedValueOnce({
      ok: true,
      status,
      ...{ capture, delivery: { contribution: ready, privateSave: ready } },
    });
    button("inspect").click();
    await idle();
    expect(button("contribute").disabled).toBe(true);
    const answer = document.querySelector<HTMLElement>("#contribute-outcome");
    expect(answer?.hidden).toBe(false);
    expect(answer?.textContent).toContain("Refresh the page, then press Read this page again.");
    expect(document.querySelector("#selection-summary")?.textContent).toContain(
      "cannot be shared yet",
    );
  });

  it("shows literal comparisons as selected description text and enqueues that visible field", async () => {
    const status = { ...expiredSession, authenticated: true };
    const sendMessage = await popup(status);
    const publicDescription = "Synthetic threshold < 10 and > 5";
    const capture = sanitizeSnapshot(
      {
        canonicalUrl: "https://jobs.ashbyhq.com/example/posting-42",
        title: "Engineer",
        description: publicDescription,
      },
      "ashby",
      "ashby-job-board-v1",
    );
    sendMessage.mockResolvedValueOnce({
      ok: true,
      status,
      ...{ capture, delivery: { contribution: { ready: true, reason: "ready" } } },
    });
    button("inspect").click();
    await idle();
    const description = document.querySelector('[data-field="description"]');
    expect(description?.querySelector("input")).toBeNull();
    expect(description?.textContent).toContain(publicDescription);
    expect(button("contribute").disabled).toBe(false);
    button("contribute").click();
    await idle();
    expect(sendMessage).toHaveBeenLastCalledWith({
      action: "enqueue",
      approvedFields: ["description"],
      intent: "contribute",
    });
  });

  it.each([18_185, 50_000])(
    "keeps the complete %i-character value one press away and through enqueue",
    async (length) => {
      const status = { ...expiredSession, authenticated: true };
      const sendMessage = await popup(status);
      const tail = " COMPLETE SYNTHETIC TAIL >= 5";
      const publicDescription = `${"x".repeat(length - tail.length)}${tail}`;
      const capture = sanitizeSnapshot(
        {
          canonicalUrl: "https://jobs.ashbyhq.com/example/posting-42",
          title: "Engineer",
          description: publicDescription,
        },
        "ashby",
        "ashby-job-board-v1",
      );
      if (!capture) throw new Error("Expected a sanitized capture");
      sendMessage.mockResolvedValueOnce({
        ok: true,
        status,
        ...{ capture, delivery: { contribution: { ready: true, reason: "ready" } } },
      });
      button("inspect").click();
      await idle();
      const row = document.querySelector('[data-field="description"]');
      const value = row?.querySelector<HTMLElement>(".field-value");
      const fold = row?.closest("details");
      expect(row?.querySelector("input")).toBeNull();
      expect(value?.textContent).toBe(publicDescription);
      // Folded, and nothing cut off or behind a second press once it is opened.
      expect(fold?.open).toBe(false);
      expect(fold?.querySelector("summary")?.textContent).toBe("Description found");
      expect(value?.classList.contains("is-collapsed")).toBe(false);
      button("contribute").click();
      await idle();
      expect(sendMessage).toHaveBeenLastCalledWith({
        action: "enqueue",
        approvedFields: ["description"],
        intent: "contribute",
      });
      const pending = createPendingIntent({
        approvedFields: ["description"],
        capture,
        identityFence: "synthetic-account-fence",
        intent: "contribute",
        retentionMilliseconds: 86_400_000,
      });
      expect(pending.capture.description).toBe(publicDescription);
      expect(JSON.parse(JSON.stringify(pending)).capture.description).toBe(publicDescription);
    },
  );

  it("keeps a wire-oversized full preview intact after the background refuses delivery", async () => {
    const status = { ...expiredSession, authenticated: true };
    const sendMessage = await popup(status);
    const publicDescription = "漢".repeat(50_000);
    const capture = sanitizeSnapshot(
      {
        canonicalUrl: "https://jobs.ashbyhq.com/example/posting-42",
        title: "Engineer",
        description: publicDescription,
      },
      "ashby",
      "ashby-job-board-v1",
    );
    sendMessage.mockResolvedValueOnce({
      ok: true,
      status,
      ...{ capture, delivery: { contribution: { ready: true, reason: "ready" } } },
    });
    button("inspect").click();
    await idle();
    const error =
      "The job details are too large to send. This job cannot be shared. No shortened text was shared.";
    sendMessage.mockResolvedValueOnce({ ok: false, status, error });
    button("contribute").click();
    await idle();
    expect(document.querySelector("#detail")?.textContent).toBe(error);
    const row = document.querySelector('[data-field="description"]');
    expect(row?.querySelector(".field-value")?.textContent).toBe(publicDescription);
    expect(row?.querySelector("input")).toBeNull();
    expect(button("contribute").disabled).toBe(false);
    button("contribute").click();
    await idle();
    expect(sendMessage).toHaveBeenLastCalledWith({
      action: "enqueue",
      approvedFields: ["description"],
      intent: "contribute",
    });
  });

  it.each([
    ["too_long", "The description is longer than 50,000 characters."],
    ["source_too_large", "The description is too large to read safely."],
  ] as const)(
    "explains %s without exposing or enqueueing a shortened description",
    async (reason, message) => {
      const status = { ...expiredSession, authenticated: true };
      const sendMessage = await popup(status);
      const capture = sanitizeSnapshot(
        {
          canonicalUrl: "https://jobs.ashbyhq.com/example/posting-42",
          title: "Engineer",
          descriptionUnavailableReason: reason,
        },
        "ashby",
        "ashby-job-board-v1",
      );
      sendMessage.mockResolvedValueOnce({
        ok: true,
        status,
        ...{ capture, delivery: { contribution: { ready: true, reason: "ready" } } },
      });
      button("inspect").click();
      await idle();
      const row = document.querySelector('[data-field="description"]');
      expect(row?.querySelector("input")).toBeNull();
      expect(row?.textContent).toContain(message);
      expect(row?.textContent).toContain("No shortened description is shared.");
      button("contribute").click();
      await idle();
      expect(sendMessage).toHaveBeenLastCalledWith({
        action: "enqueue",
        approvedFields: [],
        intent: "contribute",
      });
    },
  );

  it("reads the page for a click on the icon, and never for a tab change or another notice", async () => {
    const status = { ...expiredSession, authenticated: true };
    const sendMessage = await popup(status);
    const heard = vi.mocked(chrome.runtime.onMessage.addListener).mock.calls.map(([one]) => one);
    const notice = async (message: object) => {
      for (const listener of heard) listener(message, { id: "me" }, () => undefined);
      await new Promise((resolve) => setTimeout(resolve, 0));
      await idle();
    };
    const reads = () =>
      sendMessage.mock.calls.filter(([message]) =>
        String((message as { action: string }).action).startsWith("capture"),
      );
    // An application was armed, or the page in front changed.
    await notice({ panel: "panel_notice" });
    vi.mocked(chrome.tabs.query).mockResolvedValue([{ id: 8 }] as never);
    for (const [listener] of vi.mocked(chrome.tabs.onActivated.addListener).mock.calls)
      (listener as () => void)();
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledWith({ action: "status" }));
    await idle();
    expect(reads()).toEqual([]);
    const capture = sanitizeSnapshot(
      {
        canonicalUrl: "https://jobs.lever.co/example/123",
        title: "Engineer",
        company: "Harbor Lane",
        description: "Every word of it.",
      },
      "lever",
      "lever-posting-v1",
    );
    sendMessage.mockResolvedValueOnce({
      ok: true,
      status,
      ...{ capture, delivery: { contribution: { ready: true, reason: "ready" } } },
    });
    await notice({ panel: "panel_notice", icon: true });
    expect(reads()).toEqual([[{ action: "capture_clicked" }]]);
    // Everything that would be sent is there, and nothing is sent before Share this job.
    const shown = document.querySelector("#preview")?.textContent;
    for (const words of [
      "Engineer",
      "Harbor Lane",
      "Every word of it.",
      "https://jobs.lever.co/example/123",
      "Only what is shown here is sent.",
    ])
      expect(shown).toContain(words);
    expect(button("contribute").textContent).toBe("Share this job");
    expect(sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ action: "enqueue" }));
  });

  it("never says that it is reading when the icon was not clicked", async () => {
    const status = { ...expiredSession, refreshAvailable: false };
    const texts: string[] = [];
    const sendMessage = vi.fn(async ({ action }: { action: string }) => {
      texts.push(document.querySelector("#detail")?.textContent ?? "");
      // What the worker answers when there was no click: nothing but ok.
      return action === "capture_clicked" ? { ok: true } : { ok: true, status };
    });
    vi.stubGlobal("chrome", {
      runtime: { id: "me", sendMessage, getManifest: () => ({ version: "0.2.0" }) },
    });
    await import("../entrypoints/popup");
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledWith({ action: "capture_clicked" }));
    await idle();
    texts.push(document.querySelector("#detail")?.textContent ?? "");
    expect(texts.join(" ")).not.toContain("Reading this page");
    expect(texts.at(-1)).toBe("Sign in to share a job.");
    expect(button("inspect").getAttribute("aria-disabled")).toBe("false");
  });

  it("does not read a clicked page while an application is open", async () => {
    const sendMessage = await popup({ ...expiredSession, authenticated: true });
    document.documentElement.setAttribute("data-application-open", "");
    try {
      for (const [listener] of vi.mocked(chrome.runtime.onMessage.addListener).mock.calls)
        listener({ panel: "panel_notice", icon: true }, { id: "me" }, () => undefined);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(sendMessage).not.toHaveBeenCalled();
    } finally {
      document.documentElement.removeAttribute("data-application-open");
    }
  });

  describe("while a page is being read", () => {
    const READING = "Reading this page…";
    const status = { ...expiredSession, authenticated: true };
    const ready = { contribution: { ready: true, reason: "ready" } };
    const capture = sanitizeSnapshot(
      { canonicalUrl: "https://jobs.lever.co/example/123", title: "Engineer" },
      "lever",
      "lever-posting-v1",
    );
    /** Everything the panel says about reading, apart from what only a screen reader hears. */
    const said = () => {
      const copy = document.body.cloneNode(true) as HTMLElement;
      copy.querySelector("#reading-status")?.remove();
      return [...copy.querySelectorAll("button, p, span")]
        .filter((element) => element.textContent?.includes(READING))
        .map((element) => element.id);
    };
    const spoken = () => document.querySelector("#reading-status")?.textContent;
    const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
    const backToNormal = () => {
      expect(said()).toEqual([]);
      expect(spoken()).toBe("");
      expect(button("inspect").textContent).toBe("Read this page");
      expect(button("inspect").getAttribute("aria-disabled")).toBe("false");
      expect(button("logout").disabled).toBe(false);
    };
    /** The worker's answer to the read is given by the test. */
    async function held(action: "capture" | "capture_clicked" = "capture") {
      const sendMessage = await popup(status);
      let answer: (response: object) => void = () => undefined;
      let fail: (error: Error) => void = () => undefined;
      sendMessage.mockImplementation((message) =>
        (message as { action: string }).action === action
          ? new Promise((resolve, reject) => {
              answer = resolve as typeof answer;
              fail = reject;
            })
          : Promise.resolve({ ok: true, status }),
      );
      const reads = () =>
        sendMessage.mock.calls.filter(([message]) =>
          (message as { action: string }).action.startsWith("capture"),
        ).length;
      const notice = async (message: object, sender: object = { id: "me" }) => {
        for (const [listener] of vi.mocked(chrome.runtime.onMessage.addListener).mock.calls)
          listener(message, sender, () => undefined);
        await settle();
      };
      return {
        answer: async (response: object) => {
          answer(response);
          await settle();
        },
        fail: async () => {
          fail(new Error("worker gone"));
          await settle();
        },
        notice,
        reads,
      };
    }
    const press = async () => {
      button("inspect").focus();
      button("inspect").click();
      await settle();
    };

    it("says nothing about reading when it cannot see the tab", async () => {
      // The worker answers a panel that opened without a click with ok alone.
      const sendMessage = vi.fn(async ({ action }: { action: string }) =>
        action === "status" ? { ok: true, status } : { ok: true },
      );
      vi.stubGlobal("chrome", {
        runtime: { id: "me", sendMessage, getManifest: () => ({ version: "0.2.0" }) },
        tabs: { query: vi.fn(async () => [{ id: 7 }]) },
      });
      await import("../entrypoints/popup");
      await vi.waitFor(() =>
        expect(sendMessage).toHaveBeenCalledWith({ action: "capture_clicked" }),
      );
      await idle();
      expect(document.querySelector("#inspect-hint")?.textContent).toContain(
        "ApplyDash cannot see this tab yet.",
      );
      backToNormal();
    });

    it("says so on the button alone, keeps the focus there and takes no second press", async () => {
      const worker = await held();
      await press();
      expect(said()).toEqual(["inspect"]);
      expect(button("inspect").textContent).toBe(READING);
      expect(button("inspect").getAttribute("aria-disabled")).toBe("true");
      expect(document.activeElement).toBe(button("inspect"));
      // Announced once, from outside the part that is marked busy.
      expect(spoken()).toBe(READING);
      expect(document.querySelector("#reading-status")?.getAttribute("role")).toBe("status");
      expect(document.querySelector("main #reading-status")).toBeNull();
      button("inspect").click();
      await settle();
      expect(worker.reads()).toBe(1);
      await worker.answer({ ok: true, status, capture, delivery: ready });
      backToNormal();
      expect(document.querySelector("#preview-heading")?.textContent).toBe("Engineer");
    });

    it.each([
      ["was refused", { ok: false, status, error: "No job was found on this page." }],
      ["was refused without a status", { ok: false, error: "No job was found on this page." }],
    ])("clears when the read %s, and says why", async (_name, response) => {
      const worker = await held();
      await press();
      await worker.answer(response);
      backToNormal();
      expect(document.activeElement).toBe(button("inspect"));
      expect(document.querySelector("#detail")?.textContent).toBe("No job was found on this page.");
      await press();
      expect(worker.reads()).toBe(2);
    });

    it("clears when the worker never answers because it is gone", async () => {
      const worker = await held();
      await press();
      await worker.fail();
      backToNormal();
      expect(document.querySelector("#detail")?.textContent).toContain("did not respond");
    });

    it("clears when the candidate goes to another tab, and never shows that job there", async () => {
      const worker = await held();
      await press();
      vi.mocked(chrome.tabs.query).mockResolvedValue([{ id: 8 }] as never);
      for (const [listener] of vi.mocked(chrome.tabs.onActivated.addListener).mock.calls)
        (listener as () => void)();
      await vi.waitFor(() => expect(button("inspect").textContent).toBe("Read this page"));
      await idle();
      backToNormal();
      await worker.answer({ ok: true, status, capture, delivery: ready });
      backToNormal();
      expect(document.querySelector<HTMLElement>("#preview")?.hidden).toBe(true);
      // The next page can be read.
      await press();
      expect(worker.reads()).toBe(2);
    });

    it("says so for a clicked icon only once the worker reads, and clears without a job", async () => {
      const worker = await held("capture_clicked");
      await worker.notice({ panel: "panel_reading" });
      expect(said()).toEqual([]);
      await worker.notice({ panel: "panel_notice", icon: true });
      expect(worker.reads()).toBe(1);
      expect(said()).toEqual([]);
      await worker.notice({ panel: "panel_reading" }, { id: "another-extension" });
      expect(said()).toEqual([]);
      await worker.notice({ panel: "panel_reading" });
      expect(said()).toEqual(["inspect"]);
      await worker.answer({ ok: true });
      backToNormal();
    });
  });
});
