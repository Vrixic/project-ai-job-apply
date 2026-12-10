/**
 * Cover-letter generation, start to finish, with only the model's reply faked.
 * Real prompt, grounding check, one-retry rule, document creation, PDF and DOCX checks.
 * Run with `pnpm test:generation` after any change to generation code (see AGENTS.md).
 */
import {
  type BedrockConverseOutput,
  type BedrockConversePort,
  BedrockConverseProvider,
  coverLetterContext,
  GROUNDED_PARAGRAPHS_NAME,
  ModelGateway,
} from "@ai-job-apply/ai-sdk";
import type { GraphFact } from "@ai-job-apply/domain";
import { afterEach, describe, expect, it, vi } from "vitest";
import { COVER_LETTER_PROVIDER_MODEL } from "./cover-letter-provider-contract.js";
import { OriginalCoverLetterGenerationActor } from "./original-cover-letter-generation.js";
import { retryOnceProvider } from "./retry-once-provider.js";
import { TemporaryCoverLetterService } from "./temporary-cover-letter.js";
import { TemporaryMaterialStore } from "./temporary-materials.js";

const NOW = Date.parse("2026-10-05T12:00:00Z");
const id = (n: number) => `019d04cf-1f80-7000-8000-${String(n).padStart(12, "0")}`;
const SKILL = id(4);
const EMPLOYER = id(6);
const fact = (factId: string, kind: string, value: string): GraphFact => ({
  id: factId,
  kind,
  key: kind,
  value,
  verification: "confirmed",
  sensitivity: "standard",
  source: { type: "user", reference: "synthetic" },
  version: 1,
});
const facts = [fact(SKILL, "skill", "TypeScript"), fact(EMPLOYER, "employment", "Acme Corp")];
const job = { title: "Engineer", company: "Synthetic", description: "Build reliable systems." };

type Paragraph = { text: string; factIds: string[] };
const draft = (...paragraphs: Paragraph[]): BedrockConverseOutput => ({
  stopReason: "tool_use",
  output: {
    message: {
      role: "assistant",
      content: [
        { toolUse: { toolUseId: "t", name: GROUNDED_PARAGRAPHS_NAME, input: { paragraphs } } },
      ],
    },
  },
});
const GOOD = draft({ text: "I have experience with TypeScript.", factIds: [SKILL] });
const INVENTED = draft({ text: "I led work at Globex.", factIds: [SKILL] });
const CUT_OFF: BedrockConverseOutput = { stopReason: "max_tokens", output: {} };

const stores: TemporaryMaterialStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.dispose();
});

/** The model answers with `replies`, in order. Everything else is the production code. */
async function generate(...replies: BedrockConverseOutput[]) {
  const evidence = { facts: structuredClone(facts), job: { ...job } };
  const source = { load: async () => evidence };
  const identity = {
    id: id(3),
    ownerUserId: id(1),
    applicationId: id(2),
    ...coverLetterContext({ ...evidence, now: new Date(NOW) }),
    noticeVersion: "bedrock-cover-letter.v1",
    approvedAt: new Date(NOW),
    expiresAt: new Date(NOW + 900_000),
  };
  const queue = [...replies];
  const model = vi.fn<BedrockConversePort["converse"]>(async () => {
    const next = queue.shift();
    if (!next) throw new Error("the model was called more often than the test allows");
    return next;
  });
  const provider = (temperature: number) =>
    new BedrockConverseProvider({
      modelId: COVER_LETTER_PROVIDER_MODEL.model,
      enabled: () => true,
      port: { converse: model },
      temperature,
    });
  const retrying = retryOnceProvider(provider(0), provider(0.4));
  const work = {
    claimProviderDispatch: vi.fn(async (input: { documentId: string; requestSha256: string }) => ({
      kind: "claimed" as const,
      reference: {
        id: id(5),
        documentId: input.documentId,
        purpose: "provider_dispatch" as const,
        requestSha256: input.requestSha256,
      },
    })),
    settleProviderDispatch: vi.fn(async (_reference: unknown, _findings?: readonly string[]) => {}),
    settleRejectedProviderDispatch: vi.fn(async () => {}),
    settleUndispatchedProviderDispatch: vi.fn(async () => {}),
  };
  const memory = new TemporaryMaterialStore({ wallNow: () => NOW, monotonicNow: () => NOW });
  stores.push(memory);
  const letters = new TemporaryCoverLetterService(
    memory,
    source,
    { claimOriginalCompletion: async () => "claimed" as const },
    () => true,
    () => new Date(NOW),
  );
  const actor = new OriginalCoverLetterGenerationActor(
    source,
    new ModelGateway(retrying.provider, { enabled: () => true, clock: () => new Date(NOW) }),
    work,
    letters,
    () => true,
    () => new Date(NOW),
    1,
    retrying.judge,
  );
  const outcome = await actor.generate(identity);
  let text = "";
  if (outcome.kind === "ready") {
    const preview = await letters.preview({ ...outcome.reference });
    text = JSON.stringify(preview.value);
    preview.release();
  }
  return {
    kind: outcome.kind,
    text,
    modelCalls: model.mock.calls.length,
    withheldFor: work.settleProviderDispatch.mock.calls[0]?.[1],
    settledRejected: work.settleRejectedProviderDispatch.mock.calls.length,
  };
}

describe("cover-letter generation", () => {
  it("turns a grounded draft into a readable cover letter with one model call", async () => {
    const result = await generate(GOOD);
    expect(result).toMatchObject({ kind: "ready", modelCalls: 1, withheldFor: undefined });
    expect(result.text).toContain("I have experience with TypeScript.");
  });

  it("keeps a draft that names an employer from the profile without citing it", async () => {
    const result = await generate(
      draft({ text: "At Acme Corp I worked daily with TypeScript.", factIds: [SKILL] }),
    );
    expect(result).toMatchObject({ kind: "ready", modelCalls: 1 });
  });

  it("keeps a draft that cites the same fact twice in one paragraph", async () => {
    const result = await generate(
      draft({ text: "I have experience with TypeScript.", factIds: [SKILL, SKILL] }),
    );
    expect(result).toMatchObject({ kind: "ready", modelCalls: 1 });
  });

  it("asks the model once more when the first reply is cut off", async () => {
    expect(await generate(CUT_OFF, GOOD)).toMatchObject({ kind: "ready", modelCalls: 2 });
  });

  it("asks the model once more when the first draft invents an employer", async () => {
    expect(await generate(INVENTED, GOOD)).toMatchObject({ kind: "ready", modelCalls: 2 });
  });

  it("fails after two unusable drafts, says why, and never asks a third time", async () => {
    expect(await generate(INVENTED, INVENTED)).toMatchObject({
      kind: "failed",
      modelCalls: 2,
      withheldFor: ["ungrounded_entity"],
      text: "",
    });
  });

  it("fails after two cut-off replies and settles the request as rejected", async () => {
    expect(await generate(CUT_OFF, CUT_OFF)).toMatchObject({
      kind: "failed",
      modelCalls: 2,
      settledRejected: 1,
    });
  });
});
