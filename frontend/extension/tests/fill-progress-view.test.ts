// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import type { FillProgressEvent } from "../lib/fill-progress";
import { showFillProgress } from "../lib/fill-progress-view";

afterEach(() => document.body.replaceChildren());

const step = (names: string[], open = names.length): FillProgressEvent => ({
  kind: "step",
  name: "Application Questions",
  index: 3,
  total: 6,
  state: "waiting",
  open,
  names,
  resumes: true,
  detail: "halt:dropdown-match:job.relocation",
});
const item = (ref: string, label: string) =>
  ({ ref, label, required: true, status: "left" }) as const;

it("lists each question left to the candidate once, as a button that leads to it", async () => {
  const status = document.createElement("p");
  document.body.append(status);
  const show = vi.fn(async (index: number) => index === 0);
  const view = showFillProgress(status, () => undefined, show);
  const A = "Are you related to an employee?";
  const B = "<img src=x> Why us?";
  view.apply({ kind: "plan", items: [item("f0", A), item("f1", B), item("f2", "Relocate?")] });
  view.apply(step([A, B], 3));

  const buttons = () => Array.from(document.querySelectorAll("button[data-fill-question]"));
  expect(buttons().map((button) => button.textContent)).toEqual([A, B]);
  expect(document.querySelector("img")).toBeNull();
  const required = document.querySelector('[data-fill-section="required"]');
  expect(required?.textContent).toBe("RequiredRelocate?");
  const text = document.querySelector("[data-fill-step]")?.textContent ?? "";
  expect(text).toContain("3 questions need your answer");
  expect(text).not.toMatch(/halt|Are you related/u);
  expect(document.body.textContent).toContain("And 1 more on the page.");

  (buttons()[0] as HTMLButtonElement).click();
  (buttons()[1] as HTMLButtonElement).click();
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain("That question is not on the page any more."),
  );
  expect(show.mock.calls).toEqual([
    [0, A],
    [1, B],
  ]);

  // Answered: it moves to the filled ones by itself.
  view.apply(step([B]));
  expect(buttons().map((button) => button.textContent)).toEqual([B]);
  expect(document.querySelector('li[data-ref="f0"]')?.getAttribute("data-status")).toBe("filled");
});

it("offers to autofill from the page on screen only while the run waits there", () => {
  const status = document.createElement("p");
  document.body.replaceChildren(status);
  const restart = vi.fn(async () => true);
  const view = showFillProgress(status, () => undefined, undefined, restart);
  const again = document.querySelector("button[data-fill-again]") as HTMLButtonElement;
  view.apply({ kind: "plan", items: [] });
  expect(again.hidden).toBe(true);
  view.apply(step(["Why us?"]));
  expect(again.hidden).toBe(false);
  again.click();
  expect(restart).toHaveBeenCalledTimes(1);
  view.apply({ kind: "end", outcome: "done" });
  expect(again.hidden).toBe(true);
});
