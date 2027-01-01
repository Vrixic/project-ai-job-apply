import { describe, expect, it, vi } from "vitest";
import { type JobSkillsReaderPort, readJobSkills } from "./job-skills.js";

const now = () => new Date("2027-01-01T12:00:00.000Z");
const answer = (...names: string[]) => ({
  skills: names.map((name) => ({ name, level: "asked" as const })),
  model: "synthetic",
  promptVersion: "v1",
});

function pass(attempts: number[], read: JobSkillsReaderPort["read"]) {
  const queue = attempts.map((count, index) => ({
    id: `job-${index}`,
    title: "Electrician",
    description: "Needs conduit bending.",
    descriptionHash: "hash",
    attempts: count,
  }));
  const store = {
    claim: vi.fn(async () => queue.shift() ?? null),
    settle: vi.fn(async (_claimed: unknown, given: { skills: readonly unknown[] } | null) =>
      given ? ([...given.skills] as never[]) : [],
    ),
  };
  return {
    store,
    run: (limit = 10, mayContinue = () => true) =>
      readJobSkills({ store, reader: { read }, limit, mayContinue, now }),
  };
}

describe("readJobSkills", () => {
  it("gives the model only the title and description, and counts what it found", async () => {
    const read = vi.fn(async () => answer("Conduit bending"));
    await expect(pass([1], read).run()).resolves.toMatchObject({ read: 1, retried: 0 });
    expect(read).toHaveBeenCalledWith({
      title: "Electrician",
      description: "Needs conduit bending.",
    });
    await expect(pass([1], async () => answer()).run()).resolves.toMatchObject({ none: 1 });
  });

  it.each([
    ["only made-up skills", async () => answer("Kubernetes")],
    ["a failed model", async () => Promise.reject(new Error("down"))],
  ])("asks again after %s, then leaves the job without skills", async (_name, read) => {
    const { store, run } = pass([1, 2, 3], read);
    await expect(run()).resolves.toMatchObject({ retried: 2, gaveUp: 1, read: 0, none: 0 });
    expect(store.settle).toHaveBeenCalledTimes(1);
    expect(store.settle).toHaveBeenCalledWith(expect.anything(), null, now());
  });

  it("does not ask a fourth time, and stops at its limit and when time is short", async () => {
    const read = vi.fn(async () => answer("Conduit bending"));
    await expect(pass([4], read).run()).resolves.toMatchObject({ gaveUp: 1 });
    expect(read).not.toHaveBeenCalled();
    const { store, run } = pass([1, 1, 1], read);
    await expect(run(2)).resolves.toMatchObject({ read: 2 });
    await run(10, () => false);
    expect(store.claim).toHaveBeenCalledTimes(2);
  });
});
