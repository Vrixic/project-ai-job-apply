import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  ContributedPageVerifier,
  RoutedContributionVerifier,
} from "./contributed-page-verification.js";
import type { JobContributionInput } from "./contribution.js";
import type { IndependentProviderVerificationPort } from "./contribution-processing.js";
import { normalizeContributionForProcessing } from "./contribution-processing-policy.js";
import {
  contributionPolicyDomain,
  isWorkdayHost,
  WORKDAY_POLICY_DOMAIN,
  workdayContributionPosting,
} from "./workday-posting.js";

const ids = {
  contribution: "018f47a6-7b2c-7ee1-8c09-3ea174e80e20",
  normalization: "018f47a6-7b2c-7ee1-8c09-3ea174e80e21",
  consent: "018f47a6-7b2c-7ee1-8c09-3ea174e80e22",
  verification: "018f47a6-7b2c-7ee1-8c09-3ea174e80e23",
  job: "018f47a6-7b2c-7ee1-8c09-3ea174e80e24",
  source: "018f47a6-7b2c-7ee1-8c09-3ea174e80e25",
};
const now = new Date("2026-12-03T12:00:00.000Z");
const sourceUrl = "https://synthetic.wd5.myworkdayjobs.com/Careers/job/Software-Engineer_JR-0101";

function workdayContribution(
  overrides: {
    source?: Partial<JobContributionInput["source"]>;
    posting?: Partial<JobContributionInput["posting"]>;
  } = {},
): JobContributionInput {
  return {
    schemaVersion: 1,
    contributionId: ids.contribution,
    client: { surface: "browser_extension", version: "0.2.0" },
    source: {
      provider: "workday",
      pageVariant: "workday-job-posting-v1",
      sourceUrl,
      adapterVersion: "d2-job-page-v1",
      ...overrides.source,
    },
    posting: {
      companyName: "Synthetic Company",
      title: "Software Engineer",
      locations: ["Remote - US"],
      description: "Generated synthetic Workday posting.",
      ...overrides.posting,
    },
    observation: { observedAt: "2026-12-03T11:59:00.000Z", contentSha256: "a".repeat(64) },
    approval: {
      consentId: ids.consent,
      consentVersion: "ugc-contribution-preview.v1",
      policyVersion: "synthetic-ugc-policy-v1",
      approvedAt: "2026-12-03T11:59:30.000Z",
      approvedFields: [],
      previewDigestSha256: "b".repeat(64),
    },
  };
}

function verifier(found: readonly { jobId: string; sourceId: string }[] = []) {
  const findExact = vi.fn(async () => found);
  return {
    findExact,
    verifier: new ContributedPageVerifier(
      { findExact },
      { clock: () => now, createId: () => ids.verification },
    ),
  };
}

function request(contribution: JobContributionInput | null = workdayContribution()) {
  return {
    contributionId: ids.contribution,
    normalizationId: ids.normalization,
    proposal: normalizeContributionForProcessing(workdayContribution()),
    ...(contribution ? { contribution } : {}),
  };
}

describe("Workday posting address (ADR-064)", () => {
  it("accepts only the canonical posting form on a Workday host", () => {
    expect(workdayContributionPosting(sourceUrl)).toEqual({
      host: "synthetic.wd5.myworkdayjobs.com",
      tenant: "synthetic",
      site: "Careers",
      posting: "Software-Engineer_JR-0101",
      atsTenant: "synthetic/Careers",
    });
    expect(
      workdayContributionPosting("https://synthetic.myworkdayjobs.com/Careers/job/A_1"),
    ).toBeDefined();
    for (const refused of [
      "http://synthetic.wd5.myworkdayjobs.com/Careers/job/A_1",
      "https://synthetic.wd5.myworkdayjobs.com/en-US/Careers/job/A_1",
      "https://synthetic.wd5.myworkdayjobs.com/Careers/job/Remote-US/A_1",
      "https://synthetic.wd5.myworkdayjobs.com/Careers/job/A_1/",
      "https://synthetic.wd5.myworkdayjobs.com/Careers/job/A_1/apply",
      "https://synthetic.wd5.myworkdayjobs.com/Careers/job/A_1?source=x",
      "https://synthetic.wd5.myworkdayjobs.com/Careers/job/A_1#top",
      "https://user@synthetic.wd5.myworkdayjobs.com/Careers/job/A_1",
      "https://synthetic.wd5.myworkdayjobs.com:8443/Careers/job/A_1",
      "https://SYNTHETIC.wd5.myworkdayjobs.com/Careers/job/A_1",
      "https://myworkdayjobs.com/Careers/job/A_1",
      "https://synthetic.wd5.myworkdayjobs.com.attacker.example/Careers/job/A_1",
      "https://attacker.example/synthetic.wd5.myworkdayjobs.com/job/A_1",
      "not a url",
    ])
      expect(workdayContributionPosting(refused), refused).toBeUndefined();
  });

  it("asks a capability policy about one Workday rule and never widens another provider", () => {
    expect(isWorkdayHost("synthetic.wd5.myworkdayjobs.com")).toBe(true);
    expect(isWorkdayHost("myworkdayjobs.com.attacker.example")).toBe(false);
    expect(contributionPolicyDomain("workday", "synthetic.wd5.myworkdayjobs.com")).toBe(
      WORKDAY_POLICY_DOMAIN,
    );
    expect(contributionPolicyDomain("workday", "attacker.example")).toBe("attacker.example");
    expect(contributionPolicyDomain("lever", "synthetic.wd5.myworkdayjobs.com")).toBe(
      "synthetic.wd5.myworkdayjobs.com",
    );
  });
});

describe("contribution address migrations", () => {
  it.each(["0028_workday_job_contributions", "0033_website_job_contributions"])(
    "%s keeps every regular-expression repetition count within PostgreSQL's limit of 255",
    (version) => {
      // PostgreSQL compiles a CHECK's pattern only when a row reaches it, so a larger count passes
      // the migration and then refuses the first Workday contribution.
      const sql = readFileSync(new URL(`../migrations/${version}.sql`, import.meta.url), "utf8");
      const counts = [...sql.matchAll(/\{(\d+)(?:,(\d+))?\}/gu)].flatMap((match) =>
        [match[1], match[2]].filter((value) => value !== undefined).map(Number),
      );
      expect(counts.length).toBeGreaterThan(0);
      expect(Math.max(...counts)).toBeLessThanOrEqual(255);
    },
  );
});

describe("a posting on any other website (ADR-069)", () => {
  const page = "https://careers.synthetic.example/en/jobs/4711";
  const website = (url = page) =>
    workdayContribution({
      source: { provider: "other", pageVariant: "job-posting-page-v1", sourceUrl: url },
    });
  const websiteRequest = (url = page) => ({
    contributionId: ids.contribution,
    normalizationId: ids.normalization,
    proposal: normalizeContributionForProcessing(website()),
    contribution: website(url),
  });

  it("keeps the description's lines, which change neither its hash nor the proposal", async () => {
    const lines = "Duties:\n• Ship work.\n• Review code.";
    const oneLine = lines.replaceAll("\n", " ");
    const withText = (description: string) => {
      const contribution = website();
      contribution.posting.description = description;
      return {
        ...websiteRequest(),
        contribution,
        proposal: normalizeContributionForProcessing(contribution),
      };
    };
    expect(withText(lines).proposal).toEqual(withText(oneLine).proposal);
    const [kept, flat] = await Promise.all(
      [lines, oneLine].map((text) => verifier().verifier.verify(withText(text))),
    );
    if (kept?.status !== "verified" || flat?.status !== "verified")
      throw new Error("Expected both to be recorded");
    expect(kept.providerObservation.description).toBe(lines);
    expect(kept.verifiedContentSha256).toBe(flat.verifiedContentSha256);
  });

  it("is recorded as an unconfirmed page known by its address, without any provider read", async () => {
    const provider = vi.fn();
    const { verifier: contributed, findExact } = verifier();
    const result = await new RoutedContributionVerifier({ verify: provider }, contributed).verify(
      websiteRequest(),
    );
    expect(provider).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      origin: "contributed_page",
      provider: "other",
      providerObservation: { provenance: "explicit_ugc", sourceUrl: page },
    });
    expect(findExact).toHaveBeenCalledWith(
      expect.objectContaining({ provider: "other", atsTenant: "careers.synthetic.example" }),
    );
  });

  it("is refused for any other form of the address", () => {
    for (const url of [
      `${page}?utm_source=x`,
      `${page}#top`,
      `${page}/`,
      "http://careers.synthetic.example/en/jobs/4711",
      "https://127.0.0.1/en/jobs/4711",
      "https://www.linkedin.com/jobs/view/4711",
      "https://synthetic.wd5.myworkdayjobs.com/Careers/job/A_1",
    ])
      expect(() => normalizeContributionForProcessing(website(url)), url).toThrow();
  });
});

describe("ContributedPageVerifier (ADR-064)", () => {
  it("records the contributed fields as an unconfirmed page, never as a provider read", async () => {
    const { verifier: subject, findExact } = verifier();
    const result = await subject.verify(request());
    expect(result).toMatchObject({
      status: "verified",
      origin: "contributed_page",
      provider: "workday",
      verificationId: ids.verification,
      sourcePolicyVersion: "contributed-page-v1",
      verifiedAt: now.toISOString(),
      providerObservation: {
        provider: "workday",
        provenance: "explicit_ugc",
        sourceUrl,
        atsTenant: "synthetic/Careers",
        externalJobId: "Software-Engineer_JR-0101",
        companyName: "Synthetic Company",
        title: "Software Engineer",
        locations: ["Remote - US"],
      },
    });
    expect(result).not.toHaveProperty("jobId");
    expect(findExact).toHaveBeenCalledWith(
      expect.objectContaining({ provider: "workday", canonicalSourceUrl: sourceUrl }),
    );
  });

  it("binds an existing contributed job for the same posting, and refuses an ambiguous one", async () => {
    const one = await verifier([{ jobId: ids.job, sourceId: ids.source }]).verifier.verify(
      request(),
    );
    expect(one).toMatchObject({ status: "verified", jobId: ids.job, sourceId: ids.source });
    const two = await verifier([
      { jobId: ids.job, sourceId: ids.source },
      { jobId: ids.source, sourceId: ids.job },
    ]).verifier.verify(request());
    expect(two.status).toBe("unavailable");
  });

  it("changes the evidence digest when the contributed content changes", async () => {
    const first = await verifier().verifier.verify(request());
    const changed = workdayContribution({ posting: { title: "Staff Engineer" } });
    const second = await verifier().verifier.verify({
      ...request(changed),
      proposal: normalizeContributionForProcessing(changed),
    });
    if (first.status !== "verified" || second.status !== "verified") throw new Error("unverified");
    expect(second.evidenceDigestSha256).not.toBe(first.evidenceDigestSha256);
  });

  it("refuses a page without an employer, a description or a location, and a foreign posting id", async () => {
    for (const [contribution, status] of [
      [workdayContribution({ posting: { companyName: "" } }), "incomplete"],
      [workdayContribution({ posting: { description: "" } }), "incomplete"],
      [workdayContribution({ posting: { locations: [] } }), "incomplete"],
      [workdayContribution({ source: { externalJobId: "Another-Posting_JR-9" } }), "mismatch"],
    ] as const) {
      const result = await verifier().verifier.verify(request(contribution));
      expect(result.status).toBe(status);
    }
  });

  it("is unavailable without the contribution, for another address, or when the lookup fails", async () => {
    expect((await verifier().verifier.verify(request(null))).status).toBe("unavailable");
    const other = workdayContribution({
      source: {
        sourceUrl: "https://synthetic.wd5.myworkdayjobs.com/Careers/job/Other_JR-2",
      },
    });
    expect((await verifier().verifier.verify(request(other))).status).toBe("unavailable");
    const failing = new ContributedPageVerifier(
      {
        findExact: async () => {
          throw new Error("database down");
        },
      },
      { clock: () => now, createId: () => ids.verification },
    );
    expect((await failing.verify(request())).status).toBe("unavailable");
  });
});

describe("RoutedContributionVerifier (ADR-064)", () => {
  it("never calls the provider for Workday and never uses the contributed page for anyone else", async () => {
    const unavailable = (provider: string) => ({
      status: "unavailable" as const,
      contributionId: ids.contribution,
      provider,
    });
    const providerFetch = { verify: vi.fn(async () => unavailable("fetch")) };
    const contributedPage = { verify: vi.fn(async () => unavailable("page")) };
    const routed = new RoutedContributionVerifier(
      providerFetch as unknown as IndependentProviderVerificationPort,
      contributedPage as unknown as IndependentProviderVerificationPort,
    );
    await routed.verify(request());
    expect(contributedPage.verify).toHaveBeenCalledOnce();
    expect(providerFetch.verify).not.toHaveBeenCalled();

    const greenhouse: JobContributionInput = {
      ...workdayContribution(),
      source: {
        provider: "greenhouse",
        pageVariant: "greenhouse-board-v1",
        sourceUrl: "https://job-boards.greenhouse.io/synthetic/jobs/123",
        externalJobId: "123",
        adapterVersion: "d2-job-page-v1",
      },
    };
    await routed.verify({
      ...request(greenhouse),
      proposal: normalizeContributionForProcessing(greenhouse),
    });
    expect(providerFetch.verify).toHaveBeenCalledOnce();
    expect(contributedPage.verify).toHaveBeenCalledOnce();
  });
});
