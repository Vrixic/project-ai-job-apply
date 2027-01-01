// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  forgetQuestionDrafts,
  forgetWantedCoverLetter,
  keepQuestionDrafts,
  questionDrafts,
  rememberWantedCoverLetter,
  resetApplyMemory,
  wantsCoverLetter,
} from "./apply-memory";
import { extensionInstallUrl, extensionMissing } from "./extension-install";

afterEach(() => {
  resetApplyMemory();
  window.localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  Reflect.deleteProperty(window, "chrome");
});

describe("what the apply step remembers", () => {
  it("remembers a wanted cover letter for 30 minutes, by id and time only", () => {
    vi.useFakeTimers();
    rememberWantedCoverLetter("app-1");
    rememberWantedCoverLetter("app-2");
    expect(wantsCoverLetter("app-1")).toBe(true);
    forgetWantedCoverLetter("app-1");
    expect(wantsCoverLetter("app-1")).toBe(false);
    expect(Object.keys(window.localStorage)).toHaveLength(1);
    vi.advanceTimersByTime(30 * 60_000);
    expect(wantsCoverLetter("app-2")).toBe(false);
  });

  it("keeps typed answers in memory only", () => {
    keepQuestionDrafts("app-1", { "questions.why_company": "private" });
    expect(questionDrafts("app-1")).toEqual({ "questions.why_company": "private" });
    expect(window.localStorage).toHaveLength(0);
    expect(window.sessionStorage).toHaveLength(0);
    forgetQuestionDrafts();
    expect(questionDrafts("app-1")).toEqual({});
  });
});

describe("the extension", () => {
  it("is missing only when the feature is on and Chrome offers no way to reach it", () => {
    expect(extensionMissing()).toBe(false);
    vi.stubEnv("NEXT_PUBLIC_APPLICATION_EXTENSION_TRANSFER_ENABLED", "true");
    vi.stubEnv("NEXT_PUBLIC_APPLICATION_EXTENSION_ID", "a".repeat(32));
    expect(extensionMissing()).toBe(true);
    Object.defineProperty(window, "chrome", {
      configurable: true,
      value: { runtime: { sendMessage: () => undefined } },
    });
    expect(extensionMissing()).toBe(false);
  });

  it.each([
    [undefined, "/extension-support"],
    ["", "/extension-support"],
    ["javascript:alert(1)", "/extension-support"],
    ["http://store.example.test/x", "/extension-support"],
    ["https://user:pass@store.example.test/x", "/extension-support"],
    ["https://store.example.test/x", "https://store.example.test/x"],
  ])("is offered only from a plain https address (%s)", (value, expected) => {
    vi.stubEnv("NEXT_PUBLIC_EXTENSION_INSTALL_URL", value);
    expect(extensionInstallUrl()).toBe(expected);
  });
});
