import { describe, expect, it } from "vitest";
import type { AstEntry } from "../resume-ast/types.js";
import {
  entryRewriteGate,
  entryVocabulary,
  rewriteLengthLimit,
  rewriteProblem,
  VAGUE_REWRITE_MAX_CHARS,
} from "./rewrite-gate.js";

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
      "Cut errors by 18% by building a payments API in TypeScript and Node.js serving 40 partners",
      "Served 40 partners with a payments API in TypeScript and Node.js, cutting errors by 18%",
      // A named thing of the same entry may be said in this bullet.
      "Built a payments API on AWS in TypeScript and Node.js for 40 partners, cutting errors by 18%",
      "Built a TypeScript/Node.js payments API with CI/CD for 40 partners, cutting errors by 18%",
      // A sentence may open with a capital; that names nothing.
      "Built a payments API in TypeScript and Node.js. Served 40 partners, cutting errors by 18%",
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

// Each case is a kind of wording the real model wrote on 2026-12-30, here in synthetic words.
describe("evidence of a bullet that has it", () => {
  const studio: AstEntry = {
    id: "s",
    lines: [node("Engineer - Example Studio (C++) example.com/studio/tool", "s1")],
    bullets: [
      node("Reduced render latency by 20% on Example Console through shader profiling", "s2"),
      node("Built dashboards for 3 teams, speeding up cross-team debugging", "s3"),
      node("Worked on various platform features", "s4"),
    ],
  };
  const check = entryRewriteGate(studio);
  const [latency, dashboards, vague] = studio.bullets.map((bullet) => bullet.text) as [
    string,
    string,
    string,
  ];

  it("refuses wording that loses a number or a named thing", () => {
    expect(check(latency, "Reduced render latency by 20% through shader profiling")).toBe(
      "lost_evidence",
    );
    expect(check(dashboards, "Built dashboards for teams, speeding up cross-team debugging")).toBe(
      "lost_evidence",
    );
  });

  it("refuses wording that hides which way a measured change went", () => {
    expect(
      check(latency, "Profiling shaders changed render latency by 20% on Example Console"),
    ).toBe("lost_change");
    expect(
      check(latency, "Profiled shaders, reducing render latency by 20% on Example Console"),
    ).toBeUndefined();
  });

  it("refuses a compound word with a new part, even one the entry uses elsewhere", () => {
    expect(
      check(dashboards, "Built dashboards for 3 teams, speeding up cross-platform debugging"),
    ).toBe("new_compound");
  });

  it("refuses a word that widens the scope of the work", () => {
    expect(
      check(dashboards, "Built internal dashboards for 3 teams, speeding up cross-team debugging"),
    ).toBe("new_scope");
  });

  it("refuses a link the bullet did not have, for vague bullets too", () => {
    expect(check(vague, "Worked on platform features in C++ example.com/studio/tool")).toBe(
      "new_link",
    );
    expect(check(vague, "Worked on platform features in C++")).toBeUndefined();
  });
});

// Synthetic entry with vague bullets next to bullets that state the details (amendment 2026-12-09).
const labs: AstEntry = {
  id: "v",
  lines: [node("Backend Engineer - Example Labs", "v1"), node("2020 - 2022", "v2")],
  bullets: [
    node("• Helped improve performance", "vb1"),
    node("• Responsible for backend tasks", "vb2"),
    node("• Cut p95 latency by 40% by adding Redis caching to the orders API", "vb3"),
    node("• Built order services in Go and PostgreSQL", "vb4"),
    node("• Worked on various projects", "vb5"),
  ],
};
const gate = entryRewriteGate(labs);

describe("vague bullets", () => {
  it("may be made specific with the tools, numbers and words of their own entry", () => {
    for (const [original, rewrite] of [
      [
        "Helped improve performance",
        "Helped improve orders API performance by adding Redis caching",
      ],
      ["Helped improve performance", "Helped cut p95 latency on the orders API"],
      ["Worked on various projects", "Worked on order services and the orders API"],
      // No detail to add: the meaning is kept and only the wording is tightened.
      ["Responsible for backend tasks", "Responsible for backend tasks at Example Labs"],
    ] as const)
      expect(gate(original, rewrite), rewrite).toBeUndefined();
  });

  it("may not take a detail from a bullet about other work, or a number from any", () => {
    for (const [original, rewrite, problem] of [
      ["Responsible for backend tasks", "Responsible for backend Redis caching", "new_named_term"],
      ["Helped improve performance", "Helped improve performance in Go", "new_named_term"],
      ["Helped improve performance", "Helped improve orders API performance by 40%", "new_number"],
      // The job title is not who the work was for.
      ["Helped improve performance", "Helped improve performance for engineers", "ungrounded_word"],
    ] as const)
      expect(gate(original, rewrite), rewrite).toBe(problem);
  });

  it("keeps what the bullet is about", () => {
    expect(gate("Worked on backend caching", "Worked on the orders API")).toBe("lost_subject");
    expect(gate("Worked on various projects", "Worked on Redis caching")).toBeUndefined();
  });

  it("refuses a number, tool or word the entry does not state", () => {
    const cases: [string, string, string][] = [
      ["Helped improve performance", "Helped improve performance by 60%", "new_number"],
      ["Helped improve performance", "Helped cut p95 latency by 40% for 3 teams", "new_number"],
      // A date of the entry header is not a number a bullet may claim.
      ["Helped improve performance", "Helped improve orders API performance in 2020", "new_number"],
      ["Helped improve performance", "Helped improve performance with Kafka", "new_named_term"],
      [
        "Responsible for backend tasks",
        "Responsible for backend tasks on Kubernetes",
        "new_named_term",
      ],
      [
        "Helped improve performance",
        "Helped improve performance through profiling and load testing",
        "ungrounded_word",
      ],
      [
        "Worked on various projects",
        "Worked on customer-facing billing features",
        "ungrounded_word",
      ],
    ];
    for (const [original, rewrite, problem] of cases)
      expect(gate(original, rewrite), rewrite).toBe(problem);
  });

  it("keeps the candidate's share and the bullet's own action", () => {
    expect(
      gate("Helped improve performance", "Improved orders API performance with Redis caching"),
    ).toBe("lost_share");
    expect(
      gate("Helped improve performance", "Led orders API performance with Redis caching"),
    ).toBe("new_action");
    expect(gate("Worked on various projects", "Built order services in Go and PostgreSQL")).toBe(
      "new_action",
    );
  });

  it("may run to one line, not further", () => {
    expect(rewriteLengthLimit("Helped improve performance", true)).toBe(VAGUE_REWRITE_MAX_CHARS);
    expect(rewriteLengthLimit("Helped improve performance", false)).toBeLessThan(40);
    const long =
      `Helped improve performance of order services and the orders API ${"and order services ".repeat(3)}`.trim();
    expect(long.length).toBeGreaterThan(VAGUE_REWRITE_MAX_CHARS);
    expect(gate("Helped improve performance", long)).toBe("too_long");
  });

  it("leaves a bullet that is not vague under the rules it had", () => {
    const original = "Built order services in Go and PostgreSQL";
    // A number of another bullet may not be borrowed by a bullet that is not vague.
    expect(gate(original, "Built 40 order services in Go and PostgreSQL")).toBe("new_number");
    // Ordinary wording in the job's language is still governed by the prompt, not the gate.
    expect(gate(original, "Built Go and PostgreSQL order services for payments")).toBeUndefined();
    // A share stated by a bullet with specifics may not be dropped either.
    expect(
      rewriteProblem(
        "Helped cut deploy time from 30 to 6 minutes",
        "Cut deploy time from 30 to 6 minutes",
        entryVocabulary(labs),
      ),
    ).toBe("lost_share");
  });
});
