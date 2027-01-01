import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type ActiveJobSearchInput,
  type CatalogObservation,
  createJobCatalogDatabase,
  PostgresJobCatalog,
} from "./catalog.js";

const databaseUrl = process.env.DATABASE_URL;
const describeWithDatabase = databaseUrl ? describe : describe.skip;

type Posting = Partial<
  Pick<CatalogObservation, "title" | "locations" | "description" | "workMode">
>;
const all = ["remote", "hybrid", "on_site"];

/** What a posting says, and every way of working it offers because of it. */
const cases: [Posting, string[]][] = [
  // The employer's stored fact.
  [{ workMode: "remote" }, ["remote"]],
  [{ workMode: "on_site" }, ["on_site"]],
  [{ workMode: "unknown" }, []],
  [{}, []],
  [{ workMode: "hybrid", description: "This role can also be fun." }, ["hybrid"]],
  [{ workMode: "hybrid", description: "This role can be remote or hybrid." }, ["remote", "hybrid"]],
  [{ workMode: "remote", description: "Workplace type: Hybrid" }, ["remote", "hybrid"]],
  // Locations.
  [{ locations: ["Remote"] }, ["remote"]],
  [{ locations: ["Remote - US"] }, ["remote"]],
  [{ locations: ["US Remote"] }, ["remote"]],
  [{ locations: ["Hybrid - Berlin"] }, ["hybrid"]],
  [{ locations: ["Remote or New York"] }, ["remote"]],
  [{ locations: ["New York or Remote"] }, ["remote"]],
  [{ locations: ["Berlin (Hybrid)"] }, ["hybrid"]],
  [{ locations: ["Berlin, On-site"] }, ["on_site"]],
  [{ locations: ["Berlin", "Remote, Germany", "Hybrid, Munich"] }, ["remote", "hybrid"]],
  [{ locations: ["Hybrid remote in Austin, TX"] }, ["hybrid"]],
  [{ locations: ["Remote / Hybrid / Onsite"] }, all],
  [{ locations: ["Berlin (no remote)"] }, []],
  [{ locations: ["Non-remote, Berlin"] }, []],
  [{ locations: ["Remoteville", "In the Woods"] }, []],
  // Titles.
  [{ title: "Engineer (Remote)" }, ["remote"]],
  [{ title: "Engineer - Remote US" }, ["remote"]],
  [{ title: "Engineer, Hybrid" }, ["hybrid"]],
  [{ title: "Engineer (Remote, Hybrid or On-site)" }, all],
  [{ title: "Engineer [Fully Remote]" }, ["remote"]],
  [{ title: "Remote Sensing Engineer" }, []],
  [{ title: "Hybrid Cloud Architect" }, []],
  [{ title: "Engineer, Hybrid Cloud" }, []],
  [{ title: "Engineer - Remote Patient Monitoring" }, []],
  [{ title: "Onsite Support Technician" }, []],
  [{ title: "Engineer (not remote)" }, []],
  // Explicit phrases in the description.
  [{ description: "Remote, hybrid or on-site" }, all],
  [{ description: "You can work remote, hybrid, or on-site." }, all],
  [{ description: "About us.\nThis role can be remote or hybrid.\nApply." }, ["remote", "hybrid"]],
  [{ description: "This role can be remote, hybrid or on-site" }, all],
  [{ description: "This position is fully remote within the United States." }, ["remote"]],
  [
    { description: "This senior engineer role is hybrid, with three days a week in the office." },
    ["hybrid"],
  ],
  [{ description: "This is a hybrid role based in Berlin." }, ["hybrid"]],
  [{ description: "This is a full-time, remote position." }, ["remote"]],
  [{ description: "This job can be performed remotely." }, ["remote"]],
  [{ description: "The role is on-site in Leeds." }, ["on_site"]],
  [{ description: "• Workplace type: Hybrid" }, ["hybrid"]],
  [{ description: "WORK ARRANGEMENT: REMOTE OR HYBRID" }, ["remote", "hybrid"]],
  [{ description: "Location: Berlin, hybrid or remote" }, ["remote", "hybrid"]],
  [{ description: "Location: Remote (US)" }, ["remote"]],
  [{ description: "Location: New York, NY or Remote" }, ["remote"]],
  [{ description: "Location: Remote Springs, Ohio" }, []],
  [{ description: "Work model: remote, hybrid, on-site" }, all],
  [{ description: "This role can be done on-site or remotely." }, ["remote", "on_site"]],
  [{ description: "Our role is open to hybrid or in-person work." }, ["hybrid", "on_site"]],
  [{ description: "Remote and on-site positions are fun to support." }, []],
  [{ description: "Childcare on-site available." }, []],
  [{ description: "Keep clients happy: remote, hybrid or on-site." }, []],
  [{ description: "This role is remote, hybrid cloud skills needed." }, []],
  [{ description: "Remote type: On‑site" }, ["on_site"]],
  [{ description: "We are open to remote, hybrid and in-office." }, all],
  [{ description: "Open to remote, hybrid and in-office candidates" }, []],
  [{ description: "We offer hybrid working from our Leeds office." }, ["hybrid"]],
  [{ description: "We offer both remote and hybrid options." }, ["remote", "hybrid"]],
  [{ description: "Remote or hybrid work is available." }, ["remote", "hybrid"]],
  [{ description: "This role is remote or based in our Berlin office." }, ["remote"]],
  [{ description: "This role is remote.\nThis role is hybrid." }, ["remote", "hybrid"]],
  [
    { description: "This role is open to remote, hybrid or in-office" },
    ["remote", "hybrid", "on_site"],
  ],
  [{ description: "Please note this role is on-site." }, ["on_site"]],
  [{ description: "You can work remote or hybrid from Spain." }, ["remote", "hybrid"]],
  [{ description: "This role offers remote or hybrid work." }, ["remote", "hybrid"]],
  [{ description: "Flexible working: remote, hybrid or on-site" }, ["remote", "hybrid", "on_site"]],
  // Other things called remote, hybrid or on-site.
  [{ description: "You will run our hybrid cloud and remote teams." }, []],
  [{ description: "This role is hybrid cloud engineering." }, []],
  [{ description: "Remote monitoring, remote access and remote desktop tools." }, []],
  [{ description: "Experience leading remote, hybrid and on-site teams." }, []],
  [{ description: "Experience with teams that are remote, hybrid and on-site." }, []],
  [{ description: "This is a remote sensing role." }, []],
  [{ description: "Perks: on-site gym, on-site parking and on-site visits." }, []],
  [{ description: "On-site parking available" }, []],
  [{ description: "Remote access available" }, []],
  [{ description: "The last step is an on-site interview." }, []],
  [{ description: "We offer remote and on-site support to customers." }, []],
  [{ description: "We offer remote work stipends." }, []],
  [{ description: "Deploy to on-site and hybrid environments." }, []],
  [{ description: "This position is in the office of the CFO." }, []],
  [{ description: "We are a remote-first company." }, []],
  [{ description: "Remote or hybrid options available for other teams." }, []],
  [{ description: "Our tools work: remote, hybrid, on-site." }, []],
  [{ description: "Working remotely or on-site with clients, you will travel." }, []],
  [{ description: "Hybrid work available in other departments." }, []],
  [{ description: "Remote work available after six months." }, []],
  [{ description: "This role offers on-site, paid parking." }, []],
  [{ description: "This job allows remote, hands-on training." }, []],
  [{ description: "The hiring manager for this role is remote." }, []],
  [{ description: "Customer job location: on-site" }, []],
  [{ description: "We offer remote, on-site and cloud hosting." }, []],
  [{ description: "Choose from remote, on-site or classroom courses." }, []],
  [{ description: "We deliver remote, hybrid and on-site." }, []],
  [{ description: "This role is remote only on Fridays." }, []],
  [{ title: "Director, Remote and Field Services" }, []],
  [{ locations: ["Remote and Rural Health Centre"] }, []],
  [{ description: "This is an on-site job fair." }, []],
  [{ description: "This is a remote job board." }, []],
  [{ description: "Job type: install hardware, on-site" }, []],
  [{ description: "Workplace: gym, on-site" }, []],
  [{ description: "This role is hybrid and electric vehicle design." }, []],
  // Negations, conditions and part of the week.
  [{ locations: ["Remote"], description: "This role is not remote." }, []],
  [{ workMode: "remote", description: "This role is not remote." }, ["remote"]],
  [{ locations: ["Remote / Hybrid"], description: "Remote work is not available." }, ["hybrid"]],
  [
    {
      title: "Engineer (Remote or Hybrid)",
      description: "This role is neither remote nor hybrid.",
    },
    [],
  ],
  [
    { locations: ["Remote", "On-site"], description: "We don\u2019t offer remote work." },
    ["on_site"],
  ],
  [
    { locations: ["Hybrid"], description: "This role is remote.\nThis is not a hybrid role." },
    ["remote"],
  ],
  [{ locations: ["Remote"], description: "You will not run remote teams." }, ["remote"]],
  [{ description: "This role is not remote." }, []],
  [{ description: "This is not a remote role." }, []],
  [{ description: "No remote or hybrid work." }, []],
  [{ description: "Remote work is not available." }, []],
  [{ description: "We don't offer remote or hybrid work." }, []],
  [{ description: "We don’t offer remote or hybrid work." }, []],
  [{ description: "This role can't be remote." }, []],
  [{ description: "This is a non-remote role." }, []],
  [{ description: "Remote or hybrid?" }, []],
  [{ description: "Is this role remote or hybrid? Ask us." }, []],
  [{ description: "This role will be remote until the office opens." }, []],
  [{ description: "If this role is remote, you need a desk." }, []],
  [{ description: "This role is partially remote." }, []],
  [{ description: "This role is remote two days a week." }, []],
  [{ description: "This role is remote, with two days a week in the office." }, []],
  [{ description: "This role is on-site. This role is not remote." }, ["on_site"]],
];

describeWithDatabase("the ways of working a posting offers", () => {
  const client = createJobCatalogDatabase(databaseUrl ?? "postgres://invalid", {
    maxConnections: 2,
  });
  const catalog = new PostgresJobCatalog(client, {
    searchCursorKeys: { active: { id: "test-v1", key: Buffer.alloc(32, 1) } },
  });
  const runId = crypto.randomUUID();
  const company = `Ways Of Working ${runId}`;
  const startedAt = new Date("2026-08-11T12:00:00.000Z");
  const searchedAt = new Date("2026-08-12T12:00:00.000Z");
  const expected = new Map<string, string[]>();
  const added: string[] = [];

  const observation = (index: number, posting: Posting, observedAt: Date): CatalogObservation => ({
    provider: "greenhouse",
    provenance: "authorized_fixture",
    companyName: company,
    title: `Engineer`,
    locations: ["Berlin"],
    description: "A synthetic posting.",
    sourceUrl: `https://jobs.example.test/${runId}/${index}`,
    observedAt,
    atsTenant: `tenant-${runId}`,
    externalJobId: `job-${index}`,
    employerRequisitionId: `req-${runId}-${index}`,
    verifiedCompanyDomain: `${runId}.example.test`,
    adapterVersion: "synthetic-v1",
    ...posting,
  });
  const search = (input: ActiveJobSearchInput) =>
    catalog.searchActiveJobs({ ...input, filters: { company, ...input.filters } }, searchedAt);
  async function everyPage(input: ActiveJobSearchInput) {
    const items = [];
    let cursor: string | undefined;
    do {
      const page = await search({ ...input, ...(cursor ? { cursor } : {}) });
      items.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor);
    return items;
  }

  beforeAll(async () => {
    for (const [index, [posting, modes]] of cases.entries()) {
      // Two jobs share each time, so paging also has to break ties.
      const at = new Date(startedAt.getTime() + Math.floor(index / 2) * 1_000);
      const { job } = await catalog.recordObservation(observation(index, posting, at));
      expected.set(job.id, modes);
      added.push(job.id);
    }
  });
  afterAll(async () => {
    await catalog.close();
  });

  it("reads each posting conservatively and returns the modes in one order", async () => {
    const found = new Map(
      (await everyPage({ include: ["workModes"], pageSize: 25 })).map((job) => [
        job.id,
        job.workModes ?? [],
      ]),
    );
    const read = cases.map(([posting], index) => [posting, found.get(added[index] ?? "")]);
    expect(read).toEqual(cases);
  });

  it("leaves a page without include exactly as it was", async () => {
    const plain = await everyPage({ pageSize: 25 });
    expect(plain).toHaveLength(cases.length);
    for (const job of plain) expect(job).not.toHaveProperty("workModes");
    const silent = (await everyPage({ include: ["workModes"], pageSize: 25 })).filter(
      (job) => !expected.get(job.id)?.length,
    );
    for (const job of silent) expect(job).not.toHaveProperty("workModes");
  });

  it.each(["relevance", "freshness", "added"] as const)(
    "filters by any overlap across pages sorted by %s",
    async (sort) => {
      for (const workModes of [
        ["remote"],
        ["hybrid"],
        ["on_site"],
        ["on_site", "hybrid"],
      ] as const) {
        const ids = (await everyPage({ filters: { workModes }, sort, pageSize: 4 })).map(
          (job) => job.id,
        );
        const wanted = added.filter((id) =>
          expected.get(id)?.some((mode) => (workModes as readonly string[]).includes(mode)),
        );
        expect(new Set(ids).size).toBe(ids.length);
        expect([...ids].sort()).toEqual([...wanted].sort());
      }
    },
  );

  it("binds the filter and include to the cursor, in any order of the choices", async () => {
    const request = {
      filters: { workModes: ["hybrid", "remote"] as const },
      include: ["workModes"] as const,
      pageSize: 2,
    };
    const { nextCursor } = await search(request);
    const cursor = nextCursor as string;
    await expect(
      search({ ...request, filters: { workModes: ["remote", "hybrid"] }, cursor }),
    ).resolves.toMatchObject({ items: [{}, {}] });
    await expect(
      search({ ...request, filters: { workModes: ["remote"] }, cursor }),
    ).rejects.toThrow("cursor is invalid");
    await expect(search({ filters: request.filters, pageSize: 2, cursor })).rejects.toThrow(
      "cursor is invalid",
    );
  });

  it("sorts by when a job was added, which checking it again does not move", async () => {
    const oldest = added[0] as string;
    const again = await catalog.recordObservation(
      observation(0, cases[0]?.[0] ?? {}, new Date("2026-08-12T09:00:00.000Z")),
    );
    expect(again).toMatchObject({ outcome: "exact_match_updated", job: { id: oldest } });
    const time = (id: string) => Math.floor(added.indexOf(id) / 2);
    const wanted = [...added].sort((a, b) => time(b) - time(a) || (a < b ? -1 : 1));
    expect((await everyPage({ sort: "added", pageSize: 3 })).map((job) => job.id)).toEqual(wanted);
    expect((await search({ sort: "freshness", pageSize: 1 })).items[0]?.id).toBe(oldest);
  });
});
