import { describe, expect, it } from "vitest";
import { historyNote } from "../lib/application-handoff-ui";

describe("history notes in words", () => {
  it("names the details Autofill left for each entry, never a value", () => {
    expect(historyNote("history:work:missed:2:description")).toEqual([
      "Work Experience 2: Autofill left Role Description for you to fill.",
    ]);
    const [education] = historyNote("history:education:missed:1:school.degree");
    expect(education).toMatch(
      /^Education 1: Autofill left School or University, Degree for you to fill\. /u,
    );
    expect(education).toContain("Bachelor of Science");
  });

  it("says nothing for an unknown detail or the old count note", () => {
    expect(historyNote("history:work:missed:1:salary")).toEqual([]);
    expect(historyNote("history:work:left:1")).toEqual([]);
  });
});
