import { describe, expect, it } from "vitest";
import { buildResumeAst } from "../resume-ast/build.js";
import { syntheticDocument } from "../resume-ast/test-support.js";
import { skillsInJobOrder } from "./live-tailor.js";
import { isSkillsReorder, reorderSkillLine } from "./skills-order.js";
import { materializeTailoredResume, tailorResume, verifyTailoredFactuality } from "./tailor.js";

const named = (words: string[]) => (item: string) => words.includes(item);

describe("reorderSkillLine", () => {
  it("puts the items the job names first and keeps the candidate's order within each group", () => {
    expect(
      reorderSkillLine("Languages: C++, C#, Python, TypeScript, Go", named(["Python", "Go"])),
    ).toBe("Languages: Python, Go, C++, C#, TypeScript");
    expect(reorderSkillLine("TypeScript, PostgreSQL, Kubernetes.", named(["Kubernetes"]))).toBe(
      "Kubernetes, TypeScript, PostgreSQL.",
    );
  });

  it("leaves a line alone when nothing would move or it is not a flat list", () => {
    for (const [text, job] of [
      ["Languages: C++, C#, Python", ["C++"]],
      ["Languages: C++, C#, Python", []],
      ["Languages: C++, C#, Python", ["C++", "C#", "Python"]],
      ["Languages: C++, Python", ["Python"]],
      ["Cloud: AWS (EC2, S3), Docker, Terraform", ["Terraform"]],
      ["Fluent in Python,C++,Go", ["Go"]],
      ["Backend engineer focused on reliable services.", ["services"]],
    ] as const)
      expect(reorderSkillLine(text, named([...job])), text).toBeUndefined();
  });
});

describe("isSkillsReorder", () => {
  const original = "Languages: C++, C#, Python, Go";
  it("accepts the same items in another order and nothing else", () => {
    expect(isSkillsReorder(original, "Languages: Go, Python, C++, C#")).toBe(true);
    for (const rewrite of [
      "Languages: Go, Python, C++, Rust",
      "Languages: Go, Python, C++",
      "Languages: Go, Python, C++, C#, C#",
      "Skills: Go, Python, C++, C#",
      "Go, Python, C++, C#",
      "Languages: Go, Python, C++, C#.",
      "Languages: Go, python, C++, C#",
    ])
      expect(isSkillsReorder(original, rewrite), rewrite).toBe(false);
  });
});

describe("skills in the order of the job", () => {
  const ast = buildResumeAst(
    syntheticDocument([
      "Alex Example",
      "Experience",
      "Engineer - Globex",
      "2018 - 2021",
      "- Maintained PostgreSQL clusters",
      "- Wrote migration tooling",
      "Skills",
      "Languages: TypeScript, Python, Go, SQL",
    ]),
  );
  const job = { title: "Platform Engineer", description: "Services in Go with SQL databases." };
  const skills = ast.sections.find((section) => section.kind === "skills")?.entries[0]?.lines[0];
  if (!skills) throw new Error("fixture");

  it("moves the named items first, passes the factuality gate and is what the resume shows", () => {
    const rewrites = skillsInJobOrder(ast, job);
    expect(rewrites).toEqual({ [skills.id]: "Languages: Go, SQL, TypeScript, Python" });
    const tailored = { ...tailorResume(ast, job), rewrites };
    expect(verifyTailoredFactuality(ast, tailored)).toEqual([]);
    expect(
      materializeTailoredResume(ast, tailored).find((block) => block.nodeId === skills.id),
    ).toMatchObject({ text: "Languages: Go, SQL, TypeScript, Python", rewritten: true });
  });

  it("is refused when a line changes in any other way, or a line outside skills changes", () => {
    const base = tailorResume(ast, job);
    expect(
      verifyTailoredFactuality(ast, {
        ...base,
        rewrites: { [skills.id]: "Languages: Go, SQL, TypeScript, Python, Rust" },
      }),
    ).toEqual([{ code: "rewrite_ungrounded", nodeId: skills.id }]);
    const title = ast.sections.find((section) => section.kind === "experience")?.entries[0]
      ?.lines[0];
    expect(
      verifyTailoredFactuality(ast, {
        ...base,
        rewrites: { [title?.id as string]: "Senior Engineer - Globex" },
      }),
    ).toEqual([{ code: "rewrite_not_allowed", nodeId: title?.id }]);
  });
});
