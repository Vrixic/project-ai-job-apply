// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import { missingBasics } from "./application-basics";
import {
  extensionInstallUrl,
  rememberReturn,
  SETUP_SETTLED_COOKIE,
  settleSetup,
  setupReturn,
  setupSteps,
} from "./setup-steps";

const nothing = missingBasics({
  personal: undefined,
  education: [],
  screening: {},
  requireScreening: true,
  salary: undefined,
  workExperienceCount: 0,
  preferences: null,
  hasResume: false,
});

afterEach(() => {
  window.history.replaceState(null, "", "/");
  window.sessionStorage.clear();
});

describe("setupSteps", () => {
  it("starts a new candidate with four open steps, the resume first", () => {
    const steps = setupSteps(nothing, "missing");
    expect(steps.map((step) => [step.key, step.done])).toEqual([
      ["resume", false],
      ["details", false],
      ["questions", false],
      ["extension", false],
    ]);
    expect(steps[1]?.detail).toBe("Name, email, phone, country, education and work");
    expect(steps[2]?.title).toBe("Answer 6 common questions");
    expect(steps[2]?.detail).toBe("Permission to work, salary, moving and start date");
  });
  it("names what is left of a step that is partly done, and puts every missing basic in a step", () => {
    const some = nothing.filter((item) => ["phone", "preferences"].includes(item.key));
    const steps = setupSteps(some, "installed");
    expect(steps.map((step) => step.done)).toEqual([true, false, false, true]);
    expect(steps[1]?.detail).toBe("Still needed: phone");
    expect(steps[2]?.detail).toBe("Still needed: moving and start date");
    expect(setupSteps(nothing, undefined).flatMap((step) => step.missing)).toHaveLength(
      nothing.length,
    );
  });
  it("leaves the extension out where the website offers none", () => {
    expect(setupSteps([], undefined).map((step) => step.key)).not.toContain("extension");
  });
});

describe("extensionInstallUrl", () => {
  it("uses a public https page and nothing else", () => {
    expect(extensionInstallUrl("https://store.example.test/applydash")).toBe(
      "https://store.example.test/applydash",
    );
    for (const value of [undefined, "", "http://store.example.test", "javascript:alert(1)"])
      expect(extensionInstallUrl(value)).toBe("/extension-support");
  });
});

describe("the way back", () => {
  it("leads to the steps, or to the job Apply was pressed on", () => {
    window.history.replaceState(null, "", "/jobs?job=abc");
    rememberReturn();
    window.history.replaceState(null, "", "/profile?tab=salary&from=apply");
    expect(setupReturn()).toEqual({ href: "/jobs?job=abc", label: "Back to the job" });
    window.history.replaceState(null, "", "/profile?tab=salary&from=setup");
    expect(setupReturn()?.href).toBe("/get-ready");
    window.history.replaceState(null, "", "/profile?tab=salary");
    expect(setupReturn()).toBeUndefined();
  });
  it.each(["https://elsewhere.example.test/jobs", "//elsewhere.example.test", "/jobs\\evil"])(
    "never leads to %s",
    (stored) => {
      window.sessionStorage.setItem("applydash-setup-return", stored);
      window.history.replaceState(null, "", "/profile?from=apply");
      expect(setupReturn()?.href).toBe("/get-ready");
    },
  );
});

describe("settleSetup", () => {
  it("keeps only a one-way key", () => {
    settleSetup("abc; Domain=example.test");
    expect(document.cookie).not.toContain(SETUP_SETTLED_COOKIE);
    settleSetup("0123abcd");
    expect(document.cookie).toContain(`${SETUP_SETTLED_COOKIE}=0123abcd`);
  });
});
