/**
 * Resume generation, start to finish, with nothing faked: the real model on Amazon Bedrock through the task's own
 * composition (scrubbing and dispatch guard included), and the real reservation, launch claim, task binding,
 * admission, source load and completion in a local PostgreSQL across the four owning services' schemas.
 * The resume, the candidate and the job are synthetic. The parsed resume and its PDF are handed to the source store
 * from memory, where production reads them from S3. Not covered here: the Fargate task and the web read.
 * Run with `pnpm test:generation` after any change to generation code (see AGENTS.md).
 */
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  bedrockAccess,
  GENERATION_DATABASE_URL,
  GENERATION_MODEL,
  prepareGenerationDatabase,
} from "./generation-test-support.js";
import {
  type NativeResumeGenerationOwnerPorts,
  type NativeResumeOwnerQuery,
  type NativeResumeReservation,
  PostgresNativeResumeGenerationStore,
} from "./native-resume-generation-store.js";
import { composeNativeLiveTailor } from "./native-resume-image-runtime.js";
import { createNativeResumeSession } from "./native-resume-session.js";
import { createNativeResumeSourceStore } from "./native-resume-source-store.js";
import type { NativeResumeTaskBinding } from "./native-resume-task-binding.js";
import { parse, resumePdf } from "./render/original/test-support.js";
import { TAILORING_VERSION } from "./tailoring/tailor.js";

// The process claim and the kernel memory deadline exist only on Linux, inside the task. They hold no generation logic.
vi.mock("./native-material-process.js", () => ({ claimNativeMaterialProcess: () => undefined }));
const kernel = {
  shortenBoot: () => undefined,
  bindCompletion: () => undefined,
  terminate: () => {
    throw new Error("terminated");
  },
};

const built = (path: string) => import(fileURLToPath(new URL(path, import.meta.url)));
const posting = { title: "Graphics Programmer", description: "Vulkan renderer shader work" };
const CONFIGURATION = "f".repeat(64);

describe("resume generation", () => {
  const sql = postgres(GENERATION_DATABASE_URL, { max: 4, onnotice: () => undefined });
  let ports: NativeResumeGenerationOwnerPorts;
  let jobs: {
    catalog: {
      recordObservation(input: Record<string, unknown>): Promise<{ job: { id: string } }>;
      getActiveJob(id: string): Promise<Record<string, unknown> | null>;
    };
    bindings(job: Record<string, unknown>): { jobRevision: string; jobContextSha256: string };
    read(
      scope: { canonicalJobId: string; jobRevision: string; jobContextSha256: string },
      query: NativeResumeOwnerQuery,
      enabled: () => boolean,
    ): Promise<{ title: string; description: string }>;
  };
  let packetHash: (input: Record<string, unknown>) => string;
  let live: ReturnType<typeof composeNativeLiveTailor>;
  const closing: (() => Promise<void>)[] = [];

  beforeAll(async () => {
    await prepareGenerationDatabase(["profile", "applications", "jobs", "documents"]);
    ports = (
      await built("../../../workflows/dist/src/native-resume-owner-ports.js")
    ).createNativeResumeGenerationOwnerPorts(() => true);
    const catalog = await built("../../jobs/dist/src/persistence/catalog.js");
    const admission = await built("../../jobs/dist/src/native-resume-admission.js");
    jobs = {
      catalog: new catalog.PostgresJobCatalog(sql, {
        searchCursorKeys: { active: { id: "synthetic-v1", key: Buffer.alloc(32, 1) } },
      }),
      bindings: admission.nativeResumeJobBindings,
      read: admission.readNativeResumeJobSource,
    };
    packetHash = (await built("../../applications/dist/src/index.js")).computePacketHash;
    const access = await bedrockAccess();
    live = composeNativeLiveTailor({
      modelId: GENERATION_MODEL,
      accountId: access.accountId,
      enabled: () => true,
      testCredentials: access.credentials,
    });
  }, 180_000);
  afterAll(async () => {
    live?.destroy();
    for (const close of closing) await close();
    await sql.end();
  });

  /** A candidate, a posted job, an application with its packet and a parsed resume, then a bound generation. */
  async function bound() {
    const original = await resumePdf();
    const owner = uuidv7(),
      app = uuidv7(),
      base = uuidv7(),
      packet = uuidv7();
    const document = { ...(await parse(original)), documentId: base };
    const baseSha256 = createHash("sha256").update(original).digest("hex");
    const normalizedSha256 = createHash("sha256").update(JSON.stringify(document)).digest("hex");
    const observed = await jobs.catalog.recordObservation({
      provider: "greenhouse",
      provenance: "authorized_fixture",
      companyName: `Synthetic ${app}`,
      title: posting.title,
      locations: ["Remote - US"],
      description: posting.description,
      sourceUrl: `https://jobs.example.test/${app}`,
      observedAt: new Date(),
      atsTenant: `synthetic-${app}`,
      externalJobId: "job-1",
      adapterVersion: "synthetic-v1",
    });
    const active = await jobs.catalog.getActiveJob(observed.job.id);
    if (!active) throw Error("the synthetic job is not active");
    const current = jobs.bindings(active);
    const input: NativeResumeReservation = {
      identity: {
        generationId: uuidv7(),
        ownerUserId: owner,
        applicationId: app,
        version: 1,
        baseDocumentId: base,
        baseVersion: document.version,
        baseSha256,
        jobContextSha256: current.jobContextSha256,
      },
      application: {
        ownerUserId: owner,
        applicationId: app,
        canonicalJobId: observed.job.id,
        expectedRevision: 2,
        packetId: packet,
        packetHash: packetHash({
          userId: owner,
          applicationId: app,
          canonicalJobId: observed.job.id,
          version: 1,
          jobRevision: current.jobRevision,
          form: null,
          fields: [],
          artifactHashes: {},
        }),
        jobRevision: current.jobRevision,
      },
      normalizedSha256,
      previousEpochId: null,
      deployment: {
        clusterArn: "arn:aws:ecs:us-east-2:123456789012:cluster/synthetic-resume",
        taskDefinitionArn: "arn:aws:ecs:us-east-2:123456789012:task-definition/synthetic-resume:1",
        containerName: "synthetic",
      },
    };
    await sql.begin(async (tx) => {
      await tx`INSERT INTO identity.users(id) VALUES (${owner})`;
      await tx`INSERT INTO applications.applications(id,owner_user_id,canonical_job_id,status,revision,created_at,updated_at) VALUES (${app},${owner},${observed.job.id},'review_required',1,clock_timestamp(),clock_timestamp())`;
      await tx`INSERT INTO applications.packets(id,application_id,owner_user_id,version,packet_hash,job_revision,fields,created_at) VALUES (${packet},${app},${owner},1,${input.application.packetHash},${current.jobRevision},'[]'::jsonb,clock_timestamp())`;
      await tx`UPDATE applications.applications SET current_packet_id=${packet},revision=2 WHERE id=${app}`;
      await tx`INSERT INTO documents.resume_documents(id,user_id,file_name,media_type,size_bytes,sha256,source_object_key,status,parser_version,normalized_object_key,normalized_object_version,normalized_sha256,page_count,character_count)
        VALUES (${base},${owner},'synthetic.pdf','application/pdf',${original.byteLength},${baseSha256},${`quarantine/${base}/source`},'parsed',${document.parserVersion},${`normalized/${base}/source/resume.json`},'synthetic-v1',${normalizedSha256},1,100)`;
    });
    const store = new PostgresNativeResumeGenerationStore(sql, ports, () => true);
    const reserved = await store.reserve(input);
    const scope = {
      ownerUserId: owner,
      applicationId: app,
      generationId: input.identity.generationId,
      allocationId: reserved.allocationId,
      epochId: reserved.epochId,
    };
    await store.claimLaunch(scope, CONFIGURATION);
    const record = await store.bindTask(
      scope,
      CONFIGURATION,
      `arn:aws:ecs:us-east-2:123456789012:task/synthetic-resume/${uuidv7().replaceAll("-", "")}`,
    );
    if (!record.allocation) throw Error("the generation was not bound to a task");
    const binding: NativeResumeTaskBinding = {
      schemaVersion: 1,
      kind: "tailored_resume",
      scope,
      allocation: record.allocation,
      configurationSha256: CONFIGURATION,
    };
    const source = createNativeResumeSourceStore({
      url: GENERATION_DATABASE_URL,
      ports,
      enabled: () => true,
      job: (jobScope, query) => jobs.read(jobScope, query, () => true),
      reader: { read: async () => structuredClone(document) },
      original: { read: async () => Uint8Array.from(original) },
    });
    closing.push(source.close);
    return { input, store, scope, binding, source, allocation: record.allocation };
  }

  /**
   * The database refuses a completion later than its own clock, and Docker Desktop's clock runs up to a second
   * behind the host's. A larger difference still fails.
   */
  async function databaseClockReaches(atMs: number) {
    await sql`SELECT pg_sleep(least(2, greatest(0, ${atMs + 1}::float8 / 1000 - extract(epoch FROM clock_timestamp())::float8)))`;
  }

  async function generate(withModel: boolean) {
    const f = await bound();
    const session = createNativeResumeSession({
      identity: f.input.identity,
      source: {
        load: () =>
          f.source.load(f.binding, {
            identity: f.input.identity,
            normalizedSha256: f.input.normalizedSha256,
            canonicalJobId: f.input.application.canonicalJobId,
          }),
      },
      checkAdmission: () => f.store.checkTaskAdmission(f.scope, f.allocation, CONFIGURATION),
      completion: {
        claimOriginalCompletion: async (reference) => {
          await databaseClockReaches(reference.completedAtMs);
          return f.store.claimOriginalCompletion(f.scope, reference);
        },
      },
      kernel,
      enabled: () => true,
      ...(withModel ? { liveTailor: live.liveTailor } : {}),
    } as Parameters<typeof createNativeResumeSession>[0]);
    const generated = await session.generate();
    const preview = await session.read(generated.reference, "preview");
    const sections = JSON.stringify(preview.value);
    preview.release();
    const pdf = await session.read(generated.reference, "pdf");
    const pdfBytes = (pdf.value as { bytes: Uint8Array }).bytes.length;
    pdf.release();
    const ledger = await f.store.readLaunch(f.scope, CONFIGURATION);
    const repeat = await f.store.claimOriginalCompletion(f.scope, generated.reference);
    return {
      usedModelChoice: generated.tailoringVersion !== TAILORING_VERSION,
      reference: generated.reference,
      sections,
      pdfBytes,
      ledger,
      repeat,
    };
  }

  it("tailors the resume with the real model and records one completion in the database", async () => {
    const result = await generate(true);
    // The model's answer passed the answer, rewrite and factuality checks; otherwise the plain resume is used.
    expect(result.usedModelChoice).toBe(true);
    expect(result.sections.length).toBeGreaterThan(100);
    expect(result.pdfBytes).toBeGreaterThan(1_000);
    expect(result.ledger.reference).toMatchObject({
      contentSha256: result.reference.contentSha256,
      expiresAtMs: result.reference.completedAtMs + 1_800_000,
    });
    expect(result.repeat).toBe("already_completed");
  }, 120_000);

  it("produces the plain resume and a PDF when no model is composed", async () => {
    const result = await generate(false);
    expect(result.usedModelChoice).toBe(false);
    expect(result.sections.length).toBeGreaterThan(100);
    expect(result.pdfBytes).toBeGreaterThan(1_000);
    expect(result.ledger.reference?.contentSha256).toBe(result.reference.contentSha256);
  }, 60_000);
});
