import { describe, expect, it } from "vitest";
import { projectIndependentJobReviewEvidence } from "./contribution-review-evidence.js";

const input = {
  contributionId: "019d04cf-1f80-7000-8000-000000000010",
  evidenceDigestSha256: "a".repeat(64),
  verifiedAt: "2026-09-05T12:00:00.000Z",
  origin: "independent_provider_fetch",
  observation: {
    provider: "greenhouse",
    sourceUrl: "https://job-boards.greenhouse.io/synthetic/jobs/123",
    companyName: "Synthetic company",
    title: "Synthetic role",
    locations: ["Remote"],
    description: "Complete independently verified content.\nSecond paragraph.",
    ownerUserId: "must not project",
    rawSnapshot: "must not project",
    externalJobId: "123",
  },
};

describe("Jobs-owned readable review evidence", () => {
  it("projects full public truth without owner identity, raw snapshots, or internal provider keys", () => {
    const result = projectIndependentJobReviewEvidence(input);
    expect(result.description).toBe(input.observation.description);
    expect(result).not.toHaveProperty("ownerUserId");
    expect(result).not.toHaveProperty("rawSnapshot");
    expect(result).not.toHaveProperty("externalJobId");
    result.locations.push("not persisted");
    expect(input.observation.locations).toEqual(["Remote"]);
  });
  it("denies unsafe URLs, HTML, control characters, missing values, and oversized descriptions", () => {
    for (const observation of [
      { ...input.observation, sourceUrl: "javascript:alert(1)" },
      { ...input.observation, sourceUrl: "https://attacker.example/job" },
      { ...input.observation, sourceUrl: `${input.observation.sourceUrl}?token=secret` },
      { ...input.observation, description: "<script>untrusted()</script>" },
      { ...input.observation, companyName: "Synthetic\u0000Company" },
      { ...input.observation, title: "" },
      { ...input.observation, description: "x".repeat(100_001) },
    ])
      expect(() => projectIndependentJobReviewEvidence({ ...input, observation })).toThrow();
  });
  it("shows a Workday page only as contributed fields, and no other provider that way (ADR-064)", () => {
    const workday = {
      ...input.observation,
      provider: "workday",
      sourceUrl: "https://synthetic.wd5.myworkdayjobs.com/Careers/job/Synthetic-role_JR-1",
    };
    expect(
      projectIndependentJobReviewEvidence({
        ...input,
        origin: "contributed_page",
        observation: workday,
      }),
    ).toMatchObject({ origin: "contributed_page", provider: "workday" });
    expect(projectIndependentJobReviewEvidence(input).origin).toBe("independent_provider_fetch");
    for (const refused of [
      { ...input, observation: workday },
      { ...input, origin: "contributed_page" },
      { ...input, origin: undefined },
      { ...input, origin: "reviewer" },
      {
        ...input,
        origin: "contributed_page",
        observation: {
          ...workday,
          sourceUrl:
            "https://synthetic.wd5.myworkdayjobs.com/en-US/Careers/job/Remote/Synthetic_JR-1",
        },
      },
      {
        ...input,
        origin: "contributed_page",
        observation: {
          ...workday,
          sourceUrl: "https://myworkdayjobs.com.attacker.example/a/job/b",
        },
      },
    ])
      expect(() => projectIndependentJobReviewEvidence(refused)).toThrow();
  });
});
