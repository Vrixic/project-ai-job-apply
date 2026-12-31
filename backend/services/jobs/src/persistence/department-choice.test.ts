import { describe, expect, it, vi } from "vitest";
import {
  chooseJobDepartments,
  type DepartmentChooserPort,
  shownSuggestion,
} from "./department-choice.js";

const now = () => new Date("2026-12-30T12:00:00.000Z");
const answer = (department: string) => ({ department, model: "synthetic", promptVersion: "v1" });

function pass(attempts: number[], choose: DepartmentChooserPort["choose"]) {
  const queue = attempts.map((count, index) => ({
    id: `job-${index}`,
    title: "Night Nurse",
    description: "Care for patients.",
    attempts: count,
  }));
  const store = {
    claim: vi.fn(async () => queue.shift() ?? null),
    settle: vi.fn(async () => undefined),
  };
  return {
    store,
    run: (limit = 10, mayContinue = () => true) =>
      chooseJobDepartments({ store, chooser: { choose }, limit, mayContinue, now }),
  };
}

describe("chooseJobDepartments", () => {
  it("stores a listed answer and gives the model only the title and description", async () => {
    const choose = vi.fn(async () => answer("Healthcare"));
    const { store, run } = pass([1], choose);
    await expect(run()).resolves.toEqual({ chosen: 1, caughtAll: 0, retried: 0 });
    expect(choose).toHaveBeenCalledWith({
      title: "Night Nurse",
      description: "Care for patients.",
    });
    expect(store.settle).toHaveBeenCalledWith(
      expect.objectContaining({ id: "job-0" }),
      answer("Healthcare"),
      now(),
    );
  });

  it.each([
    ["an off-list answer", async () => answer("Hacked")],
    ["a failed model", async () => Promise.reject(new Error("down"))],
  ])("asks again after %s, then uses the catch-all", async (_name, choose) => {
    const { store, run } = pass([1, 2, 3], choose);
    await expect(run()).resolves.toEqual({ chosen: 0, caughtAll: 1, retried: 2 });
    expect(store.settle).toHaveBeenCalledTimes(1);
    expect(store.settle).toHaveBeenCalledWith(expect.anything(), null, now());
  });

  it("does not ask a fourth time when a run was cut off", async () => {
    const choose = vi.fn(async () => answer("Healthcare"));
    await expect(pass([4], choose).run()).resolves.toMatchObject({ caughtAll: 1 });
    expect(choose).not.toHaveBeenCalled();
  });

  it("stops at its limit and when time is short", async () => {
    const { store, run } = pass([1, 1, 1], async () => answer("Healthcare"));
    await expect(run(2)).resolves.toMatchObject({ chosen: 2 });
    await run(10, () => false);
    expect(store.claim).toHaveBeenCalledTimes(2);
  });
});

describe("shownSuggestion", () => {
  it("never replaces an employer's department and never shows an off-list value", () => {
    const show = (department: string | null, suggestedDepartment: string | null) =>
      shownSuggestion({ department, suggestedDepartment });
    expect(show("R&D", "Engineering")).toBeUndefined();
    expect(show(null, "Engineering")).toBe("Engineering");
    expect(show("  ", "Engineering")).toBe("Engineering");
    expect(show(null, "Hacked")).toBeUndefined();
    expect(show(null, null)).toBeUndefined();
  });
});
