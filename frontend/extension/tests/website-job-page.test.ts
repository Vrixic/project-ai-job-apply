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

  const labelled = (after: string) =>
    body.replace('<p class="job-location">Example City</p>', after);
  const payNote = "<div><h3>Location</h3><span>(based on market rates)</span></div>";

  it.each([
    "United States",
    "Seattle, WA",
    "Remote - USA",
    "Toronto, Ontario, Canada",
    "Vancouver, BC",
    "Wyoming, MI",
    "New York, New York, United States",
    "Remote - AZ",
    "Seattle, San Francisco, New York",
  ])("reads %s right under the title without a label", (place) => {
    const html = body.replace('<p class="job-location">Example City</p>', `<div>${place}</div>`);
    expect(read({ html }).location).toBe(place);
  });
  it.each([
    "Engineering",
    "Full time, Growth",
    "Remote",
    "United Statesmen",
    "Python, Go, SQL",
    "Engineering, United States",
    "Market Manager, UK",
    "Spain, Barcelona",
    "Austin, Texas; Engineering",
    "5 locations; United States and more",
  ])("does not take %s under the title for a place", (text) => {
    const html = body.replace('<p class="job-location">Example City</p>', `<div>${text}</div>`);
    expect(read({ html }).location).toBeUndefined();
  });
  // The shape of a real posting that could not be shared: 13 places in 274 characters.
  const states =
    "Atlanta, Georgia; Austin, Texas; Bellevue, Washington; Boston, Massachusetts; Chicago, Illinois; Dallas, Texas; Denver, Colorado; Los Angeles, California; Mountain View, California; New York City, New York; Remote - California; San Francisco, California; Seattle, Washington";
  const under = (html: string) =>
    body.replace('<p class="job-location">Example City</p>', `<div>${html}</div>`);
  const shared = async (html: string) => {
    const capture = detectPublicJob(read({ html, title: "Platform Engineer | Synthetic" }));
    if (!capture) throw new Error("expected a capture");
    expect(shareBlockedText(capture)).toBeUndefined();
    const intent = createPendingIntent({
      approvedFields: ["company", "location", "description"],
      capture,
      identityFence: "a".repeat(64),
      intent: "contribute",
      retentionMilliseconds: 3_600_000,
    });
    const { body: request } = await prepareContribution(intent, "synthetic-policy-v1", "0.2.0");
    return { capture, locations: request.posting.locations };
  };

  it("shares every place of a long list under the title, one by one", async () => {
    const { capture, locations } = await shared(under(`${states}<p><button>Apply</button></p>`));
    expect(states.length).toBeGreaterThan(240);
    expect(capture.location).toBe(states);
    expect(locations).toEqual(states.split("; "));
  });
  it("leaves none out when there are more than a job can have", async () => {
    const places = [..."ABCDEFGHIJKLMNOPQRSTUVWX"].map((letter) => `Town ${letter}, Texas`);
    const { capture, locations } = await shared(under(places.join("; ")));
    expect(capture.location).toBe(places.join("; "));
    expect(locations).toHaveLength(12);
    expect(locations?.join("; ")).toBe(places.join("; "));
  });
  it.each([
    [
      "San Francisco, CA • New York, NY • United States",
      ["San Francisco, CA", "New York, NY", "United States"],
    ],
    [
      "Montreal, Canada, Toronto, Canada, Vancouver, Canada",
      ["Montreal, Canada", "Toronto, Canada", "Vancouver, Canada"],
    ],
    [
      "Oregon, United States, Washington, United States",
      ["Oregon, United States", "Washington, United States"],
    ],
    [
      "Washington, DC, USA, New York, New York, USA",
      ["Washington, DC, USA", "New York, New York, USA"],
    ],
    [
      "Connecticut; Northeast - United States; Remote - Washington D.C.; Remote",
      ["Connecticut", "Northeast - United States", "Remote - Washington D.C.", "Remote"],
    ],
    ["<span>Norway</span><span>Portugal</span>", ["Norway", "Portugal"]],
  ])("reads each place of %s", (html, places) => {
    const snapshot = read({ html: under(html) });
    expect(snapshot.locations).toEqual(places);
    expect(snapshot.location).toBe(places.join("; "));
  });
  it("reads a country before its city only where the page calls it an office", () => {
    const html = under('<div class="offices"><span>Spain, Barcelona</span></div>');
    expect(read({ html }).location).toBe("Spain, Barcelona");
  });
  it("does not take menus, office lists, related jobs or the description for the place", () => {
    const html = `<nav><a>Germany</a></nav>${under("Engineering").replace(
      "</main>",
      `<p>We have teams in Canada; France; Spain.</p>
       <section><h2>Our offices</h2><ul><li>Austin, Texas</li><li>Paris, France</li></ul></section>
       <section><h2>Related jobs</h2><a href="/en/jobs/2-b">Sales Lead</a><p>Denver, Colorado</p></section></main>
       <footer>United States</footer>`,
    )}`;
    const capture = detectPublicJob(read({ html, title: "Platform Engineer | Synthetic" }));
    expect(capture?.title).toBe("Platform Engineer");
    expect(capture?.location).toBeUndefined();
  });
  it("says it could not read a missing place, not that the page has none", () => {
    const capture = detectPublicJob(
      read({ html: under(""), title: "Platform Engineer | Synthetic" }),
    );
    expect(capture && shareBlockedText(capture)).toMatch(
      /^We could not read the job's location on this page\./u,
    );
  });

  const at = (city: string, country: string) => ({
    "@type": "Place",
    address: { addressLocality: city, addressCountry: country },
  });
  it("reads every place in the page data, not only the first", () => {
    const jobLocation = [at("Toronto", "CA"), at("Chicago", "US"), at("Chicago", "US")];
    expect(read({ data: { ...posting, jobLocation } }).locations).toEqual([
      "Toronto, CA",
      "Chicago, US",
    ]);
    const together = { address: { addressLocality: "Berlin, Germany, Hamburg, Germany" } };
    expect(read({ data: { ...posting, jobLocation: together } }).locations).toEqual([
      "Berlin, Germany",
      "Hamburg, Germany",
    ]);
  });
  it("believes the line under the title over page data that names another country", () => {
    const data = { ...posting, jobLocation: at("San Francisco", "United States") };
    expect(read({ data, html: under("Germany - Remote") }).location).toBe("Germany - Remote");
    // The same country, only less exact, and a line that is not a place change nothing.
    for (const line of ["United States", "Austin, TX", "Remote - EMEA", "Engineering"])
      expect(read({ data, html: under(line) }).location).toBe("San Francisco, United States");
  });
  it("shares no location when one of several cannot be shared", () => {
    const snapshot = { ...read(), location: "Paris", locations: ["Paris", "x".repeat(241)] };
    expect(detectPublicJob(snapshot)?.location).toBeUndefined();
  });

  it("reads it when the title stands above the main part of the page", () => {
    const html = `<div><h1>Platform Engineer</h1><div>United States<p><button>Apply now</button></p></div></div>${body
      .replace("<h1>Platform Engineer</h1>", "")
      .replace('<p class="job-location">Example City</p>', "")}`;
    expect(read({ html }).location).toBe("United States");
  });
  it("does not search the posting itself for a place", () => {
    const html = body
      .replace('<p class="job-location">Example City</p>', "")
      .replace("<p>Five years", "<p>Canada</p><p>Five years");
    expect(read({ html }).location).toBeUndefined();
  });
  it("reads a location label that is wrapped on its own, not a note about pay", () => {
    const label = "<h4><span>Location</span></h4><p><strong>Remote (Hybrid UK)</strong></p>";
    expect(read({ html: labelled(`<div>${label}</div>${payNote}`) }).location).toBe(
      "Remote (Hybrid UK)",
    );
  });

  it.each([
    "(based on market rates)",
    "Salary depends on where you live",
    "We will agree this with you",
    "to be confirmed",
  ])("reports the location as missing instead of using %s", (note) => {
    const capture = detectPublicJob(
      read({ html: labelled(`<div><h3>Location</h3><span>${note}</span></div>`) }),
    );
    expect(capture?.title).toBe("Platform Engineer");
    expect(capture?.location).toBeUndefined();
    expect(capture && shareBlockedText(capture)).toContain("location");
  });

  it.each(["St. Louis, MO", "Göteborg", "東京", "remote", "Fully remote within the US"])(
    "still reads %s as a location",
    (place) => {
      const html = labelled(`<div><h3>Location</h3><span>${place}</span></div>`);
      expect(read({ html }).location).toBe(place);
    },
  );

  it("refuses a careers page that lists the openings and shows one in full", () => {
    const careers = "https://www.synthetic.example/careers";
    const html = body.replace("Platform Engineer", "Our Most Wanted");
    const title = "Careers - Synthetic";
    expect(detectPublicJob(read({ address: careers, html, title }))).toBeUndefined();
    expect(detectPublicJob(read({ address: `${careers}/?utm_source=x`, html, title }))).toBe(
      undefined,
    );
    const links = (paths: string[]) =>
      body.replace("</main>", `${paths.map((to) => `<a href="${to}">Job</a>`).join("")}</main>`);
    const under = ["/teams/tools/job-1", "/teams/tools/job-2", "/teams/tools/job-3"];
    expect(
      detectPublicJob(
        read({ address: "https://www.synthetic.example/teams/tools", html: links(under) }),
      ),
    ).toBeUndefined();
  });

  it("still reads one posting that links to others or is named only by its query", () => {
    const beside = ["/en/jobs/1-a", "/en/jobs/2-b", "/en/jobs/3-c", "/en/jobs/4-d"]
      .map((to) => `<a href="${to}">Job</a>`)
      .join("");
    const html = body.replace("</main>", `${beside}</main>`);
    expect(detectPublicJob(read({ html }))?.title).toBe("Platform Engineer");
    const address = "https://www.synthetic.example/careers?gh_jid=42";
    expect(detectPublicJob(read({ address, title: "Careers" }))?.title).toBe("Platform Engineer");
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

describe("the lines and bullets of a website's description", () => {
  const tail = `<p>${words}</p>`;

  it.each([
    ["markup", `<h3>Duties</h3><ul><li>Ship work.</li><li><p>Review code.</p></li></ul>${tail}`],
    [
      "escaped markup",
      `&lt;h3&gt;Duties&lt;/h3&gt;&lt;ul&gt;&lt;li&gt;Ship work.&lt;/li&gt;&lt;li&gt;Review code.&lt;/li&gt;&lt;/ul&gt;&lt;p&gt;${words}&lt;/p&gt;`,
    ],
    ["plain text", `Duties\n\n• Ship work.\n• Review code.\n${words}`],
  ])("are kept from page data written as %s", (_kind, description) => {
    expect(read({ data: { ...posting, description } }).description).toBe(
      `Duties\n• Ship work.\n• Review code.\n${words.replace(/\s+/gu, " ").trim()}`,
    );
  });

  it("does not put a bullet after an empty list item", () => {
    const description = `<ul><li></li></ul>${tail}`;
    expect(read({ data: { ...posting, description } }).description).not.toContain("•");
  });
});
