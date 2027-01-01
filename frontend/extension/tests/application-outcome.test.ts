// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LINK, panelMarkup, WEB } from "./application-handoff-fixture";

vi.mock("../lib/config", () => ({
  extensionConfiguration: {
    applicationHandoffWebOrigin: "https://candidate.example",
    applicationExecutionEnabled: true,
  },
}));

import { mountApplicationHandoff } from "../lib/application-handoff-ui";

const JOB = { title: "Product Engineer", company: "Harbor Lane" };
/** What the worker answers when it is asked for a waiting application. */
let intent: Record<string, unknown>;
let run: unknown;
let sent: Record<string, unknown>[];
let tabChanged: () => void;
let added: [EventTarget, string, EventListenerOrEventListenerObject][];

const find = <T extends HTMLElement>(selector: string) => {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Missing ${selector}`);
  return element;
};
/** What the candidate can see: in the panel, not hidden, and not under a closed fold. */
const seen = (element: Element): boolean => {
  for (let at: Element | null = element; at; at = at.parentElement) {
    if (at instanceof HTMLElement && at.hidden) return false;
    const fold = at.parentElement;
    if (fold instanceof HTMLDetailsElement && !fold.open && at.tagName !== "SUMMARY") return false;
  }
  return true;
};
const sends = () =>
  [...document.querySelectorAll("[data-native-apply], [data-native-fill], [data-native-select]")]
    .filter((button) => !(button as HTMLElement).hidden)
    .map((button) => button.textContent);
const line = () => find("[data-handoff-status]").textContent ?? "";
const link = () => document.querySelector<HTMLAnchorElement>("[data-result-link]");
const runs = () => sent.filter(({ action }) => action === "application_native_apply").length;
const settle = () => vi.advanceTimersByTimeAsync(300);
const look = async () => {
  tabChanged();
  await settle();
};
const press = async (selector: string) => {
  find<HTMLButtonElement>(selector).focus();
  find<HTMLButtonElement>(selector).click();
  await settle();
};
const pending = { ok: true, reviewLink: LINK, expiresAtMs: 1, job: JOB };

beforeEach(async () => {
  vi.useFakeTimers();
  intent = pending;
  run = { ok: true, outcome: "confirmed" };
  sent = [];
  added = [];
  vi.stubGlobal("chrome", {
    runtime: {
      id: "me",
      sendMessage: vi.fn(async (message: { action: string }) => {
        sent.push(message);
        if (message.action === "application_pending_intent") return intent;
        if (message.action === "application_native_apply") return run;
        return { ok: true, resume: "uploaded", job: JOB };
      }),
      onMessage: { addListener: vi.fn() },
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
  document.body.innerHTML = await panelMarkup();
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
});
afterEach(() => {
  for (const [target, type, listener] of added) target.removeEventListener(type, listener);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.documentElement.removeAttribute("data-application-open");
  document.body.replaceChildren();
});
const open = async () => {
  mountApplicationHandoff();
  await settle();
};

describe("before anything is pressed", () => {
  it("shows the job, both choices and the promise, and the rest one press away", async () => {
    await open();
    expect(find("#application-handoff-heading").textContent).toBe("Product Engineer");
    expect(find("[data-handoff-company]").textContent).toBe("Harbor Lane");
    for (const selector of ["[data-native-apply]", "[data-native-fill]", "[data-native-promise]"])
      expect(seen(find(selector))).toBe(true);
    expect(find("[data-native-apply]").textContent).toBe("Fill and submit my application");
    expect(find("[data-native-fill]").textContent).toBe("Fill only, I will submit");
    expect(find("[data-native-promise]").textContent).toBe(
      "We never answer attestations or signatures for you. If anything unexpected appears, nothing is submitted.",
    );
    const more = find<HTMLDetailsElement>("[data-handoff-more]");
    expect(more.open).toBe(false);
    expect([...more.querySelectorAll("button")].map((button) => button.textContent)).toEqual([
      "Copy my answers",
      "Close this application",
      "Copy employer question structure",
    ]);
    // Only for support: folded once more.
    expect(find("[data-handoff-form]").closest("details")).not.toBe(more);
    expect(find(".privacy").textContent).toContain("submits the application once");
    expect(find("[data-native-select]").hidden).toBe(true);
    expect(runs()).toBe(0);
  });

  it("marks the panel while an application is open, which hides the sharing part", async () => {
    intent = { ok: true };
    await open();
    const marked = () => document.documentElement.hasAttribute("data-application-open");
    expect(marked()).toBe(false);
    intent = pending;
    await look();
    expect(marked()).toBe(true);
    intent = { ok: true };
    await press("[data-handoff-clear]");
    expect(marked()).toBe(false);
  });
});

describe("after the employer confirmed the application", () => {
  it("says Submitted, links to the applications, and offers nothing that fills or submits", async () => {
    await open();
    await press("[data-native-apply]");
    expect(line()).toBe("Submitted. Harbor Lane confirmed your application for Product Engineer.");
    expect(sends()).toEqual([]);
    expect(link()?.textContent).toBe("See my applications");
    expect(link()?.href).toBe(`${WEB}/jobs?view=applications`);
    expect(document.activeElement).toBe(link());
    // Not even a press that reaches a hidden button sends it again.
    await press("[data-native-apply]");
    await press("[data-native-fill]");
    expect(runs()).toBe(1);
  });

  it("still says so after a tab change and in a panel that was opened again", async () => {
    intent = { ...pending, outcome: "submitted" };
    await open();
    await look();
    expect(line()).toContain("Submitted.");
    expect(sends()).toEqual([]);
    expect(sent.some(({ action }) => action === "application_native_select")).toBe(false);
  });

  it("takes up the next application the website hands over", async () => {
    await open();
    await press("[data-native-apply]");
    intent = { ...pending, expiresAtMs: 2 };
    await look();
    expect(line()).not.toContain("Submitted.");
    expect(sends()).toHaveLength(2);
    expect(runs()).toBe(1);
  });
});

describe("when it is not known whether the application went out", () => {
  const unknown = { ok: false, outcome: "unknown", stage: "attempt-recheck" };

  it("offers no submit and no fill, only where to answer, with the code under More options", async () => {
    run = unknown;
    await open();
    await press("[data-native-apply]");
    expect(line()).toContain("It is not known whether your application was submitted.");
    expect(line()).toContain("Do not submit it again.");
    expect(line()).not.toContain("attempt-recheck");
    expect(sends()).toEqual([]);
    expect(link()?.textContent).toBe("Open ApplyDash to answer");
    expect(link()?.href).toBe(LINK);
    const support = find("[data-handoff-more] [data-handoff-support]");
    expect(support.textContent).toContain("attempt-recheck");
    await press("[data-native-apply]");
    await press("[data-native-fill]");
    expect(runs()).toBe(1);
  });

  it.each([
    ["the worker did not answer", undefined],
    ["submit was pressed and not confirmed", { ok: true, submitPressed: true, result: "failed" }],
  ])("treats it the same when %s", async (_name, answer) => {
    run = answer;
    await open();
    await press("[data-native-apply]");
    expect(line()).toContain("It is not known whether your application was submitted.");
    expect(sends()).toEqual([]);
  });

  it("says so in a panel that was opened again, until the application is closed", async () => {
    intent = { ...pending, outcome: "unknown" };
    await open();
    expect(line()).toContain("It is not known");
    expect(sends()).toEqual([]);
    intent = { ok: true };
    await press("[data-handoff-clear]");
    expect(sent.some(({ action }) => action === "application_native_clear")).toBe(true);
    expect(document.documentElement.hasAttribute("data-application-open")).toBe(false);
  });

  it("turns into Submitted when the employer's confirmation is seen", async () => {
    intent = { ...pending, outcome: "unknown" };
    await open();
    intent = { ...pending, outcome: "submitted" };
    await look();
    expect(line()).toContain("Submitted.");
    expect(sends()).toEqual([]);
  });

  it("offers nothing while another panel's run is still submitting it", async () => {
    intent = { ...pending, outcome: "running" };
    await open();
    expect(line()).toContain("this panel says how it ended");
    expect(sends()).toEqual([]);
    expect(link()).toBeNull();
  });
});

describe("after a fill for the candidate to submit", () => {
  it("says it is not submitted, folds what was filled, and never calls an unsent fill uncertain", async () => {
    run = {
      ok: true,
      outcome: "review_required",
      result: "challenge_required",
      notes: ["needs:1"],
    };
    await open();
    await press("[data-native-fill]");
    expect(line()).toContain("Filled. Not submitted yet.");
    expect(find('[data-result-list="left"]').textContent).toContain(
      "1 required question still needs you.",
    );
    expect(find("[data-native-fill]").textContent).toBe("Fill again");
    // Submitting for them is still there, under More options.
    expect(find("[data-handoff-more]").contains(find("[data-native-apply]"))).toBe(true);
    expect(find("[data-native-apply]").hidden).toBe(false);
  });
});
