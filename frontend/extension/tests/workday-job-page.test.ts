// @vitest-environment jsdom
import { generateKeyPairSync, sign } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { safeActionErrorMessage } from "../lib/action-error";
import { capabilityForPage, parseDetectorActivationPolicy } from "../lib/capability-policy";
import { detectPublicJob, isEmployerPage } from "../lib/detectors";
import { parseDevelopmentContributionProviders } from "../lib/development-contribution-providers";
import { DevelopmentContributionRuntime } from "../lib/development-contributions";
import type { SanitizedJobCapture } from "../lib/job-capture";
import { prepareContribution, preparePrivateSavedPageCapture } from "../lib/job-intent-api";
import { captureCurrentPublicJobPage } from "../lib/page-inspection";
import { createPendingIntent } from "../lib/pending-queue";
import { reviewStepText, shareBlockedText, sharedJobStatusText } from "../lib/review-wording";
import {
  contributionCapabilityPolicyDigestInput,
  type ExtensionContributionCapabilityPolicy,
  evaluateExtensionContributionCapability,
  verifySignedContributionCapabilityPolicy,
} from "../lib/signed-capability-policy";
import { captureWebsiteJobPage } from "../lib/website-page-inspection";
import { policyDomainForHost, workdayJobPage } from "../lib/workday-job-page";

// Shaped on the structure of a public Workday job page read on 2026-12-03. Every value is made up.
const browserUrl =
  "https://synthetic.wd5.myworkdayjobs.com/en-US/Careers/job/USA-IL-Example-City/Platform-Engineer_JR-0101?source=synthetic";
const sourceUrl = "https://synthetic.wd5.myworkdayjobs.com/Careers/job/Platform-Engineer_JR-0101";

const detectorPolicy = {
  schemaVersion: 1,
  revision: "synthetic-detectors-v1",
  extensionVersion: "0.2.0",
  enabledProviders: { ashby: false, greenhouse: false, lever: true },
  enabledVariants: {
    "ashby-job-board-v1": false,
    "greenhouse-board-v1": false,
    "lever-posting-v1": true,
  },
  enabledDomains: {
    "boards.greenhouse.io": false,
    "job-boards.greenhouse.io": false,
    "jobs.ashbyhq.com": false,
    "jobs.eu.lever.co": false,
    "jobs.lever.co": true,
  },
};
const detectorPolicyWithWorkday = {
  ...detectorPolicy,
  enabledProviders: { ...detectorPolicy.enabledProviders, workday: true },
  enabledVariants: { ...detectorPolicy.enabledVariants, "workday-job-posting-v1": true },
  enabledDomains: { ...detectorPolicy.enabledDomains, "*.myworkdayjobs.com": true },
};

const capture: SanitizedJobCapture = {
  adapterVersion: "d2-job-page-v1",
  capturedAt: "2026-12-03T12:00:00.000Z",
  company: "Synthetic Employer",
  description: "Synthetic public job description.",
  externalJobId: "Platform-Engineer_JR-0101",
  location: "Example City",
  pageVariant: "workday-job-posting-v1",
  provider: "workday",
  sourceUrl,
  title: "Platform Engineer",
};

function loadPage(body: string, structured?: unknown): void {
  document.head.replaceChildren();
  document.body.innerHTML = body;
  if (structured) {
    const script = document.createElement("script");
    script.type = "application/ld+json";
    script.textContent = JSON.stringify(structured);
    document.head.append(script);
  }
  vi.stubGlobal("location", { href: browserUrl });
}

const visiblePage = `
  <h1>Careers at Synthetic Employer</h1>
  <div data-automation-id="jobPostingPage">
    <h2 data-automation-id="jobPostingHeader">Platform Engineer</h2>
    <div data-automation-id="remoteType"><dl><dt>remote type</dt><dd>Hybrid</dd></dl></div>
    <div data-automation-id="locations"><dl><dt>locations</dt><dd>Example City</dd><dd>Other City</dd></dl></div>
    <div data-automation-id="jobPostingDescription"><p>Synthetic public job description.</p></div>
  </div>`;

afterEach(() => {
  document.head.replaceChildren();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe("Workday job page address (ADR-064)", () => {
  it("shares the posting's canonical address, without language, location or query", () => {
    expect(workdayJobPage(browserUrl)).toEqual({
      posting: "Platform-Engineer_JR-0101",
      sourceUrl,
    });
    for (const same of [
      sourceUrl,
      `${sourceUrl}/`,
      `${sourceUrl}#top`,
      "https://synthetic.wd5.myworkdayjobs.com/en-US/Careers/job/Platform-Engineer_JR-0101",
      "https://synthetic.wd5.myworkdayjobs.com/Careers/job/USA-IL-Example-City/Platform-Engineer_JR-0101",
      // The job search's split view shows the same posting beside the list.
      "https://synthetic.wd5.myworkdayjobs.com/Careers/details/Platform-Engineer_JR-0101",
      "https://synthetic.wd5.myworkdayjobs.com/en-US/Careers/details/Platform-Engineer_JR-0101?source=synthetic",
    ])
      expect(workdayJobPage(same)?.sourceUrl, same).toBe(sourceUrl);
  });

  it.each([
    "http://synthetic.wd5.myworkdayjobs.com/Careers/job/Platform-Engineer_JR-0101",
    "https://synthetic.wd5.myworkdayjobs.com/Careers",
    "https://synthetic.wd5.myworkdayjobs.com/Careers/job/Platform-Engineer_JR-0101/apply/applyManually",
    "https://synthetic.wd5.myworkdayjobs.com/Careers/details/USA-IL-Example-City/Platform-Engineer_JR-0101",
    "https://synthetic.wd5.myworkdayjobs.com/Careers/details/Platform-Engineer_JR-0101/apply/applyManually",
    "https://synthetic.wd5.myworkdayjobs.com/Careers/details",
    "https://synthetic.wd5.myworkdayjobs.com:8443/Careers/job/Platform-Engineer_JR-0101",
    "https://user@synthetic.wd5.myworkdayjobs.com/Careers/job/Platform-Engineer_JR-0101",
    "https://myworkdayjobs.com/Careers/job/Platform-Engineer_JR-0101",
    "https://synthetic.wd5.myworkdayjobs.com.attacker.example/Careers/job/Platform-Engineer_JR-0101",
    "https://synthetic.wd5.myworkdayjobs.com/Careers/job/Platform%20Engineer_JR-0101",
  ])("refuses %s", (url) => {
    expect(workdayJobPage(url)).toBeUndefined();
    expect(detectPublicJob({ canonicalUrl: url, title: "Do not capture" })).toBeUndefined();
  });

  it("detects the posting by its address and ignores the page's own identifier", () => {
    expect(
      detectPublicJob(
        { canonicalUrl: browserUrl, externalJobId: "JR-0101", title: "Platform Engineer" },
        "2026-12-03T12:00:00.000Z",
      ),
    ).toEqual({
      adapterVersion: "d2-job-page-v1",
      capturedAt: "2026-12-03T12:00:00.000Z",
      externalJobId: "Platform-Engineer_JR-0101",
      pageVariant: "workday-job-posting-v1",
      provider: "workday",
      sourceUrl,
      title: "Platform Engineer",
    });
  });
});

describe("Workday page reader", () => {
  it("reads the structured job data and takes the work mode only from the page's own label", () => {
    loadPage(visiblePage, {
      "@type": "JobPosting",
      title: "Platform Engineer",
      description: "<p>Synthetic structured description.</p>",
      hiringOrganization: { "@type": "Organization", name: "Synthetic Employer" },
      identifier: { "@type": "PropertyValue", value: "JR-0101" },
      jobLocation: {
        "@type": "Place",
        address: { addressLocality: "Example City", addressCountry: "Example Country" },
      },
      // The page labels this role Hybrid; the structured value must not make it remote.
      jobLocationType: "TELECOMMUTE",
    });
    expect(captureCurrentPublicJobPage()).toEqual({
      canonicalUrl: browserUrl,
      company: "Synthetic Employer",
      description: "Synthetic structured description.",
      externalJobId: "JR-0101",
      location: "Example City, Example Country",
      title: "Platform Engineer",
      workMode: "hybrid",
    });
  });

  it("leaves the work mode out when the page's label is not one it knows", () => {
    loadPage(visiblePage.replace("<dd>Hybrid</dd>", "<dd>Flex</dd>"), {
      "@type": "JobPosting",
      title: "Platform Engineer",
      jobLocationType: "TELECOMMUTE",
    });
    expect(captureCurrentPublicJobPage()).not.toHaveProperty("workMode");
  });

  it("in the split view ignores structured data left from another posting, except the company", () => {
    // The page was loaded on one posting; the candidate then chose another from the list.
    const stale = {
      "@type": "JobPosting",
      title: "Earlier Posting",
      description: "<p>Earlier description.</p>",
      hiringOrganization: { "@type": "Organization", name: "Synthetic Employer" },
      identifier: { "@type": "PropertyValue", value: "JR-0999" },
      jobLocation: { "@type": "Place", address: { addressLocality: "Earlier City" } },
    };
    const splitView =
      "https://synthetic.wd5.myworkdayjobs.com/en-US/Careers/details/Platform-Engineer_JR-0101";
    loadPage(visiblePage, stale);
    vi.stubGlobal("location", { href: splitView });
    expect(captureCurrentPublicJobPage()).toEqual({
      canonicalUrl: splitView,
      company: "Synthetic Employer",
      description: "Synthetic public job description.",
      location: "Example City",
      title: "Platform Engineer",
      workMode: "hybrid",
    });
    // Structured data that names the posting in the address is the posting's own.
    loadPage(visiblePage, { ...stale, identifier: { "@type": "PropertyValue", value: "JR-0101" } });
    vi.stubGlobal("location", { href: splitView });
    expect(captureCurrentPublicJobPage()).toMatchObject({
      description: "Earlier description.",
      title: "Earlier Posting",
    });
  });

  it("without structured data reads Workday's job elements, never the careers site heading", () => {
    loadPage(visiblePage);
    expect(captureCurrentPublicJobPage()).toEqual({
      canonicalUrl: browserUrl,
      description: "Synthetic public job description.",
      location: "Example City",
      title: "Platform Engineer",
      workMode: "hybrid",
    });
    loadPage("<h1>Careers at Synthetic Employer</h1><main><article>Other text</article></main>");
    expect(captureCurrentPublicJobPage()).toEqual({ canonicalUrl: browserUrl });
  });
});

describe("what a Workday share needs", () => {
  it("does not take a count of locations as a place", () => {
    loadPage(
      visiblePage.replace("<dd>Example City</dd><dd>Other City</dd>", "<dd>5 Locations</dd>"),
    );
    expect(captureCurrentPublicJobPage()).not.toHaveProperty("location");
  });

  it.each([
    ["2100 Synthetic USA", "Synthetic USA"],
    ["100 Thieves", "100 Thieves"],
    ["Synthetic Employer", "Synthetic Employer"],
  ])("reads the employer %s as %s", (name, company) => {
    loadPage(visiblePage, {
      "@type": "JobPosting",
      title: "Platform Engineer",
      hiringOrganization: { name },
    });
    expect(captureCurrentPublicJobPage().company).toBe(company);
  });

  it("says what is missing before the job is sent", () => {
    const { company: _company, location: _location, ...rest } = capture;
    expect(shareBlockedText(capture)).toBeUndefined();
    expect(shareBlockedText(rest)).toBe(
      "We could not read the job's company or location on this page. Refresh the page, then press Read this page again. If it is still missing, this job cannot be shared.",
    );
    expect(shareBlockedText({ ...rest, provider: "greenhouse" })).toBeUndefined();
  });
});

describe("Workday switches", () => {
  it("keeps a detector policy written before Workday valid, with Workday off", () => {
    const before = parseDetectorActivationPolicy(detectorPolicy);
    expect(before).toEqual(detectorPolicy);
    expect(capabilityForPage(browserUrl, "0.2.0", before)).toEqual({
      allowed: false,
      reason: "provider_disabled",
    });
    expect(capabilityForPage("https://jobs.lever.co/example/job", "0.2.0", before)).toMatchObject({
      allowed: true,
    });
  });

  it("allows any Workday host through one rule, and each switch turns it off on its own", () => {
    const on = parseDetectorActivationPolicy(detectorPolicyWithWorkday);
    expect(capabilityForPage(browserUrl, "0.2.0", on)).toEqual({
      allowed: true,
      provider: "workday",
      variant: "workday-job-posting-v1",
    });
    expect(
      capabilityForPage("https://other.myworkdayjobs.com/Jobs/job/A_1", "0.2.0", on),
    ).toMatchObject({ allowed: true });
    expect(
      capabilityForPage("https://myworkdayjobs.com.attacker.example/Jobs/job/A_1", "0.2.0", on),
    ).toEqual({ allowed: false, reason: "unsupported_page" });
    const off = (change: object) =>
      capabilityForPage(
        browserUrl,
        "0.2.0",
        parseDetectorActivationPolicy({ ...detectorPolicyWithWorkday, ...change }),
      );
    expect(
      off({
        enabledVariants: { ...detectorPolicy.enabledVariants, "workday-job-posting-v1": false },
      }),
    ).toEqual({ allowed: false, reason: "variant_disabled" });
    expect(
      off({ enabledDomains: { ...detectorPolicy.enabledDomains, "*.myworkdayjobs.com": false } }),
    ).toEqual({ allowed: false, reason: "domain_disabled" });
    expect(off({ enabledDomains: detectorPolicy.enabledDomains })).toEqual({
      allowed: false,
      reason: "domain_disabled",
    });
    expect(
      parseDetectorActivationPolicy({
        ...detectorPolicyWithWorkday,
        enabledDomains: { ...detectorPolicy.enabledDomains, "*.attacker.example": true },
      }),
    ).toBeUndefined();
  });

  it("verifies a signed policy with and without Workday and asks it about the one Workday rule", async () => {
    const keyPair = generateKeyPairSync("ed25519");
    const publicKeys = {
      "synthetic-key-v1": keyPair.publicKey
        .export({ format: "der", type: "spki" })
        .toString("base64url"),
    };
    const before: ExtensionContributionCapabilityPolicy = {
      schemaVersion: 1,
      revision: "d2-synthetic-capability-v1",
      issuedAt: "2026-12-03T12:00:00.000Z",
      expiresAt: "2026-12-04T12:00:00.000Z",
      intakeEnabled: true,
      processingEnabled: true,
      clients: { "0.2.0": true },
      providers: { ashby: false, greenhouse: false, lever: true },
      variants: {
        "ashby-job-board-v1": false,
        "greenhouse-board-v1": false,
        "lever-posting-v1": true,
      },
      domains: { "jobs.lever.co": true },
    };
    const withWorkday: ExtensionContributionCapabilityPolicy = {
      ...before,
      providers: { ...before.providers, workday: true },
      variants: { ...before.variants, "workday-job-posting-v1": true },
      domains: { ...before.domains, "*.myworkdayjobs.com": true },
    };
    const verified = async (payload: ExtensionContributionCapabilityPolicy) =>
      (
        await verifySignedContributionCapabilityPolicy(
          {
            keyId: "synthetic-key-v1",
            payload,
            signature: sign(
              null,
              Buffer.from(contributionCapabilityPolicyDigestInput(payload)),
              keyPair.privateKey,
            ).toString("base64url"),
          },
          publicKeys,
        )
      ).policy;
    const decide = (policy: ExtensionContributionCapabilityPolicy) =>
      evaluateExtensionContributionCapability(policy, {
        capture,
        clientVersion: "0.2.0",
        now: new Date("2026-12-03T13:00:00.000Z"),
      });
    expect(decide(await verified(before))).toEqual({ allowed: false, reason: "provider_disabled" });
    expect(decide(await verified(withWorkday))).toEqual({
      allowed: true,
      policyRevision: "d2-synthetic-capability-v1",
    });
    expect(
      decide({ ...withWorkday, domains: { ...before.domains, "*.myworkdayjobs.com": false } }),
    ).toEqual({ allowed: false, reason: "domain_disabled" });
    expect(() =>
      contributionCapabilityPolicyDigestInput({
        ...withWorkday,
        domains: { "*.attacker.example": true },
      }),
    ).toThrow();
    expect(policyDomainForHost("lever", "synthetic.wd5.myworkdayjobs.com")).toBe(
      "synthetic.wd5.myworkdayjobs.com",
    );
  });

  it("is accepted by a development build only when that build names Workday", () => {
    const on = parseDetectorActivationPolicy(detectorPolicyWithWorkday);
    expect(parseDevelopmentContributionProviders(["workday", "lever"])).toEqual([
      "lever",
      "workday",
    ]);
    expect(new DevelopmentContributionRuntime(on, ["workday"]).decision(capture, "0.2.0")).toEqual({
      allowed: true,
      policyRevision: "d2-development-workday-persistent-v1",
    });
    expect(new DevelopmentContributionRuntime(on, ["lever"]).decision(capture, "0.2.0")).toEqual({
      allowed: false,
      reason: "provider_disabled",
    });
    expect(
      new DevelopmentContributionRuntime(on, ["workday"]).decision(
        { ...capture, sourceUrl: "https://attacker.example/Careers/job/A_1" },
        "0.2.0",
      ),
    ).toEqual({ allowed: false, reason: "domain_disabled" });
  });
});

describe("Workday delivery", () => {
  const pending = (intent: "contribute" | "private_save") =>
    createPendingIntent({
      approvedFields: ["company", "description", "externalJobId", "location"],
      capture,
      identityFence: "account-a",
      intent,
      randomId: () => "018f0000-0000-7000-8000-000000000004",
      retentionMilliseconds: 24 * 60 * 60 * 1_000,
    });

  it("sends the canonical address and the fields Jobs needs to record the page", async () => {
    const prepared = await prepareContribution(
      pending("contribute"),
      "d2-synthetic-policy.v1",
      "0.2.0",
    );
    expect(prepared.body).toMatchObject({
      source: {
        provider: "workday",
        pageVariant: "workday-job-posting-v1",
        sourceUrl,
        externalJobId: "Platform-Engineer_JR-0101",
        adapterVersion: "d2-job-page-v1",
      },
      posting: {
        companyName: "Synthetic Employer",
        title: "Platform Engineer",
        locations: ["Example City"],
        description: "Synthetic public job description.",
      },
    });
  });

  it("is never a private save", () => {
    expect(() => preparePrivateSavedPageCapture(pending("private_save"))).toThrow(
      "private_save_unsupported",
    );
    expect(safeActionErrorMessage(new Error("private_save_unsupported"), "enqueue")).toContain(
      "not saved privately",
    );
  });

  it("says a job the server cannot read is reviewed, never verified or labelled as shared", () => {
    for (const provider of ["workday", "other"] as const) {
      expect(reviewStepText(provider)).toBe("We review the job before adding it to search.");
    }
    expect(reviewStepText("lever")).toBe(
      "We check the job with the employer's job board before adding it to search.",
    );
    expect(sharedJobStatusText({ state: "independently_verified" })).toBe("Being reviewed.");
  });

  it.each([
    ["queued", "accepted", "later", "Accepted. Waiting to be added to search."],
    ["awaiting_trust", "rejected", "later", "Rejected. It did not pass review"],
    ["published", "needs_review", "earlier", "Accepted and added to search."],
    ["published", "taken_down", "later", "Taken down after a review."],
    ["published", "taken_down", "earlier", "Accepted and added to search."],
    ["taken_down", "appeal_pending", "later", "Appeal sent. Waiting for a decision."],
    ["consent_invalid", "accepted", "later", "Stopped."],
  ] as const)(
    "shows one status for progress %s and review %s (%s)",
    (state, review, when, text) => {
      const status = sharedJobStatusText({
        state,
        updatedAt: "2026-09-05T12:10:00.000Z",
        trust: {
          appealed: false,
          state: review,
          updatedAt: when === "later" ? "2026-09-05T12:20:00.000Z" : "2026-09-05T12:00:00.000Z",
        },
      });
      expect(status).toContain(text);
    },
  );
});

// Shaped on a public employer careers page that fronts a Workday site, read on 2026-12-29. Every
// value is made up.
describe("an employer's own careers page in front of Workday (ADR-064 amendment)", () => {
  const employerUrl = "https://careers.employer.example/global/en/job/JR-0101/Platform-Engineer";
  const applyUrl = `${sourceUrl.replace("/job/", "/job/Example-City/")}/apply`;
  const structured = {
    "@type": "JobPosting",
    title: "Platform Engineer",
    identifier: { "@type": "PropertyValue", name: "Synthetic Employer", value: "JR-0101" },
    hiringOrganization: { "@type": "Organization", name: "Synthetic Employer" },
    description: "&lt;p&gt;Team:&lt;/p&gt;Core &amp;amp; tools&lt;br&gt;Build things.",
  };
  const loadEmployerPage = (options: { urls?: string[]; address?: string; data?: object } = {}) => {
    loadPage("<h1>Platform Engineer</h1>", options.data ?? structured);
    const script = document.createElement("script");
    script.type = "text/plain";
    script.textContent = `var page = ${JSON.stringify({ jobs: options.urls ?? [applyUrl] })}`;
    document.body.append(script);
    vi.stubGlobal("location", { href: options.address ?? employerUrl });
    return detectPublicJob(captureWebsiteJobPage());
  };

  it("is shared as the Workday posting it names, with the page's own details", () => {
    expect(loadEmployerPage()).toMatchObject({
      company: "Synthetic Employer",
      description: "Team:\nCore & tools\nBuild things.",
      externalJobId: "Platform-Engineer_JR-0101",
      pageVariant: "workday-job-posting-v1",
      provider: "workday",
      sourceUrl,
      title: "Platform Engineer",
    });
    expect(loadEmployerPage({ urls: [applyUrl.replace("/apply", "-1/apply")] })?.sourceUrl).toBe(
      `${sourceUrl}-1`,
    );
  });

  it("is not taken for a Workday posting unless exactly one has its requisition", () => {
    const other = sourceUrl.replace("JR-0101", "JR-0202");
    expect(loadEmployerPage({ urls: [other, applyUrl] })?.sourceUrl).toBe(sourceUrl);
    for (const urls of [
      [],
      [other],
      [sourceUrl.replace("JR-0101", "JR-01012")],
      [sourceUrl.replace("JR-0101", "XJR-0101")],
      [applyUrl, applyUrl.replace("synthetic.wd5", "other.wd5")],
      [applyUrl.replace("myworkdayjobs.com", "myworkdayjobs.com.attacker.example")],
      [applyUrl.replace("https:", "http:")],
    ])
      expect(loadEmployerPage({ urls }), urls.join()).toMatchObject({
        provider: "other",
        sourceUrl: employerUrl,
      });
  });

  it("is not taken for a Workday posting without a requisition, and refuses another posting's data", () => {
    const { identifier: _identifier, ...unnamed } = structured;
    expect(loadEmployerPage({ data: unnamed })?.provider).toBe("other");
    expect(
      loadEmployerPage({
        address: "https://careers.employer.example/global/en/job/JR-0303",
        data: { ...structured, title: "Another posting" },
      }),
    ).toBeUndefined();
  });

  it("never treats a provider's own page as an employer page", () => {
    for (const url of [browserUrl, "https://jobs.lever.co/a/b", "https://jobs.ashbyhq.com/a/b"])
      expect(isEmployerPage(url), url).toBe(false);
    expect(isEmployerPage("http://careers.employer.example/")).toBe(false);
    expect(isEmployerPage(employerUrl)).toBe(true);
  });
});
