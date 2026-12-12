import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  DescribeTaskDefinitionCommand,
  DescribeTasksCommand,
  ECSClient,
  RunTaskCommand,
} from "@aws-sdk/client-ecs";
import type { InvokeCommand } from "@aws-sdk/client-lambda";
import postgres from "postgres";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PostgresCoverLetterStore } from "./cover-letter-store.js";
import { PostgresCoverLetterWorkStore } from "./cover-letter-work-store.js";
import { PostgresNativeApplicationDisposalStore } from "./native-application-disposal-store.js";
import { createNativeMaterialDisposal } from "./native-material-disposal.js";
import { createNativeResumeLocationReader } from "./native-material-location.js";
import { PostgresNativeMaterialRegistry } from "./native-material-registry.js";
import { nativeOwnerJson } from "./native-owner-rpc-contract.js";
import {
  type NativeResumeGenerationRecord,
  type NativeResumeGenerationScope,
  type NativeResumeOwnerQuery,
  type NativeResumeReservation,
  PostgresNativeResumeGenerationStore,
} from "./native-resume-generation-store.js";
import { createNativeResumeOwnerRpcClient } from "./native-resume-owner-rpc-client.js";
import { createNativeResumePreparationControlClient } from "./native-resume-preparation-control-client.js";
import { createNativeResumeSourceRpcClient } from "./native-resume-source-rpc-client.js";
import { createNativeResumeSourceStore } from "./native-resume-source-store.js";
import type { NativeResumeTaskBinding } from "./native-resume-task-binding.js";
import { createNativeResumeTaskLaunch } from "./native-resume-task-launch.js";
import { createNativeResumeTaskObserver } from "./native-resume-task-observer.js";
import type { NativeTaskRetirementReceipt } from "./native-task-allocation.js";
import {
  nativeResumeLaunchEnvironment,
  nativeTaskLaunchConfiguration,
} from "./native-task-launch-policy.js";
import { normalizeBlocks } from "./parsing/normalize.js";
import type { TemporaryMaterialReference } from "./temporary-material-reference.js";

const requested = process.env.NATIVE_RESUME_LEDGER_INTEGRATION === "1";
const url = process.env.NATIVE_RESUME_LEDGER_TEST_DATABASE_URL;
if (requested) {
  const parsed = new URL(url ?? "postgres://invalid");
  if (
    !["postgres:", "postgresql:"].includes(parsed.protocol) ||
    parsed.hostname !== "127.0.0.1" ||
    parsed.pathname !== "/native_resume_ledger" ||
    parsed.search ||
    parsed.hash
  )
    throw Error("SyntheticNativeResumeLedgerDatabaseRejected");
}
describe.runIf(requested)("native resume generation ledger with real PostgreSQL", () => {
  const sql = postgres(url ?? "postgres://invalid", { max: 4, onnotice: () => undefined });
  let input: NativeResumeReservation;
  let ports: import("./native-resume-generation-store.js").NativeResumeGenerationOwnerPorts;
  let bindings: (job: Record<string, unknown>) => { jobRevision: string; jobContextSha256: string };
  let catalog: {
    recordObservation(input: Record<string, unknown>): Promise<{ job: { id: string } }>;
    getActiveJob(id: string): Promise<Record<string, unknown> | null>;
  };
  let admitAnyApplication: (
    owner: string,
    app: string,
    query: NativeResumeOwnerQuery,
  ) => Promise<void>;
  const store = () => new PostgresNativeResumeGenerationStore(sql, ports, () => true);
  const scope = (r: NativeResumeGenerationRecord) => ({
    ownerUserId: r.reservation.identity.ownerUserId,
    applicationId: r.reservation.identity.applicationId,
    generationId: r.reservation.identity.generationId,
    allocationId: r.allocationId,
    epochId: r.epochId,
  });
  const config = "f".repeat(64);
  let task: string;
  const reference = (
    r: NativeResumeGenerationRecord,
    completed = Date.now(),
  ): TemporaryMaterialReference => ({
    schemaVersion: 1,
    kind: "tailored_resume",
    generationId: r.reservation.identity.generationId,
    ownerUserId: r.reservation.identity.ownerUserId,
    applicationId: r.reservation.identity.applicationId,
    version: r.reservation.identity.version,
    contentSha256: "d".repeat(64),
    completedAtMs: completed,
    expiresAtMs: completed + 1800000,
  });
  async function bound() {
    const s = store(),
      r = await s.reserve(input);
    await s.claimLaunch(scope(r), config);
    return { s, r: await s.bindTask(scope(r), config, task) };
  }
  async function rpcFixture() {
    const { s, r } = await bound();
    if (!r.allocation) throw Error("SyntheticTaskUnavailable");
    const module = await import(
      fileURLToPath(
        new URL("../../../workflows/dist/src/native-resume-owner-rpc-lambda.js", import.meta.url),
      )
    );
    const target = "arn:aws:lambda:us-east-2:123456789012:function:native-resume-owner:7";
    const binding: NativeResumeTaskBinding = {
      schemaVersion: 1,
      kind: "tailored_resume",
      scope: scope(r),
      allocation: r.allocation,
      configurationSha256: config,
    };
    const env: Record<string, string | undefined> = {
      NATIVE_RESUME_OWNER_RPC_ENABLED: "true",
      AWS_REGION: "us-east-2",
      PLATFORM_AWS_ACCOUNT_ID: "123456789012",
      AWS_LAMBDA_FUNCTION_NAME: "native-resume-owner",
      AWS_LAMBDA_FUNCTION_VERSION: "7",
      AWS_SESSION_TOKEN: "synthetic-session",
      DATABASE_SECRET_ID: "arn:aws:secretsmanager:us-east-2:123456789012:secret:synthetic-resume",
      NATIVE_RESUME_OWNER_RPC_DEPLOYMENT_JSON: JSON.stringify({
        ...input.deployment,
        taskRoleArn: "arn:aws:iam::123456789012:role/native-resume",
      }),
    };
    let owner: { close(): Promise<void> } | undefined;
    let secrets = 0;
    const session = task.split("/").at(-1);
    const handler = module.createNativeResumeOwnerRpcLambda({
      environment: () => env,
      resolveDatabaseUrl: async () => {
        secrets++;
        return url;
      },
      createRuntime: (...args: unknown[]) => {
        const result = module.createNativeResumeOwnerRpcRuntime(...args);
        owner = result;
        return result;
      },
      testFetch: async () =>
        new Response(
          `<GetCallerIdentityResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/"><GetCallerIdentityResult><Arn>arn:aws:sts::123456789012:assumed-role/native-resume/${session}</Arn><Account>123456789012</Account><UserId>AROAABCDEFGHIJKLMNOP:${session}</UserId></GetCallerIdentityResult><ResponseMetadata><RequestId>synthetic-request</RequestId></ResponseMetadata></GetCallerIdentityResponse>`,
          { headers: { "content-type": "text/xml" } },
        ),
    });
    const connect = (candidate: NativeResumeTaskBinding = binding) =>
      createNativeResumeOwnerRpcClient({
        binding: candidate,
        targetArn: target,
        enabled: () => true,
        testCredentials: {
          accessKeyId: "ASIASYNTHETICEXAMPLE",
          secretAccessKey: "synthetic-local-signing-secret-only",
          sessionToken: "synthetic-local-signing-token-only",
        },
        testClient: {
          send: async (command) => {
            if (!(command.input.Payload instanceof Uint8Array))
              throw Error("SyntheticRpcPayloadUnavailable");
            const request = JSON.parse(new TextDecoder().decode(command.input.Payload));
            const result = await handler(request, { invokedFunctionArn: target });
            return {
              StatusCode: 200,
              ExecutedVersion: "7",
              Payload: new TextEncoder().encode(nativeOwnerJson(result)),
            };
          },
        },
      });
    return {
      s,
      r,
      binding,
      client: connect(),
      connect,
      env,
      handler,
      target,
      secrets: () => secrets,
      close: async () => {
        await owner?.close();
      },
    };
  }
  async function sourceFixture() {
    const document = {
      documentId: input.identity.baseDocumentId,
      version: input.identity.baseVersion,
      parserVersion: "parser-1",
      mediaType: "application/pdf" as const,
      sourceSha256: input.identity.baseSha256,
      blocks: normalizeBlocks([{ text: "Synthetic source-only engineering experience" }]),
      createdAt: "2026-10-07T00:00:00.000Z",
    };
    input.normalizedSha256 = createHash("sha256").update(JSON.stringify(document)).digest("hex");
    await sql`UPDATE documents.resume_documents SET normalized_sha256=${input.normalizedSha256} WHERE id=${input.identity.baseDocumentId}`;
    const { s, r } = await bound();
    if (!r.allocation) throw Error("SyntheticAllocationMissing");
    const binding: NativeResumeTaskBinding = {
      schemaVersion: 1,
      kind: "tailored_resume",
      scope: scope(r),
      allocation: r.allocation,
      configurationSha256: config,
    };
    const bootstrap = {
      identity: input.identity,
      normalizedSha256: input.normalizedSha256,
      canonicalJobId: input.application.canonicalJobId,
    };
    const sourceModule = await import(
      fileURLToPath(
        new URL("../../../workflows/dist/src/native-resume-source-rpc-lambda.js", import.meta.url),
      )
    );
    const jobs = await import(
      fileURLToPath(new URL("../../jobs/dist/src/native-resume-admission.js", import.meta.url))
    );
    let duringRead: () => Promise<void> = async () => {};
    let reads = 0,
      secrets = 0;
    let runtime: ReturnType<typeof createNativeResumeSourceStore> | undefined;
    const env: Record<string, string | undefined> = {
      NATIVE_RESUME_SOURCE_RPC_ENABLED: "true",
      AWS_REGION: "us-east-2",
      PLATFORM_AWS_ACCOUNT_ID: "123456789012",
      AWS_LAMBDA_FUNCTION_NAME: "native-resume-source",
      AWS_LAMBDA_FUNCTION_VERSION: "7",
      AWS_SESSION_TOKEN: "synthetic-only",
      DATABASE_SECRET_ID: "arn:aws:secretsmanager:us-east-2:123456789012:secret:synthetic-db",
      NATIVE_RESUME_SOURCE_BUCKET: "synthetic-source",
      NATIVE_RESUME_SOURCE_KMS_KEY_ARN:
        "arn:aws:kms:us-east-2:123456789012:key/00000000-0000-4000-8000-000000000000",
      NATIVE_RESUME_SOURCE_RPC_DEPLOYMENT_JSON: JSON.stringify({
        ...input.deployment,
        taskRoleArn: "arn:aws:iam::123456789012:role/native-resume",
      }),
    };
    const target = "arn:aws:lambda:us-east-2:123456789012:function:native-resume-source:7";
    const handler = sourceModule.createNativeResumeSourceRpcLambda({
      environment: () => env,
      resolveDatabaseUrl: async () => {
        secrets++;
        return url;
      },
      createRuntime: (connection: string, _configuration: unknown, enabled: () => boolean) => {
        runtime = createNativeResumeSourceStore({
          url: connection,
          ports,
          enabled,
          job: (scope, query) => jobs.readNativeResumeJobSource(scope, query, enabled),
          reader: {
            read: async () => {
              reads++;
              await duringRead();
              return structuredClone(document);
            },
          },
        });
        return runtime;
      },
      testFetch: async () =>
        new Response(
          `<GetCallerIdentityResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/"><GetCallerIdentityResult><Arn>arn:aws:sts::123456789012:assumed-role/native-resume/${task.split("/").at(-1)}</Arn><Account>123456789012</Account><UserId>AROAABCDEFGHIJKLMNOP:${task.split("/").at(-1)}</UserId></GetCallerIdentityResult><ResponseMetadata><RequestId>synthetic-request</RequestId></ResponseMetadata></GetCallerIdentityResponse>`,
          { headers: { "content-type": "text/xml" } },
        ),
    });
    const client = createNativeResumeSourceRpcClient({
      binding,
      bootstrap,
      targetArn: target,
      enabled: () => true,
      testCredentials: {
        accessKeyId: "ASIASYNTHETICEXAMPLE",
        secretAccessKey: "synthetic-local-only",
        sessionToken: "synthetic-local-signing-token-only",
      },
      testClient: {
        send: async (command) => ({
          StatusCode: 200,
          ExecutedVersion: "7",
          Payload: new TextEncoder().encode(
            nativeOwnerJson(
              await handler(
                JSON.parse(new TextDecoder().decode(command.input.Payload as Uint8Array)),
                { invokedFunctionArn: target },
              ),
            ),
          ),
        }),
      },
    });
    return {
      s,
      r,
      document,
      bootstrap,
      env,
      client,
      reads: () => reads,
      secrets: () => secrets,
      setRead: (fn: () => Promise<void>) => {
        duringRead = fn;
      },
      close: async () => {
        await runtime?.close();
      },
    };
  }
  it("loads original source through authenticated Lambda and actual owning SQL composition", async () => {
    const f = await sourceFixture();
    try {
      expect(f.secrets()).toBe(0);
      expect(await f.client.load(f.bootstrap.identity)).toEqual({
        document: f.document,
        job: { title: "Software Engineer", description: "Synthetic resume ledger job context." },
      });
      expect(f.secrets()).toBe(1);
      expect(f.reads()).toBe(1);
      expect(await f.s.claimOriginalCompletion(scope(f.r), reference(f.r))).toBe("claimed");
      await expect(f.client.load(f.bootstrap.identity)).rejects.toThrow(
        "NativeResumeSourceUnavailable",
      );
      expect(f.reads()).toBe(1);
    } finally {
      await f.close();
    }
  });
  it.each(["hold", "job", "seal"])(
    "withholds source after actual %s mutation during object read",
    async (change) => {
      const f = await sourceFixture();
      try {
        f.setRead(async () => {
          if (change === "hold")
            await sql`UPDATE documents.resume_documents SET security_hold=true WHERE id=${input.identity.baseDocumentId}`;
          else if (change === "job")
            await sql`UPDATE jobs.canonical_jobs SET description='Synthetic changed source job' WHERE id=${input.application.canonicalJobId}`;
          else await f.s.seal(input.identity.ownerUserId, input.identity.applicationId);
        });
        await expect(f.client.load(f.bootstrap.identity)).rejects.toThrow(
          "NativeResumeSourceUnavailable",
        );
        expect(f.reads()).toBe(1);
      } finally {
        await f.close();
      }
    },
  );
  it("pins source Lambda configuration and refuses forbidden ambient credentials before secret access", async () => {
    const f = await sourceFixture();
    try {
      f.env.DATABASE_URL = "synthetic-forbidden";
      await expect(f.client.load(f.bootstrap.identity)).rejects.toThrow();
      expect(f.secrets()).toBe(0);
      delete f.env.DATABASE_URL;
      await f.client.load(f.bootstrap.identity);
      f.env.NATIVE_RESUME_SOURCE_BUCKET = "changed-source";
      await expect(f.client.load(f.bootstrap.identity)).rejects.toThrow();
      expect(f.reads()).toBe(1);
    } finally {
      await f.close();
    }
  });
  it("holds only the candidate source lease across I/O and releases it before quarantine", async () => {
    const f = await sourceFixture();
    try {
      f.setRead(async () => {
        await expect(
          sql.begin(async (tx) => {
            await tx`SET LOCAL lock_timeout='100ms'`;
            await tx`UPDATE identity.users SET account_state='quarantined',quarantined_at=clock_timestamp() WHERE id=${input.identity.ownerUserId}`;
          }),
        ).rejects.toMatchObject({ code: "55P03" });
      });
      await f.client.load(f.bootstrap.identity);
      await sql`UPDATE identity.users SET account_state='quarantined',quarantined_at=clock_timestamp() WHERE id=${input.identity.ownerUserId}`;
      await expect(f.client.load(f.bootstrap.identity)).rejects.toThrow(
        "NativeResumeSourceUnavailable",
      );
      expect(f.reads()).toBe(1);
    } finally {
      await f.close();
    }
  });
  it("runs signed resume controls through the actual lazy Lambda and owner ledger", async () => {
    const f = await rpcFixture();
    try {
      expect(f.secrets()).toBe(0);
      await f.client.checkAdmission(f.binding);
      expect(await f.client.bootstrap()).toEqual({
        identity: input.identity,
        normalizedSha256: input.normalizedSha256,
        canonicalJobId: input.application.canonicalJobId,
      });
      expect(f.secrets()).toBe(1);
      const ref = reference(f.r);
      expect(await f.client.claimOriginalCompletion(ref)).toBe("claimed");
      expect(await f.client.claimOriginalCompletion(ref)).toBe("already_completed");
      await expect(f.client.bootstrap()).rejects.toThrow("NativeResumeOwnerUnavailable");
      expect(
        await f.client.claimOriginalCompletion({
          ...ref,
          completedAtMs: ref.completedAtMs + 1,
          expiresAtMs: ref.expiresAtMs + 1,
        }),
      ).toBe("unavailable");
      await f.client.publishReady(ref);
      expect(await f.s.readAllocation(ref)).toBe(f.r.allocationId);
      await sql`UPDATE jobs.canonical_jobs SET description='Synthetic changed RPC job' WHERE id=${input.application.canonicalJobId}`;
      await expect(f.client.checkAdmission(f.binding)).rejects.toThrow(
        "NativeResumeOwnerUnavailable",
      );
      await expect(f.s.readAllocation(ref)).rejects.toThrow();
    } finally {
      await f.close();
    }
  });
  it("refuses correctly signed but altered original ledger bindings", async () => {
    const f = await rpcFixture();
    try {
      for (const part of ["configuration", "epoch", "owner", "generation"] as const) {
        const changed = structuredClone(f.binding);
        if (part === "configuration") changed.configurationSha256 = "0".repeat(64);
        else if (part === "epoch") changed.scope.epochId = uuidv7();
        else if (part === "owner")
          changed.scope.ownerUserId = changed.allocation.ownerUserId = uuidv7();
        else changed.scope.generationId = changed.allocation.generationId = uuidv7();
        await expect(f.connect(changed).bootstrap()).rejects.toThrow(
          "NativeResumeOwnerUnavailable",
        );
      }
      await f.client.checkAdmission(f.binding);
      const [stored] =
        await sql`SELECT configuration_sha256,task_arn,content_sha256 FROM documents.native_resume_generations WHERE id=${input.identity.generationId}`;
      expect(stored).toEqual({
        configuration_sha256: config,
        task_arn: task,
        content_sha256: null,
      });
    } finally {
      await f.close();
    }
  });
  it("refuses Lambda configuration drift and forbidden ambient credentials before secret resolution", async () => {
    const f = await rpcFixture();
    try {
      f.env.DATABASE_URL = "synthetic-forbidden";
      await expect(f.client.bootstrap()).rejects.toThrow();
      expect(f.secrets()).toBe(0);
      delete f.env.DATABASE_URL;
      await f.client.checkAdmission(f.binding);
      f.env.AWS_LAMBDA_FUNCTION_VERSION = "8";
      await expect(f.client.bootstrap()).rejects.toThrow();
      expect(f.secrets()).toBe(1);
    } finally {
      await f.close();
    }
  });
  it("refuses a sealed or source-held original task through authenticated RPC", async () => {
    const f = await rpcFixture();
    try {
      await sql`UPDATE documents.resume_documents SET security_hold=true WHERE id=${input.identity.baseDocumentId}`;
      await expect(f.client.bootstrap()).rejects.toThrow("NativeResumeOwnerUnavailable");
      expect(await f.client.claimOriginalCompletion(reference(f.r))).toBe("unavailable");
      await sql`UPDATE documents.resume_documents SET security_hold=false WHERE id=${input.identity.baseDocumentId}`;
      await f.s.seal(input.identity.ownerUserId, input.identity.applicationId);
      await expect(f.client.checkAdmission(f.binding)).rejects.toThrow(
        "NativeResumeOwnerUnavailable",
      );
      expect(await f.client.claimOriginalCompletion(reference(f.r))).toBe("unavailable");
    } finally {
      await f.close();
    }
  });
  it("matches the existing Applications packet revision and exact resume context", async () => {
    const module = await import(
      fileURLToPath(new URL("../../applications/dist/src/packet-source.js", import.meta.url))
    );
    const job = await catalog.getActiveJob(input.application.canonicalJobId);
    if (!job) throw Error("SyntheticJobUnavailable");
    const company = job.company as { id: string; name: string };
    expect(input.application.jobRevision).toBe(
      module.jobRevisionHash({
        id: job.id,
        active: true,
        company: { id: company.id, name: company.name },
        title: job.title,
        locations: job.locations,
        department: job.department ?? null,
      }),
    );
    await store().reserve(input);
  });
  it("refuses changed posting text even when the packet's summary revision stays unchanged", async () => {
    await sql`UPDATE jobs.canonical_jobs SET description='Synthetic changed description'
      WHERE id=${input.application.canonicalJobId}`;
    await expect(store().reserve(input)).rejects.toThrow("NativeResumeGenerationUnavailable");
    expect(
      await sql`SELECT id FROM documents.native_resume_generations WHERE id=${input.identity.generationId}`,
    ).toHaveLength(0);
  });
  it("refuses changed company, title and locations at every admission", async () => {
    const s = store(),
      r = await s.reserve(input);
    await sql`UPDATE jobs.canonical_jobs SET title='Synthetic changed title'
      WHERE id=${input.application.canonicalJobId}`;
    await expect(s.claimLaunch(scope(r), config)).rejects.toThrow();
    const active = await catalog.getActiveJob(input.application.canonicalJobId);
    if (!active) throw Error("SyntheticJobUnavailable");
    input.application.jobRevision = bindings(active).jobRevision;
    input.identity.jobContextSha256 = bindings(active).jobContextSha256;
    await sql`UPDATE jobs.companies SET display_name='Synthetic changed company'
      WHERE id=(SELECT company_id FROM jobs.canonical_jobs WHERE id=${input.application.canonicalJobId})`;
    await expect(s.reserve(input)).rejects.toThrow();
    await sql`UPDATE jobs.canonical_jobs SET locations='["Synthetic changed location"]'::jsonb
      WHERE id=${input.application.canonicalJobId}`;
    await expect(s.reserve(input)).rejects.toThrow();
  });
  it("refuses withdrawn sources, expiry and terminal status", async () => {
    await sql`UPDATE jobs.job_sources SET withdrawn_at=last_verified_at WHERE job_id=${input.application.canonicalJobId}`;
    await expect(store().reserve(input)).rejects.toThrow();
    await sql`UPDATE jobs.job_sources SET withdrawn_at=NULL WHERE job_id=${input.application.canonicalJobId}`;
    await sql`UPDATE jobs.canonical_jobs SET expires_at=clock_timestamp()-interval '1 second' WHERE id=${input.application.canonicalJobId}`;
    await expect(store().reserve(input)).rejects.toThrow();
    await sql`UPDATE jobs.canonical_jobs SET expires_at=clock_timestamp()+interval '1 day',status='blocked' WHERE id=${input.application.canonicalJobId}`;
    await expect(store().reserve(input)).rejects.toThrow();
  });
  it("holds catalog revision and source withdrawal fences until its caller transaction ends", async () => {
    await sql.begin(async (tx) => {
      await ports.application(input.application, tx as unknown as NativeResumeOwnerQuery);
      await ports.job(
        input.application,
        input.identity.jobContextSha256,
        tx as unknown as NativeResumeOwnerQuery,
      );
      for (const change of ["title", "source", "company", "alias"] as const) {
        await expect(
          sql.begin(async (other) => {
            await other`SET LOCAL lock_timeout='150ms'`;
            if (change === "title")
              await other`UPDATE jobs.canonical_jobs SET title='Synthetic concurrent title' WHERE id=${input.application.canonicalJobId}`;
            else if (change === "source")
              await other`UPDATE jobs.job_sources SET withdrawn_at=last_verified_at WHERE job_id=${input.application.canonicalJobId}`;
            else if (change === "company")
              await other`UPDATE jobs.companies SET display_name='Synthetic concurrent company' WHERE id=(SELECT company_id FROM jobs.canonical_jobs WHERE id=${input.application.canonicalJobId})`;
            else
              await other`UPDATE jobs.duplicate_candidates SET fingerprint=fingerprint WHERE false`;
          }),
        ).rejects.toMatchObject({ code: "55P03" });
      }
    });
    await sql`UPDATE jobs.job_sources SET withdrawn_at=last_verified_at WHERE job_id=${input.application.canonicalJobId}`;
    await expect(store().reserve(input)).rejects.toThrow();
  });
  it("accepts active exact-member source evidence but refuses an alias as canonical intent", async () => {
    const alias = await catalog.recordObservation({
      provider: "greenhouse",
      provenance: "authorized_fixture",
      companyName: `Synthetic alias ${uuidv7()}`,
      title: "Other synthetic role",
      locations: ["Remote - US"],
      description: "Synthetic alias source.",
      sourceUrl: `https://jobs.example.test/${uuidv7()}`,
      observedAt: new Date(),
      atsTenant: `synthetic-${uuidv7()}`,
      externalJobId: "job-2",
      adapterVersion: "synthetic-v1",
    });
    const canonical = input.application.canonicalJobId;
    const [first, second] = [canonical, alias.job.id].sort();
    if (!first || !second) throw Error("SyntheticAliasUnavailable");
    await sql`INSERT INTO jobs.duplicate_candidates(job_id,candidate_job_id,classification,fingerprint,
      resolution,canonical_job_id,reviewed_at,reviewed_by,review_reason_code,resolution_version)
      VALUES (${first},${second},'exact','synthetic','exact',${canonical},clock_timestamp(),'synthetic','synthetic',1)`;
    await sql`UPDATE jobs.job_sources SET withdrawn_at=last_verified_at WHERE job_id=${canonical}`;
    expect((await catalog.getActiveJob(canonical))?.id).toBe(canonical);
    await store().reserve(input);
    await expect(
      sql.begin(async (tx) =>
        ports.job(
          { ...input.application, canonicalJobId: alias.job.id },
          input.identity.jobContextSha256,
          tx as unknown as NativeResumeOwnerQuery,
        ),
      ),
    ).rejects.toThrow("NativeResumeJobAdmissionUnavailable");
    await sql`UPDATE jobs.job_sources SET withdrawn_at=last_verified_at WHERE job_id=${alias.job.id}`;
    await expect(store().reserve(input)).rejects.toThrow();
  });
  it("withholds original ready material after source withdrawal without renewing completion", async () => {
    const { s, r } = await bound(),
      ref = reference(r);
    expect(await s.claimOriginalCompletion(scope(r), ref)).toBe("claimed");
    await s.publishReady(scope(r), ref);
    expect(await s.readAllocation(ref)).toBe(r.allocationId);
    await sql`UPDATE jobs.job_sources SET withdrawn_at=last_verified_at WHERE job_id=${input.application.canonicalJobId}`;
    await expect(s.readAllocation(ref)).rejects.toThrow("NativeResumeGenerationUnavailable");
    expect(await s.claimOriginalCompletion(scope(r), ref)).toBe("unavailable");
    const [record] =
      await sql`SELECT completed_at_ms::text AS completed, expires_at_ms::text AS expires
      FROM documents.native_resume_generations WHERE id=${input.identity.generationId}`;
    expect(record).toEqual({
      completed: String(ref.completedAtMs),
      expires: String(ref.expiresAtMs),
    });
  });
  beforeAll(async () => {
    const inherited = Object.fromEntries(
      Object.entries(process.env).filter(([key]) =>
        /^(?:path|systemroot|windir|temp|tmp|pathext|comspec|userprofile)$/iu.test(key),
      ),
    );
    for (const path of [
      "../../profile/dist/src/migrate.js",
      "../../applications/dist/src/migrate.js",
      "../../jobs/dist/src/migrate.js",
      "../dist/src/migrate.js",
    ])
      for (let replay = 0; replay < 2; replay++)
        await promisify(execFile)(
          process.execPath,
          [fileURLToPath(new URL(path, import.meta.url))],
          { env: { ...inherited, DATABASE_URL: url } },
        );
    const ownerPorts = await import(
      fileURLToPath(
        new URL("../../../workflows/dist/src/native-resume-owner-ports.js", import.meta.url),
      )
    );
    ports = ownerPorts.createNativeResumeGenerationOwnerPorts(() => true);
    const jobs = await import(
      fileURLToPath(new URL("../../jobs/dist/src/persistence/catalog.js", import.meta.url))
    );
    catalog = new jobs.PostgresJobCatalog(sql, {
      searchCursorKeys: { active: { id: "synthetic-v1", key: Buffer.alloc(32, 1) } },
    });
    const jobOwner = await import(
      fileURLToPath(new URL("../../jobs/dist/src/native-resume-admission.js", import.meta.url))
    );
    bindings = jobOwner.nativeResumeJobBindings;
    const ordinary = await import(
      fileURLToPath(
        new URL("../../applications/dist/src/native-material-admission.js", import.meta.url),
      )
    );
    admitAnyApplication = ordinary.lockNativeMaterialApplicationAdmission;
  }, 60000);
  beforeEach(async () => {
    task = `arn:aws:ecs:us-east-2:123456789012:task/synthetic-resume/${uuidv7().replaceAll("-", "")}`;
    const owner = uuidv7(),
      app = uuidv7(),
      base = uuidv7(),
      packet = uuidv7();
    const observed = await catalog.recordObservation({
      provider: "greenhouse",
      provenance: "authorized_fixture",
      companyName: `Synthetic ${app}`,
      title: "Software Engineer",
      locations: ["Remote - US"],
      description: "Synthetic resume ledger job context.",
      sourceUrl: `https://jobs.example.test/${app}`,
      observedAt: new Date(),
      atsTenant: `synthetic-${app}`,
      externalJobId: "job-1",
      adapterVersion: "synthetic-v1",
    });
    const job = observed.job.id;
    const active = await catalog.getActiveJob(job);
    if (!active) throw Error("SyntheticJobUnavailable");
    const current = bindings(active);
    input = {
      identity: {
        generationId: uuidv7(),
        ownerUserId: owner,
        applicationId: app,
        version: 1,
        baseDocumentId: base,
        baseVersion: 1,
        baseSha256: "a".repeat(64),
        jobContextSha256: current.jobContextSha256,
      },
      application: {
        ownerUserId: owner,
        applicationId: app,
        canonicalJobId: job,
        expectedRevision: 2,
        packetId: packet,
        packetHash: "e".repeat(64),
        jobRevision: current.jobRevision,
      },
      normalizedSha256: "b".repeat(64),
      previousEpochId: null,
      deployment: {
        clusterArn: "arn:aws:ecs:us-east-2:123456789012:cluster/synthetic-resume",
        taskDefinitionArn: "arn:aws:ecs:us-east-2:123456789012:task-definition/synthetic-resume:1",
        containerName: "synthetic",
      },
    };
    const applications = await import(
      fileURLToPath(new URL("../../applications/dist/src/index.js", import.meta.url))
    );
    input.application.packetHash = applications.computePacketHash({
      userId: input.identity.ownerUserId,
      applicationId: input.identity.applicationId,
      canonicalJobId: input.application.canonicalJobId,
      version: 1,
      jobRevision: input.application.jobRevision,
      form: null,
      fields: [],
      artifactHashes: {},
    });
    await sql.begin(async (tx) => {
      await tx`INSERT INTO identity.users(id) VALUES (${owner})`;
      await tx`INSERT INTO applications.applications(id,owner_user_id,canonical_job_id,status,revision,created_at,updated_at) VALUES (${app},${owner},${job},'review_required',1,clock_timestamp(),clock_timestamp())`;
      await tx`INSERT INTO applications.packets(id,application_id,owner_user_id,version,packet_hash,job_revision,fields,created_at) VALUES (${packet},${app},${owner},1,${input.application.packetHash},${input.application.jobRevision},'[]'::jsonb,clock_timestamp())`;
      await tx`UPDATE applications.applications SET current_packet_id=${packet},revision=2 WHERE id=${app}`;
      await tx`INSERT INTO documents.resume_documents(id,user_id,file_name,media_type,size_bytes,sha256,source_object_key,status,parser_version,normalized_object_key,normalized_object_version,normalized_sha256,page_count,character_count)
        VALUES (${base},${owner},'synthetic.pdf','application/pdf',625,${input.identity.baseSha256},${`quarantine/${base}/source`},'parsed','parser-1',${`normalized/${base}/source/parser-1/resume.json`},'synthetic-v1',${input.normalizedSha256},1,100)`;
    });
  });
  afterAll(async () => {
    await sql.end();
  });
  async function queuedResumeFixture() {
    const applications = await import(
      fileURLToPath(new URL("../../applications/dist/src/index.js", import.meta.url))
    );
    const requests = await import(
      fileURLToPath(
        new URL("../../applications/dist/src/native-resume-request-store.js", import.meta.url),
      )
    );
    const synthetic = await import(
      new URL("../../../../scripts/tests/d2-recovery/restricted-packets.mjs", import.meta.url).href
    );
    const protection = synthetic.createSyntheticPacketProtection();
    const applicationStore = new applications.PostgresApplicationStore(sql, () => new Date(), {
      definitions: applications.defaultFieldDefinitions(),
      restrictedPackets: protection.options,
      nativeResumePreparationEnabled: () => true,
    });
    const command = {
      ownerUserId: input.identity.ownerUserId,
      applicationId: input.identity.applicationId,
      expectedRevision: 2,
      idempotencyKey: `resume-${uuidv7()}`,
      packet: {
        jobRevision: input.application.jobRevision,
        form: null,
        fields: [],
        artifactHashes: {},
      },
    };
    return {
      applicationStore,
      command,
      protection,
      requests: new requests.PostgresNativeResumeRequestStore(sql, () => true),
    };
  }
  it("rotates concurrent execution observations and fences stale or duplicate terminal acknowledgements", async () => {
    const f = await queuedResumeFixture();
    const target = `arn:aws:lambda:us-east-2:123456789012:function:observation-${uuidv7()}:9`;
    try {
      for (let n = 0; n < 3; n++) {
        const created = await f.applicationStore.createPacket({
          ...f.command,
          expectedRevision: 2 + n,
          idempotencyKey: `observation-${uuidv7()}`,
        });
        const [event] =
          await sql`SELECT id FROM applications.outbox WHERE application_id=${input.identity.applicationId} AND resume_packet_id=${created.view.currentPacket.id} AND event_type='application.resume-preparation.requested.v1'`;
        if (!event) throw Error("SyntheticResumeObservationRequestMissing");
        const claim = await f.requests.claim(event.id, target);
        expect(claim).not.toBeNull();
        expect(
          await f.requests.started(
            claim,
            `${target}/durable-execution/resume-${event.id}/original`,
          ),
        ).toBe(true);
      }
      const batches = await Promise.all([
        f.requests.claimExecutionObservations([target]),
        f.requests.claimExecutionObservations([target]),
      ]);
      const claims = batches.flat();
      expect(claims).toHaveLength(3);
      expect(new Set(claims.map((c: { eventId: string }) => c.eventId)).size).toBe(3);
      expect(await f.requests.claimExecutionObservations([target])).toEqual([]);
      const first = claims[0];
      expect(await f.requests.recordExecutionObservation(first, "FAILED")).toBe(true);
      await sql`UPDATE applications.outbox SET resume_execution_checked_at=clock_timestamp()-interval '6 minutes' WHERE id=${first.eventId}`;
      const [retry] = await f.requests.claimExecutionObservations([target]);
      expect(retry.terminalStatus).toBe("FAILED");
      expect(retry.inspectionToken).not.toBe(first.inspectionToken);
      expect(await f.requests.recordExecutionObservation(first, "FAILED", true)).toBe(false);
      expect(await f.requests.recordExecutionObservation(retry, "SUCCEEDED")).toBe(false);
      expect(await f.requests.recordExecutionObservation(retry, "FAILED", true)).toBe(true);
      expect(await f.requests.recordExecutionObservation(retry, "FAILED", true)).toBe(true);
      await expect(
        sql`UPDATE applications.outbox SET resume_execution_terminal_status=NULL WHERE id=${first.eventId}`,
      ).rejects.toThrow();
      await expect(
        sql`UPDATE applications.outbox SET resume_execution_notified_at=NULL WHERE id=${first.eventId}`,
      ).rejects.toThrow();
      await expect(
        sql`UPDATE applications.outbox SET status='pending' WHERE id=${first.eventId}`,
      ).rejects.toThrow("terminal state is immutable");
      await expect(
        sql`UPDATE applications.outbox SET resume_execution_arn=resume_execution_arn || '-changed' WHERE id=${first.eventId}`,
      ).rejects.toThrow();
      await expect(
        sql`UPDATE applications.outbox SET attempt_count=attempt_count+1 WHERE id=${first.eventId}`,
      ).rejects.toThrow("terminal state is immutable");
      for (const claim of claims.slice(1))
        expect(await f.requests.recordExecutionObservation(claim, "SUCCEEDED")).toBe(true);
      await sql`UPDATE applications.outbox SET resume_execution_checked_at=clock_timestamp()-interval '6 minutes' WHERE resume_workflow_arn=${target}`;
      expect(await f.requests.claimExecutionObservations([target])).toEqual([]);
      expect(
        (await f.requests.executionReceipts(target)).every(
          (r: { dispatchResult: string }) => r.dispatchResult === "started",
        ),
      ).toBe(true);
    } finally {
      f.protection.destroy();
    }
  });
  it("queues one original resume with the Prepare packet and dispatches its captured source", async () => {
    const f = await queuedResumeFixture();
    try {
      const created = await f.applicationStore.createPacket(f.command);
      expect(created.view.application.revision).toBe(3);
      expect((await f.applicationStore.createPacket(f.command)).replayed).toBe(true);
      const rows = await sql`SELECT id,resume_packet_id,payload FROM applications.outbox
        WHERE application_id=${input.identity.applicationId} AND event_type='application.resume-preparation.requested.v1'`;
      expect(rows).toHaveLength(1);
      const event = rows[0];
      expect(event?.resume_packet_id).toBe(created.view.currentPacket.id);
      expect(Object.keys(event?.payload).sort()).toEqual([
        "applicationId",
        "revision",
        "status",
        "userId",
      ]);
      expect(await f.requests.pending()).toContain(event?.id);
      const dispatchModule = await import(
        fileURLToPath(
          new URL("../../../workflows/dist/src/native-resume-request-dispatch.js", import.meta.url),
        )
      );
      const target = "arn:aws:lambda:us-east-2:123456789012:function:synthetic-resume-durable:9";
      const calls: unknown[] = [];
      const dispatch = dispatchModule.createNativeResumeRequestDispatcher({
        requests: f.requests,
        generations: store(),
        deployment: input.deployment,
        workflowArn: target,
        jobContext: async () => input.identity.jobContextSha256,
        enabled: () => true,
        invoker: {
          send: async (command: InvokeCommand) => {
            if (!(command.input.Payload instanceof Uint8Array)) throw Error("ExpectedBytePayload");
            const payload = JSON.parse(new TextDecoder().decode(command.input.Payload));
            calls.push(payload);
            expect(command.input).toMatchObject({
              FunctionName: target,
              InvocationType: "Event",
              DurableExecutionName: `resume-${event?.id}`,
            });
            expect(payload.reservation.identity).toMatchObject({
              generationId: event?.id,
              baseDocumentId: input.identity.baseDocumentId,
            });
            expect(payload.reservation.application).toMatchObject({
              packetId: created.view.currentPacket.id,
              expectedRevision: 3,
            });
            return {
              StatusCode: 202,
              DurableExecutionArn: `${target}/durable-execution/resume-${event?.id}/synthetic`,
            };
          },
        },
      });
      expect(await dispatch(event?.id)).toBe("started");
      expect(await dispatch(event?.id)).toBe("unavailable");
      expect(calls).toHaveLength(1);
      const [receipt] =
        await sql`SELECT status,resume_workflow_arn,resume_execution_arn,resume_dispatch_result FROM applications.outbox WHERE id=${event?.id}`;
      expect(receipt).toEqual({
        status: "published",
        resume_workflow_arn: target,
        resume_execution_arn: `${target}/durable-execution/resume-${event?.id}/synthetic`,
        resume_dispatch_result: "started",
      });
      const originalReceipts = await f.requests.executionReceipts(target);
      expect(originalReceipts).toContainEqual({
        eventId: event?.id,
        workflowArn: target,
        executionArn: receipt?.resume_execution_arn,
        dispatchResult: "started",
      });
      expect(await f.requests.executionReceipts(target, event?.id)).not.toContainEqual(
        originalReceipts.find((r: { eventId: string }) => r.eventId === event?.id),
      );
      expect(await f.requests.executionReceipts(target.replace(":9", ":10"))).toEqual([]);
      await expect(
        sql`UPDATE applications.outbox SET resume_execution_arn=${`${target}/durable-execution/resume-${event?.id}/replacement`} WHERE id=${event?.id}`,
      ).rejects.toThrow();
      await sql`UPDATE identity.users SET account_state='quarantined',quarantined_at=clock_timestamp() WHERE id=${input.identity.ownerUserId}`;
      expect(await f.requests.executionReceipts(target)).toEqual(originalReceipts);
      const observerModule = await import(
        new URL(
          "../../../workflows/dist/src/native-resume-task-observer-lambda.js",
          import.meta.url,
        ).href
      );
      const inspection = observerModule.createNativeResumeTaskObserverRuntime(
        url,
        {
          target: "arn:aws:lambda:us-east-2:123456789012:function:synthetic-observer:1",
          secretId: "synthetic-unused",
          inspectionArns: [target],
          task: nativeTaskLaunchConfiguration({
            ...input.deployment,
            image: `123456789012.dkr.ecr.us-east-2.amazonaws.com/synthetic-resume@sha256:${"a".repeat(64)}`,
            executionRoleArn: "arn:aws:iam::123456789012:role/synthetic-execution",
            taskRoleArn: "arn:aws:iam::123456789012:role/synthetic-resume",
            cpu: "256",
            memory: "512",
            subnets: ["subnet-12345678901234567"],
            securityGroups: ["sg-12345678901234567"],
            assignPublicIp: "ENABLED",
          }),
        },
        () => true,
        {
          send: async (command: { input: unknown }) => {
            expect(command.input).toEqual({
              DurableExecutionArn: receipt?.resume_execution_arn,
              IncludeExecutionData: false,
            });
            return {
              ExecutionDataIncluded: false,
              DurableExecutionArn: receipt?.resume_execution_arn,
              FunctionArn: target.slice(0, -2),
              Version: "9",
              DurableExecutionName: `resume-${event?.id}`,
              Status: "FAILED",
              StartTimestamp: new Date(1000),
              EndTimestamp: new Date(2000),
            };
          },
        },
      );
      try {
        expect(await inspection.inspectExecutions(target, null)).toMatchObject({
          schemaVersion: 1,
          results: [
            { eventId: event?.id, executionArn: receipt?.resume_execution_arn, status: "FAILED" },
          ],
        });
        await expect(
          inspection.inspectExecutions(target.replace(":9", ":10"), null),
        ).rejects.toThrow();
      } finally {
        await inspection.close();
      }

      expect(await f.requests.pending()).not.toContain(event?.id);
    } finally {
      f.protection.destroy();
    }
  });
  it("distinguishes absent-source delivery from unknown execution receipts and rejects forged bindings", async () => {
    const f = await queuedResumeFixture();
    try {
      await f.applicationStore.createPacket(f.command);
      const [event] =
        await sql`SELECT id FROM applications.outbox WHERE application_id=${input.identity.applicationId}
        AND event_type='application.resume-preparation.requested.v1'`;
      const target = "arn:aws:lambda:us-east-2:123456789012:function:synthetic-recovery:9";
      const claim = await f.requests.claim(event?.id, target);
      expect(claim).not.toBeNull();
      if (!claim) throw Error("SyntheticClaimMissing");
      expect(await f.requests.executionReceipts(target)).toEqual([
        { eventId: event?.id, workflowArn: target, executionArn: null, dispatchResult: null },
      ]);
      await expect(
        sql`UPDATE applications.outbox SET resume_execution_arn='forged' WHERE id=${event?.id}`,
      ).rejects.toThrow();
      await expect(
        f.requests.started(claim, `${target}/durable-execution/resume-${uuidv7()}/foreign`),
      ).rejects.toThrow();
      expect(await f.requests.withoutResume(claim)).toBe(true);
      expect(await f.requests.executionReceipts(target, null, 1)).toEqual([
        {
          eventId: event?.id,
          workflowArn: target,
          executionArn: null,
          dispatchResult: "no_resume",
        },
      ]);
      await expect(f.requests.executionReceipts(target, null, 26)).rejects.toThrow();
      await expect(f.requests.executionReceipts(target.replace(":9", ":live"))).rejects.toThrow();
      await expect(f.requests.executionReceipts(target, "invalid")).rejects.toThrow();
    } finally {
      f.protection.destroy();
    }
  });
  it("rolls back the packet and idempotency receipt when its resume request cannot be queued", async () => {
    const f = await queuedResumeFixture();
    await sql.unsafe(
      `CREATE FUNCTION applications.synthetic_resume_queue_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event_type='application.resume-preparation.requested.v1' THEN RAISE EXCEPTION 'SyntheticQueueFailure'; END IF; RETURN NEW; END $$`,
    );
    await sql.unsafe(
      `CREATE TRIGGER synthetic_resume_queue_failure BEFORE INSERT ON applications.outbox FOR EACH ROW EXECUTE FUNCTION applications.synthetic_resume_queue_failure()`,
    );
    try {
      await expect(f.applicationStore.createPacket(f.command)).rejects.toThrow();
      const [row] =
        await sql`SELECT revision,(SELECT count(*)::int FROM applications.packets WHERE application_id=${input.identity.applicationId}) AS packets,
        (SELECT count(*)::int FROM applications.command_receipts WHERE owner_user_id=${input.identity.ownerUserId}) AS receipts
        FROM applications.applications WHERE id=${input.identity.applicationId}`;
      expect(Number(row?.revision)).toBe(2);
      expect(row?.packets).toBe(1);
      expect(row?.receipts).toBe(0);
    } finally {
      await sql.unsafe(`DROP TRIGGER synthetic_resume_queue_failure ON applications.outbox`);
      await sql.unsafe(`DROP FUNCTION applications.synthetic_resume_queue_failure()`);
      f.protection.destroy();
    }
  });
  it.each([false, true])(
    "runs the actual scheduled SQL/Jobs dispatcher with held source=%s",
    async (held) => {
      const f = await queuedResumeFixture();
      let runtime: { close(): Promise<void> } | undefined;
      try {
        await f.applicationStore.createPacket(f.command);
        if (held)
          await sql`UPDATE documents.resume_documents SET security_hold=true WHERE id=${input.identity.baseDocumentId}`;
        const [event] =
          await sql`SELECT id FROM applications.outbox WHERE application_id=${input.identity.applicationId}
        AND event_type='application.resume-preparation.requested.v1'`;
        const module = await import(
          fileURLToPath(
            new URL(
              "../../../workflows/dist/src/native-resume-request-dispatch-lambda.js",
              import.meta.url,
            ),
          )
        );
        const target = "arn:aws:lambda:us-east-2:123456789012:function:synthetic-resume-durable:9";
        let calls = 0;
        const running = module.createNativeResumeRequestDispatchRuntime(
          url,
          {
            target: "arn:aws:lambda:us-east-2:123456789012:function:synthetic-resume-dispatch:1",
            secretId: "synthetic-unused",
            workflowArn: target,
            deployment: input.deployment,
          },
          () => true,
          {
            send: async (command: InvokeCommand) => {
              calls++;
              expect(command.input.DurableExecutionName).toBe(`resume-${event?.id}`);
              return {
                StatusCode: 202,
                DurableExecutionArn: `${target}/durable-execution/resume-${event?.id}/synthetic`,
              };
            },
          },
        );
        runtime = running;
        expect(await running.run()).toEqual({
          schemaVersion: 1,
          examined: 1,
          started: held ? 0 : 1,
          noResume: held ? 1 : 0,
          coverLetterActive: 0,
          pending: 0,
          deliveryFailed: 0,
        });
        expect(calls).toBe(held ? 0 : 1);
        expect(await running.run()).toEqual({
          schemaVersion: 1,
          examined: 0,
          started: 0,
          noResume: 0,
          coverLetterActive: 0,
          pending: 0,
          deliveryFailed: 0,
        });
        const [result] = await sql`SELECT status FROM applications.outbox WHERE id=${event?.id}`;
        expect(result?.status).toBe("published");
      } finally {
        await runtime?.close();
        f.protection.destroy();
      }
    },
  );
  it("closes only expired fifth deliveries, including stale packets, without changing task state", async () => {
    const f = await queuedResumeFixture();
    try {
      const target = "arn:aws:lambda:us-east-2:123456789012:function:synthetic-resume-durable:9";
      const ids: string[] = [];
      for (const [index, [attempt, expired, native]] of (
        [
          [5, true, true],
          [5, true, true],
          [5, false, true],
          [4, true, true],
          [5, true, false],
        ] as const
      ).entries()) {
        const id = uuidv7();
        ids.push(id);
        const revision = 100 + index;
        const event = native
          ? "application.resume-preparation.requested.v1"
          : "application.status_changed.v1";
        await sql`INSERT INTO applications.outbox
          (id,application_id,owner_user_id,application_revision,event_type,subject,payload,
           occurred_at,available_at,status,claim_token,lease_expires_at,attempt_count,resume_packet_id,resume_workflow_arn)
          VALUES (${id},${input.identity.applicationId},${input.identity.ownerUserId},${revision},${event},
           ${`application/${input.identity.applicationId}`},${sql.json({
             applicationId: input.identity.applicationId,
             userId: input.identity.ownerUserId,
             revision,
             status: "review_required",
           })},
           clock_timestamp()-interval '2 minutes',clock_timestamp()-interval '2 minutes','processing',${uuidv7()},
           clock_timestamp()+${expired ? -1 : 60}*interval '1 second',${attempt},
           ${native ? input.application.packetId : null},${native ? target : null})`;
      }
      const winners = await Promise.all([
        f.requests.failExpiredDeliveries(1),
        f.requests.failExpiredDeliveries(1),
      ]);
      expect(winners.reduce((sum, count) => sum + count, 0)).toBe(2);
      expect(await f.requests.failExpiredDeliveries()).toBe(0);
      const rows =
        await sql`SELECT id,status,last_error_code,claim_token,lease_expires_at,resume_workflow_arn
        FROM applications.outbox WHERE id IN ${sql(ids)}`;
      for (const [index, id] of ids.entries()) {
        const row = rows.find((row) => row.id === id);
        if (index < 2)
          expect(row).toMatchObject({
            status: "failed",
            last_error_code: "lease_expired",
            claim_token: null,
            lease_expires_at: null,
            resume_workflow_arn: target,
          });
        else expect(row?.status).toBe("processing");
      }
      await expect(f.requests.failExpiredDeliveries(0)).rejects.toThrow(
        "NativeResumeRequestUnavailable",
      );
    } finally {
      f.protection.destroy();
    }
  });

  it("grants one concurrent dispatch lease and rejects changing its original packet or workflow", async () => {
    const f = await queuedResumeFixture();
    try {
      await f.applicationStore.createPacket(f.command);
      const [event] =
        await sql`SELECT id FROM applications.outbox WHERE application_id=${input.identity.applicationId}
        AND event_type='application.resume-preparation.requested.v1'`;
      const target = "arn:aws:lambda:us-east-2:123456789012:function:synthetic-resume-durable:9";
      const claims = await Promise.all([
        f.requests.claim(event?.id, target),
        f.requests.claim(event?.id, target),
      ]);
      expect(claims.filter(Boolean)).toHaveLength(1);
      await expect(
        sql`UPDATE applications.outbox SET resume_workflow_arn=${target.replace(":9", ":10")},attempt_count=attempt_count+1 WHERE id=${event?.id}`,
      ).rejects.toMatchObject({ code: "55000" });
      await expect(
        sql`UPDATE applications.outbox SET resume_packet_id=${input.application.packetId},attempt_count=attempt_count+1 WHERE id=${event?.id}`,
      ).rejects.toMatchObject({ code: "55000" });
    } finally {
      f.protection.destroy();
    }
  });

  async function preparationFixture(
    afterProof?: () => Promise<void>,
    launchBehavior: "normal" | "lost_ack" | "wrong_image" = "normal",
  ) {
    const applications = await import(
      fileURLToPath(new URL("../../applications/dist/src/index.js", import.meta.url))
    );
    const ownerPorts = await import(
      fileURLToPath(
        new URL("../../../workflows/dist/src/native-resume-owner-ports.js", import.meta.url),
      )
    );
    const preparationModule = await import(
      fileURLToPath(
        new URL("../../../workflows/dist/src/native-resume-preparation.js", import.meta.url),
      )
    );
    const authority = ownerPorts.createNativeResumePacketAuthority(() => true);
    const applicationStore = new applications.PostgresApplicationStore(sql, () => new Date(), {
      definitions: applications.defaultFieldDefinitions(),
      nativeResumeMaterials: {
        ...authority,
        lockReady: async (
          intent: NativeResumeReservation["application"],
          ref: TemporaryMaterialReference,
          query: NativeResumeOwnerQuery,
        ) => {
          await authority.lockReady(intent, ref, query);
          await afterProof?.();
        },
      },
    });
    const generations = store();
    const configuration = {
      ...input.deployment,
      image: `123456789012.dkr.ecr.us-east-2.amazonaws.com/synthetic-resume@sha256:${"c".repeat(64)}`,
      executionRoleArn: "arn:aws:iam::123456789012:role/synthetic-execution",
      taskRoleArn: "arn:aws:iam::123456789012:role/synthetic-resume",
      cpu: "256" as const,
      memory: "512" as const,
      subnets: ["subnet-12345678901234567"],
      securityGroups: ["sg-12345678901234567"],
      assignPublicIp: "ENABLED" as const,
    };
    let runs = 0;
    const launchOptions: Parameters<typeof createNativeResumeTaskLaunch>[0] = {
      registry: generations,
      configuration,
      enabled: () => true,
      launchEnabled: () => true,
      testClient: {
        send: async (command) => {
          if (command instanceof DescribeTaskDefinitionCommand)
            return {
              taskDefinition: {
                taskDefinitionArn: configuration.taskDefinitionArn,
                status: "ACTIVE",
                networkMode: "awsvpc",
                requiresCompatibilities: ["FARGATE"],
                runtimePlatform: { operatingSystemFamily: "LINUX", cpuArchitecture: "X86_64" },
                cpu: configuration.cpu,
                memory: configuration.memory,
                executionRoleArn: configuration.executionRoleArn,
                taskRoleArn: configuration.taskRoleArn,
                containerDefinitions: [
                  {
                    name: configuration.containerName,
                    image: configuration.image,
                    essential: true,
                    readonlyRootFilesystem: true,
                    user: "65532:65532",
                    workingDirectory: "/materials",
                    entryPoint: ["/usr/local/bin/node"],
                    command: [
                      launchBehavior === "wrong_image"
                        ? "native-material/main.mjs"
                        : "native-resume/main.mjs",
                    ],
                    linuxParameters: { initProcessEnabled: true, capabilities: { drop: ["ALL"] } },
                    ulimits: [{ name: "core", softLimit: 0, hardLimit: 0 }],
                  },
                ],
              },
            };
          if (!(command instanceof RunTaskCommand)) throw Error("UnexpectedSyntheticEcsCommand");
          expect(command.input).not.toHaveProperty("propagateTags");
          runs++;
          if (launchBehavior === "lost_ack") throw Error("SyntheticLostRunTaskAck");
          expect(
            command.input.overrides?.containerOverrides?.[0]?.environment?.map(
              (entry) => entry.name,
            ),
          ).toEqual([
            "NATIVE_MATERIAL_ALLOCATION_ID",
            "NATIVE_MATERIAL_OWNER_USER_ID",
            "NATIVE_MATERIAL_APPLICATION_ID",
            "NATIVE_MATERIAL_GENERATION_ID",
            "NATIVE_MATERIAL_EPOCH_ID",
            "NATIVE_RESUME_CONFIGURATION_SHA256",
          ]);
          return {
            tasks: [
              {
                taskArn: task,
                clusterArn: configuration.clusterArn,
                taskDefinitionArn: configuration.taskDefinitionArn,
                startedBy: command.input.startedBy,
                launchType: "FARGATE",
                platformVersion: "1.4.0",
                enableExecuteCommand: false,
                lastStatus: "PENDING",
                containers: [{ name: configuration.containerName, taskArn: task }],
                overrides: command.input.overrides,
              },
            ],
            failures: [],
          };
        },
      },
    };
    const launcher = createNativeResumeTaskLaunch(launchOptions);
    const preparation = preparationModule.createNativeResumePreparation({
      generations,
      launcher,
      applications: applicationStore,
      enabled: () => true,
    });
    return {
      preparation,
      generations,
      launcher,
      applicationStore,
      applications,
      configuration,
      testClient: launchOptions.testClient,
      runs: () => runs,
    };
  }
  it("runs queued Prepare through the actual local durable SDK, owning SQL launch and ready attachment", async () => {
    const queued = await queuedResumeFixture();
    const requireWorkflow = createRequire(
      new URL("../../../workflows/package.json", import.meta.url),
    );
    const { LocalDurableTestRunner, ExecutionStatus } = await import(
      requireWorkflow.resolve("@aws/durable-execution-sdk-js-testing")
    );
    await LocalDurableTestRunner.setupTestEnvironment({ skipTime: true });
    try {
      const created = await queued.applicationStore.createPacket(queued.command);
      const [event] =
        await sql`SELECT id FROM applications.outbox WHERE application_id=${input.identity.applicationId}
        AND event_type='application.resume-preparation.requested.v1'`;
      const dispatchModule = await import(
        fileURLToPath(
          new URL("../../../workflows/dist/src/native-resume-request-dispatch.js", import.meta.url),
        )
      );
      const durableModule = await import(
        fileURLToPath(
          new URL(
            "../../../workflows/dist/src/native-resume-preparation-durable.js",
            import.meta.url,
          ),
        )
      );
      const f = await preparationFixture();
      const target = "arn:aws:lambda:us-east-2:123456789012:function:synthetic-resume-durable:9";
      const control = "arn:aws:lambda:us-east-2:123456789012:function:synthetic-resume-control:3";
      let polls = 0;
      const failures: string[] = [];
      const runner = new LocalDurableTestRunner({
        handlerFunction: durableModule.createNativeResumePreparationDurableHandler(control),
      });
      runner.registerFunction(
        control,
        async (request: {
          action: string;
          reservation: NativeResumeReservation;
          scope: NativeResumeGenerationScope;
        }) => {
          try {
            if (request.action === "start")
              return {
                schemaVersion: 1,
                request,
                outcome: "reserved",
                scope: await f.preparation.start(request.reservation),
                packet: null,
              };
            polls++;
            if (polls === 2) {
              const row = await f.generations.readLaunch(
                request.scope,
                f.launcher.configurationSha256,
              );
              // Durable skip-time advances Date.now; readiness must use the owning SQL clock.
              const [clock] =
                await sql`SELECT floor(extract(epoch FROM clock_timestamp())*1000)::text AS now`;
              const ref = reference(row, Number(clock?.now));
              expect(await f.generations.claimOriginalCompletion(request.scope, ref)).toBe(
                "claimed",
              );
              await f.generations.publishReady(request.scope, ref);
            }
            const result = await f.preparation.complete(request.scope);
            return {
              schemaVersion: 1,
              request,
              outcome: result.kind === "ready" ? "ready" : "pending",
              scope: request.scope,
              packet:
                result.kind === "ready" ? { id: result.packetId, revision: result.revision } : null,
            };
          } catch (error) {
            failures.push(String(error));
            throw error;
          }
        },
      );
      const dispatch = dispatchModule.createNativeResumeRequestDispatcher({
        requests: queued.requests,
        generations: f.generations,
        deployment: input.deployment,
        workflowArn: target,
        jobContext: async () => input.identity.jobContextSha256,
        enabled: () => true,
        invoker: {
          send: async (command: InvokeCommand) => {
            if (!(command.input.Payload instanceof Uint8Array)) throw Error("ExpectedPayload");
            const result = await runner.run({
              payload: JSON.parse(new TextDecoder().decode(command.input.Payload)),
            });
            expect(result.getStatus(), JSON.stringify(failures)).toBe(ExecutionStatus.SUCCEEDED);
            expect(result.getResult()).toMatchObject({ outcome: "ready", packet: { revision: 4 } });
            return {
              StatusCode: 202,
              DurableExecutionArn: `${target}/durable-execution/resume-${event?.id}/synthetic`,
            };
          },
        },
      });
      expect(await dispatch(event?.id)).toBe("started");
      expect(f.runs()).toBe(1);
      expect(polls).toBe(2);
      const view = await f.applicationStore.getApplication(
        input.identity.ownerUserId,
        input.identity.applicationId,
      );
      expect(view.currentPacket.id).not.toBe(created.view.currentPacket.id);
      expect(view.currentPacket.temporaryMaterials).toHaveLength(1);
      expect(view.currentPacket.fields).toContainEqual(
        expect.objectContaining({ fieldKey: "documents.resume", requiresReview: true }),
      );
      const [receipt] = await sql`SELECT status FROM applications.outbox WHERE id=${event?.id}`;
      expect(receipt?.status).toBe("published");
      expect(await dispatch(event?.id)).toBe("unavailable");
      expect(f.runs()).toBe(1);
    } finally {
      await LocalDurableTestRunner.teardownTestEnvironment();
      queued.protection.destroy();
    }
  }, 30000);

  it("captures route admission only for the current ready preparation and rechecks after address I/O", async () => {
    const f = await preparationFixture();
    const original = await f.preparation.start(input);
    await expect(
      f.generations.readRouteAdmission(original, f.launcher.configurationSha256),
    ).resolves.toBeNull();
    const row = await f.generations.readLaunch(original, f.launcher.configurationSha256),
      ref = reference(row);
    await f.generations.claimOriginalCompletion(original, ref);
    await f.generations.publishReady(original, ref);
    const ownerModule = await import(
      fileURLToPath(
        new URL("../../../workflows/dist/src/native-resume-route-owner.js", import.meta.url),
      )
    );
    let sealOnRead = false;
    const owner = ownerModule.createNativeResumeRouteOwner({
      generations: f.generations,
      configurationSha256: f.launcher.configurationSha256,
      route: { hostedZoneId: "ZSYNTHETIC123", baseHost: "resumes.example.com" },
      enabled: () => true,
      address: {
        read: async () => {
          if (sealOnRead) await f.generations.seal(original.ownerUserId, original.applicationId);
          return {
            allocationId: original.allocationId,
            taskArn: row.allocation?.taskArn,
            networkInterfaceId: "eni-0123456789abcdef0",
            publicIp: "54.0.0.1",
            expiresAtMs: ref.expiresAtMs,
          };
        },
      },
    });
    const captured = await owner.capture(original);
    expect(captured).toEqual({
      intent: {
        hostedZoneId: "ZSYNTHETIC123",
        baseHost: "resumes.example.com",
        allocationId: original.allocationId,
        publicIp: "54.0.0.1",
      },
      expiresAtMs: ref.expiresAtMs,
    });
    expect(await owner.admit(original, captured)).toBe(true);
    expect(
      await owner.admit(original, {
        ...captured,
        intent: { ...captured.intent, publicIp: "54.0.0.2" },
      }),
    ).toBe(false);
    const [packets] =
      await sql`SELECT count(*)::int AS count FROM applications.packets WHERE application_id=${original.applicationId}`;
    expect(packets?.count).toBe(1);
    sealOnRead = true;
    await expect(owner.capture(original)).rejects.toThrow("NativeResumeRouteOwnerUnavailable");
    await expect(
      f.generations.readLaunch(original, f.launcher.configurationSha256),
    ).resolves.toMatchObject({ state: "bound" });
  });
  it.each(["job", "hold", "revision", "quarantine", "foreign scope"])(
    "refuses route admission after %s changes",
    async (change) => {
      const f = await preparationFixture();
      const original = await f.preparation.start(input);
      const row = await f.generations.readLaunch(original, f.launcher.configurationSha256),
        ref = reference(row);
      await f.generations.claimOriginalCompletion(original, ref);
      await f.generations.publishReady(original, ref);
      if (change === "job")
        await sql`UPDATE jobs.canonical_jobs SET description='Synthetic changed job' WHERE id=${input.application.canonicalJobId}`;
      if (change === "hold")
        await sql`UPDATE documents.resume_documents SET security_hold=true WHERE id=${input.identity.baseDocumentId}`;
      if (change === "revision")
        await sql`UPDATE applications.applications SET revision=revision+1 WHERE id=${original.applicationId}`;
      if (change === "quarantine")
        await sql`UPDATE identity.users SET account_state='quarantined',quarantined_at=clock_timestamp() WHERE id=${original.ownerUserId}`;
      await expect(
        f.generations.readRouteAdmission(
          change === "foreign scope" ? { ...original, ownerUserId: uuidv7() } : original,
          f.launcher.configurationSha256,
        ),
      ).rejects.toThrow();
    },
  );
  it("connects the compiled route owner control to real SQL, exact task address, admission and attachment", async () => {
    const f = await preparationFixture();
    const original = await f.preparation.start(input);
    const row = await f.generations.readLaunch(original, f.launcher.configurationSha256),
      ref = reference(row);
    await f.generations.claimOriginalCompletion(original, ref);
    await f.generations.publishReady(original, ref);
    const module = await import(
      fileURLToPath(
        new URL(
          "../../../workflows/dist/src/native-resume-preparation-control-lambda.js",
          import.meta.url,
        ),
      )
    );
    const c = f.configuration,
      eni = "eni-0123456789abcdef0",
      privateIp = "10.0.1.5";
    const runtime = module.createNativeResumePreparationControlRuntime(
      url,
      {
        target: "arn:aws:lambda:us-east-2:123456789012:function:native-resume-preparation:9",
        secretId: "arn:aws:secretsmanager:us-east-2:123456789012:secret:synthetic-resume",
        task: c,
        route: { hostedZoneId: "ZSYNTHETIC123", baseHost: "resumes.example.com" },
      },
      () => true,
      () => false,
      undefined,
      {
        ecs: {
          send: async () => ({
            tasks: [
              {
                taskArn: task,
                clusterArn: c.clusterArn,
                taskDefinitionArn: c.taskDefinitionArn,
                startedBy: original.allocationId,
                launchType: "FARGATE",
                platformVersion: "1.4.0",
                enableExecuteCommand: false,
                lastStatus: "RUNNING",
                desiredStatus: "RUNNING",
                overrides: {
                  containerOverrides: [
                    {
                      name: c.containerName,
                      environment: nativeResumeLaunchEnvironment(
                        original,
                        f.launcher.configurationSha256,
                      ),
                    },
                  ],
                },
                containers: [
                  {
                    name: c.containerName,
                    taskArn: task,
                    image: c.image,
                    imageDigest: c.image.split("@")[1],
                    lastStatus: "RUNNING",
                    networkInterfaces: [
                      { attachmentId: "synthetic-eni", privateIpv4Address: privateIp },
                    ],
                  },
                ],
                attachments: [
                  {
                    id: "synthetic-eni",
                    type: "ElasticNetworkInterface",
                    status: "ATTACHED",
                    details: [
                      { name: "networkInterfaceId", value: eni },
                      { name: "subnetId", value: c.subnets[0] },
                      { name: "privateIPv4Address", value: privateIp },
                    ],
                  },
                ],
              },
            ],
          }),
        },
        ec2: {
          send: async () => ({
            NetworkInterfaces: [
              {
                NetworkInterfaceId: eni,
                OwnerId: "123456789012",
                Status: "in-use",
                SubnetId: c.subnets[0],
                PrivateIpAddress: privateIp,
                Groups: c.securityGroups.map((GroupId) => ({ GroupId })),
                Association: { PublicIp: "54.0.0.1" },
              },
            ],
          }),
        },
      },
    );
    try {
      const captured = await runtime.run({
        schemaVersion: 1,
        action: "route_capture",
        scope: original,
      });
      expect(captured).toMatchObject({
        outcome: "route_captured",
        route: {
          intent: { allocationId: original.allocationId, publicIp: "54.0.0.1" },
          expiresAtMs: ref.expiresAtMs,
        },
      });
      await expect(
        runtime.run({
          schemaVersion: 1,
          action: "route_admit",
          scope: original,
          route: captured.route,
        }),
      ).resolves.toMatchObject({ outcome: "admitted" });
      await expect(
        runtime.run({ schemaVersion: 1, action: "complete", scope: original }),
      ).resolves.toMatchObject({ outcome: "ready", packet: { revision: 3 } });
      await expect(
        runtime.run({ schemaVersion: 1, action: "route_retired", scope: original }),
      ).resolves.toMatchObject({ outcome: "pending" });
      // Original admission has changed after attachment; retirement observation remains valid.
      await expect(
        runtime.run({
          schemaVersion: 1,
          action: "route_admit",
          scope: original,
          route: captured.route,
        }),
      ).rejects.toThrow();
    } finally {
      await runtime.close();
    }
  });
  it("connects original launch, verified-ready packet attachment and current resume location", async () => {
    const f = await preparationFixture();
    const original = await f.preparation.start(input);
    expect(f.runs()).toBe(1);
    expect(await f.preparation.start(input)).toEqual(original);
    expect(f.runs()).toBe(1);
    expect(await f.preparation.complete(original)).toEqual({ kind: "in_progress" });
    const row = await f.generations.readLaunch(original, f.launcher.configurationSha256);
    const ref = reference(row);
    expect(await f.generations.claimOriginalCompletion(original, ref)).toBe("claimed");
    await f.generations.publishReady(original, ref);
    const attached = await f.preparation.complete(original);
    expect(attached).toMatchObject({ kind: "ready", revision: 3 });
    expect(await f.preparation.complete(original)).toEqual(attached);
    const view = await f.applicationStore.getApplication(
      input.identity.ownerUserId,
      input.identity.applicationId,
    );
    expect(view.currentPacket.temporaryMaterials).toEqual([ref]);
    expect(view.currentPacket.artifactHashes.resume).toBe(ref.contentSha256);
    expect(view.currentPacket.fields).toContainEqual(
      expect.objectContaining({
        fieldKey: "documents.resume",
        requiresReview: true,
        value: ref.contentSha256,
      }),
    );
    const service = new f.applications.ApplicationsService({
      store: f.applicationStore,
      nativeReadAuthorizationsEnabled: () => true,
      nativeResumeLocations: {
        resolve: createNativeResumeLocationReader({
          baseHost: "resume.synthetic.invalid",
          readAllocation: f.generations.readAllocation.bind(f.generations),
          enabled: () => true,
        }),
      },
    });
    const location = await service.resumeMaterialLocation(
      input.identity.ownerUserId,
      input.identity.applicationId,
      input.identity.generationId,
    );
    expect(location.origin).toBe(`https://${original.allocationId}.resume.synthetic.invalid:8443`);
    expect(location.packetId).toBe(attached.packetId);
    expect(location.temporaryMaterial.expiresAtMs).toBe(ref.expiresAtMs);
    expect(f.runs()).toBe(1);
  });

  it("connects private numeric invocation to actual SQL and finishes with new launches disabled", async () => {
    const f = await preparationFixture();
    const module = await import(
      fileURLToPath(
        new URL(
          "../../../workflows/dist/src/native-resume-preparation-control-lambda.js",
          import.meta.url,
        ),
      )
    );
    const target = "arn:aws:lambda:us-east-2:123456789012:function:synthetic-resume-preparation:9";
    const environment: Record<string, string> = {
      NATIVE_RESUME_PREPARATION_CONTROL_ENABLED: "true",
      NATIVE_RESUME_NEW_LAUNCH_ENABLED: "true",
      RESTRICTED_PACKET_PROTECTION_ENABLED: "true",
      AWS_REGION: "us-east-2",
      PLATFORM_AWS_ACCOUNT_ID: "123456789012",
      AWS_LAMBDA_FUNCTION_NAME: "synthetic-resume-preparation",
      AWS_LAMBDA_FUNCTION_VERSION: "9",
      AWS_SESSION_TOKEN: "synthetic-session",
      DATABASE_SECRET_ID: "arn:aws:secretsmanager:us-east-2:123456789012:secret:synthetic",
      NATIVE_RESUME_LAUNCH_CONFIGURATION_JSON: JSON.stringify(f.configuration),
    };
    let secretReads = 0;
    let runtime: { close(): Promise<void> } | undefined;
    const handler = module.createNativeResumePreparationControlLambda({
      environment: () => environment,
      resolveDatabaseUrl: async () => {
        secretReads++;
        return url;
      },
      createRuntime: (
        ...args: Parameters<typeof module.createNativeResumePreparationControlRuntime>
      ) => {
        const created = module.createNativeResumePreparationControlRuntime(
          ...args.slice(0, 4),
          f.testClient,
        );
        runtime = created;
        return created;
      },
    });
    const client = createNativeResumePreparationControlClient({
      functionArn: target,
      enabled: () => true,
      launchEnabled: () => true,
      testClient: {
        send: async (command: InvokeCommand) => {
          if (!(command.input.Payload instanceof Uint8Array)) throw Error("ExpectedBytePayload");
          const response = await handler(
            JSON.parse(new TextDecoder().decode(command.input.Payload)),
            {
              invokedFunctionArn: command.input.FunctionName,
            },
          );
          return {
            StatusCode: 200,
            ExecutedVersion: "9",
            Payload: new TextEncoder().encode(JSON.stringify(response)),
          };
        },
      },
    });
    try {
      const reserved = await client.run({ schemaVersion: 1, action: "start", reservation: input });
      expect(reserved.outcome).toBe("reserved");
      if (!reserved.scope) throw Error("MissingOriginalScope");
      const complete = {
        schemaVersion: 1 as const,
        action: "complete" as const,
        scope: reserved.scope,
      };
      expect((await client.run(complete)).outcome).toBe("pending");
      const row = await f.generations.readLaunch(reserved.scope, f.launcher.configurationSha256);
      const ref = reference(row);
      await f.generations.claimOriginalCompletion(reserved.scope, ref);
      await f.generations.publishReady(reserved.scope, ref);
      environment.NATIVE_RESUME_NEW_LAUNCH_ENABLED = "false";
      const ready = await client.run(complete);
      expect(ready).toMatchObject({ outcome: "ready", packet: { revision: 3 } });
      expect(await client.run(complete)).toEqual(ready);
      await expect(
        client.run({ schemaVersion: 1, action: "start", reservation: input }),
      ).rejects.toThrow();
      expect(secretReads).toBe(1);
      expect(f.runs()).toBe(1);
    } finally {
      await runtime?.close();
    }
  });

  it("never redispatches an original resume after losing the RunTask acknowledgement", async () => {
    const f = await preparationFixture(undefined, "lost_ack");
    await expect(f.preparation.start(input)).rejects.toThrow("NativeTaskLaunchUnavailable");
    const original = await f.preparation.start(input);
    expect(f.runs()).toBe(1);
    expect(await f.preparation.complete(original)).toEqual({ kind: "in_progress" });
    const row = await f.generations.readLaunch(original, f.launcher.configurationSha256);
    expect(row.allocation).toBeNull();
    expect(row.reference).toBeNull();
  });
  it("rejects a cover-letter image before claiming or dispatching resume work", async () => {
    const f = await preparationFixture(undefined, "wrong_image");
    await expect(f.preparation.start(input)).rejects.toThrow("NativeTaskLaunchUnavailable");
    expect(f.runs()).toBe(0);
    const [row] =
      await sql`SELECT launch_claimed_at,configuration_sha256 FROM documents.native_resume_generations WHERE id=${input.identity.generationId}`;
    expect(row).toEqual({ launch_claimed_at: null, configuration_sha256: null });
  });

  it.each(["seal", "job", "hold", "revision"])(
    "refuses resume packet attachment after %s changes",
    async (change) => {
      const f = await preparationFixture();
      const original = await f.preparation.start(input);
      const row = await f.generations.readLaunch(original, f.launcher.configurationSha256),
        ref = reference(row);
      await f.generations.claimOriginalCompletion(original, ref);
      await f.generations.publishReady(original, ref);
      if (change === "seal")
        await f.generations.seal(input.identity.ownerUserId, input.identity.applicationId);
      if (change === "job")
        await sql`UPDATE jobs.canonical_jobs SET description='Synthetic newer description' WHERE id=${input.application.canonicalJobId}`;
      if (change === "hold")
        await sql`UPDATE documents.resume_documents SET security_hold=true WHERE id=${input.identity.baseDocumentId}`;
      if (change === "revision")
        await sql`UPDATE applications.applications SET revision=revision+1 WHERE id=${input.identity.applicationId}`;
      await expect(f.preparation.complete(original)).rejects.toThrow();
      const [count] =
        await sql`SELECT count(*)::int AS count FROM applications.packets WHERE application_id=${input.identity.applicationId}`;
      expect(count?.count).toBe(1);
      expect(f.runs()).toBe(1);
    },
  );
  it("holds owning ready/source/job admission through the actual packet commit", async () => {
    let checked = 0;
    const f = await preparationFixture(async () => {
      for (const change of ["head", "base", "job"]) {
        await expect(
          sql.begin(async (tx) => {
            await tx`SET LOCAL lock_timeout='100ms'`;
            if (change === "head")
              await tx`UPDATE documents.native_material_admission SET sealed_at=clock_timestamp() WHERE user_id=${input.identity.ownerUserId} AND application_id=${input.identity.applicationId}`;
            if (change === "base")
              await tx`UPDATE documents.resume_documents SET security_hold=true WHERE id=${input.identity.baseDocumentId}`;
            if (change === "job")
              await tx`UPDATE jobs.canonical_jobs SET description='Synthetic conflicting description' WHERE id=${input.application.canonicalJobId}`;
          }),
        ).rejects.toMatchObject({ code: "55P03" });
        checked++;
      }
    });
    const original = await f.preparation.start(input),
      row = await f.generations.readLaunch(original, f.launcher.configurationSha256),
      ref = reference(row);
    await f.generations.claimOriginalCompletion(original, ref);
    await f.generations.publishReady(original, ref);
    expect(await f.preparation.complete(original)).toMatchObject({ kind: "ready", revision: 3 });
    expect(checked).toBe(3);
  });

  async function coverGrant() {
    const document = uuidv7();
    await new PostgresCoverLetterStore(sql, {
      putIfAbsent: async () => {
        throw Error("SyntheticObjectCapabilityDenied");
      },
      read: async () => {
        throw Error("SyntheticObjectCapabilityDenied");
      },
    }).reserve({
      id: document,
      ownerUserId: input.identity.ownerUserId,
      applicationId: input.identity.applicationId,
      jobRevision: input.application.jobRevision,
      confirmedFactsHash: "a".repeat(64),
    });
    const result = await new PostgresCoverLetterWorkStore(sql, () => true).issue({
      ownerUserId: input.identity.ownerUserId,
      documentId: document,
      purpose: "provider_dispatch",
      requestSha256: "b".repeat(64),
      consentExpiresAt: new Date(Date.now() + 900000),
    });
    if (!result.authorization) throw Error("SyntheticCoverGrantMissing");
    return {
      id: result.authorization.id,
      documentId: document,
      purpose: "provider_dispatch" as const,
      requestSha256: result.authorization.requestSha256,
    };
  }
  it("cleans an owner withdrawal through the original cutoff without mutating application state", async () => {
    const { r } = await bound();
    const owner = input.identity.ownerUserId,
      app = input.identity.applicationId;
    const withdrawalModule = await import(
      fileURLToPath(
        new URL("../../applications/dist/src/native-material-withdrawal.js", import.meta.url),
      )
    );
    const cleanupModule = await import(
      fileURLToPath(
        new URL("../../../gateway/dist/src/native-owner-material-cleanup.js", import.meta.url),
      )
    );
    const registry = new PostgresNativeApplicationDisposalStore(sql, () => true);
    const retire = vi.fn(async (allocation) => {
      const at = Date.now();
      return {
        schemaVersion: 1 as const,
        kind: "native_task_stopped" as const,
        allocationId: allocation.allocationId,
        generationId: allocation.generationId,
        ownerUserId: owner,
        applicationId: app,
        taskArn: allocation.taskArn,
        clusterArn: allocation.clusterArn,
        taskDefinitionArn: allocation.taskDefinitionArn,
        stoppedAtEpochMs: at,
        observedAtEpochMs: at,
      };
    });
    const cleanup = cleanupModule.createNativeOwnerMaterialCleanup({
      enabled: () => true,
      withdrawals: new withdrawalModule.PostgresNativeMaterialWithdrawalStore(sql, () => true),
      inventory: registry,
      disposal: createNativeMaterialDisposal({ registry, enabled: () => true, testRetire: retire }),
    });
    const before = await sql`SELECT status,revision FROM applications.applications WHERE id=${app}`;
    const requestId = uuidv7();
    expect(await cleanup.step(owner, requestId)).toMatchObject({
      requestId,
      state: "native_tasks_settled",
    });
    expect(await cleanup.step(owner, requestId)).toMatchObject({
      requestId,
      state: "native_tasks_settled",
    });
    expect(retire).toHaveBeenCalledOnce();
    expect(
      await sql`SELECT status,revision FROM applications.applications WHERE id=${app}`,
    ).toEqual(before);
    expect(await registry.confirmApplicationDisposed(owner, app, r.epochId)).toBe(true);
  });
  it("does not seal a generation newer than an old withdrawal cutoff", async () => {
    const r = await store().reserve(input);
    const registry = new PostgresNativeApplicationDisposalStore(sql, () => true);
    const [row] =
      await sql`SELECT (extract(epoch FROM created_at)*1000000)::bigint::text AS at FROM documents.native_resume_generations WHERE id=${input.identity.generationId}`;
    const cutoff = String(BigInt(row?.at) - 1n);
    expect(await registry.pendingOwnerApplications(input.identity.ownerUserId, cutoff)).toEqual([]);
    expect(
      await registry.sealApplicationThrough(
        input.identity.ownerUserId,
        input.identity.applicationId,
        cutoff,
      ),
    ).toBeNull();
    expect(await store().claimLaunch(scope(r), config)).toMatchObject({ claimed: true });
  });
  it("disposes an unclaimed resume without inventing a stopped-task receipt", async () => {
    const s = store(),
      r = await s.reserve(input);
    const registry = new PostgresNativeApplicationDisposalStore(sql, () => true);
    const retire = vi.fn(async () => {
      throw Error("Unexpected task access");
    });
    const disposer = createNativeMaterialDisposal({
      registry,
      enabled: () => true,
      testRetire: retire,
    });
    expect(
      await disposer.discardApplication(input.identity.ownerUserId, input.identity.applicationId),
    ).toBe("discarded");
    expect(retire).not.toHaveBeenCalled();
    const [row] =
      await sql`SELECT state,stopped_at_ms,task_arn FROM documents.native_resume_generations WHERE id=${r.reservation.identity.generationId}`;
    expect(row).toMatchObject({ state: "abandoned", stopped_at_ms: null, task_arn: null });
    await expect(s.claimLaunch(scope(r), config)).rejects.toThrow();
  });
  it("records exact positive resume retirement through the shared application disposer", async () => {
    const { r } = await bound();
    const registry = new PostgresNativeApplicationDisposalStore(sql, () => true);
    const retire = vi.fn(async (allocation) => {
      const [at] =
        await sql`SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS now`;
      return {
        schemaVersion: 1 as const,
        kind: "native_task_stopped" as const,
        allocationId: allocation.allocationId,
        generationId: allocation.generationId,
        ownerUserId: allocation.ownerUserId,
        applicationId: allocation.applicationId,
        taskArn: allocation.taskArn,
        clusterArn: allocation.clusterArn,
        taskDefinitionArn: allocation.taskDefinitionArn,
        stoppedAtEpochMs: Number(at?.now),
        observedAtEpochMs: Number(at?.now),
      };
    });
    const disposer = createNativeMaterialDisposal({
      registry,
      enabled: () => true,
      testRetire: retire,
    });
    expect(
      await disposer.discardApplication(input.identity.ownerUserId, input.identity.applicationId),
    ).toBe("discarded");
    expect(
      await disposer.discardApplication(input.identity.ownerUserId, input.identity.applicationId),
    ).toBe("discarded");
    expect(retire).toHaveBeenCalledOnce();
    expect(
      await registry.confirmApplicationDisposed(
        input.identity.ownerUserId,
        input.identity.applicationId,
        r.epochId,
      ),
    ).toBe(true);
  });

  it("serializes both native material kinds and refuses false application disposal while resume metadata is unretired", async () => {
    const s = store(),
      r = await s.reserve(input),
      grant = await coverGrant();
    await expect(sql`INSERT INTO documents.native_material_allocations(id,user_id,application_id,epoch_id,document_id,work_id,request_sha256,cluster_arn,task_definition_arn,container_name)
      VALUES (${uuidv7()},${input.identity.ownerUserId},${input.identity.applicationId},${r.epochId},${grant.documentId},${grant.id},${grant.requestSha256},${input.deployment.clusterArn},${input.deployment.taskDefinitionArn},${input.deployment.containerName})`).rejects.toMatchObject(
      { code: "55000", message: "original native resume allocation remains" },
    );
    const registry = new PostgresNativeMaterialRegistry(sql, () => true, admitAnyApplication);
    await s.seal(input.identity.ownerUserId, input.identity.applicationId);
    expect(
      await registry.confirmApplicationDisposed(
        input.identity.ownerUserId,
        input.identity.applicationId,
        r.epochId,
      ),
    ).toBe(false);
    await s.cancelBeforeLaunch(scope(r));
    expect(
      await registry.confirmApplicationDisposed(
        input.identity.ownerUserId,
        input.identity.applicationId,
        r.epochId,
      ),
    ).toBe(true);
  });
  it("refuses native resume reservation while an existing original cover-letter allocation remains", async () => {
    const grant = await coverGrant();
    const registry = new PostgresNativeMaterialRegistry(sql, () => true, admitAnyApplication);
    const original = await registry.admit({
      ownerUserId: input.identity.ownerUserId,
      applicationId: input.identity.applicationId,
      original: grant,
      previousEpochId: null,
      deployment: input.deployment,
    });
    expect(original.state).toBe("pending");
    await expect(store().reserve(input)).rejects.toThrow("NativeResumeGenerationUnavailable");
    expect(
      await sql`SELECT id FROM documents.native_resume_generations WHERE user_id=${input.identity.ownerUserId}`,
    ).toHaveLength(0);
  });
  it("lets one cover letter join a bound resume's epoch and keeps disposal waiting for both", async () => {
    const owner = input.identity.ownerUserId,
      app = input.identity.applicationId;
    const registry = new PostgresNativeMaterialRegistry(sql, () => true, admitAnyApplication);
    const pending = store(),
      reserved = await pending.reserve(input);
    // A resume still launching cannot be joined.
    await expect(registry.readPreviousEpoch(owner, app)).rejects.toThrow();
    await pending.claimLaunch(scope(reserved), config);
    const r = await pending.bindTask(scope(reserved), config, task);
    expect(await registry.readPreviousEpoch(owner, app)).toBe(r.epochId);
    const grant = await coverGrant();
    const letter = await registry.admit({
      ownerUserId: owner,
      applicationId: app,
      original: grant,
      previousEpochId: r.epochId,
      deployment: input.deployment,
    });
    expect(letter).toMatchObject({ state: "pending", epochId: r.epochId });
    // One cover letter only, and the joined epoch was not rotated.
    await expect(registry.readPreviousEpoch(owner, app)).rejects.toThrow();
    const [head] =
      await sql`SELECT epoch_id,sealed_at FROM documents.native_material_admission WHERE user_id=${owner} AND application_id=${app}`;
    expect(head).toMatchObject({ epoch_id: r.epochId, sealed_at: null });
    // A resume still cannot start beside a live cover letter.
    await expect(
      store().reserve({ ...input, identity: { ...input.identity, generationId: uuidv7() } }),
    ).rejects.toThrow("NativeResumeGenerationUnavailable");
    // Withdrawal seals the one epoch and disposal waits for both tasks.
    await registry.sealApplication(owner, app);
    expect(await registry.confirmApplicationDisposed(owner, app, r.epochId)).toBe(false);
  });
  it("settles a cover-letter launch ECS refused and lets a second attempt join the same resume", async () => {
    const owner = input.identity.ownerUserId,
      app = input.identity.applicationId;
    const registry = new PostgresNativeMaterialRegistry(sql, () => true, admitAnyApplication);
    const pending = store(),
      reserved = await pending.reserve(input);
    await pending.claimLaunch(scope(reserved), config);
    const r = await pending.bindTask(scope(reserved), config, task);
    const admit = async () =>
      registry.admit({
        ownerUserId: owner,
        applicationId: app,
        original: await coverGrant(),
        previousEpochId: r.epochId,
        deployment: input.deployment,
      });
    const first = await admit();
    const firstScope = {
      allocationId: first.allocationId,
      ownerUserId: owner,
      applicationId: app,
      generationId: first.generationId,
      epochId: first.epochId,
    };
    const requestId = "1e917104-e13c-4ee2-af6e-6baba958cbf7";
    // Not before the launch is claimed, and the operator path not before any task would be dead.
    await expect(registry.recordLaunchRefusal(firstScope, config, requestId)).rejects.toThrow();
    await registry.claimLaunch(firstScope, config);
    await expect(
      registry.recordLaunchRefusal(firstScope, config, requestId, 2_100_000),
    ).rejects.toThrow();
    await registry.recordLaunchRefusal(firstScope, config, requestId);
    await registry.recordLaunchRefusal(firstScope, config, requestId);
    await expect(
      registry.recordLaunchRefusal(firstScope, config, "2e917104-e13c-4ee2-af6e-6baba958cbf7"),
    ).rejects.toThrow();
    const [settled] =
      await sql`SELECT state,task_arn,launch_refusal_request_id FROM documents.native_material_allocations WHERE id=${first.allocationId}`;
    expect(settled).toMatchObject({
      state: "abandoned",
      task_arn: null,
      launch_refusal_request_id: requestId,
    });
    // The refused attempt no longer holds the application: the same bound resume may be joined again.
    expect(await registry.readPreviousEpoch(owner, app)).toBe(r.epochId);
    const second = await admit();
    expect(second).toMatchObject({ state: "pending", epochId: r.epochId });
    expect(second.allocationId).not.toBe(first.allocationId);
    // Still one unsettled cover letter at a time.
    await expect(registry.readPreviousEpoch(owner, app)).rejects.toThrow();
  });
  it("refuses a cover letter beside a resume that is not bound, even in its epoch", async () => {
    const r = await store().reserve(input),
      grant = await coverGrant();
    const registry = new PostgresNativeMaterialRegistry(sql, () => true, admitAnyApplication);
    await expect(
      registry.admit({
        ownerUserId: input.identity.ownerUserId,
        applicationId: input.identity.applicationId,
        original: grant,
        previousEpochId: r.epochId,
        deployment: input.deployment,
      }),
    ).rejects.toThrow();
  });
  it("reserves exactly once, with scalar metadata and the exact captured owner/base/packet", async () => {
    const s = store(),
      r = await s.reserve(input);
    expect(await s.reserve(input)).toEqual(r);
    expect(r.reference).toBeNull();
    expect(r.allocation).toBeNull();
    expect(r.ready).toBe(false);
    await expect(
      s.reserve({ ...input, identity: { ...input.identity, baseSha256: "0".repeat(64) } }),
    ).rejects.toThrow("NativeResumeGenerationUnavailable");
    expect(
      await sql`SELECT id FROM documents.native_resume_generations WHERE user_id=${input.identity.ownerUserId}`,
    ).toHaveLength(1);
  });
  it("consumes one original launch claim under concurrent retries and binds only its pinned task", async () => {
    const s = store(),
      r = await s.reserve(input);
    const claims = await Promise.all([
      s.claimLaunch(scope(r), config),
      s.claimLaunch(scope(r), config),
    ]);
    expect(claims.filter((c) => c.claimed)).toHaveLength(1);
    await expect(s.claimLaunch(scope(r), "0".repeat(64))).rejects.toThrow();
    const b = await s.bindTask(scope(r), config, task);
    expect(await s.bindTask(scope(r), config, task)).toEqual(b);
    await expect(
      s.bindTask(scope(r), config, `${task.slice(0, -32)}${"0".repeat(32)}`),
    ).rejects.toThrow();
  });
  it("does not accept completion before the original task is bound", async () => {
    const s = store(),
      r = await s.reserve(input);
    expect(await s.claimOriginalCompletion(scope(r), reference(r))).toBe("unavailable");
    await expect(s.publishReady(scope(r), reference(r))).rejects.toThrow();
  });
  it("pins original task admission and allows metadata-only lost-ACK reads after sealing", async () => {
    const { s, r } = await bound();
    if (!r.allocation) throw Error("SyntheticBoundTaskMissing");
    await s.checkTaskAdmission(scope(r), r.allocation, config);
    await expect(
      s.checkTaskAdmission(scope(r), { ...r.allocation, generationId: uuidv7() }, config),
    ).rejects.toThrow();
    await s.seal(input.identity.ownerUserId, input.identity.applicationId);
    expect((await s.readLaunch(scope(r), config)).allocation).toEqual(r.allocation);
    await expect(s.checkTaskAdmission(scope(r), r.allocation, config)).rejects.toThrow();
  });
  it("cancels only before an original launch claim, without inventing task death", async () => {
    const s = store(),
      r = await s.reserve(input);
    await s.cancelBeforeLaunch(scope(r));
    await s.cancelBeforeLaunch(scope(r));
    await expect(s.claimLaunch(scope(r), config)).rejects.toThrow();
    await sql`DELETE FROM documents.native_resume_generations WHERE id=${input.identity.generationId}`;
    // Removing the terminal generation seals its epoch, so a fresh one names it explicitly.
    const next = await s.reserve({
      ...input,
      previousEpochId: r.epochId,
      identity: { ...input.identity, generationId: uuidv7(), version: 2 },
    });
    await s.claimLaunch(scope(next), config);
    await expect(s.cancelBeforeLaunch(scope(next))).rejects.toThrow();
  });
  it("captures nested original intent before owning awaits and refuses future or expired completion", async () => {
    const original = structuredClone(input);
    const s = new PostgresNativeResumeGenerationStore(
      sql,
      {
        ...ports,
        job: async (intent, context, query) => {
          input.identity.baseVersion = 99;
          input.application.packetHash = "0".repeat(64);
          await ports.job(intent, context, query);
        },
      },
      () => true,
    );
    const r = await s.reserve(input);
    expect(r.reservation).toEqual(original);
    const normal = store();
    await normal.claimLaunch(scope(r), config);
    await normal.bindTask(scope(r), config, task);
    expect(await normal.claimOriginalCompletion(scope(r), reference(r, Date.now() + 60000))).toBe(
      "unavailable",
    );
    expect(await normal.claimOriginalCompletion(scope(r), reference(r, Date.now() - 1800001))).toBe(
      "unavailable",
    );
    const [row] =
      await sql`SELECT content_sha256 FROM documents.native_resume_generations WHERE id=${original.identity.generationId}`;
    expect(row?.content_sha256).toBeNull();
  });
  it("claims original completion once, publishes scalar ready metadata and never renews it", async () => {
    const { s, r } = await bound(),
      ref = reference(r);
    expect(await s.claimOriginalCompletion(scope(r), ref)).toBe("claimed");
    expect(await s.readAllocation(ref)).toBeNull();
    expect(await s.claimOriginalCompletion(scope(r), ref)).toBe("already_completed");
    expect(
      await s.claimOriginalCompletion(scope(r), {
        ...ref,
        completedAtMs: ref.completedAtMs + 1,
        expiresAtMs: ref.expiresAtMs + 1,
      }),
    ).toBe("unavailable");
    await s.publishReady(scope(r), ref);
    await s.publishReady(scope(r), ref);
    expect(await s.readAllocation(ref)).toBe(r.allocationId);
    expect(await s.readAllocation({ ...ref, contentSha256: "0".repeat(64) })).toBeNull();
    expect(await s.readAllocation({ ...ref, ownerUserId: uuidv7() })).toBeNull();
  });
  it("keeps completion and original task/base metadata immutable even for direct SQL writers", async () => {
    const { s, r } = await bound(),
      ref = reference(r);
    expect(await s.claimOriginalCompletion(scope(r), ref)).toBe("claimed");
    await expect(
      sql`UPDATE documents.native_resume_generations SET expires_at_ms=expires_at_ms+1 WHERE id=${input.identity.generationId}`,
    ).rejects.toMatchObject({ code: "55000" });
    await expect(
      sql`UPDATE documents.native_resume_generations SET base_version=2 WHERE id=${input.identity.generationId}`,
    ).rejects.toMatchObject({ code: "55000" });
    await expect(
      sql`DELETE FROM documents.native_resume_generations WHERE id=${input.identity.generationId}`,
    ).rejects.toMatchObject({ code: "55000" });
    await expect(
      sql`DELETE FROM documents.resume_documents WHERE id=${input.identity.baseDocumentId}`,
    ).rejects.toMatchObject({ code: "55000" });
  });
  it("holds a sealed lost-ACK launch without redispatch and permits only positive task binding recovery", async () => {
    const s = store(),
      r = await s.reserve(input);
    await s.claimLaunch(scope(r), config);
    await s.seal(input.identity.ownerUserId, input.identity.applicationId);
    await expect(s.claimLaunch(scope(r), config)).rejects.toThrow();
    await s.bindTask(scope(r), config, task);
    expect(await s.claimOriginalCompletion(scope(r), reference(r))).toBe("unavailable");
    await expect(
      s.reserve({
        ...input,
        identity: { ...input.identity, generationId: uuidv7(), version: 2 },
        previousEpochId: r.epochId,
      }),
    ).rejects.toThrow();
  });
  it.each([true, false])("sweeps original tasks through real SQL (stopped=%s)", async (stopped) => {
    const workflow = await import(
      new URL("../../../workflows/dist/src/native-resume-task-observer-lambda.js", import.meta.url)
        .href
    );
    const configuration = nativeTaskLaunchConfiguration({
      ...input.deployment,
      image: `123456789012.dkr.ecr.us-east-2.amazonaws.com/synthetic-resume@sha256:${createHash("sha256").update(input.identity.generationId).digest("hex")}`,
      executionRoleArn: "arn:aws:iam::123456789012:role/synthetic-execution",
      taskRoleArn: "arn:aws:iam::123456789012:role/synthetic-resume",
      cpu: "256",
      memory: "512",
      subnets: ["subnet-12345678901234567"],
      securityGroups: ["sg-12345678901234567"],
      assignPublicIp: "ENABLED",
    });
    const hash = createHash("sha256")
      .update(JSON.stringify({ protocol: "native-resume-launch.v1", ...configuration }))
      .digest("hex");
    const s = store(),
      r = await s.reserve(input);
    await s.claimLaunch(scope(r), hash);
    await s.bindTask(scope(r), hash, task);
    await s.seal(input.identity.ownerUserId, input.identity.applicationId);
    const send = vi.spyOn(ECSClient.prototype, "send").mockImplementation(async (command) => {
      expect(command).toBeInstanceOf(DescribeTasksCommand);
      return {
        tasks: [
          {
            taskArn: task,
            clusterArn: configuration.clusterArn,
            taskDefinitionArn: configuration.taskDefinitionArn,
            startedBy: r.allocationId,
            lastStatus: stopped ? "STOPPED" : "RUNNING",
            desiredStatus: stopped ? "STOPPED" : "RUNNING",
            stoppedAt: new Date(),
            containers: [
              {
                name: configuration.containerName,
                taskArn: task,
                lastStatus: stopped ? "STOPPED" : "RUNNING",
              },
            ],
          },
        ],
      };
    });
    let runtime: { close(): Promise<void> } | undefined;
    const target = "arn:aws:lambda:us-east-2:123456789012:function:resume-observer:1";
    const handler = workflow.createNativeResumeTaskObserverLambda({
      environment: () => ({
        NATIVE_RESUME_TASK_OBSERVER_ENABLED: "true",
        AWS_REGION: "us-east-2",
        PLATFORM_AWS_ACCOUNT_ID: "123456789012",
        AWS_SESSION_TOKEN: "synthetic",
        AWS_LAMBDA_FUNCTION_NAME: "resume-observer",
        AWS_LAMBDA_FUNCTION_VERSION: "1",
        DATABASE_SECRET_ID:
          "arn:aws:secretsmanager:us-east-2:123456789012:secret:synthetic-database-Abc123",
        NATIVE_RESUME_OBSERVER_CONFIGURATION_JSON: JSON.stringify(configuration),
      }),
      resolveDatabaseUrl: async () => url,
      createRuntime: (...args: unknown[]) => {
        const actual = workflow.createNativeResumeTaskObserverRuntime(...args);
        runtime = actual;
        return actual;
      },
    });
    try {
      expect(
        await handler({ schemaVersion: 1, action: "sweep" }, { invokedFunctionArn: target }),
      ).toEqual({
        schemaVersion: 1,
        inspected: 1,
        retired: stopped ? 1 : 0,
        unresolved: stopped ? 0 : 1,
      });
      expect((await s.readLaunch(scope(r), hash)).state).toBe(stopped ? "retired" : "bound");
      expect(
        await handler({ schemaVersion: 1, action: "sweep" }, { invokedFunctionArn: target }),
      ).toEqual({ schemaVersion: 1, inspected: 0, retired: 0, unresolved: 0 });
      expect(send).toHaveBeenCalledTimes(stopped ? 1 : 2);
    } finally {
      send.mockRestore();
      await runtime?.close();
    }
  });
  it("leases original observations once across concurrent sweeps without implying retirement", async () => {
    const s = store(),
      r = await s.reserve(input),
      hash = createHash("sha256").update(input.identity.generationId).digest("hex");
    await s.claimLaunch(scope(r), hash);
    await s.bindTask(scope(r), hash, task);
    const batches = await Promise.all([s.claimObservations(hash), store().claimObservations(hash)]);
    expect(batches.flat()).toEqual([scope(r)]);
    expect(await s.claimObservations(hash)).toEqual([]);
    expect(await s.claimObservations("8".repeat(64))).toEqual([]);
    expect((await s.readLaunch(scope(r), hash)).state).toBe("bound");
    await expect(
      sql`UPDATE documents.native_resume_generations SET observation_attempted_at=NULL WHERE id=${input.identity.generationId}`,
    ).rejects.toThrow();
    await expect(
      sql`UPDATE documents.native_resume_generations SET observation_attempted_at=clock_timestamp()+interval '1 hour' WHERE id=${input.identity.generationId}`,
    ).rejects.toThrow();
  });
  it.each([false, true])(
    "observes original retirement through the real private Lambda and SQL (lost ACK=%s)",
    async (loseAck) => {
      const workflow = await import(
        new URL(
          "../../../workflows/dist/src/native-resume-task-observer-lambda.js",
          import.meta.url,
        ).href
      );
      const configuration = nativeTaskLaunchConfiguration({
        ...input.deployment,
        image: `123456789012.dkr.ecr.us-east-2.amazonaws.com/synthetic-resume@sha256:${"c".repeat(64)}`,
        executionRoleArn: "arn:aws:iam::123456789012:role/synthetic-execution",
        taskRoleArn: "arn:aws:iam::123456789012:role/synthetic-resume",
        cpu: "256",
        memory: "512",
        subnets: ["subnet-12345678901234567"],
        securityGroups: ["sg-12345678901234567"],
        assignPublicIp: "ENABLED",
      });
      const hash = createHash("sha256")
        .update(JSON.stringify({ protocol: "native-resume-launch.v1", ...configuration }))
        .digest("hex");
      const s = store(),
        r = await s.reserve(input);
      await s.claimLaunch(scope(r), hash);
      await s.bindTask(scope(r), hash, task);
      await s.seal(input.identity.ownerUserId, input.identity.applicationId);
      let stopped = false;
      const send = vi.spyOn(ECSClient.prototype, "send").mockImplementation(async (command) => {
        expect(command).toBeInstanceOf(DescribeTasksCommand);
        return {
          tasks: [
            {
              taskArn: task,
              clusterArn: configuration.clusterArn,
              taskDefinitionArn: configuration.taskDefinitionArn,
              startedBy: r.allocationId,
              lastStatus: stopped ? "STOPPED" : "RUNNING",
              desiredStatus: stopped ? "STOPPED" : "RUNNING",
              stoppedAt: new Date(),
              containers: [
                {
                  name: configuration.containerName,
                  taskArn: task,
                  lastStatus: stopped ? "STOPPED" : "RUNNING",
                },
              ],
            },
          ],
        };
      });
      let runtime: { close(): Promise<void> } | undefined;
      const target = "arn:aws:lambda:us-east-2:123456789012:function:resume-observer:1";
      const handler = workflow.createNativeResumeTaskObserverLambda({
        environment: () => ({
          NATIVE_RESUME_TASK_OBSERVER_ENABLED: "true",
          AWS_REGION: "us-east-2",
          PLATFORM_AWS_ACCOUNT_ID: "123456789012",
          AWS_SESSION_TOKEN: "synthetic",
          AWS_LAMBDA_FUNCTION_NAME: "resume-observer",
          AWS_LAMBDA_FUNCTION_VERSION: "1",
          DATABASE_SECRET_ID:
            "arn:aws:secretsmanager:us-east-2:123456789012:secret:synthetic-database-Abc123",
          NATIVE_RESUME_OBSERVER_CONFIGURATION_JSON: JSON.stringify(configuration),
        }),
        resolveDatabaseUrl: async () => url,
        createRuntime: (connection: string, config: unknown, enabled: () => boolean) => {
          const actual = workflow.createNativeResumeTaskObserverRuntime(
            connection,
            config,
            enabled,
          );
          runtime = actual;
          return {
            ...actual,
            observe: async (...args: unknown[]) => {
              const result = await actual.observe(...args);
              if (loseAck) {
                loseAck = false;
                throw Error("SyntheticLostPersistedAck");
              }
              return result;
            },
          };
        },
      });
      const event = { schemaVersion: 1, action: "observe", scope: scope(r) };
      try {
        await expect(handler(event, { invokedFunctionArn: target })).rejects.toThrow(
          "NativeResumeTaskObserverUnavailable",
        );
        expect((await s.readLaunch(scope(r), hash)).state).toBe("bound");
        expect(send).toHaveBeenCalled();
        stopped = true;
        if (loseAck)
          await expect(handler(event, { invokedFunctionArn: target })).rejects.toThrow(
            "NativeResumeTaskObserverUnavailable",
          );
        else
          await expect(handler(event, { invokedFunctionArn: target })).resolves.toMatchObject({
            outcome: "retired",
          });
        expect((await s.readLaunch(scope(r), hash)).state).toBe("retired");
        const calls = send.mock.calls.length;
        send.mockImplementation(async () => {
          throw Error("SyntheticTaskNoLongerRetained");
        });
        await expect(handler(event, { invokedFunctionArn: target })).resolves.toMatchObject({
          outcome: "retired",
        });
        expect(send).toHaveBeenCalledTimes(calls);
        const fresh = await s.reserve({
          ...input,
          identity: { ...input.identity, generationId: uuidv7(), version: 2 },
          previousEpochId: r.epochId,
        });
        expect(fresh.epochId).not.toBe(r.epochId);
      } finally {
        send.mockRestore();
        await runtime?.close();
      }
    },
  );
  it.each(["original", "foreign-overrides", "unclaimed"])(
    "recovers a lost launch response from a stopped event only with original ECS proof (%s)",
    async (mode) => {
      const workflow = await import(
        new URL(
          "../../../workflows/dist/src/native-resume-task-observer-lambda.js",
          import.meta.url,
        ).href
      );
      const configuration = nativeTaskLaunchConfiguration({
        ...input.deployment,
        image: `123456789012.dkr.ecr.us-east-2.amazonaws.com/synthetic-resume@sha256:${"c".repeat(64)}`,
        executionRoleArn: "arn:aws:iam::123456789012:role/synthetic-execution",
        taskRoleArn: "arn:aws:iam::123456789012:role/synthetic-resume",
        cpu: "256",
        memory: "512",
        subnets: ["subnet-12345678901234567"],
        securityGroups: ["sg-12345678901234567"],
        assignPublicIp: "ENABLED",
      });
      const hash = createHash("sha256")
        .update(JSON.stringify({ protocol: "native-resume-launch.v1", ...configuration }))
        .digest("hex");
      const s = store(),
        r = await s.reserve(input);
      if (mode !== "unclaimed") await s.claimLaunch(scope(r), hash);
      await s.seal(input.identity.ownerUserId, input.identity.applicationId);
      const detail = {
        taskArn: task,
        clusterArn: configuration.clusterArn,
        taskDefinitionArn: configuration.taskDefinitionArn,
        startedBy: r.allocationId,
        lastStatus: "STOPPED",
        desiredStatus: "STOPPED",
        launchType: "FARGATE",
        platformVersion: "1.4.0",
        enableExecuteCommand: false,
        overrides: {
          containerOverrides: [
            {
              name: configuration.containerName,
              environment: [
                { name: "NATIVE_MATERIAL_ALLOCATION_ID", value: r.allocationId },
                { name: "NATIVE_MATERIAL_OWNER_USER_ID", value: input.identity.ownerUserId },
                { name: "NATIVE_MATERIAL_APPLICATION_ID", value: input.identity.applicationId },
                { name: "NATIVE_MATERIAL_GENERATION_ID", value: input.identity.generationId },
                { name: "NATIVE_MATERIAL_EPOCH_ID", value: r.epochId },
                { name: "NATIVE_RESUME_CONFIGURATION_SHA256", value: hash },
              ],
            },
          ],
        },
        containers: [{ name: configuration.containerName, taskArn: task, lastStatus: "STOPPED" }],
      };
      const event = {
        version: "0",
        id: uuidv7(),
        source: "aws.ecs",
        "detail-type": "ECS Task State Change",
        account: "123456789012",
        region: "us-east-2",
        time: new Date().toISOString(),
        resources: [task],
        detail,
      };
      const send = vi.spyOn(ECSClient.prototype, "send").mockImplementation(async (command) => {
        expect(command).toBeInstanceOf(DescribeTasksCommand);
        expect(command.input).toEqual({ cluster: configuration.clusterArn, tasks: [task] });
        const actual = structuredClone(detail);
        if (mode === "foreign-overrides")
          for (const container of actual.overrides.containerOverrides)
            for (const entry of container.environment)
              if (entry.name === "NATIVE_MATERIAL_GENERATION_ID") entry.value = uuidv7();
        return { tasks: [{ ...actual, stoppedAt: new Date() }] };
      });
      let runtime: { close(): Promise<void> } | undefined;
      const target = "arn:aws:lambda:us-east-2:123456789012:function:resume-observer:1";
      const handler = workflow.createNativeResumeTaskObserverLambda({
        environment: () => ({
          NATIVE_RESUME_TASK_OBSERVER_ENABLED: "true",
          AWS_REGION: "us-east-2",
          PLATFORM_AWS_ACCOUNT_ID: "123456789012",
          AWS_SESSION_TOKEN: "synthetic",
          AWS_LAMBDA_FUNCTION_NAME: "resume-observer",
          AWS_LAMBDA_FUNCTION_VERSION: "1",
          DATABASE_SECRET_ID:
            "arn:aws:secretsmanager:us-east-2:123456789012:secret:synthetic-database-Abc123",
          NATIVE_RESUME_OBSERVER_CONFIGURATION_JSON: JSON.stringify(configuration),
        }),
        resolveDatabaseUrl: async () => url,
        createRuntime: (...args: unknown[]) => {
          const actual = workflow.createNativeResumeTaskObserverRuntime(...args);
          runtime = actual;
          return actual;
        },
      });
      try {
        if (mode === "original") {
          expect(await handler(event, { invokedFunctionArn: target })).toMatchObject({
            outcome: "retired",
            taskArn: task,
          });
          expect((await s.readLaunch(scope(r), hash)).state).toBe("retired");
          expect(send).toHaveBeenCalledTimes(2);
          expect(await handler(event, { invokedFunctionArn: target })).toMatchObject({
            outcome: "retired",
          });
          expect(send).toHaveBeenCalledTimes(2);
        } else {
          await expect(handler(event, { invokedFunctionArn: target })).rejects.toThrow(
            "NativeResumeTaskObserverUnavailable",
          );
          const [row] =
            await sql`SELECT state, task_arn FROM documents.native_resume_generations WHERE id=${input.identity.generationId}`;
          expect(row).toEqual({ state: "pending", task_arn: null });
          expect(send).toHaveBeenCalledTimes(mode === "unclaimed" ? 0 : 1);
        }
      } finally {
        send.mockRestore();
        await runtime?.close();
      }
    },
  );
  it("does not consult ECS or retire a claimed but unbound original allocation", async () => {
    const s = store(),
      r = await s.reserve(input);
    const configuration = nativeTaskLaunchConfiguration({
      ...input.deployment,
      image: `123456789012.dkr.ecr.us-east-2.amazonaws.com/resume@sha256:${"c".repeat(64)}`,
      executionRoleArn: "arn:aws:iam::123456789012:role/execution",
      taskRoleArn: "arn:aws:iam::123456789012:role/task",
      cpu: "256",
      memory: "512",
      subnets: ["subnet-12345678901234567"],
      securityGroups: ["sg-12345678901234567"],
      assignPublicIp: "DISABLED",
    });
    const hash = createHash("sha256")
      .update(JSON.stringify({ protocol: "native-resume-launch.v1", ...configuration }))
      .digest("hex");
    await s.claimLaunch(scope(r), hash);
    const send = vi.fn(async () => {
      throw Error("UnexpectedEcsCall");
    });
    const observer = createNativeResumeTaskObserver({
      registry: s,
      configuration,
      enabled: () => true,
      testClient: { send },
    });
    await expect(observer.observe(scope(r))).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    expect((await s.readLaunch(scope(r), hash)).state).toBe("pending");
  });
  async function retireOriginal(
    s: PostgresNativeResumeGenerationStore,
    r: NativeResumeGenerationRecord,
  ) {
    const at = Date.now();
    await s.recordRetirement({
      schemaVersion: 1,
      kind: "native_task_stopped",
      allocationId: r.allocationId,
      ownerUserId: input.identity.ownerUserId,
      applicationId: input.identity.applicationId,
      generationId: input.identity.generationId,
      clusterArn: input.deployment.clusterArn,
      taskArn: task,
      taskDefinitionArn: input.deployment.taskDefinitionArn,
      stoppedAtEpochMs: at,
      observedAtEpochMs: at,
    });
  }
  async function queuedReplacement() {
    const f = await queuedResumeFixture();
    await f.applicationStore.createPacket(f.command);
    const [event] = await sql`SELECT id FROM applications.outbox
      WHERE application_id=${input.identity.applicationId} AND event_type='application.resume-preparation.requested.v1'`;
    if (!event) throw Error("SyntheticReplacementEventMissing");
    const claim = await f.requests.claim(
      event.id,
      "arn:aws:lambda:us-east-2:123456789012:function:synthetic-resume:9",
    );
    if (!claim) throw Error("SyntheticReplacementMissing");
    return {
      generationId: claim.eventId,
      application: claim.application,
      jobContextSha256: input.identity.jobContextSha256,
      deployment: input.deployment,
    };
  }
  it("replaces a positively retired unsealed generation only through a fresh admitted request", async () => {
    const { s, r } = await bound();
    await retireOriginal(s, r);
    const before =
      await sql`SELECT * FROM documents.native_resume_generations WHERE id=${input.identity.generationId}`;
    const request = await queuedReplacement();
    const fresh = await s.reserveRequest(request);
    expect(fresh?.epochId).not.toBe(r.epochId);
    expect(fresh?.reservation.previousEpochId).toBe(r.epochId);
    expect(fresh?.reservation.identity.version).toBe(2);
    expect(fresh?.reference).toBeNull();
    expect(await s.reserveRequest(request)).toEqual(fresh);
    expect(
      await sql`SELECT * FROM documents.native_resume_generations WHERE id=${input.identity.generationId}`,
    ).toEqual(before);
    await expect(
      s.reserveRequest({
        ...request,
        generationId: input.identity.generationId,
        application: input.application,
      }),
    ).rejects.toThrow();
    expect(await s.reserveRequest(request)).toEqual(fresh);
  });
  it("keeps the application open for a fresh request after a resume replacement purges its retired generation", async () => {
    const { s, r } = await bound();
    await retireOriginal(s, r);
    // The candidate replaces the resume. The guarded purge cascades the retired generation away.
    await sql`UPDATE documents.resume_documents SET deleted_at=clock_timestamp() WHERE id=${input.identity.baseDocumentId}`;
    const [purged] =
      await sql`SELECT documents.complete_resume_purge(${input.identity.ownerUserId}::uuid,${input.identity.baseDocumentId}::uuid,true) AS result`;
    expect(purged?.result.purged).toBe(true);
    expect(
      await sql`SELECT id FROM documents.native_resume_generations WHERE id=${input.identity.generationId}`,
    ).toHaveLength(0);
    const replacement = uuidv7();
    await sql`INSERT INTO documents.resume_documents(id,user_id,file_name,media_type,size_bytes,sha256,source_object_key,status,parser_version,normalized_object_key,normalized_object_version,normalized_sha256,page_count,character_count)
      VALUES (${replacement},${input.identity.ownerUserId},'replacement.pdf','application/pdf',625,${"c".repeat(64)},${`quarantine/${replacement}/source`},'parsed','parser-1',${`normalized/${replacement}/source/parser-1/resume.json`},'synthetic-v1',${"d".repeat(64)},1,100)`;
    const request = await queuedReplacement();
    const fresh = await s.reserveRequest(request);
    expect(fresh?.reservation.identity.baseDocumentId).toBe(replacement);
    expect(fresh?.epochId).not.toBe(r.epochId);
    expect(fresh?.reservation.previousEpochId).toBe(r.epochId);
  });
  it.each(["bound", "pending", "unknown"] as const)(
    "refuses replacement of an unsealed %s epoch without a positive settled generation",
    async (state) => {
      if (state === "bound") await bound();
      else if (state === "pending") await store().reserve(input);
      else
        await sql`INSERT INTO documents.native_material_admission(user_id,application_id,epoch_id)
        VALUES (${input.identity.ownerUserId},${input.identity.applicationId},${uuidv7()})`;
      const before = await sql`SELECT * FROM documents.native_material_admission
        WHERE user_id=${input.identity.ownerUserId} AND application_id=${input.identity.applicationId}`;
      const request = await queuedReplacement();
      await expect(store().reserveRequest(request)).rejects.toThrow();
      expect(
        await sql`SELECT * FROM documents.native_material_admission
        WHERE user_id=${input.identity.ownerUserId} AND application_id=${input.identity.applicationId}`,
      ).toEqual(before);
      expect(
        await sql`SELECT id FROM documents.native_resume_generations WHERE id=${request.generationId}`,
      ).toHaveLength(0);
    },
  );
  it("admits a resume request after the application's cover letter task positively retired", async () => {
    const registry = new PostgresNativeMaterialRegistry(sql, () => true, admitAnyApplication);
    const cover = await registry.admit({
      ownerUserId: input.identity.ownerUserId,
      applicationId: input.identity.applicationId,
      original: await coverGrant(),
      previousEpochId: null,
      deployment: input.deployment,
    });
    const launch = {
      allocationId: cover.allocationId,
      ownerUserId: cover.ownerUserId,
      applicationId: cover.applicationId,
      generationId: cover.generationId,
      epochId: cover.epochId,
    };
    await registry.claimLaunch(launch, "e".repeat(64));
    await registry.bindTask({
      allocationId: cover.allocationId,
      ownerUserId: cover.ownerUserId,
      applicationId: cover.applicationId,
      generationId: cover.generationId,
      clusterArn: input.deployment.clusterArn,
      taskArn: task,
      taskDefinitionArn: input.deployment.taskDefinitionArn,
      containerName: input.deployment.containerName,
    });
    const request = await queuedReplacement();
    await expect(store().reserveRequest(request)).rejects.toThrow(
      "NativeResumeGenerationUnavailable",
    );
    expect(await store().coverLetterActive(cover.ownerUserId, cover.applicationId)).toBe(true);
    const at = Date.now();
    await registry.recordRetirement({
      schemaVersion: 1,
      kind: "native_task_stopped",
      allocationId: cover.allocationId,
      ownerUserId: cover.ownerUserId,
      applicationId: cover.applicationId,
      generationId: cover.generationId,
      clusterArn: input.deployment.clusterArn,
      taskArn: task,
      taskDefinitionArn: input.deployment.taskDefinitionArn,
      stoppedAtEpochMs: at,
      observedAtEpochMs: at,
    });
    const fresh = await store().reserveRequest(request);
    expect(fresh?.epochId).not.toBe(cover.epochId);
    expect(fresh?.reservation.previousEpochId).toBe(cover.epochId);
    expect(await store().reserveRequest(request)).toEqual(fresh);
    expect(await store().coverLetterActive(cover.ownerUserId, cover.applicationId)).toBe(false);
  });
  it("admits one of competing fresh replacements after positive retirement", async () => {
    const { s, r } = await bound();
    await retireOriginal(s, r);
    const request = await queuedReplacement();
    const results = await Promise.allSettled([
      s.reserveRequest(request),
      s.reserveRequest({ ...request, generationId: uuidv7() }),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect(
      await sql`SELECT id FROM documents.native_resume_generations
      WHERE user_id=${input.identity.ownerUserId} AND application_id=${input.identity.applicationId}`,
    ).toHaveLength(2);
  });
  it("requires positive exact-task retirement before a fresh generation can reopen a sealed epoch", async () => {
    const { s, r } = await bound();
    await s.seal(input.identity.ownerUserId, input.identity.applicationId);
    const now = Date.now();
    const receipt: NativeTaskRetirementReceipt = {
      schemaVersion: 1,
      kind: "native_task_stopped",
      ...scope(r),
      clusterArn: input.deployment.clusterArn,
      taskArn: task,
      taskDefinitionArn: input.deployment.taskDefinitionArn,
      stoppedAtEpochMs: now,
      observedAtEpochMs: now,
    };
    // The wire receipt does not carry epochId.
    delete (receipt as unknown as Record<string, unknown>).epochId;
    await expect(
      s.recordRetirement({ ...receipt, taskArn: `${task.slice(0, -32)}${"0".repeat(32)}` }),
    ).rejects.toThrow();
    await s.recordRetirement(receipt);
    await s.recordRetirement(receipt);
    await expect(s.recordRetirement({ ...receipt, observedAtEpochMs: now + 1 })).rejects.toThrow();
    const fresh = await s.reserve({
      ...input,
      identity: { ...input.identity, generationId: uuidv7(), version: 2 },
      previousEpochId: r.epochId,
    });
    expect(fresh.epochId).not.toBe(r.epochId);
    expect(fresh.reference).toBeNull();
    await expect(s.reserve(input)).rejects.toThrow();
  });
  it("counts an ECS-forgotten task as stopped only after 2 hours and material expiry", async () => {
    const { s, r } = await bound();
    const now = Date.now();
    const receipt: NativeTaskRetirementReceipt = {
      schemaVersion: 1,
      kind: "native_task_missing",
      ...scope(r),
      clusterArn: input.deployment.clusterArn,
      taskArn: task,
      taskDefinitionArn: input.deployment.taskDefinitionArn,
      stoppedAtEpochMs: now - 3_600_000,
      observedAtEpochMs: now,
    };
    delete (receipt as unknown as Record<string, unknown>).epochId;
    await expect(s.recordRetirement(receipt)).rejects.toThrow();
    const state = async () =>
      (
        await sql<Array<{ state: string }>>`SELECT state FROM documents.native_resume_generations
        WHERE id=${scope(r).generationId}`
      )[0]?.state;
    expect(await state()).toBe("bound");
    // Synthetic ageing only: the guard trigger forbids rewriting launch metadata.
    const age = (minutes: number) =>
      sql.begin(async (tx) => {
        await tx`SET LOCAL session_replication_role = replica`;
        await tx`UPDATE documents.native_resume_generations
          SET created_at=clock_timestamp() - make_interval(mins => ${minutes + 5}),
          launch_claimed_at=clock_timestamp() - make_interval(mins => ${minutes}),
          bound_at=clock_timestamp() - make_interval(mins => ${minutes}),
          expires_at_ms=CASE WHEN expires_at_ms IS NULL THEN NULL
            ELSE floor(extract(epoch FROM clock_timestamp() - make_interval(mins => ${minutes}))*1000)::bigint END
          WHERE id=${scope(r).generationId}`;
      });
    await age(110);
    await expect(s.recordRetirement(receipt)).rejects.toThrow();
    expect(await state()).toBe("bound");
    await age(125);
    await expect(
      s.recordRetirement({ ...receipt, taskArn: `${task.slice(0, -32)}${"0".repeat(32)}` }),
    ).rejects.toThrow();
    await s.recordRetirement(receipt);
    expect(await state()).toBe("retired");
  });
  it("stops a resume with no ready material three minutes after launch, and decides the race with ready once", async () => {
    const { s, r } = await bound(),
      ref = reference(r);
    const registry = new PostgresNativeApplicationDisposalStore(sql, () => true);
    const owner = input.identity.ownerUserId,
      application = input.identity.applicationId,
      generation = input.identity.generationId;
    // Synthetic ageing only: the guard trigger forbids rewriting launch metadata.
    const launchedSecondsAgo = (seconds: number) =>
      sql.begin(async (tx) => {
        await tx`SET LOCAL session_replication_role = replica`;
        await tx`UPDATE documents.native_resume_generations
          SET created_at=clock_timestamp() - make_interval(secs => ${seconds + 5}),
          launch_claimed_at=clock_timestamp() - make_interval(secs => ${seconds}),
          bound_at=clock_timestamp() - make_interval(secs => ${seconds})
          WHERE id=${generation}`;
      });
    const row = async () =>
      (
        await sql<
          Array<{ state: string; ready: boolean; sealed: boolean }>
        >`SELECT g.state,g.ready_at IS NOT NULL AS ready,h.sealed_at IS NOT NULL AS sealed
        FROM documents.native_resume_generations g JOIN documents.native_material_admission h
          ON h.user_id=g.user_id AND h.application_id=g.application_id WHERE g.id=${generation}`
      )[0];
    // Inside the limit nothing is listed or sealed.
    await launchedSecondsAgo(170);
    expect(await registry.overdueResumeGenerations()).toEqual([]);
    expect(await registry.sealOverdueResume(owner, application, generation)).toBeNull();
    expect(await row()).toEqual({ state: "bound", ready: false, sealed: false });
    // Over the limit: listed, and the lock seals the epoch. The task can no longer become ready.
    await launchedSecondsAgo(185);
    expect(await registry.overdueResumeGenerations()).toMatchObject([
      { generationId: generation, allocationId: r.allocationId, taskArn: task },
    ]);
    const plan = await registry.sealOverdueResume(owner, application, generation);
    expect(plan).toMatchObject({ epochId: r.epochId, intents: [{ state: "bound" }] });
    expect(await s.claimOriginalCompletion(scope(r), ref)).toBe("unavailable");
    await expect(s.publishReady(scope(r), ref)).rejects.toThrow();
    expect(await row()).toEqual({ state: "bound", ready: false, sealed: true });
    // A lost stop: the same plan comes back, so the next sweep observes and records the stop.
    expect(await registry.sealOverdueResume(owner, application, generation)).toEqual(plan);
    const retire = vi.fn(async (allocation) => {
      const [at] =
        await sql`SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS now`;
      return {
        schemaVersion: 1 as const,
        kind: "native_task_stopped" as const,
        allocationId: allocation.allocationId,
        generationId: allocation.generationId,
        ownerUserId: allocation.ownerUserId,
        applicationId: allocation.applicationId,
        taskArn: allocation.taskArn,
        clusterArn: allocation.clusterArn,
        taskDefinitionArn: allocation.taskDefinitionArn,
        stoppedAtEpochMs: Number(at?.now),
        observedAtEpochMs: Number(at?.now),
      };
    });
    const sweep = createNativeMaterialDisposal({
      registry,
      enabled: () => true,
      deployments: [input.deployment],
      testRetire: retire,
    });
    retire.mockRejectedValueOnce(Error("stop not observed"));
    expect(await sweep.stopOverdueResumes()).toBe(0);
    expect((await row())?.state).toBe("bound");
    expect(await sweep.stopOverdueResumes()).toBe(1);
    expect((await row())?.state).toBe("retired");
    // Settled exactly once: nothing is listed or stopped again.
    expect(await sweep.stopOverdueResumes()).toBe(0);
    expect(retire).toHaveBeenCalledTimes(2);
    expect(await registry.confirmApplicationDisposed(owner, application, r.epochId)).toBe(true);
  });
  it("never stops a resume that became ready, however old its launch", async () => {
    const { s, r } = await bound(),
      ref = reference(r);
    const registry = new PostgresNativeApplicationDisposalStore(sql, () => true);
    expect(await s.claimOriginalCompletion(scope(r), ref)).toBe("claimed");
    await s.publishReady(scope(r), ref);
    await sql.begin(async (tx) => {
      await tx`SET LOCAL session_replication_role = replica`;
      await tx`UPDATE documents.native_resume_generations
        SET created_at=clock_timestamp() - interval '10 minutes',
        launch_claimed_at=clock_timestamp() - interval '10 minutes',
        bound_at=clock_timestamp() - interval '10 minutes'
        WHERE id=${input.identity.generationId}`;
    });
    const retire = vi.fn();
    const sweep = createNativeMaterialDisposal({
      registry,
      enabled: () => true,
      deployments: [input.deployment],
      testRetire: retire,
    });
    expect(await registry.overdueResumeGenerations()).toEqual([]);
    expect(
      await registry.sealOverdueResume(
        input.identity.ownerUserId,
        input.identity.applicationId,
        input.identity.generationId,
      ),
    ).toBeNull();
    expect(await sweep.stopOverdueResumes()).toBe(0);
    expect(retire).not.toHaveBeenCalled();
    // Still readable: the 30-minute lifetime of a ready resume is untouched.
    expect(await s.readAllocation(ref)).toBe(r.allocationId);
  });
  it("withdrawal after insertion rolls back the generation and its application fence", async () => {
    let checks = 0;
    const s = new PostgresNativeResumeGenerationStore(sql, ports, () => ++checks < 3);
    await expect(s.reserve(input)).rejects.toThrow();
    expect(
      await sql`SELECT id FROM documents.native_resume_generations WHERE user_id=${input.identity.ownerUserId}`,
    ).toHaveLength(0);
    expect(
      await sql`SELECT epoch_id FROM documents.native_material_admission WHERE user_id=${input.identity.ownerUserId}`,
    ).toHaveLength(0);
  });
  it("refuses stale preparation, held source and quarantined identity before generation admission", async () => {
    await expect(
      store().reserve({ ...input, application: { ...input.application, expectedRevision: 3 } }),
    ).rejects.toThrow();
    await sql`UPDATE documents.resume_documents SET security_hold=true WHERE id=${input.identity.baseDocumentId}`;
    await expect(store().reserve(input)).rejects.toThrow();
    await sql`UPDATE identity.users SET account_state='quarantined',quarantined_at=clock_timestamp() WHERE id=${input.identity.ownerUserId}`;
    await expect(store().reserve(input)).rejects.toThrow();
  });
  it("exports original and expired-compatible scalar metadata without source content or deployment credentials", async () => {
    const { s, r } = await bound(),
      ref = reference(r);
    expect(await s.claimOriginalCompletion(scope(r), ref)).toBe("claimed");
    await s.publishReady(scope(r), ref);
    const [row] =
      await sql`SELECT documents.export_candidate_data(${input.identity.ownerUserId}::uuid) AS data`;
    const generations = row?.data.documents.nativeResumeGenerations;
    expect(generations).toHaveLength(1);
    expect(generations[0].contentSha256).toBe(ref.contentSha256);
    expect(generations[0].completedAtMs).toBe(ref.completedAtMs);
    const encoded = JSON.stringify(generations);
    for (const forbidden of [
      "synthetic.pdf",
      "arn:aws:",
      "quarantine/",
      "normalized/",
      "taskArn",
      "configurationSha256",
      "fields",
    ])
      expect(encoded).not.toContain(forbidden);
  });
  it("settles only a digested original rejection and preserves its claim without inventing a task", async () => {
    const s = store(),
      r = await s.reserve(input),
      original = scope(r),
      request = "a".repeat(64),
      requestId = uuidv7();
    await s.claimLaunch(original, config, request);
    const before =
      await sql`SELECT launch_claimed_at,configuration_sha256,launch_request_sha256 FROM documents.native_resume_generations WHERE id=${input.identity.generationId}`;
    await s.recordLaunchRejection(original, config, request, requestId);
    await s.recordLaunchRejection(original, config, request, requestId);
    const after =
      await sql`SELECT launch_claimed_at,configuration_sha256,launch_request_sha256 FROM documents.native_resume_generations WHERE id=${input.identity.generationId}`;
    expect(after).toEqual(before);
    expect(await s.readLaunch(original, config)).toMatchObject({
      state: "launch_rejected",
      allocation: null,
      reference: null,
      ready: false,
    });
    await expect(s.claimLaunch(original, config, request)).rejects.toThrow();
    await expect(s.bindTask(original, config, task)).rejects.toThrow();
    await expect(s.recordLaunchRejection(original, config, request, uuidv7())).rejects.toThrow();
    for (const change of ["claim", "request", "receipt", "state"] as const) {
      await expect(
        sql.begin(async (tx) => {
          if (change === "claim")
            await tx`UPDATE documents.native_resume_generations SET launch_claimed_at=clock_timestamp() WHERE id=${input.identity.generationId}`;
          if (change === "request")
            await tx`UPDATE documents.native_resume_generations SET launch_request_sha256=${"f".repeat(64)} WHERE id=${input.identity.generationId}`;
          if (change === "receipt")
            await tx`UPDATE documents.native_resume_generations SET launch_rejection_request_id=${uuidv7()} WHERE id=${input.identity.generationId}`;
          if (change === "state")
            await tx`UPDATE documents.native_resume_generations SET state='pending' WHERE id=${input.identity.generationId}`;
        }),
      ).rejects.toThrow();
    }
  });
  it("refuses legacy unknown claims and mismatched original rejection evidence", async () => {
    const s = store(),
      r = await s.reserve(input),
      original = scope(r),
      request = "a".repeat(64);
    await s.claimLaunch(original, config);
    await expect(s.recordLaunchRejection(original, config, request, uuidv7())).rejects.toThrow();
    await expect(
      sql`UPDATE documents.native_resume_generations SET launch_request_sha256=${request} WHERE id=${input.identity.generationId}`,
    ).rejects.toThrow();
    expect(await s.readLaunch(original, config)).toMatchObject({
      state: "pending",
      allocation: null,
    });
  });
  it("rejects wrong owner, epoch, configuration and pre-dispatch digest", async () => {
    const s = store(),
      r = await s.reserve(input),
      original = scope(r),
      request = "a".repeat(64);
    await s.claimLaunch(original, config, request);
    for (const bad of [
      { ...original, ownerUserId: uuidv7() },
      { ...original, epochId: uuidv7() },
      { ...original, allocationId: uuidv7() },
    ])
      await expect(s.recordLaunchRejection(bad, config, request, uuidv7())).rejects.toThrow();
    await expect(
      s.recordLaunchRejection(original, "e".repeat(64), request, uuidv7()),
    ).rejects.toThrow();
    await expect(
      s.recordLaunchRejection(original, config, "e".repeat(64), uuidv7()),
    ).rejects.toThrow();
    expect(await s.readLaunch(original, config)).toMatchObject({ state: "pending" });
  });
  it("serializes rejection against original-task binding with exactly one terminal decision", async () => {
    const s = store(),
      r = await s.reserve(input),
      original = scope(r),
      request = "a".repeat(64);
    await s.claimLaunch(original, config, request);
    const results = await Promise.allSettled([
      s.recordLaunchRejection(original, config, request, uuidv7()),
      s.bindTask(original, config, task),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const row = await s.readLaunch(original, config);
    expect(["bound", "launch_rejected"]).toContain(row.state);
    expect(row.allocation === null).toBe(row.state === "launch_rejected");
  });
  it("records negative settlement after sealing/quarantine and disposes without a stopped-task receipt", async () => {
    const s = store(),
      r = await s.reserve(input),
      original = scope(r),
      request = "a".repeat(64);
    await s.claimLaunch(original, config, request);
    await s.seal(original.ownerUserId, original.applicationId);
    await sql`UPDATE documents.resume_documents SET security_hold=true WHERE id=${input.identity.baseDocumentId}`;
    await s.recordLaunchRejection(original, config, request, uuidv7());
    const registry = new PostgresNativeApplicationDisposalStore(sql, () => true),
      retire = vi.fn(async () => {
        throw Error("UnexpectedTaskAccess");
      });
    const disposer = createNativeMaterialDisposal({
      registry,
      enabled: () => true,
      testRetire: retire,
    });
    expect(await disposer.discardApplication(original.ownerUserId, original.applicationId)).toBe(
      "discarded",
    );
    expect(retire).not.toHaveBeenCalled();
    expect(
      await new PostgresNativeMaterialRegistry(sql, () => true).confirmApplicationDisposed(
        original.ownerUserId,
        original.applicationId,
        original.epochId,
      ),
    ).toBe(true);
    await sql`DELETE FROM documents.native_resume_generations WHERE id=${input.identity.generationId}`;
    await expect(s.recordLaunchRejection(original, config, request, uuidv7())).rejects.toThrow();
  });
  it("requires an explicit sealed fresh epoch before new work after rejection", async () => {
    const s = store(),
      r = await s.reserve(input),
      original = scope(r),
      request = "a".repeat(64);
    await s.claimLaunch(original, config, request);
    await s.recordLaunchRejection(original, config, request, uuidv7());
    const next = { ...input, identity: { ...input.identity, generationId: uuidv7(), version: 2 } };
    await expect(s.reserve(next)).rejects.toThrow();
    await s.seal(original.ownerUserId, original.applicationId);
    const fresh = await s.reserve({ ...next, previousEpochId: r.epochId });
    expect(fresh.epochId).not.toBe(r.epochId);
    expect(fresh.allocationId).not.toBe(r.allocationId);
    expect(fresh.configurationSha256).toBeNull();
  });
  async function legacyClaim() {
    const s = store();
    const r = await s.reserve(input);
    const original = scope(r);
    await s.claimLaunch(original, config);
    const [row] = await sql<Array<{ claimed_at_micros: string }>>`
      SELECT ((extract(epoch FROM launch_claimed_at)*1000000)::bigint)::text AS claimed_at_micros
      FROM documents.native_resume_generations WHERE id=${original.generationId}`;
    if (!row) throw Error("SyntheticLegacyClaimMissing");
    const evidence = {
      configurationSha256: config,
      claimedAtMicros: row.claimed_at_micros,
      ...input.deployment,
      requestId: uuidv7(),
      evidenceSha256: createHash("sha256")
        .update("synthetic original legacy rejection")
        .digest("hex"),
    };
    return { s, r, original, evidence };
  }
  it("settles an exact legacy rejection plan once while preserving its missing request digest", async () => {
    const { s, original, evidence } = await legacyClaim();
    const before = await sql`
      SELECT launch_claimed_at,configuration_sha256,launch_request_sha256
      FROM documents.native_resume_generations WHERE id=${original.generationId}`;
    await s.recordLegacyLaunchRejection(original, evidence);
    const [settled] = await sql`
      SELECT launch_claimed_at,configuration_sha256,launch_request_sha256,state,task_arn,
        stopped_at_ms,observed_at_ms,content_sha256,completed_at_ms,expires_at_ms,ready_at,
        launch_rejection_request_id,legacy_launch_rejection_evidence_sha256
      FROM documents.native_resume_generations WHERE id=${original.generationId}`;
    expect(settled).toMatchObject({
      ...before[0],
      state: "launch_rejected",
      task_arn: null,
      stopped_at_ms: null,
      observed_at_ms: null,
      content_sha256: null,
      completed_at_ms: null,
      expires_at_ms: null,
      ready_at: null,
      launch_rejection_request_id: evidence.requestId,
      legacy_launch_rejection_evidence_sha256: evidence.evidenceSha256,
    });
    const [head] = await sql`
      SELECT epoch_id,sealed_at,minimum_work_issued_at FROM documents.native_material_admission
      WHERE user_id=${original.ownerUserId} AND application_id=${original.applicationId}`;
    expect(head?.epoch_id).toBe(original.epochId);
    expect(head?.sealed_at).toBeInstanceOf(Date);
    expect(head?.minimum_work_issued_at).toEqual(head?.sealed_at);
    await s.recordLegacyLaunchRejection(original, evidence);
    const [replayed] = await sql`
      SELECT epoch_id,sealed_at,minimum_work_issued_at FROM documents.native_material_admission
      WHERE user_id=${original.ownerUserId} AND application_id=${original.applicationId}`;
    expect(replayed).toEqual(head);
    await expect(
      s.recordLegacyLaunchRejection(original, { ...evidence, requestId: uuidv7() }),
    ).rejects.toThrow();
    await expect(
      s.recordLegacyLaunchRejection(original, { ...evidence, evidenceSha256: "c".repeat(64) }),
    ).rejects.toThrow();
    const publicRecord = await s.readLaunch(original, config);
    expect(publicRecord).toMatchObject({
      state: "launch_rejected",
      allocation: null,
      reference: null,
      ready: false,
    });
    const [exported] =
      await sql`SELECT documents.export_candidate_data(${original.ownerUserId}::uuid) AS data`;
    expect(exported?.data.documents.nativeResumeGenerations[0].state).toBe("launch_rejected");
    for (const value of [
      "legacy_launch_rejection_evidence_sha256",
      "evidenceSha256",
      "launch_request_sha256",
      evidence.evidenceSha256,
      evidence.requestId,
    ]) {
      expect(JSON.stringify(exported?.data)).not.toContain(value);
      expect(JSON.stringify(publicRecord)).not.toContain(value);
    }
  });
  it("rejects altered original scope, deployment, configuration and exact claim time without sealing", async () => {
    const { s, original, evidence } = await legacyClaim();
    for (const key of [
      "ownerUserId",
      "applicationId",
      "generationId",
      "allocationId",
      "epochId",
    ] as const)
      await expect(
        s.recordLegacyLaunchRejection({ ...original, [key]: uuidv7() }, evidence),
      ).rejects.toThrow();
    for (const changed of [
      { ...evidence, configurationSha256: "0".repeat(64) },
      { ...evidence, claimedAtMicros: String(BigInt(evidence.claimedAtMicros) + 1n) },
      {
        ...evidence,
        clusterArn: evidence.clusterArn.replace("cluster/synthetic-resume", "cluster/foreign"),
      },
      { ...evidence, taskDefinitionArn: evidence.taskDefinitionArn.replace(/:1$/u, ":2") },
      { ...evidence, containerName: "foreign" },
    ])
      await expect(s.recordLegacyLaunchRejection(original, changed)).rejects.toThrow();
    const [row] = await sql`
      SELECT g.state,g.launch_request_sha256,g.legacy_launch_rejection_evidence_sha256,h.sealed_at
      FROM documents.native_resume_generations g JOIN documents.native_material_admission h
        ON h.user_id=g.user_id AND h.application_id=g.application_id WHERE g.id=${original.generationId}`;
    expect(row).toEqual({
      state: "pending",
      launch_request_sha256: null,
      legacy_launch_rejection_evidence_sha256: null,
      sealed_at: null,
    });
  });
  it("keeps normal digested rejection distinct from legacy proof", async () => {
    const s = store(),
      r = await s.reserve(input),
      original = scope(r),
      request = "a".repeat(64);
    await s.claimLaunch(original, config, request);
    const [claim] = await sql<
      Array<{ at: string }>
    >`SELECT ((extract(epoch FROM launch_claimed_at)*1000000)::bigint)::text AS at
      FROM documents.native_resume_generations WHERE id=${original.generationId}`;
    if (!claim) throw Error("SyntheticClaimMissing");
    await expect(
      s.recordLegacyLaunchRejection(original, {
        ...input.deployment,
        configurationSha256: config,
        claimedAtMicros: claim.at,
        requestId: uuidv7(),
        evidenceSha256: "d".repeat(64),
      }),
    ).rejects.toThrow();
    await s.recordLaunchRejection(original, config, request, uuidv7());
    const [row] =
      await sql`SELECT state,launch_request_sha256,legacy_launch_rejection_evidence_sha256
      FROM documents.native_resume_generations WHERE id=${original.generationId}`;
    expect(row).toEqual({
      state: "launch_rejected",
      launch_request_sha256: request,
      legacy_launch_rejection_evidence_sha256: null,
    });
  });
  it("keeps legacy evidence and the absent request digest immutable even to direct SQL", async () => {
    const { s, original, evidence } = await legacyClaim();
    await expect(sql`UPDATE documents.native_resume_generations SET legacy_launch_rejection_evidence_sha256=${evidence.evidenceSha256}
      WHERE id=${original.generationId}`).rejects.toThrow();
    await expect(sql`UPDATE documents.native_resume_generations SET state='launch_rejected',launch_rejection_request_id=${evidence.requestId},
      launch_rejected_at=clock_timestamp(),legacy_launch_rejection_evidence_sha256=${evidence.evidenceSha256}
      WHERE id=${original.generationId}`).rejects.toThrow();
    await expect(sql`UPDATE documents.native_resume_generations SET launch_request_sha256=${"a".repeat(64)}
      WHERE id=${original.generationId}`).rejects.toThrow();
    await s.recordLegacyLaunchRejection(original, evidence);
    for (const change of ["request", "evidence", "requestId", "state"] as const) {
      await expect(
        sql.begin(async (tx) => {
          if (change === "request")
            await tx`UPDATE documents.native_resume_generations SET launch_request_sha256=${"a".repeat(64)} WHERE id=${original.generationId}`;
          if (change === "evidence")
            await tx`UPDATE documents.native_resume_generations SET legacy_launch_rejection_evidence_sha256=${"c".repeat(64)} WHERE id=${original.generationId}`;
          if (change === "requestId")
            await tx`UPDATE documents.native_resume_generations SET launch_rejection_request_id=${uuidv7()} WHERE id=${original.generationId}`;
          if (change === "state")
            await tx`UPDATE documents.native_resume_generations SET state='pending' WHERE id=${original.generationId}`;
        }),
      ).rejects.toThrow();
    }
    await expect(s.bindTask(original, config, task)).rejects.toThrow();
    await expect(s.claimLaunch(original, config)).rejects.toThrow();
  });
  it("serializes legacy rejection and positive original-task binding with one winner", async () => {
    const { s, original, evidence } = await legacyClaim();
    const results = await Promise.allSettled([
      s.recordLegacyLaunchRejection(original, evidence),
      s.bindTask(original, config, task),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const row = await s.readLaunch(original, config);
    expect(["bound", "launch_rejected"]).toContain(row.state);
    expect(row.allocation === null).toBe(row.state === "launch_rejected");
    const [saved] =
      await sql`SELECT launch_request_sha256 FROM documents.native_resume_generations WHERE id=${original.generationId}`;
    expect(saved?.launch_request_sha256).toBeNull();
  });
  it("rolls back both old-head sealing and rejection when owner authority closes before commit", async () => {
    const { s, original, evidence } = await legacyClaim();
    let checks = 0;
    const closing = new PostgresNativeResumeGenerationStore(sql, ports, () => ++checks < 3);
    await expect(closing.recordLegacyLaunchRejection(original, evidence)).rejects.toThrow();
    const [row] = await sql`
      SELECT g.state,g.launch_request_sha256,g.legacy_launch_rejection_evidence_sha256,h.sealed_at
      FROM documents.native_resume_generations g JOIN documents.native_material_admission h
        ON h.user_id=g.user_id AND h.application_id=g.application_id WHERE g.id=${original.generationId}`;
    expect(row).toEqual({
      state: "pending",
      launch_request_sha256: null,
      legacy_launch_rejection_evidence_sha256: null,
      sealed_at: null,
    });
    await s.recordLegacyLaunchRejection(original, evidence);
  });
  it("refuses replay across a newer explicitly opened epoch without sealing that head", async () => {
    const { s, r, original, evidence } = await legacyClaim();
    await s.recordLegacyLaunchRejection(original, evidence);
    const next = { ...input, identity: { ...input.identity, generationId: uuidv7(), version: 2 } };
    await expect(s.reserve(next)).rejects.toThrow();
    const fresh = await s.reserve({ ...next, previousEpochId: r.epochId });
    await expect(s.recordLegacyLaunchRejection(original, evidence)).rejects.toThrow();
    const [head] = await sql`SELECT epoch_id,sealed_at FROM documents.native_material_admission
      WHERE user_id=${original.ownerUserId} AND application_id=${original.applicationId}`;
    expect(head).toEqual({ epoch_id: fresh.epochId, sealed_at: null });
  });
  it("settles a quarantined tombstone and lets ordinary guarded purge cascade its terminal evidence", async () => {
    const { s, original, evidence } = await legacyClaim();
    await sql`UPDATE documents.resume_documents SET deleted_at=clock_timestamp() WHERE id=${input.identity.baseDocumentId}`;
    await sql`UPDATE identity.users SET account_state='quarantined',quarantined_at=clock_timestamp() WHERE id=${original.ownerUserId}`;
    // A claimed launch that has no rejection or task yet cannot be settled from SQL: the purge says so and deletes nothing.
    const [blocked] =
      await sql`SELECT documents.complete_resume_purge(${original.ownerUserId}::uuid,${input.identity.baseDocumentId}::uuid,true) AS result`;
    expect(blocked?.result).toMatchObject({
      purged: false,
      reason: "native_generation_unsettled",
      unsettled: [{ state: "pending", hasTask: false, launchClaimed: true, expired: false }],
    });
    await s.recordLegacyLaunchRejection(original, evidence);
    const retire = vi.fn(async () => {
      throw Error("UnexpectedTaskRetirement");
    });
    const disposer = createNativeMaterialDisposal({
      registry: new PostgresNativeApplicationDisposalStore(sql, () => true),
      enabled: () => true,
      testRetire: retire,
    });
    expect(await disposer.discardApplication(original.ownerUserId, original.applicationId)).toBe(
      "discarded",
    );
    expect(retire).not.toHaveBeenCalled();
    await expect(
      sql`SELECT documents.complete_resume_purge(${original.ownerUserId}::uuid,${input.identity.baseDocumentId}::uuid,false)`,
    ).rejects.toThrow();
    const [result] =
      await sql`SELECT documents.complete_resume_purge(${original.ownerUserId}::uuid,${input.identity.baseDocumentId}::uuid,true) AS result`;
    expect(result?.result.purged).toBe(true);
    expect(
      await sql`SELECT id FROM documents.native_resume_generations WHERE id=${original.generationId}`,
    ).toHaveLength(0);
    const [replayed] =
      await sql`SELECT documents.complete_resume_purge(${original.ownerUserId}::uuid,${input.identity.baseDocumentId}::uuid,true) AS result`;
    expect(replayed?.result).toEqual({ purged: false, reason: "absent" });
    await expect(s.recordLegacyLaunchRejection(original, evidence)).rejects.toThrow();
  });

  describe("purging a deleted resume whose native generation is not settled", () => {
    const tombstone = () =>
      sql`UPDATE documents.resume_documents SET deleted_at=clock_timestamp() WHERE id=${input.identity.baseDocumentId}`;
    const purge = async () => {
      const [row] =
        await sql`SELECT documents.complete_resume_purge(${input.identity.ownerUserId}::uuid,${input.identity.baseDocumentId}::uuid,true) AS result`;
      return row?.result;
    };
    const rows = async () => ({
      resumes:
        await sql`SELECT id FROM documents.resume_documents WHERE id=${input.identity.baseDocumentId}`,
      generations:
        await sql`SELECT state FROM documents.native_resume_generations WHERE id=${input.identity.generationId}`,
    });

    it("abandons a generation that never started anything, then purges the resume", async () => {
      await store().reserve(input);
      await tombstone();
      expect(await purge()).toMatchObject({ purged: true });
      const after = await rows();
      expect(after.resumes).toHaveLength(0);
      expect(after.generations).toHaveLength(0);
    });

    it("reports a bound generation by state and booleans only, deletes nothing, and purges once it is retired", async () => {
      const { s, r } = await bound();
      await tombstone();
      const blocked = await purge();
      expect(blocked).toMatchObject({
        purged: false,
        reason: "native_generation_unsettled",
        unsettled: [{ state: "bound", hasTask: true, launchClaimed: true, expired: false }],
      });
      // Only fixed fields: no identifier, key or task address.
      expect(JSON.stringify(blocked)).not.toContain(input.identity.generationId);
      expect(JSON.stringify(blocked)).not.toContain(task);
      const kept = await rows();
      expect(kept.resumes).toHaveLength(1);
      expect(kept.generations).toEqual([{ state: "bound" }]);
      // The sweep can try again, and it works once the task's own proof exists.
      await retireOriginal(s, r);
      expect(await purge()).toMatchObject({ purged: true });
      expect((await rows()).generations).toHaveLength(0);
    });

    it("leaves a claimed but unbound launch to its own rejection proof", async () => {
      await legacyClaim();
      await tombstone();
      expect(await purge()).toMatchObject({
        purged: false,
        reason: "native_generation_unsettled",
        unsettled: [{ state: "pending", hasTask: false, launchClaimed: true }],
      });
      expect((await rows()).generations).toEqual([{ state: "pending" }]);
    });

    describe("when the caller shows the bound task is gone (migration 0021)", () => {
      const purgeWith = async (tasks: string[]) => {
        const [row] =
          await sql`SELECT documents.complete_resume_purge(${input.identity.ownerUserId}::uuid,${input.identity.baseDocumentId}::uuid,true,${tasks}::text[]) AS result`;
        return row?.result;
      };
      // Triggers pin a bound generation's timestamps, so the test ages the whole row as a restore of old data would.
      const age = (days: number) =>
        sql.begin(async (tx) => {
          await tx`SET LOCAL session_replication_role = replica`;
          await tx`UPDATE documents.native_resume_generations
            SET created_at = created_at - make_interval(days => ${days}),
                launch_claimed_at = launch_claimed_at - make_interval(days => ${days}),
                bound_at = bound_at - make_interval(days => ${days})
            WHERE id=${input.identity.generationId}`;
        });
      const auditMetadata = async () =>
        (
          await sql`SELECT metadata FROM documents.audit_events
            WHERE document_id=${input.identity.baseDocumentId} AND action='resume.purged'`
        ).map((row) => row.metadata);

      it("names the bound task to the caller only once it is more than a day old, and settles nothing on a guess", async () => {
        await bound();
        await tombstone();
        // A task that is not old enough is not offered, and naming it settles nothing.
        expect(await purge()).toMatchObject({
          reason: "native_generation_unsettled",
          proofTasks: [],
        });
        expect(await purgeWith([task])).toMatchObject({ purged: false, proofTasks: [] });
        await age(3);
        expect(await purge()).toMatchObject({
          reason: "native_generation_unsettled",
          proofTasks: [task],
        });
        // Only the exact task that was checked counts, and an empty or absent list changes nothing.
        for (const list of [[], ["arn:aws:ecs:us-east-2:123456789012:task/c/other"]]) {
          expect(await purgeWith(list)).toMatchObject({
            purged: false,
            reason: "native_generation_unsettled",
          });
        }
        expect((await rows()).generations).toEqual([{ state: "bound" }]);
        expect(await auditMetadata()).toEqual([]);
      });

      it("retires and purges it in one transaction, and leaves only a count in the audit event", async () => {
        await bound();
        await tombstone();
        await age(3);
        const settled = await purgeWith([task]);
        expect(settled).toEqual({
          purged: true,
          idempotencyKeysDeleted: 0,
          nativeGenerationsSettledTaskAbsent: 1,
        });
        const after = await rows();
        expect(after.resumes).toHaveLength(0);
        expect(after.generations).toHaveLength(0);
        expect(await auditMetadata()).toEqual([
          { version: 1, nativeGenerationsSettledTaskAbsent: 1 },
        ]);
        expect(JSON.stringify(await auditMetadata())).not.toContain(task);
        // The application's epoch is closed exactly as after any other guarded purge.
        const [head] = await sql`SELECT sealed_at FROM documents.native_material_admission
          WHERE user_id=${input.identity.ownerUserId} AND application_id=${input.identity.applicationId}`;
        expect(head?.sealed_at).not.toBeNull();
      });

      it("counts a completed generation from the end of its retention, not from its binding", async () => {
        await bound();
        await tombstone();
        await age(5);
        // Completed an hour ago: retention ended about half an hour ago, far inside the day, so it is not settled.
        await sql.begin(async (tx) => {
          await tx`SET LOCAL session_replication_role = replica`;
          await tx`UPDATE documents.native_resume_generations
            SET content_sha256=${"d".repeat(64)},
                completed_at_ms=floor(extract(epoch FROM clock_timestamp())*1000)::bigint-3600000,
                expires_at_ms=floor(extract(epoch FROM clock_timestamp())*1000)::bigint-3600000+1800000
            WHERE id=${input.identity.generationId}`;
        });
        expect(await purgeWith([task])).toMatchObject({ purged: false, proofTasks: [] });
        // Completed three days ago: retention ended more than two days ago, so it is.
        await sql.begin(async (tx) => {
          await tx`SET LOCAL session_replication_role = replica`;
          await tx`UPDATE documents.native_resume_generations
            SET completed_at_ms=completed_at_ms-3*86400000, expires_at_ms=expires_at_ms-3*86400000
            WHERE id=${input.identity.generationId}`;
        });
        expect(await purgeWith([task])).toMatchObject({
          purged: true,
          nativeGenerationsSettledTaskAbsent: 1,
        });
        expect((await rows()).generations).toHaveLength(0);
      });

      it("never settles a claimed launch that has no task", async () => {
        await legacyClaim();
        await tombstone();
        expect(await purgeWith([task])).toMatchObject({
          purged: false,
          reason: "native_generation_unsettled",
          proofTasks: [],
        });
        expect((await rows()).generations).toEqual([{ state: "pending" }]);
      });

      it("is settled end to end by the real maintenance sweep once ECS shows the task gone", async () => {
        // The sweep's own query, not a hand-written one: parameter binding is where mocks cannot be trusted.
        const { PostgresCandidateRightsActivityStore } = await import(
          fileURLToPath(
            new URL("../../../workflows/dist/src/candidate-rights-activities.js", import.meta.url),
          )
        );
        const sweep = (gone: string[]) =>
          new PostgresCandidateRightsActivityStore({
            database: { client: sql },
            policy: {
              ownerInventory: [
                "identity",
                "profile",
                "documents",
                "jobs",
                "matching",
                "billing",
                "trust",
              ],
              subprocessorInventory: [],
            },
            artifactStore: {},
            identityProvider: {},
            subprocessors: [],
            recoveryLedger: {},
            documentObjectStore: {
              purgeDocumentPrefixes: async () => ({ deleted: 0, remaining: 0 }),
            },
            resumeProposals: {
              retireDocumentProposals: async () => ({ proposalsErased: 0, importsErased: 0 }),
            },
            nativeTaskAbsence: { absent: async () => new Set(gone) },
          }).purgeDeletedResumes();
        const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
        try {
          await bound();
          await tombstone();
          await age(3);
          // Other tests leave deleted resumes behind, so the sweep's own counts are not this test's to assert.
          await sweep([]);
          expect((await rows()).generations).toEqual([{ state: "bound" }]);
          await sweep([task]);
          const after = await rows();
          expect(after.resumes).toHaveLength(0);
          expect(after.generations).toHaveLength(0);
          expect(info).toHaveBeenCalledWith({
            event: "resume_purge_native_task_absent",
            settled: 1,
          });
        } finally {
          quiet.mockRestore();
          info.mockRestore();
        }
      });

      it("writes nothing unless the evidence covers every unsettled generation of the resume", async () => {
        // A second application of the same candidate whose generation is also built from this resume and bound to its own task.
        await bound();
        const owner = input.identity.ownerUserId;
        const secondApplication = uuidv7();
        const secondPacket = uuidv7();
        const secondGeneration = uuidv7();
        const secondTask = `arn:aws:ecs:us-east-2:123456789012:task/synthetic-resume/${uuidv7().replaceAll("-", "")}`;
        const observed = await catalog.recordObservation({
          provider: "greenhouse",
          provenance: "authorized_fixture",
          companyName: `Synthetic ${secondApplication}`,
          title: "Software Engineer",
          locations: ["Remote - US"],
          description: "Synthetic resume ledger job context.",
          sourceUrl: `https://jobs.example.test/${secondApplication}`,
          observedAt: new Date(),
          atsTenant: `synthetic-${secondApplication}`,
          externalJobId: "job-2",
          adapterVersion: "synthetic-v1",
        });
        const job = observed.job.id;
        const active = await catalog.getActiveJob(job);
        if (!active) throw Error("SyntheticJobUnavailable");
        const current = bindings(active);
        const applications = await import(
          fileURLToPath(new URL("../../applications/dist/src/index.js", import.meta.url))
        );
        const packetHash = applications.computePacketHash({
          userId: owner,
          applicationId: secondApplication,
          canonicalJobId: job,
          version: 1,
          jobRevision: current.jobRevision,
          form: null,
          fields: [],
          artifactHashes: {},
        });
        await sql.begin(async (tx) => {
          await tx`INSERT INTO applications.applications(id,owner_user_id,canonical_job_id,status,revision,created_at,updated_at) VALUES (${secondApplication},${owner},${job},'review_required',1,clock_timestamp(),clock_timestamp())`;
          await tx`INSERT INTO applications.packets(id,application_id,owner_user_id,version,packet_hash,job_revision,fields,created_at) VALUES (${secondPacket},${secondApplication},${owner},1,${packetHash},${current.jobRevision},'[]'::jsonb,clock_timestamp())`;
          await tx`UPDATE applications.applications SET current_packet_id=${secondPacket},revision=2 WHERE id=${secondApplication}`;
        });
        const second = {
          ...input,
          identity: {
            ...input.identity,
            generationId: secondGeneration,
            applicationId: secondApplication,
            jobContextSha256: current.jobContextSha256,
          },
          application: {
            ...input.application,
            applicationId: secondApplication,
            canonicalJobId: job,
            packetId: secondPacket,
            packetHash,
            jobRevision: current.jobRevision,
          },
        };
        const s = store();
        const reserved = await s.reserve(second);
        await s.claimLaunch(scope(reserved), config);
        await s.bindTask(scope(reserved), config, secondTask);
        await tombstone();
        await age(3);
        await sql.begin(async (tx) => {
          await tx`SET LOCAL session_replication_role = replica`;
          await tx`UPDATE documents.native_resume_generations
            SET created_at = created_at - interval '3 days',
                launch_claimed_at = launch_claimed_at - interval '3 days',
                bound_at = bound_at - interval '3 days'
            WHERE id=${secondGeneration}`;
        });
        const states = async () =>
          (
            await sql`SELECT state FROM documents.native_resume_generations
              WHERE base_document_id=${input.identity.baseDocumentId} ORDER BY state, id`
          ).map((row) => row.state);
        // Both tasks are named by the caller, so both are offered.
        expect(await purge()).toMatchObject({
          reason: "native_generation_unsettled",
          proofTasks: expect.arrayContaining([task, secondTask]),
        });
        // Evidence for one task covers one of two generations: nothing is written, nothing stays retired with an invented time.
        expect(await purgeWith([task])).toMatchObject({
          purged: false,
          reason: "native_generation_unsettled",
        });
        expect(await states()).toEqual(["bound", "bound"]);
        expect(await auditMetadata()).toEqual([]);
        // Evidence for both settles both and purges the resume in one transaction.
        expect(await purgeWith([task, secondTask])).toMatchObject({
          purged: true,
          nativeGenerationsSettledTaskAbsent: 2,
        });
        expect(await states()).toEqual([]);
        expect((await rows()).resumes).toHaveLength(0);
      });

      it("refuses a resume that is not deleted, and one whose objects were not shown absent", async () => {
        await bound();
        await age(3);
        await expect(purgeWith([task])).rejects.toThrow();
        await tombstone();
        await expect(
          sql`SELECT documents.complete_resume_purge(${input.identity.ownerUserId}::uuid,${input.identity.baseDocumentId}::uuid,false,${[task]}::text[])`,
        ).rejects.toThrow();
        expect((await rows()).generations).toEqual([{ state: "bound" }]);
      });
    });
  });
});
