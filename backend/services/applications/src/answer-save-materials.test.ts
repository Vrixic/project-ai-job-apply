import type { TemporaryMaterialReference } from "@ai-job-apply/domain";
import { describe, expect, it, vi } from "vitest";
import type { FieldDefinition } from "./field-policy.js";
import { assemblePacket } from "./packet.js";
import { type ApplicationStorePort, ApplicationsService } from "./service.js";
import { type ApplicationView, requestsResumeGeneration } from "./store.js";
import {
  APPLICATION_ID,
  definitions as baseDefinitions,
  HASH_A,
  HASH_C,
  JOB_ID,
  NOW,
  PACKET_ID,
  packetInputs,
  USER_ID,
} from "./test-support.js";

const HASH_D = "d".repeat(64);
const LETTER_ID = "00000000-0000-7000-8000-00000000c0de";

const definitions: ReadonlyMap<string, FieldDefinition> = new Map([
  ...baseDefinitions,
  ...(["documents.resume", "documents.cover_letter"] as const).map(
    (key) =>
      [
        key,
        {
          key,
          label: key,
          valueType: "file",
          sensitivity: "standard",
          answerPolicy: "explicit_each_time",
        } satisfies FieldDefinition,
      ] as const,
  ),
]);

const completedAtMs = NOW.getTime() - 60_000;
const resumeMaterial: TemporaryMaterialReference = {
  schemaVersion: 1,
  kind: "tailored_resume",
  generationId: PACKET_ID,
  ownerUserId: USER_ID,
  applicationId: APPLICATION_ID,
  version: 1,
  contentSha256: HASH_C,
  completedAtMs,
  expiresAtMs: completedAtMs + 1_800_000,
};
const letterMaterial: TemporaryMaterialReference = {
  ...resumeMaterial,
  kind: "cover_letter",
  generationId: LETTER_ID,
  contentSha256: HASH_D,
};

/** The packet the candidate is looking at: a live generated resume and a live cover letter. */
function currentPacket() {
  return assemblePacket(
    packetInputs({
      form: null,
      artifactHashes: { resume: HASH_C, coverLetter: HASH_D },
      temporaryMaterials: [resumeMaterial, letterMaterial],
      fields: [
        {
          fieldKey: "documents.resume",
          value: HASH_C,
          origin: "generated",
          sourceFactIds: [],
          sourceConfirmed: true,
          confidence: 1,
        },
        {
          fieldKey: "documents.cover_letter",
          value: HASH_D,
          origin: "generated",
          sourceFactIds: [LETTER_ID],
          sourceConfirmed: true,
          confidence: 0.9,
        },
      ],
    }),
    definitions,
  );
}

function setup(clock: Date) {
  const view: ApplicationView = {
    application: {
      id: APPLICATION_ID,
      ownerUserId: USER_ID,
      canonicalJobId: JOB_ID,
      revision: 3,
      status: "review_required",
      currentPacketId: PACKET_ID,
      createdAt: NOW,
      updatedAt: NOW,
    },
    currentPacket: currentPacket(),
    approval: null,
    attempts: [],
    currentAction: "review_and_approve",
  };
  const createPacket = vi.fn(async () => ({ replayed: true, view }));
  // A fresh packet for new answers has no resume of its own: native generation would make one.
  const packets = {
    prepare: vi.fn(async () => ({
      jobRevision: HASH_A,
      form: null,
      fields: [
        {
          fieldKey: "questions.why_company",
          value: "The mission",
          origin: "user_entered" as const,
          sourceFactIds: [],
          sourceConfirmed: true,
          confidence: 1,
        },
      ],
      artifactHashes: {},
    })),
  };
  const service = new ApplicationsService({
    store: {
      getApplication: vi.fn(async () => view),
      createPacket,
    } as unknown as ApplicationStorePort,
    packets,
    bindings: { resolve: async () => ({ jobRevision: HASH_A, formHash: null }) },
    jobs: { activeJob: async () => ({ title: "Engineer", company: "Synthetic Co" }) },
    clock: () => clock,
  });
  return { service, createPacket };
}

type Created = {
  packet: {
    artifactHashes: { resume?: string; coverLetter?: string };
    fields: { fieldKey: string; value: unknown; origin: string }[];
    temporaryMaterials?: TemporaryMaterialReference[];
  };
  resume?: "generate" | "uploaded";
};

async function saveAnswer(clock: Date, resume: "generate" | "uploaded" = "generate") {
  const fixture = setup(clock);
  await fixture.service.preparePacket(
    USER_ID,
    APPLICATION_ID,
    {
      expectedRevision: 3,
      userEntries: [{ fieldKey: "questions.why_company", value: "The mission" }],
      resume,
    },
    "synthetic-key",
  );
  const [[created]] = fixture.createPacket.mock.calls as unknown as [[Created]];
  return created;
}

describe("saving answers on a generated resume", () => {
  it("keeps the live resume, so its hash and preview stay the ones the candidate saw", async () => {
    const { packet } = await saveAnswer(NOW);
    expect(packet.artifactHashes.resume).toBe(HASH_C);
    expect(packet.temporaryMaterials).toContainEqual(resumeMaterial);
    expect(packet.fields.filter((field) => field.fieldKey === "documents.resume")).toEqual([
      expect.objectContaining({ value: HASH_C, origin: "generated" }),
    ]);
  });

  it("keeps the live cover letter", async () => {
    const { packet } = await saveAnswer(NOW);
    expect(packet.artifactHashes.coverLetter).toBe(HASH_D);
    expect(packet.temporaryMaterials).toContainEqual(letterMaterial);
    expect(packet.fields.filter((field) => field.fieldKey === "documents.cover_letter")).toEqual([
      expect.objectContaining({ value: HASH_D, origin: "generated" }),
    ]);
    // The new answer is in the same packet.
    expect(packet.fields).toContainEqual(
      expect.objectContaining({ fieldKey: "questions.why_company", value: "The mission" }),
    );
  });

  it("starts no new resume generation while the packet carries a live resume", async () => {
    const created = await saveAnswer(NOW);
    expect(requestsResumeGeneration(created, true)).toBe(false);
  });

  it("carries nothing expired, so an expired resume is generated again", async () => {
    const created = await saveAnswer(new Date(resumeMaterial.expiresAtMs + 1));
    expect(created.packet.artifactHashes).toEqual({});
    expect(created.packet.temporaryMaterials ?? []).toEqual([]);
    expect(created.packet.fields.some((field) => field.fieldKey.startsWith("documents."))).toBe(
      false,
    );
    expect(requestsResumeGeneration(created, true)).toBe(true);
  });

  it("leaves a packet for the uploaded resume as it was prepared", async () => {
    const created = await saveAnswer(NOW, "uploaded");
    expect(created.packet.artifactHashes).toEqual({});
    expect(created.packet.temporaryMaterials ?? []).toEqual([]);
    expect(requestsResumeGeneration(created, true)).toBe(false);
  });

  it("asks for a generation only for a native packet with no resume of its own", () => {
    const packet = { temporaryMaterials: [letterMaterial] };
    expect(requestsResumeGeneration({ packet }, true)).toBe(true);
    expect(requestsResumeGeneration({ packet }, false)).toBe(false);
    expect(requestsResumeGeneration({ packet: {}, resume: "uploaded" }, true)).toBe(false);
    expect(
      requestsResumeGeneration({ packet: { temporaryMaterials: [resumeMaterial] } }, true),
    ).toBe(false);
  });
});
