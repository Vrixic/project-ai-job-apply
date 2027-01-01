import { afterAll, describe, expect, it } from "vitest";
import { createJobCatalogDatabase, PostgresJobCatalog } from "./catalog.js";
import {
  type JobSkillsReaderPort,
  PostgresJobSkillsStore,
  queueJobSkills,
  readJobSkills,
} from "./job-skills.js";

const databaseUrl = process.env.DATABASE_URL;
const describeWithDatabase = databaseUrl ? describe : describe.skip;

// Later than every other suite's jobs, so only the jobs made here are still active.
const now = new Date("2032-03-01T12:00:00.000Z");
const minutes = (count: number) => new Date(now.getTime() + count * 60_000);
const answer = (...names: string[]) => ({
  skills: names.map((name) => ({ name, level: "asked" as const })),
  model: "synthetic",
  promptVersion: "job-skills-v1",
});

describeWithDatabase("skills read from postings", () => {
  const client = createJobCatalogDatabase(databaseUrl ?? "postgres://invalid", {
    maxConnections: 2,
  });
  const catalog = new PostgresJobCatalog(client, {
    searchCursorKeys: { active: { id: "test-v1", key: Buffer.alloc(32, 1) } },
  });
  const store = new PostgresJobSkillsStore(client, "job-skills-v1");

  afterAll(async () => {
    await client`UPDATE jobs.canonical_jobs SET delisted_at = now() WHERE expires_at > ${now.toISOString()}`;
    await catalog.close();
  });

  async function publish(
    description: string,
    id: string = crypto.randomUUID(),
    observedAt: Date = now,
  ) {
    const { job } = await catalog.recordObservation({
      provider: "greenhouse",
      provenance: "authorized_fixture",
      companyName: `Synthetic Company ${id}`,
      title: "Synthetic Electrician",
      locations: ["Remote - US"],
      description: `Synthetic posting ${id}. ${description}`,
      sourceUrl: `https://jobs.example.test/${id}/1`,
      observedAt,
      atsTenant: `tenant-${id}`,
      externalJobId: id,
      adapterVersion: "synthetic-v1",
      rawSnapshot: { fixture: true },
    });
    return job.id;
  }
  const queue = (jobId: string, at = now) =>
    client.begin((transaction) => queueJobSkills(transaction, jobId, at));
  const read = async (jobId: string) => {
    const [row] = await client<
      {
        skills: unknown;
        record: Record<string, unknown> | null;
        due: string | null;
        hash: string;
      }[]
    >`SELECT skills, skills_record AS record, skills_due_at::text AS due, description_hash AS hash
      FROM jobs.canonical_jobs WHERE id = ${jobId}`;
    if (!row) throw new Error("Expected the synthetic job");
    return row;
  };
  const run = (reader: JobSkillsReaderPort["read"], at = now) =>
    readJobSkills({
      store,
      reader: { read: reader },
      limit: 10,
      mayContinue: () => true,
      now: () => at,
    });

  it("stores and shows only what the posting names, and remembers a posting without skills", async () => {
    const named = await publish("Needs conduit bending and SQL.");
    const none = await publish("No experience needed.");
    for (const id of [named, none]) await queue(id);
    await expect(
      run(async ({ description }) =>
        description.includes("SQL") ? answer("Conduit bending", "SQL", "Kubernetes") : answer(),
      ),
    ).resolves.toEqual({ read: 1, none: 1, dropped: 1, retried: 0, gaveUp: 0 });
    const stored = await read(named);
    expect(stored).toMatchObject({
      skills: answer("Conduit bending", "SQL").skills,
      record: {
        model: "synthetic",
        promptVersion: "job-skills-v1",
        descriptionHash: stored.hash,
        readAt: now.toISOString(),
      },
      due: null,
    });
    expect((await catalog.getActiveJob(named, now))?.skills).toEqual(stored.skills);
    expect((await read(none)).skills).toEqual([]);
    expect(await catalog.getActiveJob(none, now)).not.toHaveProperty("skills");
    // Both were read, so publishing the same text again asks nothing.
    for (const id of [named, none]) {
      await queue(id);
      expect((await read(id)).due).toBeNull();
    }
  });

  it("reads a changed posting again and hides what it no longer names", async () => {
    const key = crypto.randomUUID();
    const id = await publish("Needs conduit bending and SQL.", key);
    await queue(id);
    await run(async () => answer("Conduit bending", "SQL"));
    expect(await publish("Needs SQL and Python.", key, minutes(1))).toBe(id);
    expect((await catalog.getActiveJob(id, minutes(1)))?.skills).toEqual(answer("SQL").skills);
    await queue(id, minutes(1));
    await expect(run(async () => answer("SQL", "Python"), minutes(1))).resolves.toMatchObject({
      read: 1,
    });
    expect((await catalog.getActiveJob(id, minutes(1)))?.skills).toEqual(
      answer("SQL", "Python").skills,
    );
  });

  it("ignores a late answer about an older text or an older attempt", async () => {
    const key = crypto.randomUUID();
    const id = await publish("Needs SQL.", key);
    await queue(id);
    const claimed = await store.claim(now);
    if (!claimed) throw new Error("Expected a claimed posting");
    await store.settle({ ...claimed, attempts: claimed.attempts + 1 }, answer("SQL"), now);
    expect((await read(id)).skills).toBeNull();
    await publish("Needs SQL and Python.", key, minutes(1));
    await store.settle(claimed, answer("SQL"), minutes(1));
    expect(await read(id)).toMatchObject({ skills: null, due: expect.any(String) });
    await client`UPDATE jobs.canonical_jobs SET skills_due_at = NULL WHERE id = ${id}`;
  });

  it("waits between failed attempts, then gives up and leaves the job public", async () => {
    const id = await publish("Needs SQL.");
    await queue(id);
    const madeUp = async () => answer("Kubernetes");
    await expect(run(madeUp)).resolves.toMatchObject({ retried: 1 });
    await expect(run(madeUp, minutes(9))).resolves.toMatchObject({ retried: 0 });
    await expect(run(madeUp, minutes(10))).resolves.toMatchObject({ retried: 1 });
    await expect(run(madeUp, minutes(400))).resolves.toMatchObject({ gaveUp: 1 });
    expect(await read(id)).toMatchObject({ skills: null, record: null, due: null });
    expect(await catalog.getActiveJob(id, minutes(400))).not.toBeNull();
    await expect(
      client`UPDATE jobs.canonical_jobs SET skills = '[]'::jsonb WHERE id = ${id}`,
    ).rejects.toThrow("canonical_jobs_skills_ck");
  });

  it("queues exactly the inspected existing jobs, once", async () => {
    const before = await store.inspect(now);
    const id = await publish("Needs SQL.");
    await expect(store.queueMissing(before.fingerprint, now)).rejects.toThrow(
      "JobSkillsQueueSnapshotChanged",
    );
    await expect(store.queueMissing("*", now)).rejects.toThrow("JobSkillsQueueRejected");
    expect((await read(id)).due).toBeNull();
    const inspected = await store.inspect(now);
    expect(inspected.missing).toBe(before.missing + 1);
    await expect(store.queueMissing(inspected.fingerprint, now)).resolves.toEqual({
      queued: inspected.missing,
    });
    await expect(run(async () => answer("SQL"))).resolves.toMatchObject({
      read: inspected.missing,
    });
    expect((await store.inspect(now)).missing).toBe(0);

    // A new question may be asked about jobs read with the old one; until then they keep their skills.
    const next = new PostgresJobSkillsStore(client, "job-skills-v2");
    const old = await next.inspect(now);
    expect(old.missing).toBeGreaterThanOrEqual(inspected.missing);
    await next.queueMissing(old.fingerprint, now);
    expect(await read(id)).toMatchObject({ skills: answer("SQL").skills, due: expect.any(String) });
    await client`UPDATE jobs.canonical_jobs SET skills_due_at = NULL WHERE expires_at > ${now.toISOString()}`;
  });
});
