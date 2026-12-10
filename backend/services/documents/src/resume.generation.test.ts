/**
 * Resume generation, start to finish, with only the model's reply faked.
 * Real prompt, answer checks, factuality check, fallback to the deterministic tailor, and PDF output.
 * Run with `pnpm test:generation` after any change to generation code (see AGENTS.md).
 */
import { createHash } from "node:crypto";
import {
  type BedrockConverseOutput,
  type BedrockConversePort,
  BedrockConverseProvider,
  ModelGateway,
} from "@ai-job-apply/ai-sdk";
import { describe, expect, it, vi } from "vitest";
import {
  createNativeResumeSession,
  type NativeResumeIdentity,
  nativeResumeJobHash,
} from "./native-resume-session.js";
import { parse, resumePdf } from "./render/original/test-support.js";
import { buildResumeAst } from "./resume-ast/build.js";
import {
  createLiveTailor,
  LIVE_TAILORING_OUTPUT,
  renderLiveTailoringPrompt,
} from "./tailoring/live-tailor.js";
import { TAILORING_VERSION } from "./tailoring/tailor.js";

// The real claim only exists on Linux, where the isolated process runs.
vi.mock("./native-material-process.js", () => ({ claimNativeMaterialProcess: () => undefined }));

const id = (n: number) => `019a4000-0000-7000-8000-${String(n).padStart(12, "0")}`;
const job = { title: "Graphics Programmer", description: "Vulkan renderer shader work" };
const MODEL = "us.anthropic.claude-sonnet-4-6";

type Entries = { entryId: string; bullets: { id: string }[] }[];
const answer = (entries: Entries): BedrockConverseOutput => ({
  stopReason: "tool_use",
  output: {
    message: {
      role: "assistant",
      content: [
        { toolUse: { toolUseId: "t", name: LIVE_TAILORING_OUTPUT.name, input: { entries } } },
      ],
    },
  },
});
const CUT_OFF: BedrockConverseOutput = { stopReason: "max_tokens", output: {} };

/**
 * `reply` builds the model's answer from the bullets it was offered, under the names the request carries
 * (ADR-059 decision 42). Without it, no model is composed.
 */
async function generate(reply?: (offered: Entries) => BedrockConverseOutput) {
  const original = await resumePdf();
  const document = await parse(original);
  const offered: Entries = (
    renderLiveTailoringPrompt(buildResumeAst(document), job)?.sent ?? []
  ).map((entry) => ({
    entryId: entry.entryId,
    bullets: entry.bulletIds.map((bulletId) => ({ id: bulletId })),
  }));
  const model = vi.fn<BedrockConversePort["converse"]>(async () => {
    if (!reply) throw new Error("the model must not be called");
    return reply(offered);
  });
  const gateway = new ModelGateway(
    new BedrockConverseProvider({
      modelId: MODEL,
      enabled: () => true,
      port: { converse: model },
      output: LIVE_TAILORING_OUTPUT,
    }),
    { enabled: () => true, maxInputChars: 60_000, maxOutputChars: 16_000 },
  );
  const identity: NativeResumeIdentity = {
    generationId: id(1),
    ownerUserId: id(2),
    applicationId: id(3),
    version: 1,
    baseDocumentId: document.documentId,
    baseVersion: document.version,
    baseSha256: createHash("sha256").update(original).digest("hex"),
    jobContextSha256: nativeResumeJobHash(job),
  };
  const session = createNativeResumeSession({
    identity,
    source: {
      load: async () => ({
        document,
        job,
        originalPdfBase64: Buffer.from(original).toString("base64"),
      }),
    },
    checkAdmission: async () => undefined,
    completion: { claimOriginalCompletion: async () => "claimed" } as never,
    kernel: {
      shortenBoot: () => undefined,
      bindCompletion: () => undefined,
      terminate: () => {
        throw new Error("terminated");
      },
    },
    enabled: () => true,
    ...(reply ? { liveTailor: createLiveTailor({ gateway }) } : {}),
  } as Parameters<typeof createNativeResumeSession>[0]);
  const generated = await session.generate();
  const preview = await session.read(generated.reference, "preview");
  const sections = JSON.stringify(preview.value);
  preview.release();
  const pdf = await session.read(generated.reference, "pdf");
  const pdfBytes = (pdf.value as { bytes: Uint8Array }).bytes.length;
  pdf.release();
  return {
    usedModelChoice: generated.tailoringVersion !== TAILORING_VERSION,
    contentSha256: generated.reference.contentSha256,
    sections,
    pdfBytes,
    modelCalls: model.mock.calls.length,
    offered,
  };
}

const reversed = (offered: Entries) =>
  answer(offered.map((entry) => ({ ...entry, bullets: [...entry.bullets].reverse() })));

describe("resume generation", () => {
  it("produces a readable resume and a PDF without a model", async () => {
    const result = await generate();
    expect(result).toMatchObject({ usedModelChoice: false, modelCalls: 0 });
    expect(result.sections.length).toBeGreaterThan(100);
    expect(result.pdfBytes).toBeGreaterThan(1_000);
  });

  it("uses the model's choice of the candidate's own bullets, with one model call", async () => {
    const plain = await generate();
    const result = await generate(reversed);
    expect(result.offered.length).toBeGreaterThan(0);
    expect(result).toMatchObject({ usedModelChoice: true, modelCalls: 1 });
    expect(result.contentSha256).not.toBe(plain.contentSha256);
    expect(result.pdfBytes).toBeGreaterThan(1_000);
  });

  it("still produces the plain resume when the model's reply is cut off", async () => {
    const plain = await generate();
    const result = await generate(() => CUT_OFF);
    expect(result).toMatchObject({ usedModelChoice: false, modelCalls: 1 });
    expect(result.contentSha256).toBe(plain.contentSha256);
  });

  it("still produces the plain resume when the model names a bullet that is not the candidate's", async () => {
    const plain = await generate();
    const result = await generate((offered) =>
      answer(
        offered.map((entry, index) =>
          index === 0 ? { ...entry, bullets: [...entry.bullets, { id: "not-a-bullet" }] } : entry,
        ),
      ),
    );
    expect(result).toMatchObject({ usedModelChoice: false, modelCalls: 1 });
    expect(result.contentSha256).toBe(plain.contentSha256);
  });
});
