import { describe, expect, it, vi } from "vitest";
import { SourceRegistry } from "./registry.js";
import { canonicalizeRegisteredSourceObservation } from "./runner.js";
import {
  WorkdayCandidateSiteAdapter,
  workdayAtsTenant,
  workdayCandidateSiteAdapterVersion,
  workdayPostingAddress,
} from "./workday.js";

// SYNTHETIC responses in the shape of a public Workday candidate site's own job endpoints, read on
// 2026-12-01 (ADR-063 amendment). No provider content is stored here.
const HOST = "synthetic.wd5.myworkdayjobs.com";
const SITE = "Careers";
const API = `https://${HOST}/wday/cxs/synthetic/${SITE}`;
const context = () => ({
  observedAt: new Date(),
  signal: new AbortController().signal,
  attempt: 1,
});
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
const detail = (posting: string, overrides: Record<string, unknown> = {}) => ({
  hiringOrganization: { name: "Synthetic Inc.", url: "" },
  jobPostingInfo: {
    id: "0".repeat(32),
    title: `Engineer ${posting}`,
    jobDescription: "<p><b>About the role</b></p><p>Build reliable services.</p>",
    location: "USA, NY, New York City",
    additionalLocations: ["Canada, ON, Toronto"],
    externalUrl: `https://${HOST}/${SITE}/job/USA-NY-New-York-City/${posting}`,
    jobPostingId: posting,
    jobReqId: posting.split("_").at(-1),
    remoteType: "Hybrid",
    timeType: "Full Time",
    startDate: "2026-12-01",
    endDate: "2026-12-15",
    posted: true,
    canApply: true,
    ...overrides,
  },
  userAuthenticated: false,
});

function site(count: number, options: { details?: Record<string, unknown> } = {}) {
  const postings = Array.from(
    { length: count },
    (_, index) => `Engineer-${index}_JR-${1000 + index}`,
  );
  const calls: { url: string; method: string; body?: unknown }[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method: init?.method ?? "GET", ...(body ? { body } : {}) });
    if (url === `${API}/jobs`) {
      const offset = Number(body.offset);
      // The provider repeats a page past the end; the total is what says where the list stops.
      const from = offset < count ? offset : 0;
      return json({
        total: count,
        jobPostings: postings.slice(from, from + 20).map((posting) => ({
          title: `Engineer ${posting}`,
          externalPath: `/job/USA-NY-New-York-City/${posting}`,
          locationsText: "2 Locations",
          bulletFields: [posting.split("_").at(-1)],
        })),
        facets: [],
        userAuthenticated: false,
      });
    }
    const posting = url.slice(`${API}/job/`.length);
    if (!postings.includes(posting)) return json({ errorCode: "HTTP_404" }, 404);
    return json(detail(posting, options.details));
  }) as unknown as typeof globalThis.fetch;
  const adapter = new WorkdayCandidateSiteAdapter({
    sourceId: "workday-synthetic-careers",
    host: HOST,
    site: SITE,
    companyName: "Synthetic Inc.",
    verifiedCompanyDomain: "synthetic.example",
    fetch,
  });
  return { adapter, calls, postings };
}

describe("Workday candidate site adapter", () => {
  it("reads every page of the list up to the total, then each posting once", async () => {
    const { adapter, calls, postings } = site(45);
    const result = await adapter.poll(context());
    if (result.kind !== "success") throw new Error("expected success");
    expect(result.observations).toHaveLength(45);
    const lists = calls.filter((call) => call.method === "POST");
    expect(lists.map((call) => (call.body as { offset: number }).offset)).toEqual([0, 20, 40]);
    expect(lists[0]?.body).toEqual({ appliedFacets: {}, limit: 20, offset: 0, searchText: "" });
    expect(calls.filter((call) => call.method === "GET")).toHaveLength(45);
    expect(result.observations[0]).toEqual({
      companyName: "Synthetic Inc.",
      title: `Engineer ${postings[0]}`,
      locations: ["USA, NY, New York City", "Canada, ON, Toronto"],
      description: expect.stringContaining("Build reliable services."),
      sourceUrl: `https://${HOST}/${SITE}/job/USA-NY-New-York-City/${postings[0]}`,
      atsTenant: "synthetic/Careers",
      externalJobId: postings[0],
      verifiedCompanyDomain: "synthetic.example",
      employerRequisitionId: "JR-1000",
      workMode: "hybrid",
      employmentType: "full_time",
      datePosted: new Date("2026-12-01T00:00:00.000Z"),
      validThrough: new Date("2026-12-15T00:00:00.000Z"),
    });
    expect(adapter.adapterVersion).toBe(workdayCandidateSiteAdapterVersion);
    expect(result.withdrawals).toEqual([]);
  });

  it("refuses a site larger than its bound before reading any posting", async () => {
    const { adapter, calls } = site(101);
    await expect(adapter.poll(context())).rejects.toThrow("exceeds its bounded size");
    expect(calls.filter((call) => call.method === "GET")).toHaveLength(0);
  });

  it("leaves out a posting that no longer takes applications and keeps unknown labels unset", async () => {
    const closed = site(2, { details: { canApply: false } });
    const none = await closed.adapter.poll(context());
    expect(none.kind === "success" && none.observations).toEqual([]);
    const labelled = site(1, {
      details: { remoteType: "Flex", timeType: "Seasonal", endDate: "" },
    });
    const result = await labelled.adapter.poll(context());
    if (result.kind !== "success") throw new Error("expected success");
    expect(result.observations[0]).not.toHaveProperty("workMode");
    expect(result.observations[0]).not.toHaveProperty("employmentType");
    expect(result.observations[0]).not.toHaveProperty("validThrough");
  });

  it.each([
    [
      "another host",
      { externalUrl: "https://other.wd5.myworkdayjobs.com/Careers/job/X/Engineer-0_JR-1000" },
    ],
    ["another site", { externalUrl: `https://${HOST}/Interns/job/X/Engineer-0_JR-1000` }],
    ["another posting", { externalUrl: `https://${HOST}/${SITE}/job/X/Engineer-9_JR-1009` }],
    ["a query string", { externalUrl: `https://${HOST}/${SITE}/job/X/Engineer-0_JR-1000?x=1` }],
    ["a different posting id", { jobPostingId: "Engineer-9_JR-1009" }],
    ["a bad date", { startDate: "2026-13-40" }],
    ["no description", { jobDescription: 5 }],
    ["too many locations", { additionalLocations: Array.from({ length: 25 }, () => "Somewhere") }],
  ])("refuses a posting with %s", async (_label, details) => {
    const { adapter } = site(1, { details });
    await expect(adapter.poll(context())).rejects.toThrow();
  });

  it("reads one exact posting, and retries rather than guessing when it is gone or throttled", async () => {
    const { adapter, postings, calls } = site(3);
    const exact = await adapter.pollExact({ ...context(), externalJobId: postings[1] as string });
    if (exact.kind !== "success") throw new Error("expected success");
    expect(exact.observations.map((observation) => observation.externalJobId)).toEqual([
      postings[1],
    ]);
    expect(calls.at(-1)?.url).toBe(`${API}/job/${postings[1]}`);
    expect(await adapter.pollExact({ ...context(), externalJobId: "Gone_JR-9" })).toEqual({
      kind: "retry",
      reason: "source_unavailable",
    });
    await expect(adapter.pollExact({ ...context(), externalJobId: "../jobs" })).rejects.toThrow();
    const throttled = new WorkdayCandidateSiteAdapter({
      sourceId: "workday-synthetic-careers",
      host: HOST,
      site: SITE,
      companyName: "Synthetic Inc.",
      verifiedCompanyDomain: "synthetic.example",
      fetch: (async () => json({}, 429)) as unknown as typeof globalThis.fetch,
    });
    expect(await throttled.poll(context())).toEqual({ kind: "retry", reason: "rate_limited" });
  });

  it("accepts only a canonical source id, Workday host and site", () => {
    const options = {
      sourceId: "workday-synthetic-careers",
      host: HOST,
      site: SITE,
      companyName: "Synthetic Inc.",
      verifiedCompanyDomain: "synthetic.example",
    };
    for (const bad of [
      { sourceId: "lever-synthetic" },
      { host: "synthetic.example.com" },
      { host: "synthetic.wd5.myworkdayjobs.com.evil.invalid" },
      { host: "myworkdayjobs.com" },
      { site: "Careers/job" },
      { site: "" },
      { verifiedCompanyDomain: "not a domain" },
    ])
      expect(() => new WorkdayCandidateSiteAdapter({ ...options, ...bad })).toThrow();
  });
});

describe("Workday posting addresses", () => {
  it("names the site and posting, with or without language and location", () => {
    const expected = { host: HOST, site: SITE, posting: "Engineer-0_JR-1000" };
    for (const url of [
      `https://${HOST}/${SITE}/job/USA-NY-New-York-City/Engineer-0_JR-1000`,
      `https://${HOST}/en-US/${SITE}/job/Engineer-0_JR-1000`,
      `https://${HOST}/${SITE}/job/Engineer-0_JR-1000`,
    ])
      expect(workdayPostingAddress(url)).toEqual(expected);
    for (const url of [
      `http://${HOST}/${SITE}/job/Engineer-0_JR-1000`,
      `https://${HOST}/${SITE}/job/Engineer-0_JR-1000?x=1`,
      `https://${HOST}/${SITE}/job/Engineer-0_JR-1000/apply/applyManually`,
      `https://${HOST}/${SITE}`,
      `https://user@${HOST}/${SITE}/job/Engineer-0_JR-1000`,
      "https://synthetic.example.com/Careers/job/Engineer-0_JR-1000",
    ])
      expect(workdayPostingAddress(url), url).toBeUndefined();
    expect(workdayAtsTenant(HOST, SITE)).toBe("synthetic/Careers");
    expect(() => workdayAtsTenant("synthetic.example.com", SITE)).toThrow();
  });
});

describe("Workday source boundary in the runner", () => {
  const registration = () =>
    new SourceRegistry(
      [
        {
          sourceId: "workday-synthetic-careers",
          provider: "workday",
          provenance: "permitted_api",
          enabled: true,
          adapter: site(0).adapter,
        },
      ],
      () => true,
      { providerActivationAllowed: true },
    ).requireEnabled("workday-synthetic-careers");
  const observation = async () => {
    const result = await site(1).adapter.poll(context());
    if (result.kind !== "success" || !result.observations[0]) throw new Error("expected one");
    return result.observations[0];
  };

  it("accepts the adapter's own observation and refuses one outside its site or posting", async () => {
    const source = await observation();
    const accepted = canonicalizeRegisteredSourceObservation(source, registration(), new Date());
    expect(accepted).toMatchObject({ provider: "workday", provenance: "permitted_api" });
    for (const bad of [
      { ...source, atsTenant: "other/Careers" },
      { ...source, externalJobId: "Engineer-9_JR-1009" },
      { ...source, sourceUrl: "https://synthetic.example.com/Careers/job/Engineer-0_JR-1000" },
      { ...source, sourceUrl: `${source.sourceUrl}/apply/applyManually` },
    ])
      expect(() =>
        canonicalizeRegisteredSourceObservation(bad, registration(), new Date()),
      ).toThrow();
  });

  it("cannot be enabled without the provider activation switch", () => {
    expect(
      () =>
        new SourceRegistry(
          [
            {
              sourceId: "workday-synthetic-careers",
              provider: "workday",
              provenance: "permitted_api",
              enabled: true,
              adapter: site(0).adapter,
            },
          ],
          () => true,
          { providerActivationAllowed: false },
        ),
    ).toThrow();
  });
});
