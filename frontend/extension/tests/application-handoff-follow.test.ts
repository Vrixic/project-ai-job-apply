// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LINK, panelMarkup } from "./application-handoff-fixture";

vi.mock("../lib/config", () => ({
  extensionConfiguration: {
    applicationHandoffWebOrigin: "https://candidate.example",
    applicationExecutionEnabled: true,
  },
}));

import { mountApplicationHandoff } from "../lib/application-handoff-ui";

const EMPLOYER = "https://job-boards.greenhouse.io/example/jobs/1";
type Tab = { id: number; url?: string; status?: string };
let tab: Tab;
let pending: boolean;
let send: ReturnType<typeof vi.fn>;
let tabChanged: () => void;
let preparingUntil = 0;
let tabUpdated: (
  id: number,
  change: { status?: string; url?: string },
  tab: Tab & { active: boolean },
) => void;

/** The buttons in front, in order, and whether each is a quiet one. */
const shownActions = () =>
  [...document.querySelectorAll<HTMLElement>("[data-handoff-actions] > *")]
    .filter((element) => !element.hidden)
    .map((element) => ({
      name: element.textContent ?? "",
      quiet: element.classList.contains("secondary"),
    }));
const status = () => document.querySelector("[data-handoff-status]")?.textContent ?? "";
const selects = () => send.mock.calls.filter(([m]) => m.action === "application_native_select");
async function settle() {
  await vi.advanceTimersByTimeAsync(300);
}
async function switchTo(next: Tab) {
  tab = next;
  tabChanged();
  await settle();
}

beforeEach(async () => {
  vi.useFakeTimers();
  tab = { id: 7, url: EMPLOYER, status: "complete" };
  pending = true;
  send = vi.fn(async (message) =>
    message.action === "application_pending_intent"
      ? pending
        ? { ok: true, reviewLink: LINK }
        : { ok: true }
      : { ok: true, resume: "generated" },
  );
  vi.stubGlobal("chrome", {
    runtime: { id: "me", sendMessage: send, onMessage: { addListener: vi.fn() } },
    storage: { onChanged: { addListener: vi.fn() } },
    tabs: {
      query: vi.fn(async () => [tab]),
      onActivated: {
        addListener: (listener: () => void) => {
          tabChanged = listener;
        },
      },
      onUpdated: {
        addListener: (listener: typeof tabUpdated) => {
          tabUpdated = listener;
        },
      },
    },
    windows: { onFocusChanged: { addListener: vi.fn() } },
  });
  document.body.innerHTML =
    '<section id="application-handoff" hidden><input><button data-handoff-load>Load</button><button data-native-select hidden>Select</button><button data-native-open-form hidden>Open</button><button data-native-fill hidden>Fill</button><button data-native-apply hidden>Apply</button><button data-handoff-clear>Close</button><div data-handoff-content></div><div data-handoff-status></div></section>';
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("the side panel follows the page in front of the candidate", () => {
  it("prepares the application for the employer page it is opened on", async () => {
    mountApplicationHandoff();
    await settle();
    expect(selects()).toEqual([[{ action: "application_native_select", reviewLink: LINK }]]);
    expect(status()).toContain("The employer page is ready.");
  });

  it("prepares it for the next employer page without being reopened", async () => {
    mountApplicationHandoff();
    await settle();
    await switchTo({ id: 8, url: "https://job-boards.greenhouse.io/other/jobs/2" });
    expect(selects()).toHaveLength(2);
  });

  it("does not select the page it already prepared when the tab only settles again", async () => {
    mountApplicationHandoff();
    await settle();
    await switchTo({ id: 7, url: EMPLOYER });
    expect(selects()).toHaveLength(1);
  });

  it("prepares it again when the prepared tab moves to another address", async () => {
    mountApplicationHandoff();
    await settle();
    await switchTo({ id: 7, url: `${EMPLOYER}/confirmation` });
    expect(selects()).toHaveLength(2);
  });

  it("asks for the icon click on a page it cannot see, and selects nothing there", async () => {
    tab = { id: 9 };
    mountApplicationHandoff();
    await settle();
    expect(selects()).toHaveLength(0);
    expect(status()).toContain("click the ApplyDash icon");
  });

  describe("while the website is still preparing the application", () => {
    const preparing = () => document.documentElement.dataset.applicationState;
    afterEach(() => {
      delete document.documentElement.dataset.applicationState;
    });

    it("shows only that it is preparing, with no review link set, and selects nothing", async () => {
      send.mockImplementation(async (message) =>
        message.action === "application_pending_intent"
          ? { ok: true, preparingUntilMs: Date.now() + 60_000 }
          : { ok: true },
      );
      mountApplicationHandoff();
      await settle();
      expect(preparing()).toBe("preparing");
      expect(status()).toContain("Preparing your application");
      expect(document.querySelector<HTMLInputElement>("input")?.value).toBe("");
      expect(selects()).toHaveLength(0);
    });

    it("fills in by itself when the review link is set, and shows the ordinary panel", async () => {
      let armed = false;
      send.mockImplementation(async (message) =>
        message.action === "application_pending_intent"
          ? armed
            ? { ok: true, reviewLink: LINK }
            : { ok: true, preparingUntilMs: Date.now() + 60_000 }
          : { ok: true, resume: "uploaded" },
      );
      mountApplicationHandoff();
      await settle();
      expect(preparing()).toBe("preparing");
      armed = true;
      tabChanged();
      await settle();
      expect(preparing()).toBeUndefined();
      expect(document.querySelector<HTMLInputElement>("input")?.value).toBe(LINK);
      expect(selects()).toHaveLength(1);
    });

    it("goes back to the ordinary panel when the website never finishes", async () => {
      send.mockImplementation(async (message) =>
        message.action === "application_pending_intent"
          ? Date.now() < preparingUntil
            ? { ok: true, preparingUntilMs: preparingUntil }
            : { ok: true }
          : { ok: true },
      );
      preparingUntil = Date.now() + 5_000;
      mountApplicationHandoff();
      await settle();
      expect(preparing()).toBe("preparing");
      await vi.advanceTimersByTimeAsync(6_000);
      expect(preparing()).toBeUndefined();
      expect(status()).toBe("");
    });
  });

  it("waits for a page that is still loading, and prepares it once it has settled", async () => {
    tab = { id: 7, url: EMPLOYER, status: "loading" };
    mountApplicationHandoff();
    await settle();
    expect(selects()).toHaveLength(0);
    tab = { id: 7, url: EMPLOYER, status: "complete" };
    tabUpdated(7, { status: "complete" }, { ...tab, active: true });
    await settle();
    expect(selects()).toHaveLength(1);
  });

  it("prepares the page again after it reloads, since a reload is a new document", async () => {
    mountApplicationHandoff();
    await settle();
    expect(selects()).toHaveLength(1);
    // Greenhouse loads twice in a row; the second load drops what was selected for the first.
    tab = { id: 7, url: EMPLOYER, status: "loading" };
    tabUpdated(7, { status: "loading" }, { ...tab, active: true });
    tab = { id: 7, url: EMPLOYER, status: "complete" };
    tabUpdated(7, { status: "complete" }, { ...tab, active: true });
    await settle();
    expect(selects()).toHaveLength(2);
  });

  it("does not react to a page loading in a tab nobody is looking at", async () => {
    mountApplicationHandoff();
    await settle();
    tabUpdated(
      8,
      { status: "loading" },
      { id: 8, url: EMPLOYER, status: "loading", active: false },
    );
    tabUpdated(
      8,
      { status: "complete" },
      { id: 8, url: EMPLOYER, status: "complete", active: false },
    );
    await settle();
    expect(selects()).toHaveLength(1);
  });

  it("waits quietly while the employer page is still opening", async () => {
    tab = { id: 9, url: "about:blank" };
    mountApplicationHandoff();
    await settle();
    expect(selects()).toHaveLength(0);
    expect(status()).toContain("Waiting for the employer page");
    await switchTo({ id: 9, url: EMPLOYER });
    expect(selects()).toHaveLength(1);
  });

  describe("the review link", () => {
    const link = () => document.querySelector<HTMLInputElement>("input")?.value;

    it("is set as soon as the application is armed, even while the page is still loading", async () => {
      tab = { id: 7, url: EMPLOYER, status: "loading" };
      mountApplicationHandoff();
      await settle();
      expect(link()).toBe(LINK);
      expect(selects()).toHaveLength(0);
      expect(status()).toContain("Your application is ready");
    });

    it("is set on a tab that is still blank, and on a page the extension cannot see", async () => {
      tab = { id: 7, url: "about:blank", status: "loading" };
      mountApplicationHandoff();
      await settle();
      expect(link()).toBe(LINK);
    });

    it("is set when the page cannot be seen, with the icon-click hint", async () => {
      tab = { id: 9 };
      mountApplicationHandoff();
      await settle();
      expect(link()).toBe(LINK);
      expect(status()).toContain("click the ApplyDash icon");
    });

    it("prepares a page that never finishes loading after a few seconds, not never", async () => {
      tab = { id: 7, url: EMPLOYER, status: "loading" };
      mountApplicationHandoff();
      await vi.advanceTimersByTimeAsync(3_000);
      expect(selects()).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(selects()).toHaveLength(1);
    });

    it("stops polling a tab that stays blank, and does not flood the extension", async () => {
      tab = { id: 7, url: "about:blank", status: "loading" };
      mountApplicationHandoff();
      await vi.advanceTimersByTimeAsync(60_000);
      const asked = send.mock.calls.filter(([m]) => m.action === "application_pending_intent");
      expect(asked.length).toBeLessThan(40);
      expect(selects()).toHaveLength(0);
    });
  });

  it("tells a signed-out candidate to sign in, instead of a generic failure", async () => {
    send.mockImplementation(async (message) =>
      message.action === "application_pending_intent"
        ? { ok: true, reviewLink: LINK }
        : { ok: false, stage: "sign-in" },
    );
    mountApplicationHandoff();
    await settle();
    expect(status()).toContain("Sign in to ApplyDash in this panel");
    expect(status()).not.toContain("stopped at");
  });

  it("selects once the candidate has opened the extension on that page", async () => {
    tab = { id: 9 };
    mountApplicationHandoff();
    await settle();
    await switchTo({ id: 9, url: EMPLOYER });
    expect(selects()).toHaveLength(1);
  });

  it("does nothing when no application is waiting", async () => {
    pending = false;
    mountApplicationHandoff();
    await settle();
    await switchTo({ id: 8, url: EMPLOYER });
    expect(selects()).toHaveLength(0);
    expect(status()).toBe("");
  });

  it("does not move the selection while a fill is running", async () => {
    let finish: (value: unknown) => void = () => undefined;
    send.mockImplementation(async (message) =>
      message.action === "application_pending_intent"
        ? { ok: true, reviewLink: LINK }
        : message.action === "application_native_apply"
          ? new Promise((resolve) => {
              finish = resolve;
            })
          : { ok: true, resume: "generated" },
    );
    mountApplicationHandoff();
    await settle();
    document.querySelector<HTMLButtonElement>("[data-native-fill]")?.click();
    await settle();
    await switchTo({ id: 8, url: EMPLOYER });
    expect(selects()).toHaveLength(1);
    finish({ ok: true, result: "challenge_required" });
    await settle();
  });
});

describe("a job shared from the employer's own website (ADR-070)", () => {
  const LISTING = "https://acme.example.com/careers/listing/engineer/8144196";
  const APPLY = "https://acme.example.com/careers/apply/engineer/8144196";
  const EMBED = "https://job-boards.greenhouse.io/embed/job_app?for=acme&token=8144196";
  const open = () => document.querySelector<HTMLButtonElement>("[data-native-open-form]");
  const calls = (action: string) => send.mock.calls.filter(([m]) => m.action === action);
  let find: () => unknown;
  /** The extension holds no selected page when Fill is pressed. */
  let lost: boolean;
  /** The pages the panel can still open by itself; each is opened once. */
  let byItself: Set<string>;
  beforeEach(() => {
    lost = false;
    byItself = new Set();
    tab = { id: 7, url: LISTING, status: "complete" };
    find = () => ({ ok: false, stage: "form-none" });
    send.mockImplementation(async (message) => {
      if (message.action === "application_pending_intent") return { ok: true, reviewLink: LINK };
      if (message.action === "application_native_select")
        return tab.url === EMBED
          ? { ok: true, resume: "uploaded" }
          : { ok: false, stage: "employer-tab" };
      if (message.action === "application_native_find_form") return find();
      if (message.action === "application_native_apply" && lost)
        return { ok: false, stage: "selection-or-resume:none" };
      if (message.action === "application_native_follow_apply") {
        if (tab.url !== LISTING || (message.automatic && !byItself.delete("apply-page")))
          return { ok: false, stage: "apply-page-none" };
        tab = { ...tab, url: APPLY };
        return { ok: true };
      }
      if (message.action === "application_native_open_form") {
        if (message.automatic && !byItself.delete("form"))
          return { ok: false, stage: "form-opened-before" };
        tab = { ...tab, url: EMBED };
        return { ok: true };
      }
      return { ok: true };
    });
  });
  const found = {
    ok: true,
    provider: "greenhouse",
    account: "acme",
    title: "AI Engineer",
    company: "Acme",
  };

  it("goes from the listing to the apply page to the form by itself, and fills nothing", async () => {
    byItself = new Set(["apply-page", "form"]);
    find = () => (tab.url === APPLY ? found : { ok: false, stage: "form-none" });
    mountApplicationHandoff();
    await settle();
    expect(tab.url).toBe(APPLY);
    expect(status()).toContain("Opening the employer's application page");
    tabChanged();
    await settle();
    expect(tab.url).toBe(EMBED);
    expect(status()).toContain("Opening the application form");
    tabChanged();
    await settle();
    expect(status()).toContain("The employer page is ready.");
    expect([fill()?.hidden, apply()?.hidden, open()?.hidden]).toEqual([false, false, true]);
    expect(document.documentElement.dataset.applicationWorking).toBeUndefined();
    expect(calls("application_native_apply")).toHaveLength(0);
  });

  it("leaves a candidate who went back on the page they chose", async () => {
    byItself = new Set(["form"]);
    find = () => (tab.url === APPLY ? found : { ok: false, stage: "form-none" });
    tab = { id: 7, url: APPLY, status: "complete" };
    mountApplicationHandoff();
    await settle();
    expect(tab.url).toBe(EMBED);
    tabChanged();
    await settle();
    await switchTo({ id: 7, url: APPLY, status: "complete" });
    expect(tab.url).toBe(APPLY);
    expect(open()?.hidden).toBe(false);
  });

  it("gives the panel back when the opened page never loads", async () => {
    byItself = new Set(["apply-page"]);
    mountApplicationHandoff();
    await settle();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(status()).toContain("has not finished opening");
    expect(document.documentElement.dataset.applicationWorking).toBeUndefined();
  });

  it("goes from the listing to the apply page to the form, which the candidate opens", async () => {
    mountApplicationHandoff();
    await settle();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(calls("application_native_find_form")).toHaveLength(3);
    expect(status()).toContain("press the employer's own Apply button");
    expect(open()?.hidden).toBe(true);
    find = () => found;
    await switchTo({ id: 7, url: APPLY, status: "complete" });
    expect(status()).toContain("AI Engineer at Acme is on Greenhouse (account acme)");
    expect(open()?.hidden).toBe(false);
    expect(tab.url).toBe(APPLY);
    open()?.click();
    await settle();
    expect(tab.url).toBe(EMBED);
    expect(open()?.hidden).toBe(true);
    tabChanged();
    await settle();
    expect(status()).toContain("The employer page is ready.");
    expect(calls("application_native_apply")).toHaveLength(0);
  });

  const fill = () => document.querySelector<HTMLButtonElement>("[data-native-fill]");
  const apply = () => document.querySelector<HTMLButtonElement>("[data-native-apply]");

  it("offers to open the form it found, and Fill and Submit only once that form is there", async () => {
    find = () => found;
    mountApplicationHandoff();
    await settle();
    expect([fill()?.hidden, apply()?.hidden, open()?.hidden]).toEqual([true, true, false]);
    expect(open()?.classList.contains("secondary")).toBe(false);
    open()?.click();
    await settle();
    tabChanged();
    await settle();
    expect(status()).toContain("The employer page is ready.");
    expect([fill()?.hidden, apply()?.hidden, open()?.hidden]).toEqual([false, false, true]);
  });

  /** The page is not open to the extension until the icon click; the form needs the apply page. */
  function beforeTheIconClick() {
    tab = { id: 7 };
    lost = true;
    find = () =>
      !tab.url
        ? { ok: false, stage: "form-page-access" }
        : tab.url === APPLY
          ? found
          : { ok: false, stage: "form-none" };
    mountApplicationHandoff();
  }
  async function clickIconAndLoad() {
    await switchTo({ id: 7, url: LISTING, status: "complete" });
    expect(tab.url).toBe(APPLY);
    tabChanged();
    await settle();
    expect(tab.url).toBe(EMBED);
    lost = false;
    tabChanged();
    await settle();
  }

  it("keeps an early press of Fill and fills once the form is there", async () => {
    beforeTheIconClick();
    await settle();
    fill()?.click();
    await settle();
    expect(status()).toContain("One step first");
    expect(status()).toContain("Filling starts by itself after that");
    const before = calls("application_native_apply").length;
    await clickIconAndLoad();
    const runs = calls("application_native_apply").slice(before);
    expect(runs).toEqual([
      [{ action: "application_native_apply", reviewLink: LINK, fillOnly: true }],
    ]);
  });

  it("never submits from an early press: the form only waits for it", async () => {
    beforeTheIconClick();
    await settle();
    apply()?.click();
    await settle();
    expect(status()).toContain("One step first");
    const before = calls("application_native_apply").length;
    await clickIconAndLoad();
    expect(calls("application_native_apply")).toHaveLength(before);
    expect(status()).toContain("Press Fill and submit my application to send it");
  });

  it("forgets an early press at Clear and after a few minutes", async () => {
    for (const end of ["clear", "time"]) {
      beforeTheIconClick();
      await settle();
      fill()?.click();
      await settle();
      if (end === "clear")
        document.querySelector<HTMLButtonElement>("[data-handoff-clear]")?.click();
      else await vi.advanceTimersByTimeAsync(6 * 60_000);
      await settle();
      const before = calls("application_native_apply").length;
      lost = false;
      await switchTo({ id: 7, url: EMBED, status: "complete" });
      expect(status()).toContain("The employer page is ready.");
      expect(calls("application_native_apply")).toHaveLength(before);
    }
  });

  it("does not go in circles when the apply page leads back", async () => {
    beforeTheIconClick();
    await settle();
    fill()?.click();
    await settle();
    for (let round = 0; round < 4; round++)
      await switchTo({ id: 7, url: `${LISTING}`, status: "complete" });
    await vi.advanceTimersByTimeAsync(5_000);
    const followed = calls("application_native_follow_apply").filter(([m]) => !m.automatic);
    expect(followed).toHaveLength(1);
  });

  it("finds a form the page adds a moment after it loads", async () => {
    let looks = 0;
    find = () => (++looks === 2 ? found : { ok: false, stage: "form-none" });
    mountApplicationHandoff();
    await settle();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(open()?.hidden).toBe(false);
  });

  it.each([
    ["form-several", "more than one application form"],
    ["form-job", "could not make sure"],
    ["form-page-access", "Click the ApplyDash icon"],
    ["provider-off", "We cannot fill in this employer's form yet."],
  ])("says why nothing is offered (%s)", async (stage, words) => {
    find = () => ({ ok: false, stage });
    mountApplicationHandoff();
    await settle();
    expect(status()).toContain(words);
    expect([fill()?.hidden, apply()?.hidden, open()?.hidden]).toEqual([true, true, true]);
  });

  it.each([
    ["provider-off", "Copy my answers"],
    ["form-none", "Copy my answers"],
    ["form-several", "Copy my answers"],
    ["form-job", "Get my resume"],
  ])(
    "makes what works the one main button where nothing can be filled (%s)",
    async (stage, main) => {
      document.body.innerHTML = await panelMarkup();
      find = () => ({ ok: false, stage });
      mountApplicationHandoff();
      await settle();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(shownActions().filter(({ quiet }) => !quiet)).toEqual([{ name: main, quiet: false }]);
      expect(status()).toMatch(/Nothing was (?:opened or )?filled/u);
      // The form is there on the next page: Fill is back by itself.
      await switchTo({ id: 7, url: EMBED, status: "complete" });
      expect(shownActions()).toEqual([
        { name: "Fill and submit my application", quiet: false },
        { name: "Fill only, I will submit", quiet: true },
      ]);
    },
  );

  describe("a form that appears at the same address after the page was refused", () => {
    const FILL = [
      { name: "Fill and submit my application", quiet: false },
      { name: "Fill only, I will submit", quiet: true },
    ];
    const AGAIN = { name: "Use this employer page", quiet: true };
    let here: boolean;
    let expiresAtMs: number;
    beforeEach(async () => {
      document.body.innerHTML = await panelMarkup();
      here = false;
      expiresAtMs = 1;
      const before = send.getMockImplementation() as (message: object) => unknown;
      send.mockImplementation(async (message) =>
        message.action === "application_pending_intent"
          ? { ok: true, reviewLink: LINK, expiresAtMs }
          : message.action === "application_native_select" && here
            ? { ok: true, resume: "uploaded" }
            : before(message),
      );
    });
    async function refused(stage: string) {
      find = () => ({ ok: false, stage });
      mountApplicationHandoff();
      await settle();
      await vi.advanceTimersByTimeAsync(3_100);
      expect(status()).toMatch(/Nothing was (?:opened or )?filled/u);
    }

    it.each(["form-none", "form-several", "form-job", "form-title", "form-employer"])(
      "always offers another look, and one press brings Fill back (%s)",
      async (stage) => {
        await refused(stage);
        expect(shownActions()).toContainEqual(AGAIN);
        here = true;
        document.querySelector<HTMLButtonElement>("[data-native-select]")?.click();
        await settle();
        expect(shownActions()).toEqual(FILL);
      },
    );

    it.each(["form-none", "form-job", "form-page-access"])(
      "looks again on an icon click or on coming back to the tab (%s)",
      async (stage) => {
        find = () => ({ ok: false, stage });
        mountApplicationHandoff();
        await settle();
        await vi.advanceTimersByTimeAsync(3_100);
        here = true;
        await switchTo({ id: 7, url: LISTING, status: "complete" });
        expect(shownActions()).toEqual(FILL);
      },
    );

    it("looks again by itself a few times, without a word, and then stops", async () => {
      await refused("form-none");
      const said = [status(), shownActions()];
      const before = selects().length;
      for (let second = 0; second < 300; second++) {
        await vi.advanceTimersByTimeAsync(1_000);
        expect([status(), shownActions()]).toEqual(said);
      }
      expect(selects().length - before).toBe(3);
      // Going to the page starts a few more looks; the form is there by then.
      here = true;
      window.dispatchEvent(new Event("blur"));
      await vi.advanceTimersByTimeAsync(3_500);
      expect(shownActions()).toEqual(FILL);
      expect(calls("application_native_apply")).toHaveLength(0);
    });

    it("does not look again by itself at a page that belongs to another job", async () => {
      await refused("form-job");
      const before = selects().length;
      window.dispatchEvent(new Event("blur"));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(selects()).toHaveLength(before);
    });

    it.each(["form-none", "form-job"])(
      "starts anew when Apply is pressed again on the website (%s)",
      async (stage) => {
        await refused(stage);
        here = true;
        expiresAtMs = 2;
        tabChanged();
        await settle();
        expect(shownActions()).toEqual(FILL);
      },
    );
  });

  it("puts back what it said of the page after a look at another tab or a hidden panel", async () => {
    document.body.innerHTML = await panelMarkup();
    tab = { id: 7, url: EMBED, status: "complete" };
    mountApplicationHandoff();
    await settle();
    const ready = [status(), shownActions()];
    expect(status()).toContain("The employer page is ready.");
    await switchTo({ id: 9 });
    await switchTo({ id: 9 });
    expect(shownActions().some(({ name }) => name.startsWith("Fill"))).toBe(false);
    await switchTo({ id: 7, url: EMBED, status: "complete" });
    expect([status(), shownActions()]).toEqual(ready);
    find = () => ({ ok: false, stage: "provider-off" });
    await switchTo({ id: 7, url: LISTING, status: "complete" });
    const off = [status(), shownActions()];
    for (const state of ["hidden", "visible"] as const) {
      vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
      document.dispatchEvent(new Event("visibilitychange"));
      await settle();
    }
    expect([status(), shownActions()]).toEqual(off);
    expect(off[0]).toContain("Nothing was filled or sent.");
  });

  it("does not offer a form once the candidate is on another page", async () => {
    find = () => {
      tab = { id: 7, url: "https://acme.example.com/about", status: "complete" };
      return found;
    };
    mountApplicationHandoff();
    await settle();
    expect(open()?.hidden).toBe(true);
  });

  it("takes the offer back when the candidate moves to another page", async () => {
    find = () => found;
    mountApplicationHandoff();
    await settle();
    expect(open()?.hidden).toBe(false);
    find = () => ({ ok: false, stage: "form-job" });
    await switchTo({ id: 7, url: "https://acme.example.com/about", status: "complete" });
    expect(open()?.hidden).toBe(true);
  });

  it("says so when the opened form names another job", async () => {
    tab = { id: 7, url: EMBED, status: "complete" };
    send.mockImplementation(async (message) =>
      message.action === "application_pending_intent"
        ? { ok: true, reviewLink: LINK }
        : { ok: false, stage: "form-title" },
    );
    mountApplicationHandoff();
    await settle();
    expect(status()).toContain("names another job title");
  });
});
