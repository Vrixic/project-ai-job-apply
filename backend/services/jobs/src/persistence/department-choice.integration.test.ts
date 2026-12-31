import { afterAll, describe, expect, it } from "vitest";
import { createJobCatalogDatabase, PostgresJobCatalog } from "./catalog.js";
import {
  chooseJobDepartments,
  type DepartmentChooserPort,
  PostgresDepartmentChoiceStore,
  queueDepartmentChoice,
} from "./department-choice.js";

const databaseUrl = process.env.DATABASE_URL;
const describeWithDatabase = databaseUrl ? describe : describe.skip;

// Later than every other suite's jobs, so only the jobs made here are still active.
const now = new Date("2031-03-01T12:00:00.000Z");
const minutes = (count: number) => new Date(now.getTime() + count * 60_000);
const answer = (department: string) => ({
  department,
  model: "synthetic",
  promptVersion: "department-choice-v1",
});

describeWithDatabase("chosen departments", () => {
  const client = createJobCatalogDatabase(databaseUrl ?? "postgres://invalid", {
    maxConnections: 2,
  });
  const catalog = new PostgresJobCatalog(client, {
    searchCursorKeys: { active: { id: "test-v1", key: Buffer.alloc(32, 1) } },
  });
  const store = new PostgresDepartmentChoiceStore(client);

  afterAll(async () => {
    await client`UPDATE jobs.canonical_jobs SET delisted_at = now() WHERE expires_at > ${now.toISOString()}`;
    await catalog.close();
  });

  async function publish(title: string, department?: string) {
    const id = crypto.randomUUID();
    const { job } = await catalog.recordObservation({
      provider: "greenhouse",
      provenance: "authorized_fixture",
      companyName: `Synthetic Company ${id}`,
      title,
      locations: ["Remote - US"],
      description: `Synthetic posting ${id}.`,
      ...(department === undefined ? {} : { department }),
      sourceUrl: `https://jobs.example.test/${id}/1`,
      observedAt: now,
      atsTenant: `tenant-${id}`,
      externalJobId: id,
      adapterVersion: "synthetic-v1",
      rawSnapshot: { fixture: true },
    });
    return job.id;
  }
  const queue = (jobId: string) =>
    client.begin((transaction) => queueDepartmentChoice(transaction, jobId, now));
  const read = async (jobId: string) => {
    const [row] = await client<
      {
        department: string | null;
        suggested: string | null;
        record: Record<string, unknown> | null;
        due: string | null;
        attempts: number;
      }[]
    >`SELECT department, suggested_department AS suggested, suggested_department_record AS record,
        department_choice_due_at::text AS due, department_choice_attempts AS attempts
      FROM jobs.canonical_jobs WHERE id = ${jobId}`;
    if (!row) throw new Error("Expected the synthetic job");
    return row;
  };
  const run = (choose: DepartmentChooserPort["choose"], at = now) =>
    chooseJobDepartments({
      store,
      chooser: { choose },
      limit: 10,
      mayContinue: () => true,
      now: () => at,
    });

  it("fills only a missing or blank department and shows it in every read", async () => {
    const missing = await publish("Night Nurse");
    const blank = await publish("Ward Nurse");
    await client`UPDATE jobs.canonical_jobs SET department = '  ' WHERE id = ${blank}`;
    const named = await publish("Platform Engineer", "R&D - Core");
    for (const id of [missing, blank, named]) await queue(id);
    expect((await read(named)).due).toBeNull();

    const asked: string[] = [];
    await expect(
      run(async ({ title }) => {
        asked.push(title);
        return answer("Healthcare");
      }),
    ).resolves.toEqual({ chosen: 2, caughtAll: 0, retried: 0 });
    expect(asked.sort()).toEqual(["Night Nurse", "Ward Nurse"]);

    expect(await read(missing)).toMatchObject({
      department: null,
      suggested: "Healthcare",
      record: {
        source: "ai",
        listVersion: "job-departments-v1",
        model: "synthetic",
        promptVersion: "department-choice-v1",
        chosenAt: now.toISOString(),
      },
      due: null,
    });
    expect((await read(blank)).suggested).toBe("Healthcare");
    expect(await read(named)).toMatchObject({ department: "R&D - Core", suggested: null });

    const detail = await catalog.getActiveJob(missing, now);
    expect(detail).toMatchObject({ suggestedDepartment: "Healthcare" });
    expect(detail).not.toHaveProperty("department");
    const kept = await catalog.getActiveJob(named, now);
    expect(kept).toMatchObject({ department: "R&D - Core" });
    expect(kept).not.toHaveProperty("suggestedDepartment");
    const listed = await catalog.searchActiveJobs(
      { filters: { company: detail?.company.name ?? "" } },
      now,
    );
    expect(listed.items[0]).toMatchObject({ suggestedDepartment: "Healthcare" });
    const { items } = await catalog.resolveActiveJobSummaries([missing], now);
    expect(items[0]?.job).toMatchObject({ suggestedDepartment: "Healthcare" });
  });

  it("waits between failed attempts, then stores the catch-all and leaves the job public", async () => {
    const id = await publish("Night Nurse");
    await queue(id);
    const offList = async () => answer("Hacked");
    await expect(run(offList)).resolves.toEqual({ chosen: 0, caughtAll: 0, retried: 1 });
    await expect(run(offList, minutes(9))).resolves.toEqual({
      chosen: 0,
      caughtAll: 0,
      retried: 0,
    });
    await expect(run(offList, minutes(10))).resolves.toMatchObject({ retried: 1 });
    expect(await catalog.getActiveJob(id, minutes(10))).not.toBeNull();
    expect((await read(id)).suggested).toBeNull();
    await expect(run(offList, minutes(400))).resolves.toMatchObject({ caughtAll: 1 });
    expect(await read(id)).toMatchObject({
      suggested: "Other",
      record: { source: "catch_all", listVersion: "job-departments-v1" },
      due: null,
      attempts: 3,
    });
  });

  it("refuses an off-list value in the store, and an unrecorded one in the database", async () => {
    const id = await publish("Night Nurse");
    await queue(id);
    const claimed = await store.claim(now);
    if (!claimed) throw new Error("Expected a claimed posting");
    await expect(store.settle(claimed, answer("Hacked"), now)).rejects.toThrow(
      "JobDepartmentRejected",
    );
    await expect(
      client`UPDATE jobs.canonical_jobs SET suggested_department = 'Healthcare' WHERE id = ${id}`,
    ).rejects.toThrow("canonical_jobs_suggested_department_ck");
    // An answer that arrives after a newer claim changes nothing.
    await store.settle({ ...claimed, attempts: claimed.attempts + 1 }, answer("Healthcare"), now);
    expect((await read(id)).suggested).toBeNull();
    await store.settle(claimed, answer("Healthcare"), now);
    expect((await read(id)).suggested).toBe("Healthcare");
  });

  it("queues exactly the inspected existing jobs, once", async () => {
    const before = await store.inspect(now);
    const missing = await publish("Night Nurse");
    await publish("Platform Engineer", "R&D");
    await expect(store.queueMissing(before.fingerprint, now)).rejects.toThrow(
      "DepartmentQueueSnapshotChanged",
    );
    await expect(store.queueMissing("*", now)).rejects.toThrow("DepartmentQueueRejected");
    expect((await read(missing)).due).toBeNull();

    const inspected = await store.inspect(now);
    expect(inspected.missing).toBe(before.missing + 1);
    await expect(store.queueMissing(inspected.fingerprint, now)).resolves.toEqual({
      queued: inspected.missing,
    });
    const again = await store.inspect(now);
    expect(again.missing).toBe(0);
    await expect(store.queueMissing(again.fingerprint, now)).resolves.toEqual({ queued: 0 });
    await expect(run(async () => answer("Healthcare"))).resolves.toMatchObject({
      chosen: inspected.missing,
    });
    expect((await store.inspect(now)).missing).toBe(0);
  });
});
