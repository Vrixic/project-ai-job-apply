// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LINK } from "./application-handoff-fixture";

vi.mock("../lib/config", () => ({
  extensionConfiguration: {
    applicationHandoffWebOrigin: "https://candidate.example",
    applicationExecutionEnabled: true,
  },
}));

import { mountApplicationHandoff } from "../lib/application-handoff-ui";
import { SLOW_MS } from "../lib/working-view";

type Message = { action: string; accept?: boolean; fillOnly?: boolean };
type Reply = { resolve: (value: unknown) => void; reject: (error: Error) => void };
const FILLED = { ok: true, outcome: "review_required", result: "challenge_required" };
const LISTING = "https://acme.example.com/careers/engineer";
const FORM = "https://job-boards.greenhouse.io/embed/job_app?for=acme&token=1";

let pending: Map<string, Reply>;
/** Answered at once; every other message waits for the test to answer it. */
let instant: Record<string, unknown>;
let sent: Message[];
let tab: { id: number; url?: string; status?: string };
let heard: ((message: unknown, sender: unknown) => unknown)[];
let sessionChanged: (changes: object, area: string) => void;
let tabChanged: () => void;
let added: [EventTarget, string, EventListenerOrEventListenerObject][];

const find = <T extends HTMLElement>(selector: string) => {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Missing ${selector}`);
  return element;
};
const settle = () => vi.advanceTimersByTimeAsync(20);
const press = async (selector: string) => {
  find<HTMLButtonElement>(selector).click();
  await settle();
};
const answer = async (action: string, value: unknown) => {
  const reply = pending.get(action);
  if (!reply) throw new Error(`Nothing asked ${action}`);
  pending.delete(action);
  reply.resolve(value);
  await settle();
};
const working = () => "applicationWorking" in document.documentElement.dataset;
const ring = () => !find("[data-working-ring]").hidden;
const cancel = () => find<HTMLButtonElement>("[data-working-cancel]");
const line = () => find("[data-handoff-status]").textContent ?? "";
const tone = () => find("[data-handoff-status]").dataset.tone;
const count = (action: string) => sent.filter((message) => message.action === action).length;
const progress = (event: unknown) => {
  for (const listener of heard)
    listener({ schema: "application-fill-progress.v1", event }, { id: "me", tab: { id: 7 } });
};
const PLAN = {
  kind: "plan",
  items: [{ ref: "f0", label: "First name", required: true, status: "waiting" }],
};

beforeEach(() => {
  vi.useFakeTimers();
  pending = new Map();
  instant = { application_pending_intent: { ok: true }, application_handoff_clear: { ok: true } };
  sent = [];
  heard = [];
  added = [];
  tab = { id: 7, url: LISTING, status: "complete" };
  vi.stubGlobal("chrome", {
    runtime: {
      id: "me",
      sendMessage: vi.fn((message: Message) => {
        sent.push(message);
        return message.action in instant
          ? Promise.resolve(instant[message.action])
          : new Promise((resolve, reject) => {
              pending.set(message.action, { resolve, reject });
            });
      }),
      onMessage: { addListener: (listener: (typeof heard)[number]) => heard.push(listener) },
    },
    storage: {
      onChanged: {
        addListener: (listener: typeof sessionChanged) => {
          sessionChanged = listener;
        },
      },
    },
    tabs: {
      query: vi.fn(async () => [tab]),
      onActivated: {
        addListener: (listener: () => void) => {
          tabChanged = listener;
        },
      },
    },
  });
  document.body.innerHTML =
    '<button id="logout"></button><section id="application-handoff" hidden><div data-handoff-status></div><input><button data-handoff-load></button><button data-native-select hidden></button><button data-native-open-form hidden></button><button data-native-clear hidden></button><button data-native-fill hidden></button><button data-native-apply hidden></button><button data-handoff-clear></button><div data-handoff-content></div></section>';
  for (const target of [window, document]) {
    const original = target.addEventListener.bind(target);
    vi.spyOn(target, "addEventListener").mockImplementation(((
      type: string,
      listener: EventListenerOrEventListenerObject,
    ) => {
      added.push([target, type, listener]);
      original(type, listener);
    }) as typeof target.addEventListener);
  }
  mountApplicationHandoff();
  find<HTMLInputElement>("input").value = LINK;
});
afterEach(() => {
  for (const [target, type, listener] of added) target.removeEventListener(type, listener);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  delete document.documentElement.dataset.applicationWorking;
  document.body.replaceChildren();
});

describe("the working view", () => {
  it.each([
    ["[data-native-fill]", "ready to fill. Nothing is submitted"],
    ["[data-native-apply]", "ready to fill and submit"],
    ["[data-native-select]", "Checking the employer page"],
    ["[data-native-open-form]", "Opening the application form"],
  ])("is there the moment %s is pressed", (selector, words) => {
    // Nothing is awaited: the press itself changes the panel.
    find<HTMLButtonElement>(selector).click();
    expect(working()).toBe(true);
    expect(ring()).toBe(true);
    expect(line()).toContain(words);
    expect(line()).not.toMatch(/%/u);
  });

  it("gives its place to the live fill progress, and ends with the result", async () => {
    await press("[data-native-fill]");
    expect(cancel().hidden).toBe(false);
    progress(PLAN);
    expect(ring()).toBe(false);
    expect(cancel().hidden).toBe(true);
    expect(document.querySelector("[data-fill-cancel]")).not.toBeNull();
    expect(line()).toContain("Filling in your application");
    expect(working()).toBe(true);
    await answer("application_native_apply", FILLED);
    expect(working()).toBe(false);
    expect(line()).toContain("Filled. Not submitted yet.");
    expect(tone()).toBeUndefined();
    // The result comes before the list of what was filled.
    const fold = find<HTMLDetailsElement>("details[data-fill-fold]");
    expect(find("[data-handoff-status]").compareDocumentPosition(fold)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(fold.open).toBe(false);
    expect(fold.contains(find("[data-fill-progress]"))).toBe(true);
    expect(find<HTMLButtonElement>("[data-native-fill]").disabled).toBe(false);
  });

  it("ends with an error that looks and is announced like one, until the next press", async () => {
    await press("[data-native-fill]");
    await answer("application_native_apply", { ok: false, stage: "page-inspect" });
    expect(working()).toBe(false);
    expect(tone()).toBe("error");
    expect(find("[data-handoff-status]").getAttribute("role")).toBe("alert");
    await press("[data-native-fill]");
    expect(tone()).toBeUndefined();
    expect(find("[data-handoff-status]").getAttribute("role")).toBe("status");
  });

  it.each([
    ["[data-native-fill]", "application_native_apply"],
    ["[data-native-apply]", "application_native_apply"],
    ["[data-native-select]", "application_native_select"],
    ["[data-native-open-form]", "application_native_open_form"],
  ])("ends when the worker is stopped before it answers %s", async (selector, action) => {
    await press(selector);
    if (action === "application_native_apply") progress(PLAN);
    pending.get(action)?.reject(new Error("message channel closed"));
    await settle();
    expect(working()).toBe(false);
    expect(tone()).toBe("error");
    // Nothing keeps turning as if it were still being filled.
    const view = document.querySelector<HTMLElement>("[data-fill-progress]");
    if (view) expect(view.dataset.phase).toBe("stopped");
  });

  it("keeps asking to cancel until the run has started and takes it", async () => {
    instant.application_native_cancel = { ok: false };
    await press("[data-native-apply]");
    cancel().click();
    await settle();
    expect(cancel().disabled).toBe(true);
    expect(line()).toContain("Cancelling");
    expect(working()).toBe(true);
    await vi.advanceTimersByTimeAsync(600);
    expect(count("application_native_cancel")).toBeGreaterThan(1);
    instant.application_native_cancel = { ok: true };
    await vi.advanceTimersByTimeAsync(600);
    const asked = count("application_native_cancel");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(count("application_native_cancel")).toBe(asked);
    await answer("application_native_apply", { ok: false, outcome: "review_required" });
    expect(working()).toBe(false);
    expect(line()).toContain("Cancelled.");
    expect(tone()).toBeUndefined();
  });

  it("starts nothing further once Cancel was pressed", async () => {
    instant.application_native_cancel = { ok: true };
    await press("[data-native-fill]");
    cancel().click();
    await answer("application_native_apply", {
      ok: false,
      stage: "page-not-ready",
      choosable: 2,
      draftable: 1,
      needs: 1,
    });
    expect(count("application_native_choices")).toBe(0);
    expect(count("application_native_apply")).toBe(1);
    expect(document.querySelector("[data-draft-choice]")).toBeNull();
    expect(working()).toBe(false);
    expect(line()).toBe("Cancelled. Nothing was filled, submitted or recorded.");
  });

  it("is back at once when a check is cancelled, and ignores the late answer", async () => {
    await press("[data-native-select]");
    cancel().click();
    expect(working()).toBe(false);
    expect(line()).toContain("Cancelled.");
    await answer("application_native_select", { ok: true, resume: "uploaded" });
    expect(line()).toContain("Cancelled.");
    await press("[data-native-fill]");
    expect(working()).toBe(true);
  });

  it("names the real step: reconnecting, then looking for the form", async () => {
    await press("[data-native-fill]");
    await answer("application_native_apply", { ok: false, stage: "selection-or-resume:none" });
    expect(line()).toContain("Reconnecting to the employer page");
    await answer("application_native_select", { ok: false, stage: "employer-tabs-0" });
    expect(line()).toContain("Looking for the application form");
    expect(ring()).toBe(true);
    await answer("application_native_find_form", { ok: false, stage: "form-job" });
    expect(working()).toBe(false);
    expect(tone()).toBe("error");
  });

  it("shows the questions that need the candidate without a ring, and carries on after them", async () => {
    await press("[data-native-fill]");
    await answer("application_native_apply", { ok: false, stage: "page-not-ready", choosable: 1 });
    expect(line()).toContain("Looking for answers");
    await answer("application_native_choices", {
      ok: true,
      asked: 1,
      applied: [],
      proposals: [{ ref: "c1", question: "Are you a veteran?", option: "No", probability: 0.9 }],
      left: 0,
    });
    expect(ring()).toBe(false);
    expect(working()).toBe(true);
    expect(cancel().hidden).toBe(false);
    // A question may stay open for as long as the candidate needs.
    await vi.advanceTimersByTimeAsync(SLOW_MS * 3);
    expect(find("[data-working-slow]").hidden).toBe(true);
    await press('[data-choice-skip="c1"]');
    await answer("application_native_choice_confirm", { ok: true, applied: false });
    expect(ring()).toBe(true);
    await answer("application_native_apply", {
      ok: false,
      stage: "page-not-ready",
      draftable: 1,
      needs: 1,
    });
    expect(ring()).toBe(false);
    expect(document.querySelector("[data-draft-choice]")).not.toBeNull();
    await press("[data-draft-yes]");
    expect(line()).toContain("AI is writing your answers");
    expect(ring()).toBe(true);
    await answer("application_native_draft", { ok: true, drafted: 1 });
    await answer("application_native_apply", FILLED);
    expect(working()).toBe(false);
    expect(line()).toContain("Filled. Not submitted yet.");
  });

  it("waits for an answer being written before Cancel ends the press", async () => {
    await press("[data-native-apply]");
    await answer("application_native_apply", {
      ok: false,
      stage: "page-not-ready",
      draftable: 1,
      needs: 1,
    });
    await press("[data-draft-yes]");
    cancel().click();
    expect(working()).toBe(true);
    await answer("application_native_draft", { ok: true, drafted: 1 });
    expect(working()).toBe(false);
    expect(line()).toContain("Answers already put on the employer page stay there");
    expect(count("application_native_apply")).toBe(1);
  });

  it("ends on Clear, while a run already sent still reports how it ended", async () => {
    instant.application_native_clear = { ok: true };
    await press("[data-native-apply]");
    await press("[data-handoff-clear]");
    expect(working()).toBe(false);
    // Never a press that does nothing: the run is still ending.
    await press("[data-native-apply]");
    expect(line()).toContain("still finishing the last step");
    expect(count("application_native_apply")).toBe(1);
    await answer("application_native_apply", { ok: false, outcome: "unknown" });
    expect(line()).toContain("Do not submit it again");
    // It may have gone out, so there is no second submit here.
    await press("[data-native-apply]");
    expect(count("application_native_apply")).toBe(1);
  });

  it("does not reconnect or fill after Clear", async () => {
    instant.application_native_clear = { ok: true };
    await press("[data-native-fill]");
    await press("[data-handoff-clear]");
    await answer("application_native_apply", { ok: false, stage: "selection-or-resume:none" });
    expect(count("application_native_select")).toBe(0);
    expect(line()).toContain("If ApplyDash had started to submit");
  });

  it.each([
    ["sign-out", () => sessionChanged({ auth0Session: {} }, "session")],
    ["the Sign out button", () => find("#logout").click()],
    ["Clear application preview", () => find("[data-handoff-clear]").click()],
    ["a closing panel", () => window.dispatchEvent(new Event("pagehide"))],
  ])("ends on %s", async (_name, end) => {
    for (const [selector, action] of [
      ["[data-native-select]", "application_native_select"],
      ["[data-native-fill]", "application_native_apply"],
    ] as const) {
      find<HTMLInputElement>("input").value = LINK;
      await press(selector);
      expect(working()).toBe(true);
      end();
      await settle();
      expect(working()).toBe(false);
      await answer(action, { ok: false });
      expect(find<HTMLButtonElement>(selector).disabled).toBe(false);
    }
  });

  it("keeps a run in view when the panel is only hidden, and ends with its result", async () => {
    await press("[data-native-fill]");
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(working()).toBe(true);
    await answer("application_native_apply", FILLED);
    expect(working()).toBe(false);
    expect(line()).toContain("Filled. Not submitted yet.");
  });

  it("says so when hiding the panel ended a step that was not a run", async () => {
    await press("[data-native-select]");
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(working()).toBe(false);
    expect(tone()).toBe("error");
    expect(line()).toContain("This panel was hidden, so it stopped");
  });

  it("says when an answer is late, and stops waiting in the end", async () => {
    instant.application_native_cancel = { ok: true };
    await press("[data-native-apply]");
    await vi.advanceTimersByTimeAsync(SLOW_MS);
    expect(find("[data-working-slow]").hidden).toBe(false);
    expect(find("[data-working-slow]").textContent).toContain("longer than usual");
    await vi.advanceTimersByTimeAsync(12 * 60_000);
    expect(working()).toBe(false);
    expect(tone()).toBe("error");
    expect(line()).toContain("It is not known whether your application was submitted");
    // Whatever may still run is told to stop.
    expect(count("application_native_cancel")).toBe(1);
  });

  it("stays from Open the application form until the form's page is prepared", async () => {
    await press("[data-native-open-form]");
    expect(cancel().hidden).toBe(true);
    await answer("application_native_open_form", { ok: true });
    expect(working()).toBe(true);
    instant.application_pending_intent = { ok: true, reviewLink: LINK };
    tab = { id: 7, url: FORM, status: "loading" };
    tabChanged();
    await vi.advanceTimersByTimeAsync(300);
    expect(line()).toContain("Waiting for the application form to finish loading");
    expect(ring()).toBe(true);
    tab = { id: 7, url: FORM, status: "complete" };
    await vi.advanceTimersByTimeAsync(1_100);
    expect(line()).toContain("Checking the employer page");
    await answer("application_native_select", { ok: true, resume: "uploaded" });
    expect(working()).toBe(false);
    expect(line()).toContain("The employer page is ready.");
  });

  it("stops waiting for a form page that never comes", async () => {
    await press("[data-native-open-form]");
    await answer("application_native_open_form", { ok: true });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(working()).toBe(false);
    expect(tone()).toBe("error");
    expect(line()).toContain("has not finished opening");
  });

  it("offers the form again when it could not be opened", async () => {
    await press("[data-native-open-form]");
    await answer("application_native_open_form", { ok: false });
    expect(working()).toBe(false);
    expect(find("[data-native-open-form]").hidden).toBe(false);
  });

  it("gives the keyboard focus back to the pressed button", async () => {
    const fill = find<HTMLButtonElement>("[data-native-fill]");
    fill.focus();
    await press("[data-native-fill]");
    expect(document.activeElement).toBe(find("[data-handoff-status]"));
    await answer("application_native_apply", FILLED);
    expect(document.activeElement).toBe(fill);
  });
});
