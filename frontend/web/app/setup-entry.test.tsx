// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SETUP_CHECK_MILLISECONDS, SetupEntry } from "./setup-entry";

const router = { replace: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));
const read = vi.fn();
vi.mock("./use-application-basics", () => ({ readApplicationBasics: () => read() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  router.replace.mockClear();
  root = createRoot(document.createElement("div"));
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
});
const show = () => act(async () => root.render(<SetupEntry accountKey="0123abcd" />));

describe("SetupEntry", () => {
  it("leads to the steps while a basic is missing", async () => {
    read.mockResolvedValue({ missing: [{ key: "phone", label: "Phone", section: "personal" }] });
    await show();
    expect(router.replace.mock.calls).toEqual([["/get-ready"]]);
  });
  it("leads to the jobs when nothing is missing", async () => {
    read.mockResolvedValue({ missing: [] });
    await show();
    expect(router.replace.mock.calls).toEqual([["/jobs"]]);
  });
  it("leads to the jobs when the check fails", async () => {
    read.mockRejectedValue(new Error("unavailable"));
    await show();
    expect(router.replace.mock.calls).toEqual([["/jobs"]]);
  });
  it("leads to the jobs, once, when the check is slow", async () => {
    let finish: (value: unknown) => void = () => undefined;
    read.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await show();
    expect(router.replace).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(SETUP_CHECK_MILLISECONDS));
    await act(async () => finish({ missing: [{}] }));
    expect(router.replace.mock.calls).toEqual([["/jobs"]]);
  });
});
