import type { GraphFact } from "@ai-job-apply/domain";
import { describe, expect, it } from "vitest";
import { groundCoverLetterOutput, prepareCoverLetterPrompt } from "./generation.js";

const NOW = new Date("2026-10-05T12:00:00Z");
const id = (n: number) => `019d04cf-1f80-7000-8000-${String(n).padStart(12, "0")}`;
const fact = (factId: string, kind: string, value: string): GraphFact => ({
  id: factId,
  kind,
  key: kind,
  value,
  verification: "confirmed",
  sensitivity: "standard",
  source: { type: "user", reference: "synthetic" },
  version: 1,
});
// Ids that begin the same way, as facts created together do.
const SKILL = id(4);
const EMPLOYER = id(6);
const context = {
  facts: [fact(SKILL, "skill", "TypeScript"), fact(EMPLOYER, "employment", "Acme Corp")],
  job: { title: "Engineer", company: "Synthetic", description: "Build reliable systems." },
  now: NOW,
};
const model = { provider: "bedrock", model: "synthetic", version: "synthetic" };
const ground = (factIds: string[]) =>
  groundCoverLetterOutput(context, {
    value: { paragraphs: [{ text: "I have experience with TypeScript.", factIds }] },
    model,
  });

describe("facts go to the model under short names", () => {
  it("sends no stored fact id, only f1, f2, ... in the order the facts are selected", () => {
    const prompt = prepareCoverLetterPrompt(context);
    const sent = `${prompt?.system}\n${prompt?.user}`;
    expect(sent).not.toContain(SKILL);
    expect(sent).not.toContain(EMPLOYER);
    expect(sent).not.toContain("019d04cf");
    expect(sent).toContain('{"id":"f1","kind":"skill","key":"skill","value":"TypeScript"}');
    expect(sent).toContain(
      '{"id":"f2","kind":"employment","key":"employment","value":"Acme Corp"}',
    );
  });

  it("checks the answer on stored ids: a name becomes the fact it was issued for", () => {
    const result = ground(["f1"]);
    expect(result).toMatchObject({ status: "needs_review", sourceFactIds: [SKILL] });
  });

  it("still refuses a name this request never issued, and a shortened id", () => {
    expect(ground(["f3"])).toMatchObject({
      status: "rejected",
      findings: [{ code: "unknown_fact" }],
    });
    expect(ground(["000000000004"])).toMatchObject({
      status: "rejected",
      findings: [{ code: "unknown_fact" }],
    });
  });

  it("does not let a name stand for a fact the paragraph's words do not support", () => {
    // f2 is Acme Corp; the paragraph names an employer no fact holds.
    const result = groundCoverLetterOutput(context, {
      value: { paragraphs: [{ text: "I worked at Globex.", factIds: ["f2"] }] },
      model,
    });
    expect(result).toMatchObject({ status: "rejected", findings: [{ code: "ungrounded_entity" }] });
  });
});
