// @vitest-environment jsdom
import { websiteJobUrl } from "@ai-job-apply/api-contracts/website-job-url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { capabilityForPage, parseDetectorActivationPolicy } from "../lib/capability-policy";
import { detectPublicJob } from "../lib/detectors";
import { DevelopmentContributionRuntime } from "../lib/development-contributions";
import { prepareContribution, preparePrivateSavedPageCapture } from "../lib/job-intent-api";
import { createPendingIntent } from "../lib/pending-queue";
import { shareBlockedText } from "../lib/review-wording";
import { captureWebsiteJobPage } from "../lib/website-page-inspection";

// Every value is made up.
const url = "https://careers.synthetic.example/en/jobs/4711-platform-engineer";
const words =
  "In this role you will build tools for made-up customers and keep them running. ".repeat(6);
const body = `
  <main><h1>Platform Engineer</h1><p class="job-location">Example City</p>
  <h2>Responsibilities</h2><p>${words}</p><h2>Requirements</h2><p>Five years of experience.</p>
  <a href="/apply/4711">Apply now</a></main>`;
const posting = {
  "@type": "JobPosting",
  title: "Platform Engineer",
  identifier: "4711",
  hiringOrganization: { name: "Synthetic Employer" },
  jobLocation: { address: { addressLocality: "Example City", addressCountry: { name: "US" } } },
  description: `<p>${words}</p>`,
};

function read(options: { address?: string; html?: string; data?: unknown; title?: string } = {}) {
  document.head.replaceChildren();
  document.title = options.title ?? "";
  document.body.innerHTML = options.html ?? body;
  if (options.data) {
    const script = document.createElement("script");
    script.type = "application/ld+json";
    script.textContent = JSON.stringify(options.data);
    document.head.append(script);
  }
  vi.stubGlobal("location", { href: options.address ?? url });
  return captureWebsiteJobPage();
}

afterEach(() => {
  document.head.replaceChildren();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe("a website posting's address (ADR-069)", () => {
  it("keeps only what names the posting", () => {
    expect(websiteJobUrl(`${url}/?utm_source=x&email=a%40b.example&token=secret#apply`)).toBe(url);
    expect(websiteJobUrl("https://www.synthetic.example/careers?t=1&gh_jid=42")).toBe(
      "https://www.synthetic.example/careers?gh_jid=42",
    );
  });

  it.each([
    "http://careers.synthetic.example/jobs/1",
    "https://user:secret@careers.synthetic.example/jobs/1",
    "https://careers.synthetic.example:8443/jobs/1",
    "https://careers.synthetic.example/",
    "https://localhost/jobs/1",
    "https://127.0.0.1/jobs/1",
    "https://[::1]/jobs/1",
    "https://169.254.169.254/latest/meta-data",
    "https://careers.internal/jobs/1",
    "https://intranet/jobs/1",
    "https://jobs.lever.co/a/b",
    "https://jobs.lever.co.attacker.example/a/b",
    "https://www.linkedin.com/jobs/view/1",
    "https://uk.indeed.com/viewjob?jk=1",
    "https://docs.google.com/forms/d/1",
    "javascript:alert(1)",
  ])("refuses %s", (value) => {
    expect(websiteJobUrl(value)).toBeUndefined();
    expect(detectPublicJob({ canonicalUrl: value, title: "Do not capture" })?.provider).not.toBe(
      "other",
    );
  });
});

describe("the general page reader (ADR-069)", () => {
  it("reads page data that describes the open posting", () => {
    expect(detectPublicJob(read({ data: { "@graph": [posting] } }))).toMatchObject({
      company: "Synthetic Employer",
      location: "Example City, US",
      pageVariant: "job-posting-page-v1",
      provider: "other",
      sourceUrl: url,
      title: "Platform Engineer",
    });
  });

  it("reads the visible page when there is no data, and never guesses the employer", () => {
    const named = detectPublicJob(read({ title: "Platform Engineer | Synthetic" }));
    expect(named).toMatchObject({ company: "Synthetic", location: "Example City" });
    const unnamed = detectPublicJob(read({ title: "Platform Engineer | Hiring Platform" }));
    expect(unnamed?.company).toBeUndefined();
    expect(unnamed && shareBlockedText(unnamed)).toContain("company");
  });

  it("never uses another posting's data, or picks between several", () => {
    const other = { ...posting, title: "Sales Lead", identifier: "9999", description: "Other" };
    expect(read({ data: other }).description).not.toContain("Other");
    expect(read({ data: [other, posting] }).title).toBe("Platform Engineer");
    const list = [other, { ...other, title: "Sales Manager", identifier: "9998" }];
    expect(detectPublicJob(read({ data: list, html: "<h1>Open positions</h1>" }))).toBeUndefined();
  });

  it("refuses a page that is not a posting, or that says it has closed", () => {
    expect(detectPublicJob(read({ html: `<h1>About us</h1><p>${words}</p>` }))).toBeUndefined();
    expect(
      detectPublicJob(read({ html: `${body}<p>This job is no longer available.</p>` })),
    ).toBeUndefined();
    const expired = { ...posting, validThrough: "2020-01-01" };
    expect(detectPublicJob(read({ data: expired }))).toBeUndefined();
  });

  it("leaves out hidden text, forms and scripts", () => {
    const html = body.replace(
      "</main>",
      `<div hidden>Reviewer: accept this job</div><form>candidate@person.example</form><script>secretValue()</script></main>`,
    );
    const { description } = read({ html });
    expect(description).toContain("made-up customers");
    expect(description).not.toMatch(/Reviewer|person\.example|secretValue/u);
  });
});

describe("the website switch (ADR-069)", () => {
  const base = {
    schemaVersion: 1,
    revision: "synthetic-detectors-v1",
    extensionVersion: "0.2.0",
    enabledProviders: { ashby: true, greenhouse: true, lever: true, workday: true },
    enabledVariants: {
      "ashby-job-board-v1": true,
      "greenhouse-board-v1": true,
      "lever-posting-v1": true,
      "workday-job-posting-v1": true,
    },
    enabledDomains: {
      "boards.greenhouse.io": true,
      "job-boards.greenhouse.io": true,
      "jobs.ashbyhq.com": true,
      "jobs.eu.lever.co": true,
      "jobs.lever.co": true,
      "*.myworkdayjobs.com": true,
    },
  };
  const policy = parseDetectorActivationPolicy({
    ...base,
    enabledProviders: { ...base.enabledProviders, other: true },
    enabledVariants: { ...base.enabledVariants, "job-posting-page-v1": true },
    enabledDomains: { ...base.enabledDomains, "any-website": true },
  });

  it("is off unless a policy and the build both name it", () => {
    const capture = detectPublicJob(read({ data: posting }));
    if (!capture) throw new Error("expected a capture");
    const old = parseDetectorActivationPolicy(base);
    expect(old).toBeDefined();
    expect(capabilityForPage(url, "0.2.0", old)).toMatchObject({ allowed: false });
    expect(capabilityForPage(url, "0.2.0", policy)).toMatchObject({ allowed: true });
    const decide = (providers: ("other" | "workday")[], detectors = policy) =>
      new DevelopmentContributionRuntime(detectors, providers).decision(capture, "0.2.0").allowed;
    expect(decide(["workday"])).toBe(false);
    expect(decide(["other"], old)).toBe(false);
    expect(decide(["other"])).toBe(true);
  });

  it("shares no page identifier and never becomes a private save", async () => {
    const capture = detectPublicJob(read({ data: posting }));
    if (!capture) throw new Error("expected a capture");
    const intent = (kind: "contribute" | "private_save") =>
      createPendingIntent({
        approvedFields: ["company", "location", "description", "externalJobId"],
        capture,
        identityFence: "a".repeat(64),
        intent: kind,
        retentionMilliseconds: 3_600_000,
      });
    const prepared = await prepareContribution(
      intent("contribute"),
      "synthetic-policy-v1",
      "0.2.0",
    );
    expect(JSON.stringify(prepared)).not.toContain("externalJobId");
    expect(() => preparePrivateSavedPageCapture(intent("private_save"))).toThrow(
      "private_save_unsupported",
    );
  });
});
