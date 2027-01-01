import { describe, expect, it } from "vitest";
import { historyNote as noteLines } from "../lib/run-result";

const historyNote = (note: string) =>
  noteLines(note).map(({ text, reason }) => `${text}. ${reason}`);

describe("history notes in words", () => {
  it("names each detail that was left and why, never a value", () => {
    expect(historyNote("history:work:missed:2:description")).toEqual([
      "Job 2: description. ApplyDash could not write it on the page.",
    ]);
    const education = historyNote("history:education:missed:1:school-open.degree-match");
    expect(education).toHaveLength(2);
    expect(education[0]).toBe("School 1: school. Its list did not open or showed no results.");
    expect(education[1]).toContain("School 1: degree. Its list did not have your saved answer.");
    expect(education[1]).toContain("Bachelor of Science");
    expect(historyNote("history:work:undescribed:1")[0]).toContain("no description");
    expect(historyNote("history:work:unlocated:1")[0]).toContain("no location");
  });

  it("says nothing for an unknown detail or the old count note", () => {
    expect(historyNote("history:work:missed:1:salary")).toEqual([]);
    expect(historyNote("history:work:left:1")).toEqual([]);
  });
});
