// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { detectPublicJob } from "../lib/detectors";
import { captureCurrentPublicJobPage } from "../lib/page-inspection";

const fixtures = [
  {
    provider: "lever",
    variant: "lever-posting-v1",
    directory: "lever/job-page-posting-v1",
    html: "lever-posting-v1.html",
    htmlSha256: "7850364a3985f505e59db7fca9d21f3271a8e347db869e6bea15b7921bbc60eb",
    structured: "lever-job-posting.json",
    structuredSha256: "093f628c72f470eacd7d6651a49d8d01ebbf8f53de06951db7aa971a8e1a747f",
    sourceUrl: "https://jobs.lever.co/example/EXAMPLE-LEVER-001",
    postingId: "EXAMPLE-LEVER-001",
    fields: {
      company: "Example Organization",
      location: "Example City",
      title: "Example Platform Engineer",
      workMode: "remote",
    },
  },
  {
    provider: "ashby",
    variant: "ashby-job-board-v1",
    directory: "ashby/job-page-board-v1",
    html: "ashby-job-board-v1.html",
    htmlSha256: "62a46c935c942811ed454ef624bc7921be03b141edb5f16faf5be49c5b70ec48",
    structured: "ashby-job-posting.json",
    structuredSha256: "31e06f3dcce2330899f98f618978d0056f712eca936b24645b0593b174521454",
    sourceUrl: "https://jobs.ashbyhq.com/example/019d04cf-1f80-7000-8000-000000000061",
    postingId: "019d04cf-1f80-7000-8000-000000000061",
    fields: {
      company: "Synthetic Employer",
      externalJobId: "019d04cf-1f80-7000-8000-000000000060",
      location: "Example City, Example Region, Example Country",
      title: "Synthetic Platform Engineer",
      workMode: "remote",
    },
  },
  {
    provider: "workday",
    variant: "workday-job-posting-v1",
    directory: "workday/job-page-posting-v1",
    html: "workday-job-posting-v1.html",
    htmlSha256: "46c2f08e2f4451f98cf92949a18125aca85d00d1a5c516d9af9ff137f170751f",
    structured: "workday-job-posting.json",
    structuredSha256: "e45dc865c6c93714f94f44e635159a6c0eb00823f82cb74f9e2f1e1746f1e3b4",
    sourceUrl:
      "https://example.wd5.myworkdayjobs.com/Careers/job/Example-Platform-Engineer_JR-0000001",
    postingId: "Example-Platform-Engineer_JR-0000001",
    // The page labels the role Flex, which is not a work mode the reader knows, so none is taken
    // even though the structured data says TELECOMMUTE.
    fields: {
      company: "Example Employer, Inc.",
      externalJobId: "JR-0000001",
      location: "Example City, Example Country",
      title: "Example Platform Engineer",
    },
  },
] as const;

const forbiddenContent = "script,iframe,object,embed,form,input,link,style,base";
const networkAttributes = "[src],[srcset],[href],[action],[formaction],[style]";
const networkRequest = vi.fn(() => {
  throw new Error("Network forbidden in fixture tests");
});

function readApprovedPayload(directory: string, name: string, sha256: string): string {
  const payload = readFileSync(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../../../packages/test-fixtures/ats",
      directory,
      name,
    ),
  );
  expect(createHash("sha256").update(payload).digest("hex")).toBe(sha256);
  return payload.toString("utf8");
}

function normalizedText(value: string | null): string {
  return (value ?? "").replace(/\s+/gu, " ").trim();
}

/** The characters of a text without spaces, line breaks and the bullets a reader adds. */
function withoutLayout(value: string | null | undefined): string {
  return (value ?? "").replace(/^• /gmu, "").replace(/\s+/gu, "");
}

function loadFixture(fixture: (typeof fixtures)[number]): void {
  const html = readApprovedPayload(fixture.directory, fixture.html, fixture.htmlSha256);
  document.documentElement.innerHTML = new DOMParser().parseFromString(
    html,
    "text/html",
  ).documentElement.innerHTML;
  vi.stubGlobal("location", { href: fixture.sourceUrl });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", networkRequest);
});

afterEach(() => {
  expect(networkRequest).not.toHaveBeenCalled();
  document.head.replaceChildren();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe("accepted provider-derived job fixtures", () => {
  it.each([12_001, 18_185, 50_000, 50_001])(
    "keeps or explicitly omits the complete %i-character synthetic Ashby description",
    (length) => {
      const tail = " complete synthetic tail >= 5";
      const description = `${"x".repeat(length - tail.length)}${tail}`;
      const encoded = description.replaceAll(">", "&gt;");
      const structured = document.createElement("script");
      structured.type = "application/ld+json";
      structured.textContent = JSON.stringify({
        "@type": "JobPosting",
        title: "Synthetic Platform Engineer",
        description: `<p> \n${encoded}\t </p>`,
      });
      document.head.append(structured);
      vi.stubGlobal("location", { href: fixtures[1].sourceUrl });
      const snapshot = captureCurrentPublicJobPage();
      const capture = detectPublicJob(snapshot);
      if (length <= 50_000) {
        expect(snapshot.description).toBe(description);
        expect(capture?.description).toBe(description);
        expect(capture).not.toHaveProperty("descriptionUnavailableReason");
      } else {
        expect(snapshot).not.toHaveProperty("description");
        expect(capture).not.toHaveProperty("description");
        expect(capture?.descriptionUnavailableReason).toBe("too_long");
      }
    },
  );

  it.each([50_000, 50_001])(
    "checks the full %i-character DOM description before duplicate-heading removal",
    (length) => {
      const root = document.createElement("article");
      root.dataset.jobDescription = "";
      const heading = document.createElement("h2");
      heading.textContent = "Synthetic heading ";
      const rest = `Synthetic heading ${"x".repeat(length - 36)}`;
      root.append(heading, document.createTextNode(rest));
      const title = document.createElement("h1");
      title.textContent = "Synthetic Engineer";
      document.body.append(title, root);
      vi.stubGlobal("location", { href: fixtures[1].sourceUrl });
      expect(root.textContent?.length).toBe(length);
      const snapshot = captureCurrentPublicJobPage();
      if (length === 50_000) {
        expect(snapshot.description).toBe(rest);
      } else {
        expect(snapshot).not.toHaveProperty("description");
        expect(snapshot.descriptionUnavailableReason).toBe("too_long");
      }
    },
  );

  it("does not parse or share a prefix of oversized structured source", () => {
    const structured = document.createElement("script");
    structured.type = "application/ld+json";
    structured.textContent = JSON.stringify({
      "@type": "JobPosting",
      title: "Synthetic Engineer",
      description: `<p>${"x".repeat(200_001)} tail</p>`,
    });
    const title = document.createElement("h1");
    title.textContent = "Synthetic Engineer";
    document.head.append(structured);
    document.body.append(title);
    vi.stubGlobal("location", { href: fixtures[1].sourceUrl });
    const parse = vi.spyOn(DOMParser.prototype, "parseFromString");
    const snapshot = captureCurrentPublicJobPage();
    expect(parse).not.toHaveBeenCalled();
    expect(snapshot).not.toHaveProperty("description");
    expect(snapshot.descriptionUnavailableReason).toBe("source_too_large");
    expect(detectPublicJob(snapshot)?.descriptionUnavailableReason).toBe("source_too_large");
    parse.mockRestore();
  });

  it.each(["< 10 and > 5", "<=10 and >=5", "x < y and y > z"])(
    "keeps entity-decoded synthetic Ashby comparisons in the actual capture path: %s",
    (comparison) => {
      const description = `Synthetic workload ${comparison}. `;
      const encoded = description.replaceAll("<", "&lt;").replaceAll(">", "&gt;");
      const structured = document.createElement("script");
      structured.type = "application/ld+json";
      structured.textContent = JSON.stringify({
        "@type": "JobPosting",
        title: "Synthetic Platform Engineer",
        description: `<p>${encoded}</p><p>Public responsibilities.</p>`,
      });
      document.head.append(structured);
      vi.stubGlobal("location", { href: fixtures[1].sourceUrl });

      const capture = detectPublicJob(captureCurrentPublicJobPage());

      expect(capture?.description).toBe(`${description.trim()}\nPublic responsibilities.`);
      expect(capture?.provider).toBe("ashby");
    },
  );

  it.each(fixtures)(
    "keeps the approved $provider payloads inert and integrity-pinned",
    (fixture) => {
      loadFixture(fixture);
      expect(document.querySelector(forbiddenContent)).toBeNull();
      expect(document.querySelector(networkAttributes)).toBeNull();
      const structured = JSON.parse(
        readApprovedPayload(fixture.directory, fixture.structured, fixture.structuredSha256),
      ) as { "@type": string; description: string };
      expect(structured["@type"]).toBe("JobPosting");
      const description = new DOMParser().parseFromString(structured.description, "text/html");
      expect(description.querySelector(forbiddenContent)).toBeNull();
      expect(description.querySelector(networkAttributes)).toBeNull();
      expect(normalizedText(description.body.textContent)).not.toBe("");
    },
  );

  it.each(fixtures)(
    "extracts the accepted $provider structured fields in an offline DOM",
    (fixture) => {
      loadFixture(fixture);
      const source = readApprovedPayload(
        fixture.directory,
        fixture.structured,
        fixture.structuredSha256,
      );
      const structured = JSON.parse(source) as { description: string };
      const posting = new DOMParser().parseFromString(structured.description, "text/html").body;
      const script = document.createElement("script");
      script.type = "application/ld+json";
      script.textContent = source;
      document.head.append(script);

      const snapshot = captureCurrentPublicJobPage();
      const { description } = snapshot;
      expect(withoutLayout(description)).toBe(withoutLayout(posting.textContent));
      expect(description).toContain("\n");
      // Workday's page data has no list items of its own.
      expect(description?.match(/^• /gmu) ?? []).toHaveLength(
        posting.querySelectorAll("li").length,
      );
      expect(snapshot).toEqual({
        canonicalUrl: fixture.sourceUrl,
        ...fixture.fields,
        description,
      });
      expect(detectPublicJob(snapshot, "2026-09-11T00:00:00.000Z")).toEqual({
        ...fixture.fields,
        description,
        externalJobId: fixture.postingId,
        adapterVersion: "d2-job-page-v1",
        capturedAt: "2026-09-11T00:00:00.000Z",
        pageVariant: fixture.variant,
        provider: fixture.provider,
        sourceUrl: fixture.sourceUrl,
      });
    },
  );

  it("reads Lever's observed DOM fallback without claiming structured-prose equivalence", () => {
    const fixture = fixtures[0];
    loadFixture(fixture);
    expect(document.querySelector('script[type="application/ld+json"]')).toBeNull();
    const snapshot = captureCurrentPublicJobPage();
    expect(withoutLayout(snapshot.description)).toBe(
      withoutLayout(document.querySelector(".content")?.textContent),
    );
    expect(snapshot).toEqual({
      canonicalUrl: fixture.sourceUrl,
      company: "Example Organization",
      description: expect.stringContaining("\n"),
      location: "Example City, EXAMPLE-REGION",
      title: "Example Platform Engineer",
      workMode: "remote",
    });
  });

  it("undoes Lever's double escaping and its literal section breaks", () => {
    window.history.replaceState(null, "", "/");
    const data = {
      "@type": "JobPosting",
      title: "Product Manager, Trust &amp; Safety",
      hiringOrganization: { "@type": "Organization", name: "Example &amp; Sons" },
      jobLocation: { "@type": "Place", address: { addressLocality: "Example City" } },
      description: "<p>Own R&amp;D.</p>\\n<b>Pay &lt; plan</b><ul><li>Ship work.</li></ul>",
    };
    vi.stubGlobal("location", new URL("https://jobs.lever.co/example/EXAMPLE-LEVER-001"));
    document.head.innerHTML = "";
    document.body.innerHTML = `<script type="application/ld+json">${JSON.stringify(data)}</script>`;
    expect(captureCurrentPublicJobPage()).toMatchObject({
      company: "Example & Sons",
      title: "Product Manager, Trust & Safety",
      description: "Own R&D.\nPay < plan\n• Ship work.",
    });
  });

  it("reads Workday's rendered job elements when the structured data is absent", () => {
    const fixture = fixtures[2];
    loadFixture(fixture);
    expect(document.querySelector('script[type="application/ld+json"]')).toBeNull();
    const snapshot = captureCurrentPublicJobPage();
    expect(snapshot).toEqual({
      canonicalUrl: fixture.sourceUrl,
      description: [
        "Example content.",
        "Example content. Example content.",
        "Example content.",
        "Example content.",
        "Example content.",
        "Example content.",
        "• Example content. Example content.",
        "• Example content. Example content.",
        "Example content.",
        "• Example content.",
        "• Example content.",
        "Example content.",
        "Example content.",
        "Example content.",
      ].join("\n"),
      location: "Example City",
      title: "Example Platform Engineer",
    });
    expect(detectPublicJob(snapshot)?.externalJobId).toBe(fixture.postingId);
  });

  it("shares the same Workday posting from the job search's split view", () => {
    const fixture = fixtures[2];
    loadFixture(fixture);
    vi.stubGlobal("location", {
      href: fixture.sourceUrl.replace("/Careers/job/", "/en-US/Careers/details/"),
    });
    expect(detectPublicJob(captureCurrentPublicJobPage())?.sourceUrl).toBe(fixture.sourceUrl);
  });

  it("does not invent job fields from the observed Ashby loading shell", () => {
    const fixture = fixtures[1];
    loadFixture(fixture);
    expect(document.querySelector("#root .center .fade-in .spinner")).not.toBeNull();
    const snapshot = captureCurrentPublicJobPage();
    expect(snapshot).toEqual({ canonicalUrl: fixture.sourceUrl });
    expect(detectPublicJob(snapshot)).toBeUndefined();
  });
});

describe("the lines and bullets of a description", () => {
  const html =
    "<h2>What you'll do</h2><p>Build\n   <b>reliable</b> systems.<br>Own them.</p>" +
    "<ul><li>Ship work.</li><li><p>Review code.</p><p>Every day.</p></li><li>Lead<ul><li>two people</li></ul></li>" +
    "<li></li><li>• Typed bullet</li></ul><p>Pay &lt; plan</p><table><tr><td>Hours</td><td>40</td></tr></table>";
  const lines = [
    "What you'll do",
    "Build reliable systems.",
    "Own them.",
    "• Ship work.",
    "• Review code.",
    "Every day.",
    "• Lead",
    "• two people",
    "• Typed bullet",
    "Pay < plan",
    "Hours 40",
  ].join("\n");

  function read(href: string, body: string, description?: string) {
    document.body.innerHTML = body;
    if (description !== undefined) {
      const script = document.createElement("script");
      script.type = "application/ld+json";
      script.textContent = JSON.stringify({
        "@type": "JobPosting",
        title: "Engineer",
        description,
      });
      document.head.append(script);
    }
    vi.stubGlobal("location", { href });
    return detectPublicJob(captureCurrentPublicJobPage());
  }

  it.each([
    ["Greenhouse", "https://job-boards.greenhouse.io/example/jobs/12345"],
    ["Lever", "https://jobs.lever.co/example/EXAMPLE-LEVER-001"],
    ["Ashby", "https://jobs.ashbyhq.com/example/019d04cf-1f80-7000-8000-000000000061"],
  ])("are kept from the page data on %s", (_name, href) => {
    expect(read(href, "", html)?.description).toBe(lines);
  });

  it("are kept from the page itself, and only in the description", () => {
    const capture = read(
      "https://job-boards.greenhouse.io/example/jobs/12345",
      `<h1>Platform<br>Engineer</h1><div class="job__location"><p>Example</p>\n<p>City</p></div>
       <div class="job__description">${html}</div>`,
    );
    expect(capture?.description).toBe(lines);
    expect(capture?.title).not.toContain("\n");
    expect(capture?.location).toBe("Example City");
  });

  it("drops a repeated first heading as before", () => {
    const repeated =
      "<h2>About Example</h2><p>About Example: we build.</p><ul><li>Ship work.</li></ul>";
    expect(read("https://jobs.lever.co/example/EXAMPLE-LEVER-001", "", repeated)?.description).toBe(
      "About Example: we build.\n• Ship work.",
    );
  });

  it("never make a description too long to share", () => {
    const items = `<li>${"x".repeat(499)}</li>`.repeat(100);
    const capture = read(
      "https://jobs.ashbyhq.com/example/019d04cf-1f80-7000-8000-000000000061",
      "",
      `<ul>${items}</ul>`,
    );
    expect(capture?.description).toBe("x".repeat(49_900));
    expect(capture).not.toHaveProperty("descriptionUnavailableReason");
  });

  it("come from the posting on screen when Workday's page data has none", () => {
    const shown =
      "<p>Build things.</p><ul><li>Ship work.</li><li>Review the code of others.</li></ul><p>Only on screen, not in the data.</p>";
    const flat =
      "Build things.Ship work.Written only in the page data. Review the code of others.Equal opportunity.";
    const capture = read(
      fixtures[2].sourceUrl,
      `<h2 data-automation-id="jobPostingHeader">Engineer</h2><div data-automation-id="jobPostingDescription">${shown}</div>`,
      flat,
    );
    expect(capture?.description).toBe(
      [
        "Build things.",
        "• Ship work.",
        "Written only in the page data.",
        "• Review the code of others.",
        "Equal opportunity.",
      ].join("\n"),
    );
    expect(withoutLayout(capture?.description)).toBe(withoutLayout(flat));
  });
});

describe("an Ashby posting opened without loading its page", () => {
  const shown = "019d04cf-1f80-7000-8000-0000000000b2";
  const earlier = "019d04cf-1f80-7000-8000-0000000000a1";

  function showPosting(options: { structuredFor?: string; locationType?: string }): void {
    document.title = "Synthetic Support Engineer @ Synthetic Employer";
    document.body.innerHTML = `
      <h1 class="ashby-job-posting-heading">Synthetic Support Engineer</h1>
      <div class="ashby-job-posting-left-pane">
        <div><h2>Location</h2><p>Example City</p></div>
        ${options.locationType ? `<div><h2>Location Type</h2><p>${options.locationType}</p></div>` : ""}
      </div>
      <div class="ashby-job-posting-description"><p>Help people.</p><p>Answer &gt;= 5 a day.</p><p style="display: none;">Compensation Range: $1 - $2</p></div>`;
    if (options.structuredFor) {
      const own = options.structuredFor === shown;
      const structured = document.createElement("script");
      structured.type = "application/ld+json";
      structured.textContent = JSON.stringify({
        "@type": "JobPosting",
        title: own ? "Synthetic Support Engineer" : "Another Posting",
        description: own ? "<p>Help people.</p>" : "<p>Another description.</p>",
        hiringOrganization: { name: "Synthetic Employer" },
        identifier: { "@type": "PropertyValue", value: options.structuredFor },
        jobLocation: { address: { addressLocality: "Another City" } },
        jobLocationType: "TELECOMMUTE",
      });
      document.head.append(structured);
    }
    vi.stubGlobal("location", { href: `https://jobs.ashbyhq.com/example/${shown}` });
  }

  it.each([undefined, earlier])(
    "reads the posting on screen when the structured data names %s",
    (structuredFor) => {
      showPosting({ ...(structuredFor ? { structuredFor } : {}), locationType: "Hybrid" });
      expect(captureCurrentPublicJobPage()).toEqual({
        canonicalUrl: `https://jobs.ashbyhq.com/example/${shown}`,
        company: "Synthetic Employer",
        description: "Help people.\nAnswer >= 5 a day.",
        title: "Synthetic Support Engineer",
        workMode: "hybrid",
      });
    },
  );

  it("keeps structured data that names the posting, except its work mode", () => {
    showPosting({ structuredFor: shown, locationType: "On-site" });
    expect(captureCurrentPublicJobPage()).toMatchObject({
      description: "Help people.",
      externalJobId: shown,
      location: "Another City",
      workMode: "on_site",
    });
    document.head.replaceChildren();
    showPosting({ structuredFor: shown });
    expect(captureCurrentPublicJobPage()).not.toHaveProperty("workMode");
  });
});
