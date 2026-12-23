import { createHash } from "node:crypto";
import {
  type JobContributionInput,
  type NormalizedContributionProposal,
  normalizeText,
} from "@ai-job-apply/jobs-service";
import { describe, expect, it, vi } from "vitest";
import { employerNameIsBorneOut, pageEmployerName } from "./any-employer-posting.js";
import { RegisteredIndependentProviderVerifier } from "./contribution-verification.js";
import { SourceRegistry } from "./registry.js";

const contributionId = "018f0000-0000-7000-8000-000000000001";
const normalizationId = "018f0000-0000-7000-8000-000000000002";
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const posting = "0f0e0d0c-1111-4222-8333-444455556666";

const variants = {
  greenhouse: "greenhouse-board-v1",
  lever: "lever-posting-v1",
  ashby: "ashby-job-board-v1",
} as const;

function share(
  provider: keyof typeof variants,
  canonicalSourceUrl: string,
  tenant: string,
  externalJobId: string,
  companyName: string | undefined = "Acme",
) {
  const proposal: NormalizedContributionProposal = {
    schemaVersion: 1,
    ...(companyName ? { normalizedCompanyName: normalizeText(companyName) } : {}),
    normalizedTitle: "engineer",
    normalizedLocations: [],
    provenance: {
      provider,
      pageVariant: variants[provider],
      canonicalSourceUrl,
      canonicalSourceUrlSha256: digest(canonicalSourceUrl),
      atsTenant: tenant,
      externalJobId,
      adapterVersion: "d2-job-page-v1",
      contributedContentSha256: digest("contribution"),
      observedAt: "2026-12-23T12:00:00.000Z",
    },
    dedupe: { exactIdentityKeys: [], fuzzyFingerprintSha256: digest("fuzzy") },
    proposalSha256: digest("proposal"),
  };
  const contribution = {
    posting: { ...(companyName ? { companyName } : {}), title: "Engineer" },
  } as unknown as JobContributionInput;
  return { contributionId, normalizationId, proposal, contribution };
}

function verifier(fetch: typeof globalThis.fetch, on = true) {
  return new RegisteredIndependentProviderVerifier(
    new SourceRegistry([], () => false),
    { findExact: async () => [] },
    [],
    {
      clock: () => new Date("2026-12-23T12:01:00.000Z"),
      createId: () => "018f0000-0000-7000-8000-000000000003",
      ...(on ? { anyEmployer: { fetch } } : {}),
    },
  );
}

const json = (value: unknown) =>
  vi.fn<typeof globalThis.fetch>(
    async () =>
      new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } }),
  );

const greenhouseUrl = "https://boards.greenhouse.io/acme/jobs/123";
const greenhouseJob = {
  id: 123,
  title: "Engineer",
  company_name: "Acme",
  location: { name: "New York" },
  content: "<p>Build things</p>",
  updated_at: "2026-12-20T12:00:00Z",
  absolute_url: "https://job-boards.greenhouse.io/acme/jobs/123",
};
const leverUrl = `https://jobs.lever.co/acme/${posting}`;
const leverJob = {
  id: posting,
  text: "Engineer",
  hostedUrl: leverUrl,
  applyUrl: `${leverUrl}/apply`,
  categories: { location: "New York" },
  description: "<p>Build things</p>",
  descriptionPlain: "Build things",
  lists: [],
};

describe("a posting from an employer nobody registered (ADR-066)", () => {
  it("is not read at all unless the switch is on", async () => {
    const fetch = json(greenhouseJob);
    await expect(
      verifier(fetch, false).verify(share("greenhouse", greenhouseUrl, "acme", "123")),
    ).resolves.toMatchObject({ status: "unavailable" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("reads exactly one Greenhouse posting and never invents a company domain", async () => {
    const fetch = json(greenhouseJob);
    const result = await verifier(fetch).verify(share("greenhouse", greenhouseUrl, "acme", "123"));
    expect(result).toMatchObject({
      status: "verified",
      sourcePolicyVersion: "any-employer-posting-v1",
      providerObservation: { companyName: "Acme", sourceUrl: greenhouseUrl },
    });
    expect(JSON.stringify(result)).not.toContain("verifiedCompanyDomain");
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledWith(
      "https://boards-api.greenhouse.io/v1/boards/acme/jobs/123",
      expect.objectContaining({ redirect: "error" }),
    );
  });

  it("reads one Lever posting and takes a page name the board address bears out", async () => {
    const fetch = json(leverJob);
    await expect(
      verifier(fetch).verify(share("lever", leverUrl, "acme", posting, "Acme logo")),
    ).resolves.toMatchObject({
      status: "verified",
      providerObservation: { companyName: "Acme" },
    });
    expect(new URL(String(fetch.mock.calls[0]?.[0])).hostname).toBe("api.lever.co");
  });

  it("refuses a page that renames the employer or names none", async () => {
    await expect(
      verifier(json(greenhouseJob)).verify(
        share("greenhouse", greenhouseUrl, "acme", "123", "Famous Bank"),
      ),
    ).resolves.toMatchObject({ status: "mismatch" });
    await expect(
      verifier(json(leverJob)).verify(share("lever", leverUrl, "acme", posting, "Famous Bank")),
    ).resolves.toMatchObject({ status: "mismatch" });
    const fetch = json(leverJob);
    await expect(
      verifier(fetch).verify(share("lever", leverUrl, "acme", posting, "")),
    ).resolves.toMatchObject({ status: "incomplete" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["another host", "https://boards.greenhouse.io.evil.example/acme/jobs/123"],
    ["an internal address", "https://169.254.169.254/acme/jobs/123"],
    ["plain http", "http://boards.greenhouse.io/acme/jobs/123"],
    ["a port", "https://boards.greenhouse.io:8443/acme/jobs/123"],
    ["credentials", "https://user:pass@boards.greenhouse.io/acme/jobs/123"],
    ["a host hidden behind credentials", "https://boards.greenhouse.io@evil.example/acme/jobs/123"],
    ["a query", "https://boards.greenhouse.io/acme/jobs/123?next=https://evil.example"],
    ["a fragment", "https://boards.greenhouse.io/acme/jobs/123#x"],
    ["an encoded path", "https://boards.greenhouse.io/acme%2F..%2Fother/jobs/123"],
    ["a climbing path", "https://boards.greenhouse.io/x/../acme/jobs/123"],
    ["another provider's host", "https://jobs.lever.co/acme/jobs/123"],
    ["another board", "https://boards.greenhouse.io/other/jobs/123"],
    ["another job", "https://boards.greenhouse.io/acme/jobs/999"],
  ])("sends no request for %s", async (_name, url) => {
    const fetch = json(greenhouseJob);
    await expect(
      verifier(fetch).verify(share("greenhouse", url, "acme", "123")),
    ).resolves.toMatchObject({ status: "unavailable" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("never accepts an answer that is missing, redirected, or about another job", async () => {
    for (const fetch of [
      vi.fn(async () => new Response("", { status: 404 })),
      vi.fn(async () => {
        throw new TypeError("redirect");
      }),
      json({ ...greenhouseJob, id: 999 }),
    ])
      await expect(
        verifier(fetch).verify(share("greenhouse", greenhouseUrl, "acme", "123")),
      ).resolves.toMatchObject({ status: "unavailable" });
  });
});

describe("the employer's name on a board that publishes none", () => {
  it.each([
    ["acme", "Acme, Inc.", "", true],
    ["acme-careers", "Acme", "", true],
    ["acme", "Acme Robotics", "", true],
    ["ar-hiring", "Acme Robotics", "About Acme Robotics: we build.", true],
    ["metabolic", "Meta", "", false],
    ["smallco", "Google", "Experience with Google and its rivals is a plus.", false],
    ["acme", "Acmeville", "", false],
    ["acme", "!", "", false],
  ])("board %s and name %s", (board, companyName, description, expected) => {
    expect(employerNameIsBorneOut(board, { companyName, description })).toBe(expected);
  });

  it("drops only the label of a logo", () => {
    expect(pageEmployerName(" Acme company logo ")).toBe("Acme");
    expect(pageEmployerName("Logos United")).toBe("Logos United");
    expect(pageEmployerName(" ")).toBeUndefined();
  });
});
