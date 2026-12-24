import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  createApplicationsDatabase,
  defaultFieldDefinitions,
} from "@ai-job-apply/applications-service";
import { createJobCatalogDatabase, PostgresJobCatalog } from "@ai-job-apply/jobs-service";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type ApplicationsRuntimeOptions,
  createApplicationsRuntime,
} from "./applications-runtime.js";

const { createSyntheticPacketProtection } = await import(
  new URL("../../../scripts/tests/d2-recovery/restricted-packets.mjs", import.meta.url).href
);
const packetProtection = createSyntheticPacketProtection() as {
  options: NonNullable<ApplicationsRuntimeOptions["restrictedPackets"]>;
  destroy(): void;
};
const databaseUrl = process.env.DATABASE_URL;
const run = promisify(execFile);
const services = (path: string) =>
  fileURLToPath(new URL(`../../services/${path}`, import.meta.url));
const copyMigration = "0018_application_job_copy.sql";

// Applies the Applications migrations in two steps, so it needs a database of its own.
describe.skipIf(!databaseUrl)("an application's own copy of its job (ADR-068)", () => {
  const url = databaseUrl ?? "postgres://invalid";
  const client = createJobCatalogDatabase(url, { maxConnections: 2 });
  const applicationsClient = createApplicationsDatabase(url, { maxConnections: 2 });
  const catalog = new PostgresJobCatalog(client, {
    searchCursorKeys: { active: { id: "test-v1", key: Buffer.alloc(32, 1) } },
  });
  const applications = createApplicationsRuntime({
    client: applicationsClient,
    definitions: defaultFieldDefinitions(),
    restrictedPackets: packetProtection.options,
    profile: { listGroundingFacts: async () => [] },
    catalog,
  });
  const owner = uuidv7();
  const migrate = (service: string) =>
    run(process.execPath, [services(`${service}/dist/src/migrate.js`)], {
      env: { ...process.env, DATABASE_URL: url },
    });
  const add = async (name: string, title = `Engineer ${name}`) =>
    (
      await catalog.recordObservation({
        provider: "greenhouse",
        provenance: "authorized_fixture",
        companyName: `Synthetic ${name}`,
        title,
        locations: ["Remote - US"],
        description: `Synthetic posting ${name}.`,
        sourceUrl: `https://jobs.example.test/copy/${name}`,
        observedAt: new Date(),
        atsTenant: `tenant-${name}`,
        externalJobId: name,
        employerRequisitionId: name,
        verifiedCompanyDomain: `${name}.example.test`,
        adapterVersion: "synthetic-v1",
      })
    ).job.id;
  const copies = async () => {
    const page = await applications.search(owner, { limit: 50 });
    return new Map(page.jobs?.map(({ applicationId, ...job }) => [applicationId, job]));
  };

  beforeAll(async () => {
    for (const service of ["profile", "jobs", "documents", "matching"]) await migrate(service);
    await client`INSERT INTO identity.users (id) VALUES (${owner}::uuid)`;
    await client.unsafe(`CREATE SCHEMA IF NOT EXISTS applications;
      CREATE TABLE applications.schema_migrations (version text PRIMARY KEY, checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now())`);
    const directory = services("applications/migrations");
    for (const file of (await readdir(directory)).filter((name) => /^\d{4}_.*\.sql$/u.test(name))) {
      if (file >= copyMigration) continue;
      const sql = (await readFile(`${directory}/${file}`, "utf8")).replaceAll("\r\n", "\n");
      await client.begin(async (transaction) => {
        await transaction.unsafe(sql);
        await transaction`INSERT INTO applications.schema_migrations (version, checksum)
          VALUES (${file.replace(".sql", "")}, ${createHash("sha256").update(sql).digest("hex")})`;
      });
    }
  }, 60_000);

  afterAll(async () => {
    packetProtection.destroy();
    await client.end({ timeout: 5 });
    await applicationsClient.end({ timeout: 5 });
  });

  it("fills existing applications once, copies the job at start, and keeps it", async () => {
    const submitted = await add("submitted");
    const closed = await add("closed");
    await catalog.setTerminalStatus(closed, "withdrawn", "synthetic_close", new Date());
    const rows = [
      { id: uuidv7(), job: submitted, status: "applied" },
      { id: uuidv7(), job: closed, status: "review_required" },
      { id: uuidv7(), job: uuidv7(), status: "cancelled" },
    ];
    for (const row of rows) {
      await client`
        INSERT INTO applications.applications
          (id, owner_user_id, canonical_job_id, status, revision, created_at, updated_at)
        VALUES (${row.id}::uuid, ${owner}::uuid, ${row.job}::uuid, ${row.status}, 3, now(), now())`;
    }
    const state = () =>
      client`SELECT id, status, revision::int, updated_at::text FROM applications.applications ORDER BY id`;
    const before = await state();

    await migrate("applications");

    // Submitted and closed ones are named; the one whose posting is gone stays without a copy.
    expect(await copies()).toEqual(
      new Map([
        [rows[0]?.id, { title: "Engineer submitted", company: "Synthetic submitted" }],
        [rows[1]?.id, { title: "Engineer closed", company: "Synthetic closed" }],
      ]),
    );
    expect(await state()).toEqual(before);

    // A new application takes its copy at the start; a later change to the posting does not reach it.
    const live = await add("live");
    const key = uuidv7();
    const started = await applications.create(owner, live, key);
    expect(started).not.toHaveProperty("job");
    await client`UPDATE jobs.canonical_jobs SET title = 'Renamed' WHERE id = ${live}::uuid`;
    expect((await applications.create(owner, live, key)).id).toBe(started.id);
    await client`DELETE FROM jobs.canonical_jobs WHERE id = ${live}::uuid`;
    expect((await copies()).get(started.id)).toEqual({
      title: "Engineer live",
      company: "Synthetic live",
    });
    await expect(client`
      UPDATE applications.applications SET job_title = 'Other', revision = revision + 1
      WHERE id = ${started.id}::uuid`).rejects.toThrow("identity is immutable");
    await expect(client`
      UPDATE applications.applications SET revision = revision + 1
      WHERE id = ${rows[0]?.id ?? ""}::uuid`).rejects.toThrow("terminal state is immutable");

    const [exported] = await client<{ applications: Record<string, unknown>[] }[]>`
      SELECT applications.export_candidate_data(${owner}::uuid)
        -> 'applications' -> 'applications' AS applications`;
    expect(exported?.applications.find((entry) => entry.id === started.id)).toMatchObject({
      jobTitle: "Engineer live",
      jobCompany: "Synthetic live",
    });
    expect(exported?.applications.find((entry) => entry.id === rows[2]?.id)).not.toHaveProperty(
      "jobTitle",
    );
  }, 60_000);
});
