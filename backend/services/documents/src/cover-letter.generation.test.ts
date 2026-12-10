/**
 * Cover-letter generation, start to finish, with nothing faked: the real model on Amazon Bedrock and the real
 * reservation, dispatch claim, settlement and completion in a local PostgreSQL.
 * The profile and the job are synthetic. Not covered here: the Fargate task, its kernel deadline and the web read.
 * Run with `pnpm test:generation` after any change to generation code (see AGENTS.md).
 */
import {
  type BedrockConversePort,
  BedrockConverseProvider,
  coverLetterContext,
  ModelGateway,
} from "@ai-job-apply/ai-sdk";
import type { GraphFact } from "@ai-job-apply/domain";
import postgres from "postgres";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PostgresCoverLetterStore } from "./cover-letter-store.js";
import { PostgresCoverLetterWorkStore } from "./cover-letter-work-store.js";
import {
  bedrockAccess,
  GENERATION_DATABASE_URL,
  GENERATION_MODEL,
  prepareGenerationDatabase,
} from "./generation-test-support.js";
import { createNativeBedrockConversePort } from "./native-bedrock-converse.js";
import {
  OriginalCoverLetterGenerationActor,
  prepareOriginalCoverLetterRequest,
} from "./original-cover-letter-generation.js";
import { retryOnceProvider } from "./retry-once-provider.js";
import { TemporaryCoverLetterService } from "./temporary-cover-letter.js";
import { PostgresTemporaryMaterialCompletionStore } from "./temporary-material-completion-store.js";
import { TemporaryMaterialStore } from "./temporary-materials.js";

const fact = (kind: string, value: string): GraphFact => ({
  id: uuidv7(),
  kind,
  key: kind,
  value,
  verification: "confirmed",
  sensitivity: "standard",
  source: { type: "user", reference: "synthetic" },
  version: 1,
});
const facts = [
  fact("employment", "Software Engineer at Northwind Robotics, 2021 to 2024"),
  fact("project", "Built a queue-based document pipeline that parses uploaded resumes"),
  fact("skill", "TypeScript"),
  fact("skill", "PostgreSQL"),
  fact("education", "BSc Computer Science, Lakeshore University"),
];
const job = {
  title: "Backend Engineer",
  company: "Harborlight Systems",
  description:
    "Build reliable backend services in TypeScript on PostgreSQL. Own document processing pipelines end to end.",
};

describe("cover-letter generation", () => {
  const sql = postgres(GENERATION_DATABASE_URL, { max: 4, onnotice: () => undefined });
  const documents = new PostgresCoverLetterStore(sql, {
    putIfAbsent: async () => {
      throw Error("a generated cover letter must never be written to object storage");
    },
    read: async () => {
      throw Error("a generated cover letter must never be read from object storage");
    },
  });
  const work = new PostgresCoverLetterWorkStore(sql, () => true);
  const completion = new PostgresTemporaryMaterialCompletionStore(sql, () => true);
  let bedrock: ReturnType<typeof createNativeBedrockConversePort>;
  const memories: TemporaryMaterialStore[] = [];

  beforeAll(async () => {
    await prepareGenerationDatabase(["profile", "documents"]);
    const access = await bedrockAccess();
    bedrock = createNativeBedrockConversePort({
      accountId: access.accountId,
      enabled: () => true,
      testCredentials: access.credentials,
    });
  }, 120_000);
  afterAll(async () => {
    for (const memory of memories) memory.dispose();
    bedrock?.destroy();
    await sql.end();
  });

  /** A candidate with a reserved cover letter and an issued, unclaimed dispatch authorization, as preparation leaves it. */
  async function approved() {
    const evidence = { facts: structuredClone(facts), job: { ...job } };
    const approvedAt = new Date();
    const identity = {
      id: uuidv7(),
      ownerUserId: uuidv7(),
      applicationId: uuidv7(),
      ...coverLetterContext({ ...evidence, now: approvedAt }),
      noticeVersion: "bedrock-cover-letter.v1",
      approvedAt,
      expiresAt: new Date(approvedAt.getTime() + 900_000),
    };
    await sql`INSERT INTO identity.users (id) VALUES (${identity.ownerUserId})`;
    const reserved = await documents.reserve({
      id: identity.id,
      ownerUserId: identity.ownerUserId,
      applicationId: identity.applicationId,
      jobRevision: identity.jobContextHash,
      confirmedFactsHash: identity.confirmedFactsHash,
    });
    const prepared = prepareOriginalCoverLetterRequest(identity, { ...evidence, now: approvedAt });
    if (!prepared) throw Error("the synthetic profile and job no longer build a request");
    await work.issue({
      ownerUserId: identity.ownerUserId,
      documentId: identity.id,
      purpose: "provider_dispatch",
      requestSha256: prepared.requestSha256,
      consentExpiresAt: identity.expiresAt,
    });
    return { evidence, identity, version: reserved.version };
  }

  /** The task's composition (`native-memory-session.ts`), on the stores themselves instead of the owner RPC. */
  async function generate(input: Awaited<ReturnType<typeof approved>>) {
    const { evidence, identity } = input;
    let modelCalls = 0;
    /** Why a draft was withheld, as the task reports it: fixed codes, never text. */
    const withheldFor: string[] = [];
    // Passes every call through unchanged; it only counts them.
    const counted: BedrockConversePort = {
      converse: (request, options) => {
        modelCalls += 1;
        return bedrock.converse(request, options);
      },
    };
    const provider = (temperature?: number) =>
      new BedrockConverseProvider({
        modelId: GENERATION_MODEL,
        enabled: () => true,
        port: counted,
        maxOutputTokens: 2_048,
        ...(temperature === undefined ? {} : { temperature }),
      });
    const retrying = retryOnceProvider(provider(), provider(0.4));
    const source = { load: async () => evidence };
    let claimed: Parameters<typeof completion.claimOriginalCompletion>[0] | undefined;
    const memory = new TemporaryMaterialStore();
    memories.push(memory);
    const letters = new TemporaryCoverLetterService(
      memory,
      source,
      {
        claimOriginalCompletion: async (material) =>
          claimed ? completion.claimOriginalCompletion(claimed, material) : "unavailable",
      },
      () => true,
    );
    const actor = new OriginalCoverLetterGenerationActor(
      source,
      new ModelGateway(retrying.provider, { enabled: () => true }),
      {
        claimProviderDispatch: async (request) => {
          const claim = await work.claimProviderDispatch(request);
          if (claim.kind === "claimed") claimed = claim.reference;
          return claim;
        },
        settleProviderDispatch: (reference, findings) => {
          withheldFor.push(...(findings ?? []));
          return work.settleProviderDispatch(reference);
        },
        settleRejectedProviderDispatch: (reference) =>
          work.settleRejectedProviderDispatch(reference),
        settleUndispatchedProviderDispatch: (reference) =>
          work.settleUndispatchedProviderDispatch(reference),
      },
      letters,
      () => true,
      () => new Date(),
      input.version,
      retrying.judge,
    );
    const outcome = await actor.generate(identity);
    return { outcome, letters, modelCalls, withheldFor };
  }

  it("writes a grounded cover letter with the real model and records it once in the database", async () => {
    const candidate = await approved();
    const { outcome, letters, modelCalls, withheldFor } = await generate(candidate);
    // On a failure this shows how many calls were made and the codes the last draft was withheld for.
    expect({ kind: outcome.kind, modelCalls, withheldFor }).toMatchObject({
      kind: "ready",
      withheldFor: [],
    });
    if (outcome.kind !== "ready") return;
    expect(modelCalls).toBeGreaterThanOrEqual(1);
    expect(modelCalls).toBeLessThanOrEqual(2);

    // Every paragraph the candidate would see cites facts from this profile and nothing else.
    const preview = await letters.preview({ ...outcome.reference });
    const shown = structuredClone(preview.value) as unknown as {
      paragraphs: { text: string; factIds: string[] }[];
    };
    preview.release();
    const known = new Set(facts.map((item) => item.id));
    expect(shown.paragraphs.length).toBeGreaterThan(0);
    for (const paragraph of shown.paragraphs) {
      expect(paragraph.text.length).toBeGreaterThan(20);
      expect(paragraph.factIds.length).toBeGreaterThan(0);
      for (const factId of paragraph.factIds) expect(known.has(factId)).toBe(true);
    }
    expect(outcome.letter.sourceFactIds.length).toBeGreaterThan(0);

    // The ledger: one settled dispatch, and a completion bound to this content that expires after 30 minutes.
    const [authorization] = await sql`
      SELECT state FROM documents.cover_letter_work_authorizations
      WHERE document_id = ${candidate.identity.id} AND purpose = 'provider_dispatch'`;
    expect(authorization?.state).toBe("settled");
    const [row] = await sql`
      SELECT material_sha256 AS sha,
        (material_expires_at_ms - material_completed_at_ms)::double precision AS lifetime
      FROM documents.cover_letters WHERE id = ${candidate.identity.id}`;
    expect(row).toMatchObject({ sha: outcome.reference.contentSha256, lifetime: 1_800_000 });

    // The same approval cannot be used for a second model call.
    const again = await generate(candidate);
    expect(again.outcome.kind).not.toBe("ready");
    expect(again.modelCalls).toBe(0);
  }, 120_000);

  it("makes no model call when no dispatch was authorized for the request", async () => {
    const candidate = await approved();
    await work.revokeUnclaimed(candidate.identity.ownerUserId, candidate.identity.id);
    const { outcome, modelCalls } = await generate(candidate);
    expect(outcome.kind).not.toBe("ready");
    expect(modelCalls).toBe(0);
  }, 60_000);
});
