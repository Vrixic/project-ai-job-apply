// @vitest-environment jsdom
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LINK } from "./application-handoff-fixture";

vi.mock("../lib/config", () => ({
  extensionConfiguration: {
    applicationHandoffWebOrigin: "https://candidate.example",
    applicationExecutionEnabled: true,
  },
}));

import { mountApplicationHandoff } from "../lib/application-handoff-ui";

const FILLED = { ok: true, outcome: "review_required", result: "challenge_required" };
const PLAN = {
  kind: "plan",
  items: [{ ref: "f0", label: "First name", required: true, status: "waiting" }],
};
/** What the worker answers when it is asked for a waiting application. */
let intent: Record<string, unknown>;
let run: ((value: unknown) => void) | undefined;
let heard: ((message: unknown, sender: unknown) => unknown)[];
let tabChanged: () => void;
let visibility: DocumentVisibilityState;
let added: [EventTarget, string, EventListenerOrEventListenerObject][];

const find = <T extends HTMLElement>(selector: string) => {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Missing ${selector}`);
  return element;
};
const card = () => !find("#application-handoff").hidden;
const field = () => find<HTMLInputElement>("#application-review-link");
const line = () => find("[data-handoff-status]").textContent ?? "";
const settle = () => vi.advanceTimersByTimeAsync(300);
const press = async (selector: string) => {
  find<HTMLButtonElement>(selector).click();
  await settle();
};
const progress = async (event: unknown) => {
  for (const listener of heard)
    listener({ schema: "application-fill-progress.v1", event }, { id: "me", tab: { id: 7 } });
  await settle();
};
const setVisible = async (value: DocumentVisibilityState) => {
  visibility = value;
  document.dispatchEvent(new Event("visibilitychange"));
  await settle();
};
const open = async () => {
  mountApplicationHandoff();
  await settle();
};
/** A link arrives while the panel is open, as when the website arms the extension. */
const arrive = async (more: object = {}) => {
  intent = { ok: true, reviewLink: LINK, ...more };
  tabChanged();
  await settle();
};

beforeEach(async () => {
  vi.useFakeTimers();
  intent = { ok: true };
  run = undefined;
  heard = [];
  added = [];
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  vi.stubGlobal("chrome", {
    runtime: {
      id: "me",
      sendMessage: vi.fn(async ({ action }: { action: string }) =>
        action === "application_pending_intent"
          ? intent
          : action === "application_native_apply"
            ? new Promise((done) => {
                run = done;
              })
            : action === "application_handoff_read"
              ? { ok: false }
              : { ok: true, resume: "uploaded" },
      ),
      onMessage: { addListener: (listener: (typeof heard)[number]) => heard.push(listener) },
    },
    storage: { onChanged: { addListener: vi.fn() } },
    tabs: {
      query: vi.fn(async () => [
        { id: 7, url: "https://job-boards.greenhouse.io/example/jobs/1", status: "complete" },
      ]),
      onActivated: {
        addListener: (listener: () => void) => {
          tabChanged = listener;
        },
      },
    },
  });
  // The panel's own markup, so the card, its parts and the sharing part outside it are the real ones.
  const html = await readFile(resolve(import.meta.dirname, "../static/popup.html"), "utf8");
  document.body.innerHTML =
    new DOMParser().parseFromString(html, "text/html").querySelector("main")?.outerHTML ?? "";
  for (const target of [window, document]) {
    const original = target.addEventListener.bind(target);
    vi.spyOn(target, "addEventListener").mockImplementation(((
      name: string,
      listener: EventListenerOrEventListenerObject,
    ) => {
      added.push([target, name, listener]);
      original(name, listener);
    }) as typeof target.addEventListener);
  }
});
afterEach(() => {
  for (const [target, name, listener] of added) target.removeEventListener(name, listener);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  delete document.documentElement.dataset.applicationWorking;
  delete document.documentElement.dataset.applicationState;
  document.body.replaceChildren();
});

describe("the application card without a link", () => {
  it("is not there when the panel opens, and the sharing part is", async () => {
    await open();
    expect(card()).toBe(false);
    expect(find("#inspect").closest("[hidden]")).toBeNull();
  });

  it("appears by itself when a link arrives in the open panel", async () => {
    await open();
    await arrive();
    expect(card()).toBe(true);
    expect(field().value).toBe(LINK);
    expect(line()).toContain("The employer page is ready.");
  });

  it("shows that an application is being prepared, and goes when none comes", async () => {
    intent = { ok: true, preparingUntilMs: Date.now() + 5_000 };
    await open();
    expect(card()).toBe(true);
    expect(line()).toContain("Preparing your application");
    intent = { ok: true };
    await vi.advanceTimersByTimeAsync(6_000);
    expect(card()).toBe(false);
  });

  it("goes when the link is cleared, and gives the keyboard a place to be", async () => {
    await open();
    await arrive();
    intent = { ok: true };
    find("[data-handoff-clear]").focus();
    await press("[data-handoff-clear]");
    expect(field().value).toBe("");
    expect(card()).toBe(false);
    expect(document.activeElement).toBe(find("#inspect"));
  });

  it("comes back with a waiting application after the panel was hidden", async () => {
    await open();
    await arrive();
    await setVisible("hidden");
    expect(field().value).toBe("");
    await setVisible("visible");
    expect(field().value).toBe(LINK);
    expect(card()).toBe(true);
  });
});

describe("the link is picked up without the candidate", () => {
  const NEXT = LINK.replace(
    /application=[^&]+/u,
    "application=33333333-3333-4333-8333-333333333333",
  );
  const beat = () => vi.advanceTimersByTimeAsync(20_300);
  const selected = () =>
    vi
      .mocked(chrome.runtime.sendMessage)
      .mock.calls.map(([message]) => message as unknown as { action: string; reviewLink: string })
      .filter(({ action }) => action === "application_native_select")
      .map(({ reviewLink }) => reviewLink);

  it("offers no field and no button to enter one", async () => {
    await open();
    expect(field().type).toBe("hidden");
    expect(document.body.textContent).not.toMatch(/paste (?:an|the) application|review link/iu);
  });

  it("goes to the next application when Apply is pressed on another job", async () => {
    expect(NEXT).not.toBe(LINK);
    await open();
    await arrive();
    intent = { ok: true, reviewLink: NEXT };
    tabChanged();
    await settle();
    expect(field().value).toBe(NEXT);
    // The same page in front is prepared again, for the new application.
    expect(selected()).toEqual([LINK, NEXT]);
  });

  it("picks up a link whose notice was missed", async () => {
    await open();
    intent = { ok: true, reviewLink: LINK };
    await beat();
    expect(field().value).toBe(LINK);
    expect(card()).toBe(true);
  });

  it("picks up a link that came during a fill, once the fill has ended", async () => {
    await open();
    await arrive();
    await press("[data-native-fill]");
    await arrive({ reviewLink: NEXT });
    await beat();
    expect(field().value).toBe(LINK);
    run?.(FILLED);
    await settle();
    expect(line()).toContain("Filled. Not submitted yet.");
    await beat();
    expect(field().value).toBe(NEXT);
  });

  it("does not bring back an application the candidate cleared, nor act while hidden", async () => {
    await open();
    await arrive();
    await press("[data-handoff-clear]");
    await beat();
    expect(card()).toBe(false);
    await arrive();
    expect(card()).toBe(true);
    await setVisible("hidden");
    await beat();
    expect(field().value).toBe("");
  });

  it("keeps the link through a load that fails, with the reason", async () => {
    await open();
    await arrive();
    await press("[data-handoff-load]");
    expect(field().value).toBe(LINK);
    expect(find("[data-handoff-status]").dataset.tone).toBe("error");
    expect(card()).toBe(true);
  });
});

describe("what is not finished stays in reach without a link", () => {
  const start = async () => {
    await open();
    await arrive();
    await press("[data-native-fill]");
    await progress(PLAN);
    intent = { ok: true };
  };

  it("keeps a running fill on screen, and how it ended", async () => {
    await start();
    await setVisible("hidden");
    await setVisible("visible");
    expect(field().value).toBe("");
    expect(card()).toBe(true);
    expect(find("[data-fill-cancel]").closest("[hidden]")).toBeNull();
    run?.(FILLED);
    await settle();
    expect(card()).toBe(true);
    expect(line()).toContain("Filled. Not submitted yet.");
  });

  it("keeps the questions a finished fill left to the candidate", async () => {
    await start();
    await progress({ kind: "left", ref: "f0" });
    run?.(FILLED);
    await settle();
    // The link goes with a hidden panel; what is not finished stays.
    await setVisible("hidden");
    await setVisible("visible");
    expect(field().value).toBe("");
    expect(card()).toBe(true);
    await press("[data-handoff-clear]");
    expect(card()).toBe(false);
  });

  // The general filler's two ways to end unfinished (ADR-071).
  it.each([
    [2, ["Why us?", "Your city"], ["steps:1", "waits:website:2"], "2 required questions"],
    [
      0,
      undefined,
      ["steps:1", "manual:website", "unplaced:documents.resume"],
      "Resume: not attached",
    ],
  ])("keeps what the general filler left: %i open", async (open, names, notes, said) => {
    await start();
    await progress({ kind: "filled", ref: "f0" });
    await progress({
      kind: "step",
      name: "",
      index: 0,
      total: 0,
      state: "waiting",
      open,
      ...(names ? { names } : {}),
    });
    run?.({ ...FILLED, notes });
    await settle();
    expect(line()).toContain("Partly filled. Not submitted yet.");
    expect(find('[data-result-list="left"]').textContent).toContain(said);
    expect(line()).toContain("cannot see on this site whether you submitted");
    expect(line()).not.toContain("ApplyDash records it");
    expect(document.body.textContent).toContain("Filling has ended on this page.");
    expect(document.body.textContent).not.toContain("goes on from the next page");
    await setVisible("hidden");
    await setVisible("visible");
    expect(card()).toBe(true);
  });

  it("goes after a fill that ended complete, once it is cleared", async () => {
    await start();
    await progress({ kind: "filled", ref: "f0" });
    run?.(FILLED);
    await settle();
    await press("[data-handoff-clear]");
    expect(card()).toBe(false);
  });

  it("keeps an error without a link", async () => {
    await start();
    run?.({ ok: false, stage: "page-inspect" });
    await settle();
    field().value = "";
    await settle();
    expect(find("[data-handoff-status]").dataset.tone).toBe("error");
    expect(card()).toBe(true);
  });

  it("gives up the approved files when the application is closed, and says so if it cannot", async () => {
    await open();
    await arrive();
    const send = vi.mocked(chrome.runtime.sendMessage);
    const answer = send.getMockImplementation() as unknown as (message: object) => unknown;
    let reachable = false;
    send.mockImplementation((async (message: { action: string }) =>
      message.action === "application_native_clear" && !reachable
        ? { ok: false }
        : answer(message)) as never);
    intent = { ok: true, filesHeld: true };
    await press("[data-handoff-clear]");
    expect(card()).toBe(true);
    expect(line()).toContain("may still hold this application's files");
    reachable = true;
    intent = { ok: true };
    await press("[data-handoff-clear]");
    expect(send).toHaveBeenCalledWith({ action: "application_native_clear" });
    expect(card()).toBe(false);
  });

  it("shows held files when the panel is opened again without a link", async () => {
    intent = { ok: true, filesHeld: true };
    await open();
    expect(card()).toBe(true);
    expect(find("[data-handoff-clear]").hidden).toBe(false);
  });
});

describe("asking Chrome for the job's own site (ADR-071)", () => {
  const SITE = "jobs.synthetic.example";
  let site: Record<string, unknown>;
  let answer: (allowed: boolean) => void;
  const request = vi.fn((_: unknown) => new Promise<boolean>((done) => (answer = done)));
  const set = vi.fn(async (_: unknown) => undefined);
  const box = () => document.querySelector("[data-site-access]");
  const build = (optional: string[] | undefined) => {
    request.mockClear();
    set.mockClear();
    site = { ok: true, site: SITE, held: false, declined: false };
    const send = chrome.runtime.sendMessage as unknown as ReturnType<typeof vi.fn>;
    const before = send.getMockImplementation() as
      | ((message: { action: string }) => unknown)
      | undefined;
    send.mockImplementation(async (message: { action: string }) =>
      message.action === "application_native_site" ? site : before?.(message),
    );
    Object.assign(chrome.runtime, {
      getManifest: () => ({ optional_host_permissions: optional }),
    });
    Object.assign(chrome, { permissions: { request } });
    Object.assign(chrome.storage, { session: { get: async () => ({}), set } });
    // Another site is in front, such as a sign-in page, which Chrome does not show.
    Object.assign(chrome.tabs, { query: vi.fn(async () => [{ id: 7, status: "complete" }]) });
    intent = { ok: true, reviewLink: LINK };
  };

  it("says what it is for, and asks for that one site only on the press", async () => {
    build(["https://*/*"]);
    await open();
    expect(line()).toContain("click the ApplyDash icon");
    expect(box()?.textContent).toContain(SITE);
    expect(box()?.textContent).toContain("To take it back");
    expect(request).not.toHaveBeenCalled();
    find<HTMLButtonElement>("[data-site-allow]").click();
    // In the same turn as the press, or Chrome refuses the question.
    expect(request.mock.calls).toEqual([[{ origins: [`https://${SITE}/*`] }]]);
    site = { ...site, held: true };
    answer(true);
    await settle();
    expect(box()).toBeNull();
    expect(line()).toContain(`ApplyDash may continue on ${SITE}`);
  });

  it.each(["here", "in Chrome"])("goes on with the icon click when declined %s", async (where) => {
    build(["https://*/*"]);
    await open();
    if (where === "here") await press("[data-site-decline]");
    else {
      find<HTMLButtonElement>("[data-site-allow]").click();
      answer(false);
      await settle();
    }
    expect(request).toHaveBeenCalledTimes(where === "here" ? 0 : 1);
    expect(set).toHaveBeenCalledWith({ siteAccessDeclined: [SITE] });
    expect(box()).toBeNull();
    expect(line()).toContain("ApplyDash can still fill in the form: click the ApplyDash icon");
  });

  it("is not offered again after a no, nor in a build that may not ask", async () => {
    build(["https://*/*"]);
    site = { ...site, declined: true };
    await open();
    expect(box()).toBeNull();
    build(undefined);
    tabChanged();
    await settle();
    expect(box()).toBeNull();
    expect(line()).toContain("click the ApplyDash icon");
  });

  it("offers nothing for an answer that is not one employer site", async () => {
    build(["https://*/*"]);
    site = { ...site, site: "*" };
    await open();
    expect(box()).toBeNull();
  });
});
