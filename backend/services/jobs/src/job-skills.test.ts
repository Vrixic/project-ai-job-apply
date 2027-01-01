import { describe, expect, it } from "vitest";
import { groundedJobSkills } from "./job-skills.js";

const names = (description: string, ...skills: string[]) =>
  groundedJobSkills(
    skills.map((name) => ({ name, level: "asked" })),
    description,
  ).map((skill) => skill.name);

describe("groundedJobSkills", () => {
  it("keeps only skills whose own words stand in the posting", () => {
    const text = "Strong Python and SQL.\nData\nmodeling in dbt, and a valid driver’s license.";
    expect(
      names(text, "Python", "sql", "Data modeling", "dbt", "Driver's license", "Kubernetes", "AWS"),
    ).toEqual(["Python", "sql", "Data modeling", "dbt", "Driver's license"]);
  });

  it("starts a tag with a capital unless its small letters may be the real name", () => {
    const given = ["root cause analysis", "node.js", "art direction", "low-code tools"];
    const same = ["dbt", "dbt Cloud", "iOS", "macOS", "gRPC", "AWS"];
    expect(names([...given, ...same].join(", "), ...given, ...same)).toEqual([
      "Root cause analysis",
      "Node.js",
      "Art direction",
      "Low-code tools",
      ...same,
    ]);
  });

  it("does not find a short name inside a longer one", () => {
    expect(names("JavaScript, C++, C# and R&D. Google Docs.", "Java", "C", "R", "D", "Go")).toEqual(
      [],
    );
    expect(
      names("C/C++, C#, Go, R. Also .NET, CI/CD, Tableau™.", "C", "C++", "C#", "Go", "R", ".NET"),
    ).toEqual(["C", "C++", "C#", "Go", "R", ".NET"]);
    expect(names("CI/CD and Tableau™", "CI/CD", "Tableau")).toEqual(["CI/CD", "Tableau"]);
    expect(names("ASP.NET", ".NET")).toEqual([]);
  });

  it("refuses addresses, sentences, odd characters and malformed entries", () => {
    const sentence = "send your resume and a short note to our office today";
    const text = `Write to jobs@example.test or www.example.test, https://example.test. ${sentence}. 401 <b>SQL</b> a\u202Eb`;
    expect(
      names(
        text,
        "jobs@example.test",
        "www.example.test",
        "https://example.test",
        sentence,
        "401",
        "<b>SQL</b>",
        "a\u202Eb",
        "",
        " ",
      ),
    ).toEqual([]);
    expect(groundedJobSkills(null, "SQL")).toEqual([]);
    expect(groundedJobSkills({ name: "SQL" }, "SQL")).toEqual([]);
    expect(
      groundedJobSkills([null, "SQL", { name: 1, level: "asked" }, { name: "SQL" }], "SQL"),
    ).toEqual([]);
  });

  it("lists each skill once, first answer first, and never more than 30", () => {
    expect(
      groundedJobSkills(
        [
          { name: "SQL", level: "asked" },
          { name: "sql", level: "preferred" },
        ],
        "SQL",
      ),
    ).toEqual([{ name: "SQL", level: "asked" }]);
    const many = Array.from({ length: 40 }, (_, index) => `Tool${index}`);
    expect(names(many.join(", "), ...many)).toHaveLength(30);
  });
});
