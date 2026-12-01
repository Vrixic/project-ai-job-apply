import { describe, expect, it } from "vitest";
import type { AstEntry } from "../resume-ast/types.js";
import { entryVocabulary, rewriteProblem } from "./rewrite-gate.js";

const node = (text: string, id: string) => ({
  id,
  text,
  span: { blockIndex: 0, startOffset: 0, endOffset: text.length },
});
const ORIGINAL =
  "Built a payments API in TypeScript and Node.js serving 40 partners, cutting errors by 18%";
const entry: AstEntry = {
  id: "e",
  lines: [node("Senior Engineer - Acme Corp", "l1"), node("2021 - Present", "l2")],
  bullets: [
    node(`• ${ORIGINAL}`, "b1"),
    node("• Ran CI/CD pipelines on AWS for the billing team", "b2"),
  ],
};
const vocabulary = entryVocabulary(entry);
const problem = (rewrite: string) => rewriteProblem(ORIGINAL, rewrite, vocabulary);

describe("rewriteProblem", () => {
  it("accepts new wording that states only what the bullet states", () => {
    for (const rewrite of [
      "Built a TypeScript and Node.js payments API for 40 partners, cutting errors by 18%",
      // The bullet may open with another action it states, in another form.
      "Cut errors by 18% by building a payments API in TypeScript serving 40 partners",
      "Served 40 partners with a payments API built in TypeScript",
      // A named thing of the same entry may be said in this bullet.
      "Built a payments API on AWS in TypeScript, serving 40 partners",
      "Built a payments API with CI/CD in TypeScript for 40 partners",
      // A sentence may open with a capital; that names nothing.
      "Built a payments API in TypeScript. Served 40 partners",
    ])
      expect(problem(rewrite), rewrite).toBeUndefined();
  });

  it("refuses a number the bullet does not have, however it is written", () => {
    for (const rewrite of [
      "Built a payments API in TypeScript serving 400 partners",
      "Built a payments API in TypeScript serving 40 partners, cutting errors by 80%",
      "Built 3 payments APIs in TypeScript serving 40 partners",
      "Built a payments API in TypeScript for 40+ partners over 2 years",
    ])
      expect(problem(rewrite), rewrite).toBe("new_number");
  });

  it("refuses a named tool, product or acronym the entry never names", () => {
    for (const rewrite of [
      "Built a payments API in TypeScript and Kubernetes serving 40 partners",
      "Built a payments API in Go serving 40 partners",
      "Built a REST payments API in TypeScript serving 40 partners",
      "Built a payments API in TypeScript/Rust serving 40 partners",
      "Built a payments API in C++ serving 40 partners",
      "Built a payments API in TypeScript at Globex serving 40 partners",
    ])
      expect(problem(rewrite), rewrite).toBe("new_named_term");
  });

  it("refuses a bullet that opens with an action the original does not state", () => {
    for (const rewrite of [
      "Optimized a payments API in TypeScript serving 40 partners",
      "Led a payments API in TypeScript serving 40 partners",
      "Architected a payments API in TypeScript serving 40 partners",
    ])
      expect(problem(rewrite), rewrite).toBe("new_action");
  });

  it("refuses wording that is empty, far longer than the bullet, or not drawable", () => {
    expect(problem("")).toBe("empty");
    expect(problem(" Built a payments API")).toBe("empty");
    expect(problem(`Built a payments API ${"and more ".repeat(20)}`.trim())).toBe("too_long");
    expect(problem("Built a payments API  in TypeScript")).toBe("unsupported_character");
    expect(problem("Built a payments API in TypeScript \u{1f680} fast")).toBe(
      "unsupported_character",
    );
    expect(problem("Built a payments API\nin TypeScript")).toBe("unsupported_character");
  });
});
