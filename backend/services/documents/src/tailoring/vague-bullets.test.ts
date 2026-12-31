import { describe, expect, it } from "vitest";
import {
  hasSpecifics,
  isVagueBullet,
  opensWithShare,
  statesShare,
  vagueOpening,
} from "./vague-bullets.js";

describe("isVagueBullet", () => {
  it("flags a bullet that says the candidate did something without saying what", () => {
    for (const bullet of [
      "Worked on various projects",
      "Helped improve performance",
      "Responsible for backend tasks",
      "Was responsible for testing and deployment",
      "Assisted with code reviews",
      "Supported the team with day-to-day tasks",
      "Involved in the redesign of the website",
      "Participated in sprint planning",
      "Contributed to frontend features",
      "Handled customer requests as needed",
      "Duties included writing documentation",
      "Built multiple internal tools",
      "Fixed bugs, wrote tests, etc.",
      "Improved engine performance",
    ])
      expect(isVagueBullet(bullet), bullet).toBe(true);
  });

  it("does not flag a bullet with a concrete action, tool or number", () => {
    for (const bullet of [
      "Built a payments API in TypeScript serving 40 partners",
      "Mentored four junior engineers",
      "Wrote migration tooling",
      "Improved page speed by caching the product list",
      "Ran the on call rotation for the billing team",
      "Designed the schema for settlements",
      // A weak opener with a tool or a number already carries evidence.
      "Worked on various projects using Java",
      "Helped cut deploy time from 30 to 6 minutes",
      "Responsible for the API gateway",
      "Contributed to C++ rendering engine",
      "",
    ])
      expect(isVagueBullet(bullet), bullet).toBe(false);
  });
});

describe("vagueOpening", () => {
  it("is the weak opener as written, or the first word when only filler makes the bullet vague", () => {
    expect(vagueOpening("Worked  on various projects")).toBe("Worked on");
    expect(vagueOpening("Was responsible for testing")).toBe("Was responsible for");
    expect(vagueOpening("Helped improve performance")).toBe("Helped");
    expect(vagueOpening("Improved engine performance")).toBe("Improved");
    expect(vagueOpening("Built multiple internal tools")).toBe("Built");
  });
});

describe("hasSpecifics", () => {
  it("counts numbers and named things, not a capital that only opens a sentence", () => {
    expect(hasSpecifics("Improved performance")).toBe(false);
    expect(hasSpecifics("Improved performance. Wrote docs")).toBe(false);
    expect(hasSpecifics("Improved performance by 20%")).toBe(true);
    expect(hasSpecifics("Improved Redis performance")).toBe(true);
    expect(hasSpecifics("Improved iOS performance")).toBe(true);
    expect(hasSpecifics("Shipped C# services")).toBe(true);
  });
});

describe("share words", () => {
  it("recognises a bullet that opens with a share in the work", () => {
    expect(opensWithShare("Helped improve performance")).toBe(true);
    expect(opensWithShare("Contributed to frontend features")).toBe(true);
    expect(opensWithShare("Was involved in the redesign")).toBe(true);
    expect(opensWithShare("Built support tooling")).toBe(false);
    expect(statesShare("Helped cut p95 latency")).toBe(true);
    expect(statesShare("Cut p95 latency")).toBe(false);
  });
});
