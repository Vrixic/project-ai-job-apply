// @ts-expect-error jsdom ships no types; only its documents are used, typed below.
import { JSDOM } from "jsdom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { providerForUrl } from "../lib/providers";
import { installSubmissionWatch, WATCH_ALARM, WATCH_STORAGE_KEY } from "../lib/submission-watch";
import { createSubmissionWatchPage } from "../lib/submission-watch-page";
import {
  isSubmissionSignalMessage,
  SUBMISSION_SIGNAL,
  SUBMISSION_WATCH,
} from "../lib/submission-watch-protocol";
import { APP, handoffFixture } from "./application-handoff-fixture";

// Synthetic pages: structure only, with invented employers and wording. Greenhouse and Lever follow
// public confirmation pages read on 2026-12-23. Ashby and Workday have not been seen after a real
// submission; their markers come from public descriptions.
const POSTING = "00000000-0000-4000-8000-000000000001";
const WORKDAY = "https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Remote/Engineer_R1/apply";
const workdayStep = (id: string, extra = "") =>
  `<div data-automation-id="applyFlowPage"><div data-automation-id="${id}">${extra}</div>
   <button data-automation-id="pageFooterNextButton">Submit</button></div>`;
const PAGES = {
  greenhouse: {
    form: "https://job-boards.greenhouse.io/acme/jobs/42",
    submit: "button",
    html: `<form id="application-form"><input required><button type="submit">Submit</button></form>`,
    invalid: `<form id="application-form"><input aria-invalid="true"><p role="alert">This field is required</p><button type="submit">Submit</button></form>`,
    done: "https://job-boards.greenhouse.io/acme/jobs/42/confirmation",
    accepted: `<div class="confirmation"><div class="confirmation__content"><h1>Merci, Acme</h1></div></div>`,
    ambiguous: `<main><h1>Something went wrong</h1></main>`,
    elsewhere: "https://job-boards.greenhouse.io/acme/jobs/43/confirmation",
  },
  // The form employers embed, opened as its own page (ADR-070). Read on public pages 2026-12-29.
  greenhouseEmbed: {
    form: "https://job-boards.greenhouse.io/embed/job_app?for=acme&token=8144196",
    submit: "button",
    html: `<form id="application-form"><input required><button type="submit">Submit</button></form>`,
    invalid: `<form id="application-form"><input aria-invalid="true"><button type="submit">Submit</button></form>`,
    done: "https://job-boards.greenhouse.io/embed/job_app/confirmation?for=acme&token=8144196",
    accepted: `<div class="confirmation"><div class="confirmation__content"><h1>Thank you</h1></div></div>`,
    ambiguous: `<main><h1>Something went wrong</h1></main>`,
    elsewhere: "https://job-boards.greenhouse.io/embed/job_app/confirmation?for=acme&token=8144197",
  },
  lever: {
    form: `https://jobs.lever.co/acme/${POSTING}/apply`,
    submit: "button",
    html: `<form id="application-form"><button id="btn-submit" type="button">Submit</button></form>`,
    invalid: `<form id="application-form"><p class="error">Required</p><button id="btn-submit" type="button">Submit</button></form>`,
    done: `https://jobs.lever.co/acme/${POSTING}/thanks`,
    accepted: `<div class="confirmation-message"><h3 data-qa="msg-submit-success">Application submitted!</h3></div>`,
    ambiguous: `<h2>Already received</h2>`,
    elsewhere: "https://jobs.lever.co/acme/00000000-0000-4000-8000-000000000002/thanks",
  },
  ashby: {
    form: `https://jobs.ashbyhq.com/acme/${POSTING}/application`,
    submit: "button",
    html: `<div class="ashby-application-form-container"></div><button class="ashby-application-form-submit-button">Submit</button>`,
    invalid: `<div class="ashby-application-form-container">Missing entry</div><button class="ashby-application-form-submit-button">Submit</button>`,
    done: `https://jobs.ashbyhq.com/acme/${POSTING}/application`,
    accepted: `<div class="ashby-application-form-success-container"><h2>Danke</h2></div>`,
    ambiguous: `<div class="ashby-application-form-failure-container"><p>Try again</p></div>`,
    elsewhere: "https://jobs.ashbyhq.com/acme/00000000-0000-4000-8000-000000000002/application",
  },
  workday: {
    form: WORKDAY,
    submit: "button",
    html: workdayStep("applyFlowReviewPage"),
    invalid: workdayStep("applyFlowReviewPage", `<p role="alert">Error</p>`),
    done: "https://acme.wd5.myworkdayjobs.com/en-US/Careers/jobTasks/completed/application",
    accepted: `<div role="dialog"><h2>Application Submitted</h2></div>`,
    ambiguous: `<h2>Candidate Home</h2>`,
    elsewhere: "https://acme.wd5.myworkdayjobs.com/en-US/Other/jobTasks/completed/application",
  },
} as const;
const names = Object.keys(PAGES) as (keyof typeof PAGES)[];
const doc = (url: string, html: string): Document =>
  new JSDOM(`<!doctype html><body>${html}</body>`, { url, pretendToBeVisual: true }).window
    .document;

describe.each(names)("what counts as accepted on %s", (name) => {
  const page = PAGES[name];
  const submission = providerForUrl(page.form)?.submission;
  it("is the provider's own page for this posting, and nothing short of it", () => {
    expect(submission?.confirmationUrl(page.form, page.done)).toBe(true);
    expect(submission?.confirmationUrl(page.form, page.elsewhere)).toBe(false);
    expect(submission?.confirmationUrl(page.form, page.done.replace("https:", "http:"))).toBe(
      false,
    );
    expect(submission?.confirmationUrl(page.form, "https://evil.example/confirmation")).toBe(false);
    expect(submission?.accepted(doc(page.done, page.accepted))).toBe(true);
    for (const html of [page.html, page.invalid, page.ambiguous, ""])
      expect(submission?.accepted(doc(page.done, html))).toBe(false);
    // Shown together with the form, or not shown at all, it proves nothing.
    expect(submission?.accepted(doc(page.done, page.accepted + page.html))).toBe(false);
    expect(
      submission?.accepted(doc(page.done, `<div style="display:none">${page.accepted}</div>`)),
    ).toBe(false);
  });
});

it("never takes Workday's Next on an earlier step for a submit press", () => {
  const submission = providerForUrl(WORKDAY)?.submission;
  expect(submission?.submitControls(doc(WORKDAY, workdayStep("applyFlowMyInfoPage")))).toHaveLength(
    0,
  );
  expect(submission?.submitControls(doc(WORKDAY, workdayStep("applyFlowReviewPage")))).toHaveLength(
    1,
  );
});

type Sent = { schema: string; applicationId: string; signal: "pressed" | "accepted" };

describe("the page half", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  it.each(names)("reports the press and the accepted state on %s, and no page content", (name) => {
    const page = PAGES[name];
    const document = doc(page.form, page.html);
    const sent: Sent[] = [];
    const watch = createSubmissionWatchPage(document, (message) => sent.push(message));
    watch.watch({
      schema: SUBMISSION_WATCH,
      applicationId: APP,
      employerUrl: page.form,
      untilMs: Date.now() + 60_000,
    });
    document.body.click();
    expect(sent).toEqual([]);
    document.querySelector<HTMLElement>(page.submit)?.click();
    expect(sent.map((message) => message.signal)).toEqual(["pressed"]);
    document.body.innerHTML = page.invalid;
    vi.advanceTimersByTime(5_000);
    expect(sent).toHaveLength(1);
    if (name === "ashby") {
      document.body.innerHTML = page.accepted;
      vi.advanceTimersByTime(1_000);
      expect(sent.map((message) => message.signal)).toEqual(["pressed", "accepted"]);
    }
    expect(sent.every(isSubmissionSignalMessage)).toBe(true);
    watch.stop();
  });
});

const ATTEMPT = "00000000-0000-7000-8000-0000000000a1";
function background(name: keyof typeof PAGES = "greenhouse", session = new Map<string, unknown>()) {
  const page = PAGES[name];
  const fixture = handoffFixture();
  const now = new Date().toISOString();
  const state = {
    fence: "OWNER",
    status: "taken_over",
    posts: [] as { path: string; body: Record<string, unknown>; key: string | null }[],
    fail: 0,
    tabs: new Map<number, string>([[7, page.form]]),
  };
  const application = () => ({
    ...fixture.application,
    status:
      state.status === "confirmed"
        ? "applied"
        : state.status === "ambiguous"
          ? "reconciliation_required"
          : state.status === "reconciled_not_submitted"
            ? "approved"
            : state.status === "dispatched"
              ? "submitting"
              : "takeover",
    currentAction: state.status === "confirmed" ? "none" : "complete_manually",
    attempts: [
      {
        id: ATTEMPT,
        sequence: 1,
        status: state.status,
        adapterId: `${name}-application-v1`,
        adapterVersion: "1.0.0",
        startedAt: now,
        dispatchedAt: now,
      },
    ],
  });
  const listeners: Record<string, (...args: never[]) => unknown> = {};
  const on = (key: string) => ({
    addListener: (listener: (...args: never[]) => unknown) => {
      listeners[key] = listener;
    },
  });
  const chromeStub = {
    runtime: {
      id: "extension-id",
      onMessage: on("message"),
      sendMessage: vi.fn(async () => undefined),
    },
    tabs: {
      get: vi.fn(async (id: number) => ({ id, url: state.tabs.get(id) })),
      sendMessage: vi.fn(async (..._args: unknown[]) => undefined),
      onUpdated: on("updated"),
      onCreated: on("created"),
      onRemoved: on("removed"),
    },
    alarms: {
      create: vi.fn(async () => undefined),
      clear: vi.fn(async () => true),
      onAlarm: on("alarm"),
    },
    scripting: { executeScript: vi.fn(async () => []) },
    storage: {
      session: {
        get: async (key: string) =>
          session.has(key) ? { [key]: structuredClone(session.get(key)) } : {},
        set: async (values: Record<string, unknown>) => {
          for (const [key, value] of Object.entries(values)) session.set(key, value);
        },
        remove: async (key: string) => void session.delete(key),
      },
      onChanged: on("storage"),
    },
  };
  vi.stubGlobal("chrome", chromeStub);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: URL, init?: RequestInit) => {
      if (init?.method === "POST") {
        if (state.fail > 0) {
          state.fail--;
          return Response.json({}, { status: 503 });
        }
        state.posts.push({
          path: url.pathname,
          body: JSON.parse(String(init.body)),
          key: new Headers(init.headers).get("idempotency-key"),
        });
        state.status = "confirmed";
      }
      return Response.json(application(), { headers: { "cache-control": "no-store" } });
    }),
  );
  const install = () =>
    installSubmissionWatch({
      apiOrigin: "https://api.example.invalid",
      identity: async () => ({ accessToken: "synthetic", identityFence: state.fence }),
    });
  const watch = install();
  const settle = async () => {
    for (let round = 0; round < 20; round++) await new Promise((done) => setTimeout(done, 1));
  };
  return {
    page,
    state,
    session,
    chromeStub,
    watch,
    install,
    settle,
    arm: (submitPressed = false) =>
      watch.arm({
        applicationId: APP,
        attemptId: ATTEMPT,
        packetHash: "a".repeat(64),
        ownerFence: "OWNER",
        tabId: 7,
        employerUrl: page.form,
        submitPressed,
      }),
    async signal(signal: "pressed" | "accepted", tabId = 7, applicationId = APP) {
      (listeners.message as (m: unknown, s: unknown) => unknown)(
        { schema: SUBMISSION_SIGNAL, applicationId, signal },
        { id: "extension-id", frameId: 0, tab: { id: tabId, incognito: false } },
      );
      await settle();
    },
    async event(key: string, ...args: unknown[]) {
      (listeners[key] as (...values: unknown[]) => unknown)(...args);
      await settle();
    },
  };
}

describe("the worker half", () => {
  afterEach(() => void vi.unstubAllGlobals());

  it.each(names)("records a submission confirmed on %s, once", async (name) => {
    const f = background(name);
    await f.arm();
    await f.signal("pressed");
    f.state.tabs.set(7, f.page.done);
    await f.event("updated", 7, { status: "complete" }, { url: f.page.done });
    await f.signal("accepted");
    await f.signal("accepted");
    expect(f.state.posts).toHaveLength(1);
    expect(f.state.posts[0]?.path).toBe(
      `/v1/applications/${APP}/attempts/${ATTEMPT}/reconciliation`,
    );
    expect(f.state.posts[0]?.body).toEqual({
      kind: "provider_confirmation",
      confirmation: {
        kind: "provider_confirmation_page",
        observedAt: expect.any(String),
        fingerprintSha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
      },
    });
    expect(f.session.has(WATCH_STORAGE_KEY)).toBe(false);
  });

  it("does not record a press alone, or an accepted page nobody submitted to", async () => {
    const pressedOnly = background();
    await pressedOnly.arm();
    await pressedOnly.signal("pressed");
    expect(pressedOnly.state.posts).toEqual([]);

    const visited = background();
    await visited.arm();
    visited.state.tabs.set(7, visited.page.done);
    await visited.signal("accepted");
    expect(visited.state.posts).toEqual([]);
  });

  it("does not record another posting's page, another tab, or a press long before", async () => {
    const f = background();
    await f.arm();
    await f.signal("pressed");
    f.state.tabs.set(7, f.page.elsewhere);
    await f.signal("accepted");
    f.state.tabs.set(8, f.page.done);
    await f.signal("accepted", 8);
    const stored = f.session.get(WATCH_STORAGE_KEY) as { pressedAtMs: number }[];
    if (stored[0]) stored[0].pressedAtMs -= 16 * 60_000;
    f.state.tabs.set(7, f.page.done);
    await f.signal("accepted");
    expect(f.state.posts).toEqual([]);
  });

  it("follows a confirmation that opens in a new tab from the watched one", async () => {
    const f = background();
    await f.arm();
    await f.signal("pressed");
    f.state.tabs.set(8, f.page.done);
    await f.event("created", { id: 8, openerTabId: 7, incognito: false });
    await f.event("updated", 8, { status: "complete" }, { url: f.page.done });
    expect(f.chromeStub.tabs.sendMessage).toHaveBeenCalledWith(
      8,
      expect.objectContaining({ schema: SUBMISSION_WATCH, applicationId: APP }),
      { frameId: 0 },
    );
    await f.signal("accepted", 8);
    expect(f.state.posts).toHaveLength(1);
  });

  it("adds nothing to an application the candidate already answered for", async () => {
    for (const status of ["confirmed", "reconciled_not_submitted"]) {
      const f = background();
      await f.arm();
      await f.signal("pressed");
      f.state.status = status;
      f.state.tabs.set(7, f.page.done);
      await f.signal("accepted");
      expect(f.state.posts).toEqual([]);
      expect(f.session.has(WATCH_STORAGE_KEY)).toBe(false);
    }
  });

  it("goes on after the worker restarts, and sends a failed report again as the same command", async () => {
    const f = background();
    await f.arm();
    await f.signal("pressed");
    f.install();
    f.state.tabs.set(7, f.page.done);
    f.state.fail = 1;
    await f.signal("accepted");
    expect(f.state.posts).toEqual([]);
    expect(f.chromeStub.alarms.create).toHaveBeenCalledWith(WATCH_ALARM, { delayInMinutes: 1 });
    const kept = f.session.get(WATCH_STORAGE_KEY) as { commandId: string }[];
    await f.event("alarm", { name: WATCH_ALARM });
    expect(f.state.posts).toHaveLength(1);
    expect(f.state.posts[0]?.key).toBe(kept[0]?.commandId);
  });

  it("gives an attempt that never reported its result", async () => {
    const f = background();
    f.state.status = "dispatched";
    await f.arm(true);
    f.state.tabs.set(7, f.page.done);
    await f.signal("accepted");
    expect(f.state.posts[0]?.path).toMatch(/\/result$/u);
    expect(f.state.posts[0]?.body).toMatchObject({ kind: "confirmed" });
  });

  it("sends nothing for another account, and forgets everything on sign-out", async () => {
    const f = background();
    await f.arm();
    await f.signal("pressed");
    f.state.fence = "SOMEONE-ELSE";
    f.state.tabs.set(7, f.page.done);
    await f.signal("accepted");
    expect(f.state.posts).toEqual([]);

    const out = background();
    await out.arm();
    await out.event(
      "storage",
      { auth0Session: { oldValue: { identityFence: "OWNER" } } },
      "session",
    );
    expect(out.session.has(WATCH_STORAGE_KEY)).toBe(false);
  });

  it("keeps identifiers and times only", async () => {
    const f = background();
    await f.arm();
    await f.signal("pressed");
    const [stored] = f.session.get(WATCH_STORAGE_KEY) as Record<string, unknown>[];
    expect(Object.keys(stored ?? {}).sort()).toEqual([
      "applicationId",
      "attemptId",
      "commandId",
      "employerUrl",
      "ownerFence",
      "packetHash",
      "pressedAtMs",
      "pressedTabId",
      "tabIds",
      "tries",
      "untilMs",
    ]);
  });
});
