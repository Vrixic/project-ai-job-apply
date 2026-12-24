import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  createApplicationsDatabase,
  defaultFieldDefinitions,
} from "@ai-job-apply/applications-service";
import {
  type CatalogObservation,
  createJobCatalogDatabase,
  PostgresJobCatalog,
} from "@ai-job-apply/jobs-service";
import { PostgresSavedJobStore, SavedJobsService } from "@ai-job-apply/matching-service";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type ApplicationsRuntimeOptions,
  createApplicationsRuntime,
} from "./applications-runtime.js";
import { JobCatalogSavedJobResolver } from "./saved-job-catalog-resolver.js";

const { createSyntheticPacketProtection } = await import(
  new URL("../../../scripts/tests/d2-recovery/restricted-packets.mjs", import.meta.url).href
);
const packetProtection = createSyntheticPacketProtection() as {
  options: NonNullable<ApplicationsRuntimeOptions["restrictedPackets"]>;
  destroy(): void;
};
const databaseUrl = process.env.DATABASE_URL;
const run = promisify(execFile);
const script = (path: string) => fileURLToPath(new URL(`../../services/${path}`, import.meta.url));

// Clears the whole catalog, so it needs a database of its own: never run it beside other suites.
describe.skipIf(!databaseUrl)("catalog clearance (ADR-067)", () => {
  const url = databaseUrl ?? "postgres://invalid";
  const client = createJobCatalogDatabase(url, { maxConnections: 2 });
  const applicationsClient = createApplicationsDatabase(url, { maxConnections: 2 });
  const catalog = new PostgresJobCatalog(client, {
    searchCursorKeys: { active: { id: "test-v1", key: Buffer.alloc(32, 1) } },
  });
  const savedJobs = new SavedJobsService(
    new PostgresSavedJobStore(client),
    new JobCatalogSavedJobResolver(catalog),
    { primary: Buffer.alloc(32, 2) },
  );
  const applications = createApplicationsRuntime({
    client: applicationsClient,
    definitions: defaultFieldDefinitions(),
    restrictedPackets: packetProtection.options,
    profile: { listGroundingFacts: async () => [] },
    catalog,
  });
  const runId = uuidv7();
  const observation = (name: string, observedAt = new Date()): CatalogObservation => ({
    provider: "greenhouse",
    provenance: "authorized_fixture",
    companyName: `Synthetic ${name} ${runId}`,
    title: `Engineer ${name}`,
    locations: ["Remote - US"],
    description: `Synthetic posting ${name}.`,
    sourceUrl: `https://jobs.example.test/${runId}/${name}`,
    observedAt,
    atsTenant: `tenant-${runId}`,
    externalJobId: name,
    employerRequisitionId: `${runId}-${name}`,
    verifiedCompanyDomain: `${runId}.example.test`,
    adapterVersion: "synthetic-v1",
  });
  const add = async (name: string) => (await catalog.recordObservation(observation(name))).job.id;
  const clearance = async (extra: Record<string, string>) => {
    const { stdout } = await run(
      process.execPath,
      [script("jobs/dist/src/run-catalog-clearance.js")],
      {
        env: {
          PATH: process.env.PATH,
          DATABASE_URL: url,
          CATALOG_CLEARANCE_ENVIRONMENT: "development",
          CATALOG_CLEARANCE_CONFIRMATION: "keep-saved-and-applied-jobs",
          ...extra,
        },
      },
    );
    return JSON.parse(stdout);
  };
  const inspect = () => clearance({ CATALOG_CLEARANCE_ACTION: "inspect" });
  const clear = (planSha256: string) =>
    clearance({
      CATALOG_CLEARANCE_ACTION: "clear",
      CATALOG_CLEARANCE_EXPECTED_PLAN_SHA256: planSha256,
    });

  async function apply(owner: string, jobId: string) {
    const key = () => uuidv7();
    const created = await applications.create(owner, jobId, key());
    const formHash = "a".repeat(64);
    const prepared = await applications.preparePacket(
      owner,
      created.id,
      {
        expectedRevision: created.revision,
        form: { adapterId: "synthetic", variantId: "synthetic-v1", formHash },
      },
      key(),
    );
    const approved = await applications.approve(
      owner,
      created.id,
      {
        expectedRevision: prepared.revision,
        packetHash: prepared.currentPacket?.packetHash ?? "",
        acknowledgedFieldKeys: [],
      },
      key(),
    );
    const start = await applications.startSubmission(
      owner,
      created.id,
      {
        expectedRevision: approved.revision,
        adapterId: "synthetic",
        adapterVersion: "1.0.0",
        observedFormHash: formHash,
      },
      key(),
    );
    await applications.dispatchAttempt(owner, created.id, start.attemptId ?? "");
    return applications.recordResult(
      owner,
      created.id,
      start.attemptId ?? "",
      {
        kind: "confirmed",
        confirmation: {
          kind: "provider_confirmation_page",
          observedAt: new Date().toISOString(),
          fingerprintSha256: "b".repeat(64),
        },
      },
      key(),
    );
  }

  beforeAll(async () => {
    for (const owner of ["profile", "jobs", "documents", "matching", "applications"]) {
      await run(process.execPath, [script(`${owner}/dist/src/migrate.js`)], {
        env: { ...process.env, DATABASE_URL: url },
      });
    }
  }, 60_000);

  afterAll(async () => {
    packetProtection.destroy();
    await client.end({ timeout: 5 });
    await applicationsClient.end({ timeout: 5 });
  });

  it("empties search and keeps saved, applied and started jobs opening as before", async () => {
    const owner = uuidv7();
    await client`INSERT INTO identity.users (id) VALUES (${owner}::uuid)`;
    const [saved, applied, started, checked, blocked, loose] = (await Promise.all(
      ["saved", "applied", "started", "checked", "blocked", "loose"].map(add),
    )) as [string, string, string, string, string, string];
    const savedJob = await savedJobs.create(owner, saved, uuidv7());
    const submitted = await apply(owner, applied);
    expect(submitted.status).toBe("applied");
    const open = await applications.create(owner, started, uuidv7());
    // Verification evidence is append-only, so its posting can be delisted but not deleted.
    await client`
      INSERT INTO jobs.source_verification_evidence (
        id, job_id, source_id, provider, page_variant, evidence_kind, evidence_digest_sha256,
        policy_version, verified_at, recorded_at
      ) SELECT ${uuidv7()}::uuid, job_id, id, provider, 'greenhouse-board-v1',
        'independent_positive_verification', ${"c".repeat(64)}, 'synthetic-v1', now(), now()
      FROM jobs.job_sources WHERE job_id = ${checked}::uuid
    `;
    await catalog.setTerminalStatus(blocked, "blocked", "synthetic_block", new Date());

    const before = {
      saved: await savedJobs.list(owner, { pageSize: 50 }),
      applied: await applications.get(owner, submitted.id),
      open: await applications.get(owner, open.id),
      history: await applications.history(owner, submitted.id, {}),
      details: await Promise.all([saved, applied, started].map((id) => catalog.getActiveJob(id))),
    };
    expect(before.details.every(Boolean)).toBe(true);
    expect((await catalog.searchActiveJobs({})).items).toHaveLength(5);

    const planned = await inspect();
    expect(planned).toMatchObject({
      postings: 6,
      listedPostings: 5,
      toDelete: 1,
      toDelist: 5,
      referencedBySavedJobs: 1,
      referencedByApplications: 2,
      keptForHistoryOnly: 2,
      savedJobs: 1,
      savedJobsThatOpen: 1,
      applications: 2,
      applicationsApplied: 1,
      applicationsThatOpen: 2,
      deleted: 0,
      delisted: 0,
      listedAfter: 5,
    });
    expect((await catalog.searchActiveJobs({})).items).toHaveLength(5);

    // A plan that no longer matches changes nothing.
    await expect(clear("0".repeat(64))).rejects.toThrow();
    expect((await catalog.searchActiveJobs({})).items).toHaveLength(5);

    expect(await clear(planned.planSha256)).toMatchObject({
      deleted: 1,
      delisted: 5,
      listedAfter: 0,
      savedJobs: 1,
      savedJobsThatOpen: 1,
      applications: 2,
      applicationsThatOpen: 2,
    });

    // Out of search, the sitemap and the public page.
    expect((await catalog.searchActiveJobs({})).items).toEqual([]);
    expect(
      await client`SELECT * FROM jobs_public.read_public_job_sitemap(NULL, NULL, 100)`,
    ).toEqual([]);
    expect(await client`SELECT * FROM jobs_public.read_public_job_detail(${saved}::uuid)`).toEqual(
      [],
    );
    expect(await catalog.getActiveJob(loose)).toBeNull();

    // Every record, and the posting behind it, reads exactly as before.
    expect({
      saved: await savedJobs.list(owner, { pageSize: 50 }),
      applied: await applications.get(owner, submitted.id),
      open: await applications.get(owner, open.id),
      history: await applications.history(owner, submitted.id, {}),
      details: await Promise.all([saved, applied, started].map((id) => catalog.getActiveJob(id))),
    }).toEqual(before);
    expect(before.saved.items[0]).toMatchObject({
      id: savedJob.id,
      availability: { state: "available" },
    });
    // A started application can still go on.
    expect(
      (
        await applications.preparePacket(
          owner,
          open.id,
          { expectedRevision: open.revision },
          uuidv7(),
        )
      ).currentPacket,
    ).toBeDefined();

    // Reading the sources again keeps a delisted job hidden and fresh, and brings a deleted one back.
    const later = new Date();
    expect((await catalog.recordObservation(observation("saved", later))).job.id).toBe(saved);
    expect((await catalog.searchActiveJobs({})).items).toEqual([]);
    expect((await catalog.getActiveJob(saved))?.lastVerifiedAt).toEqual(later);
    await catalog.recordObservation(observation("loose", later));
    expect((await catalog.searchActiveJobs({})).items.map((job) => job.title)).toEqual([
      "Engineer loose",
    ]);
  }, 60_000);
});
