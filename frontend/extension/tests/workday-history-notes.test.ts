import { describe, expect, it } from "vitest";
import { historyNote as noteLines } from "../lib/run-result";

const historyNote = (note: string) => noteLines(note).map(({ text }) => text);

describe("history notes in words", () => {
  it("names the details Autofill left for each entry, never a value", () => {
    expect(historyNote("history:work:missed:2:description")).toEqual([
      "Work Experience 2: Autofill left Role Description for you to fill.",
    ]);
    const [education] = historyNote("history:education:missed:1:school-open.degree-match");
    expect(education).toContain(
      "Education 1: Autofill left School or University (its list did not open or showed no results), Degree (its list did not have your saved answer) for you to fill.",
    );
    expect(education).toContain("Bachelor of Science");
    expect(historyNote("history:work:undescribed:1")[0]).toContain("Achievements");
    expect(historyNote("history:work:unlocated:1")[0]).toContain("no Location");
  });

  it("says nothing for an unknown detail or the old count note", () => {
    expect(historyNote("history:work:missed:1:salary")).toEqual([]);
    expect(historyNote("history:work:left:1")).toEqual([]);
  });
});
