// @vitest-environment jsdom

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SetupLine } from "./setup-line";
import type { ApplicationBasics } from "./use-application-basics";

let basics: Partial<ApplicationBasics>;
const asked = vi.fn();
vi.mock("./use-application-basics", () => ({
  useApplicationBasics: (enabled: boolean) => {
    asked(enabled);
    return basics;
  },
}));
const phone = { key: "phone", label: "Your phone number", section: "personal" as const };
const salary = { key: "salary", label: "Your salary", section: "salary" as const };

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.localStorage.clear();
  asked.mockClear();
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});
const show = () => act(async () => root.render(<SetupLine accountKey="0123abcd" />));

it("counts only the steps that are needed and leads to them", async () => {
  basics = { status: "ready", missing: [phone, salary] };
  await show();
  expect(container.textContent).toContain("2 steps left before you can apply");
  expect(container.querySelector("a")?.getAttribute("href")).toBe("/get-ready");
});

it.each(["loading", "unavailable"] as const)("says nothing while it is %s", async (status) => {
  basics = { status, missing: [] };
  await show();
  expect(container.textContent).toBe("");
});

it("goes away for good once nothing is missing", async () => {
  basics = { status: "ready", missing: [] };
  await show();
  expect(container.textContent).toBe("");
  expect(asked).toHaveBeenLastCalledWith(false);
});
