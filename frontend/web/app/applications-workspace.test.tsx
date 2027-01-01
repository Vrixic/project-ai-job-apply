// @vitest-environment jsdom

import { createHash } from "node:crypto";
import type { Application, ApplicationTemporaryMaterial } from "@ai-job-apply/api-contracts";
import axe from "axe-core";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetApplyMemory } from "../lib/apply-memory";
import { SALARY_QUESTION } from "../lib/salary-expectation";
import { SCREENING_QUESTIONS } from "../lib/screening-questions";
import {
  cachedUploadedResume,
  dropUploadedResume,
  holdUploadedResume,
  uploadedResumeKey,
} from "../lib/uploaded-resume-cache";
import { canRemove } from "./application-list-state";
import { ApplicationsWorkspace } from "./applications-workspace";

// The viewer needs a canvas that jsdom does not have; it is proven in a real browser separately.
vi.mock("./resume-pdf-viewer", async () => {
  const react = await import("react");
  return {
    ResumePdfViewer: ({ label, onRendered }: { label: string; onRendered(): void }) => {
      react.useEffect(() => onRendered(), [onRendered]);
      return react.createElement("div", { role: "img", "aria-label": label });
    },
  };
});

vi.mock("./resume-diff-viewer", async () => {
  const react = await import("react");
  return {
    ResumeDiffViewer: ({ onReady }: { onReady?(ready: boolean): void }) => {
      react.useEffect(() => onReady?.(true), [onReady]);
      return react.createElement("section", { "aria-label": "Comparison" });
    },
  };
});

const APP = "00000000-0000-7000-8000-000000000001";
const JOB = "00000000-0000-7000-8000-000000000002";
const DOC = "00000000-0000-7000-8000-000000000030";
const GEN = "00000000-0000-7000-8000-000000000020";
const CONTENT_HASH = "c".repeat(64);
const LETTER = "00000000-0000-7000-8000-0000000000c1";
const LETTER_GEN = "00000000-0000-7000-8000-000000000021";
const LETTER_HASH = "f".repeat(64);
const PDF_BYTES = Buffer.from("%PDF-1.4 synthetic resume");
const PDF_BASE64 = PDF_BYTES.toString("base64");
const PDF_SHA256 = createHash("sha256").update(PDF_BYTES).digest("hex");
const UPLOADED_HASH = "d".repeat(64);
const ownResume = (id: string, fileName: string, day: string, sha256: string) => ({
  id,
  fileName,
  sha256,
  status: "parsed",
  createdAt: `${day}T12:00:00.000Z`,
  updatedAt: `${day}T12:00:00.000Z`,
});
const OWN_RESUME = ownResume(DOC, "pat-resume.pdf", "2026-11-01", UPLOADED_HASH);
const OLDER_DOC = "00000000-0000-7000-8000-000000000031";
const OLDER_HASH = "9".repeat(64);
const OLDER_RESUME = ownResume(OLDER_DOC, "pat-older.pdf", "2026-10-01", OLDER_HASH);
const APPLY_URL = "https://boards.example.test/jobs/1";
const EXTENSION_ID = "a".repeat(32);

type Mode = "ready" | "failed" | "no_resume" | "timed_out" | "never";

/** An in-memory stand-in for the Applications BFF. Nothing here reaches a network or a provider. */
class FakeBff {
  app: Application | undefined;
  mode: Mode = "ready";
  /** GET reads of the application that pass before a generation resolves. */
  pollsUntilResolved = 2;
  polls = 0;
  /** How many tailored resumes the service began to make: each one is paid for. */
  generationsStarted = 0;
  revision = 1;
  packetCounter = 0;
  needsInput = false;
  sensitive = false;
  calls: Array<{ method: string; url: string; body?: Record<string, unknown> }> = [];
  material: ApplicationTemporaryMaterial | undefined;
  failPreview = false;
  /** Holds every resume read until it settles, as a slow connection does. */
  resumeGate: Promise<void> | undefined;
  /** The one cover letter the server is writing or has finished. */
  /** What a server that does not know the field, or no longer has the resume, answers. */
  refuseChosenResume = false;
  /** A server that puts its newest resume in whatever was asked. */
  ignoreChosenResume = false;
  letter: { state: "queued" | "succeeded" | "failed"; result?: unknown } | undefined;
  /** Another answer the service fills differently the next time the packet is prepared. */
  noticePeriod: string | undefined;
  /** The extension's report lands just before the candidate's own answer does. */
  recordedMeanwhile = false;
  /** Whether the approval has lapsed for the server, which then logs what was already sent. */
  record: "accept" | "refuse" | "down" | "old_server" = "refuse";

  private packet(
    resume: "generate" | "uploaded",
    userEntries: ReadonlyArray<{ fieldKey: string; value: unknown }> = [],
    documentId = DOC,
  ) {
    const uploadedHash = documentId === OLDER_DOC ? OLDER_HASH : UPLOADED_HASH;
    this.packetCounter += 1;
    const hash = (this.packetCounter.toString(16).padStart(2, "0") + "e".repeat(62)).slice(0, 64);
    const fields: Record<string, unknown>[] = [
      {
        fieldKey: "contact.email",
        value: "candidate@example.test",
        origin: "confirmed_fact",
        sourceFactIds: [DOC],
        confidence: 1,
        disposition: "auto",
        reasons: [],
        requiresReview: false,
      },
    ];
    if (this.noticePeriod)
      fields.push({
        fieldKey: "job.notice_period",
        value: this.noticePeriod,
        origin: "confirmed_fact",
        sourceFactIds: [DOC],
        confidence: 1,
        disposition: "auto",
        reasons: [],
        requiresReview: false,
      });
    // The service carries each entry the candidate sent as their own (user entered) field.
    for (const entry of userEntries)
      fields.push({
        fieldKey: entry.fieldKey,
        value: entry.value,
        origin: "user_entered",
        sourceFactIds: [],
        confidence: 1,
        disposition: "review",
        reasons: ["explicit_each_time"],
        requiresReview: true,
      });
    if (
      this.sensitive &&
      !userEntries.some((entry) => entry.fieldKey === "authorization.work_in_country")
    )
      fields.push({
        fieldKey: "authorization.work_in_country",
        value: true,
        origin: "user_entered",
        sourceFactIds: [],
        confidence: 1,
        disposition: "review",
        reasons: ["restricted_answer", "never_infer"],
        requiresReview: true,
      });
    if (this.needsInput && !userEntries.some((entry) => entry.fieldKey === "questions.why_company"))
      fields.push({
        fieldKey: "questions.why_company",
        value: null,
        origin: "confirmed_fact",
        sourceFactIds: [],
        confidence: 0.4,
        disposition: "user_action",
        reasons: ["unsupported_value"],
        requiresReview: true,
      });
    if (resume === "uploaded")
      fields.push({
        fieldKey: "documents.resume",
        value: uploadedHash,
        origin: "confirmed_fact",
        sourceFactIds: [documentId],
        confidence: 1,
        disposition: "review",
        reasons: ["explicit_each_time"],
        requiresReview: true,
      });
    return {
      id: `00000000-0000-7000-8000-0000000001${String(this.packetCounter).padStart(2, "0")}`,
      version: this.packetCounter,
      packetHash: hash,
      jobRevision: hash,
      artifactHashes: resume === "uploaded" ? { resume: uploadedHash } : {},
      fields,
      createdAt: new Date().toISOString(),
    };
  }

  private base(status: Application["status"], extras: Record<string, unknown> = {}) {
    this.revision += 1;
    const now = new Date().toISOString();
    return {
      id: APP,
      canonicalJobId: JOB,
      status,
      revision: this.revision,
      currentAction:
        status === "approved"
          ? "ready_to_submit"
          : status === "review_required"
            ? "review_and_approve"
            : "prepare_packet",
      attempts: [],
      createdAt: now,
      updatedAt: now,
      ...extras,
    } as unknown as Application;
  }

  private resolveGeneration() {
    const app = this.app;
    const packet = app?.currentPacket;
    if (!app || !packet || app.resumeGeneration?.state !== "preparing") return;
    this.polls += 1;
    if (this.polls < this.pollsUntilResolved || this.mode === "never") return;
    const requestedAt = app.resumeGeneration.requestedAt;
    if (this.mode === "ready") {
      this.material = {
        schemaVersion: 1,
        kind: "tailored_resume",
        generationId: GEN,
        version: 1,
        contentSha256: CONTENT_HASH,
        completedAtMs: Date.now(),
        expiresAtMs: Date.now() + 1_800_000,
      };
      const next = this.packet("generate");
      next.artifactHashes = { resume: CONTENT_HASH };
      next.fields.push({
        fieldKey: "documents.resume",
        value: CONTENT_HASH,
        origin: "generated",
        sourceFactIds: [],
        confidence: 1,
        disposition: "review",
        reasons: ["explicit_each_time", "generated_content"],
        requiresReview: true,
      });
      this.app = this.base("review_required", {
        currentPacket: { ...next, temporaryMaterials: [this.material] },
        resumeGeneration: { state: "ready", requestedAt },
      });
      return;
    }
    this.app = this.base("review_required", {
      currentPacket: packet,
      resumeGeneration: {
        state: "failed",
        errorCode:
          this.mode === "no_resume"
            ? "no_resume"
            : this.mode === "timed_out"
              ? "generation_timed_out"
              : "generation_failed",
        requestedAt,
      },
    });
  }

  /** Asking for a letter rebuilds the packet around the live resume, as the service does. */
  private rebuild(materials: ApplicationTemporaryMaterial[], letterHash?: string) {
    const previous = this.app?.currentPacket;
    const next = this.packet("generate");
    this.app = this.base("review_required", {
      currentPacket: {
        ...next,
        fields: previous?.fields ?? next.fields,
        artifactHashes: {
          ...(materials.some((item) => item.kind === "tailored_resume")
            ? { resume: CONTENT_HASH }
            : {}),
          ...(letterHash ? { coverLetter: letterHash } : {}),
        },
        temporaryMaterials: materials,
      },
      ...(this.app?.resumeGeneration ? { resumeGeneration: this.app.resumeGeneration } : {}),
    });
    return this.app;
  }
  private liveResume() {
    return (this.app?.currentPacket?.temporaryMaterials ?? []).filter(
      (item) => item.kind === "tailored_resume",
    );
  }
  finishLetter() {
    const material = {
      schemaVersion: 1,
      kind: "cover_letter",
      generationId: LETTER_GEN,
      version: 1,
      contentSha256: LETTER_HASH,
      completedAtMs: Date.now(),
      expiresAtMs: Date.now() + 1_800_000,
    } as ApplicationTemporaryMaterial;
    const app = this.rebuild([...this.liveResume(), material], LETTER_HASH);
    this.letter = {
      state: "succeeded",
      result: { packetId: app.currentPacket?.id, revision: app.revision },
    };
  }

  fetch = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = init?.body
      ? (JSON.parse(String(init.body)) as Record<string, unknown>)
      : undefined;
    this.calls.push({ method, url, ...(body ? { body } : {}) });
    const json = (value: unknown, status = 200) =>
      new Response(JSON.stringify(value), {
        status,
        headers: {
          "content-type": status >= 400 ? "application/problem+json" : "application/json",
          "cache-control": "no-store",
        },
      });
    if (url === "/api/platform/applications/search")
      return json({ items: this.app ? [this.app] : [] });
    if (url === "/api/platform/applications" && method === "POST") {
      this.app = this.base("preparing");
      return json(this.app, 201);
    }
    if (!this.app || !url.startsWith(`/api/platform/applications/${APP}`))
      return json({ code: "application_not_found" }, 404);
    const rest = url.slice(`/api/platform/applications/${APP}`.length);
    if (rest === "" && method === "GET") {
      this.resolveGeneration();
      return json(this.app);
    }
    if (rest === "/packets" && method === "POST" && body?.coverLetter) {
      if (this.letter?.state === "queued" || body.expectedRevision !== this.app.revision)
        return json({ code: "application_revision_conflict" }, 409);
      this.rebuild(this.liveResume());
      this.letter = { state: "queued" };
      return json({ id: LETTER, applicationId: APP, state: "queued" }, 202);
    }
    if (rest === `/preparations/${LETTER}` && this.letter)
      return json({
        id: LETTER,
        applicationId: APP,
        ...this.letter,
        ...(this.letter.state === "failed" ? { errorCode: "grounding_failed" } : {}),
      });
    if (rest.startsWith("/cover-letter/content") && method === "GET") {
      const material = this.app.currentPacket?.temporaryMaterials?.find(
        (item) => item.kind === "cover_letter",
      );
      if (!material) return json({ code: "application_packet_stale" }, 409);
      return json({
        status: "ready",
        matchesPacket: true,
        reviewRequired: true,
        documentId: LETTER_GEN,
        version: 1,
        contentSha256: LETTER_HASH,
        paragraphs: [{ text: "Synthetic letter text.", factIds: [DOC] }],
        model: {
          provider: "bedrock",
          model: "us.anthropic.claude-sonnet-4-6",
          version: "us.anthropic.claude-sonnet-4-6",
        },
        promptVersion: "1",
        temporaryMaterial: material,
      });
    }
    if (rest === "/packets" && method === "POST") {
      if (this.app.status === "approved") return json({ code: "application_state_conflict" }, 409);
      const resume = body?.resume === "uploaded" ? "uploaded" : "generate";
      if (body?.resumeDocumentId && this.refuseChosenResume)
        return json({ code: "application_resume_unavailable" }, 409);
      const packet = this.packet(
        resume,
        (body?.userEntries ?? []) as Array<{ fieldKey: string; value: unknown }>,
        this.ignoreChosenResume ? DOC : ((body?.resumeDocumentId as string | undefined) ?? DOC),
      );
      // A tailored resume that is still good is kept, as the service does; no new one is made.
      const kept = (this.app.currentPacket?.temporaryMaterials ?? []).filter(
        (item) => item.expiresAtMs > Date.now() + 120_000,
      );
      if (resume === "generate" && kept.some((item) => item.kind === "tailored_resume")) {
        const letterKept = kept.some((item) => item.kind === "cover_letter");
        this.app = this.base("review_required", {
          currentPacket: {
            ...packet,
            artifactHashes: {
              resume: CONTENT_HASH,
              ...(letterKept ? { coverLetter: LETTER_HASH } : {}),
            },
            temporaryMaterials: kept,
          },
          resumeGeneration: { state: "ready", requestedAt: new Date().toISOString() },
        });
        return json(this.app, 201);
      }
      if (resume === "generate") this.generationsStarted += 1;
      this.polls = 0;
      this.app = this.base("review_required", {
        currentPacket: packet,
        ...(resume === "generate"
          ? { resumeGeneration: { state: "preparing", requestedAt: new Date().toISOString() } }
          : {}),
      });
      return json(this.app, 201);
    }
    if (rest === "/reopen" && method === "POST") {
      this.app = this.base("review_required", { currentPacket: this.app.currentPacket });
      return json(this.app);
    }
    if (rest === "/approval" && method === "POST") {
      const packet = this.app.currentPacket;
      const acknowledged = (body?.acknowledgedFieldKeys ?? []) as string[];
      const missing = (packet?.fields ?? []).filter(
        (field) => field.requiresReview && !acknowledged.includes(field.fieldKey),
      );
      if (!packet || body?.packetHash !== packet.packetHash || missing.length)
        return json({ code: "application_approval_refused" }, 409);
      this.app = this.base("approved", {
        currentPacket: packet,
        ...(this.app.resumeGeneration ? { resumeGeneration: this.app.resumeGeneration } : {}),
        approval: {
          id: "00000000-0000-7000-8000-000000000011",
          packetHash: packet.packetHash,
          approvedAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 1_800_000).toISOString(),
          acknowledgedFieldKeys: acknowledged,
        },
      });
      return json(this.app);
    }
    if (rest === "/recorded-submissions" && method === "POST") {
      if (this.record === "old_server") return json({ code: "not_found" }, 404);
      if (this.record === "down") return json({ code: "applications_unavailable" }, 503);
      if (this.record === "refuse") return json({ code: "application_attempt_refused" }, 409);
      this.app = this.base("applied", {});
      return json(this.app);
    }
    if (rest === "/manual-submissions" && method === "POST") {
      this.app = this.base("takeover", {
        currentPacket: this.app.currentPacket,
        attempts: [
          {
            id: "00000000-0000-7000-8000-000000000012",
            sequence: 1,
            status: "taken_over",
            adapterId: "manual",
            adapterVersion: "none",
            startedAt: new Date().toISOString(),
          },
        ],
      });
      return json({ outcome: "started", application: this.app }, 201);
    }
    if (rest.endsWith("/reconciliation") && method === "POST") {
      if (this.recordedMeanwhile) {
        this.app = this.base("applied", {});
        return json({ code: "application_state_conflict" }, 409);
      }
      this.app =
        body?.kind === "user_attested_not_submitted"
          ? this.base("approved", {
              currentPacket: this.app.currentPacket,
              ...(this.app.approval ? { approval: this.app.approval } : {}),
            })
          : this.base("applied", {});
      return json(this.app);
    }
    if (rest.startsWith("/resume/content") && method === "GET") {
      await this.resumeGate;
      const query = new URL(url, "http://localhost").searchParams;
      const packet = this.app.currentPacket;
      if (this.failPreview) return json({ code: "applications_unavailable" }, 503);
      if (!packet || !this.material || query.get("packetHash") !== packet.packetHash)
        return json({ code: "application_packet_stale" }, 409);
      if (query.get("format") === "pdf")
        return json({
          format: "pdf",
          mediaType: "application/pdf",
          fileName: "tailored-resume.pdf",
          sha256: PDF_SHA256,
          sizeBytes: PDF_BYTES.byteLength,
          contentSha256: CONTENT_HASH,
          contentBase64: PDF_BASE64,
          temporaryMaterial: this.material,
        });
      return json({ code: "not_found" }, 404);
    }
    return json({ code: "application_not_found" }, 404);
  });

  /** The request bodies of every packet the candidate caused to be prepared. */
  packetRequests() {
    return this.calls.filter((call) => call.url.endsWith("/packets")).map((call) => call.body);
  }
  approvals() {
    return this.calls.filter((call) => call.url.endsWith("/approval")).map((call) => call.body);
  }
}

const NOW = "2026-11-06T12:00:00.000Z";
// The screening answers every application needs (ADR-062).
const REQUIRED_SCREENING = SCREENING_QUESTIONS.filter((item) => item.required).map((item) => ({
  question: item.question,
  answer: item.kind === "countries" ? "US" : "No",
}));
const profile = (answers: Array<{ question: string; answer: string }>) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const url = String(input);
      const body = url.endsWith("/personal")
        ? {
            version: 1,
            origin: "entered",
            createdAt: NOW,
            updatedAt: NOW,
            fullName: "Pat Candidate",
            email: "pat@example.test",
            phone: "+1 415 555 0100",
            address: { country: "US" },
          }
        : url.endsWith("/resumes")
          ? { documents: [OWN_RESUME] }
          : url.includes("job-preferences")
            ? { relocation: false, availableStartDate: "2026-12-01" }
            : url.includes("work-experience-entries")
              ? {
                  entries: [
                    {
                      id: "00000000-0000-7000-8000-000000000051",
                      company: "Synthetic Studio",
                      title: "Designer",
                      startDate: "2020-01-01",
                      version: 1,
                      origin: "entered",
                      createdAt: NOW,
                      updatedAt: NOW,
                      displayOrder: 0,
                    },
                  ],
                }
              : url.includes("education-entries")
                ? {
                    entries: [
                      {
                        id: "00000000-0000-7000-8000-000000000031",
                        school: "Synthetic University",
                        degree: "Bachelor's Degree",
                        fieldOfStudy: "Computer Science",
                        version: 1,
                        origin: "entered",
                        createdAt: NOW,
                        updatedAt: NOW,
                        displayOrder: 0,
                      },
                    ],
                  }
                : {
                    answers: [...REQUIRED_SCREENING, ...answers].map((item, index) => ({
                      id: `00000000-0000-7000-8000-00000000004${index}`,
                      ...item,
                      version: 1,
                      origin: "entered",
                      createdAt: NOW,
                      updatedAt: NOW,
                      questionKey: item.question.toLowerCase(),
                    })),
                  };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }),
  );

let container: HTMLDivElement;
let root: Root;
let openedTab: {
  opener: unknown;
  closed: boolean;
  location: { replace: ReturnType<typeof vi.fn> };
  close: ReturnType<typeof vi.fn>;
};

beforeEach(() => {
  resetApplyMemory();
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("NEXT_PUBLIC_NATIVE_MATERIAL_UI", "enabled");
  openedTab = {
    opener: window,
    closed: false,
    location: { replace: vi.fn() },
    close: vi.fn(() => {
      openedTab.closed = true;
    }),
  };
  vi.spyOn(window, "open").mockImplementation(() => openedTab as unknown as Window);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  Reflect.deleteProperty(window, "chrome");
  dropUploadedResume();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

async function mount(
  bff: FakeBff,
  props: Partial<Parameters<typeof ApplicationsWorkspace>[0]> = {},
) {
  await act(async () => {
    root.render(
      <ApplicationsWorkspace
        jobId={JOB}
        applyUrl={APPLY_URL}
        fetchImplementation={bff.fetch}
        coverLetterPreparationEnabled={false}
        {...props}
      />,
    );
  });
  await settle();
}

async function settle(rounds = 30) {
  for (let round = 0; round < rounds; round += 1)
    await act(async () => {
      await Promise.resolve();
    });
}

function button(label: string | RegExp): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll("button")).find((element) =>
    typeof label === "string"
      ? element.textContent === label
      : label.test(element.textContent ?? ""),
  );
}

async function click(label: string | RegExp) {
  const target = button(label);
  if (!target) throw new Error(`No button ${String(label)}`);
  await act(async () => target.click());
  await settle();
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await settle();
}

/** Picks a resume option or ticks the cover letter, by the words beside it. */
async function pick(label: string) {
  const target = Array.from(container.querySelectorAll("label")).find((element) =>
    element.textContent?.includes(label),
  );
  const input = target?.querySelector("input");
  if (!input) throw new Error(`No choice ${label}`);
  await act(async () => input.click());
  await settle();
}

const OWN = "Use my resume";
const TAILORED = "Tailor it to this job";
const LETTER_TICK = "Add a cover letter";
const isChecked = (label: string) =>
  Array.from(container.querySelectorAll("label"))
    .find((element) => element.textContent?.includes(label))
    ?.querySelector("input")?.checked;

async function tailor() {
  await pick(TAILORED);
  await click("Tailor my resume");
}

async function reopen(
  bff: FakeBff,
  props: Partial<Parameters<typeof ApplicationsWorkspace>[0]> = {},
) {
  act(() => root.unmount());
  root = createRoot(container);
  await mount(bff, props);
}

const letterRequests = (bff: FakeBff) => bff.packetRequests().filter((body) => body?.coverLetter);

async function write(selector: string, value: string) {
  const field = container.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
  if (!field) throw new Error(`No field ${selector}`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function statusText() {
  return Array.from(container.querySelectorAll("[role=status]"))
    .map((element) => element.textContent)
    .join(" ");
}

const REMOVED_COPY = [
  "Sign in to view generated materials",
  "Disconnect material access",
  "Approve this packet",
  "I reviewed this generated",
  "Cancel application",
  "Replace the current preparation",
  "Check generated resume",
  "may still be preparing",
  "Edit again",
  "Word (DOCX)",
];

function expectNoRemovedCopy() {
  for (const text of REMOVED_COPY) expect(container.textContent).not.toContain(text);
}

describe("ApplicationsWorkspace: one card", () => {
  it("starts with the candidate's own resume, one button and the kept sentence", async () => {
    const bff = new FakeBff();
    profile([{ question: SALARY_QUESTION, answer: "125000" }]);
    await mount(bff);
    expect(container.querySelectorAll("h3")).toHaveLength(1);
    expect(container.querySelector("h3")?.textContent).toBe("Apply to this job");
    expect(isChecked(OWN)).toBe(true);
    expect(
      Array.from(container.querySelectorAll(".apply-flow button")).map((b) => b.textContent),
    ).toEqual(["Apply"]);
    expect(button("Apply")?.disabled).toBe(false);
    expect(container.textContent).toContain(
      "Opens the employer's page. You confirm sensitive answers and the final submit there.",
    );
    expect(container.textContent).toContain(
      "We never add a bullet, a number or a skill you did not list.",
    );
    expectNoRemovedCopy();
    // Opening a job asks for nothing that costs anything.
    expect(bff.calls.map((call) => call.url)).toEqual(["/api/platform/applications/search"]);
    await pick(TAILORED);
    expect(button("Tailor my resume")?.disabled).toBe(false);
    expect(button("Apply")).toBeUndefined();
    expect(container.textContent).toContain("You see the new resume before you apply.");
    expect(bff.packetRequests()).toEqual([]);
    expect(
      (await axe.run(container, { rules: { "color-contrast": { enabled: false } } })).violations,
    ).toEqual([]);
  });

  it("forgets the candidate's own resume held for the comparison when the page is left", async () => {
    const original = Uint8Array.from([1, 2, 3]);
    holdUploadedResume(uploadedResumeKey(APP, "a".repeat(64)), original);
    await mount(new FakeBff());
    expect(cachedUploadedResume(uploadedResumeKey(APP, "a".repeat(64)))).toBe(original);
    await act(async () => {
      window.dispatchEvent(new Event("pagehide"));
    });
    expect(cachedUploadedResume(uploadedResumeKey(APP, "a".repeat(64)))).toBeUndefined();
    expect(Array.from(original)).toEqual([0, 0, 0]);
  });

  it("forgets it when the candidate signs out here", async () => {
    const original = Uint8Array.from([4, 5, 6]);
    holdUploadedResume(uploadedResumeKey(APP, "b".repeat(64)), original);
    await mount(new FakeBff());
    const logout = document.createElement("a");
    logout.href = "/auth/logout";
    logout.addEventListener("click", (event) => event.preventDefault());
    document.body.append(logout);
    await act(async () => logout.click());
    logout.remove();
    expect(cachedUploadedResume(uploadedResumeKey(APP, "b".repeat(64)))).toBeUndefined();
    expect(Array.from(original)).toEqual([0, 0, 0]);
  });

  it("disables Apply when the job has no safe employer link", async () => {
    await mount(new FakeBff(), { applyUrl: "javascript:alert(1)" });
    expect(button("Apply")?.disabled).toBe(true);
    expect(container.textContent).toContain("We do not have a safe link");
  });

  it("shows a loading state that resolves to the resume by itself", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const bff = new FakeBff();
    await mount(bff);
    await tailor();
    expect(bff.packetRequests()).toEqual([{ expectedRevision: 2 }]);
    expect(statusText()).toContain("Tailoring your resume. This usually takes 1 to 2 minutes.");
    // The own resume stays one pick away, so nobody has to wait.
    expect(container.textContent).toContain("To apply now, pick your own resume above.");
    expectNoRemovedCopy();
    await advance(6_500);
    expect(container.querySelector('[role="img"]')).not.toBeNull();
    expect(container.textContent).toContain("deleted 30 minutes after it was made");
    expect(container.textContent).not.toContain("Tailoring your resume");
    expect(isChecked(TAILORED)).toBe(true);
    expect(button("Apply")?.disabled).toBe(false);
    expect(button("Download PDF")).toBeDefined();
    expect(button("See what changed")).toBeDefined();
    // The only reads are the application itself and the BFF-proxied preview: no sign-in step.
    expect(
      bff.calls.filter((call) => call.url.includes("/content")).map((call) => call.url),
    ).toHaveLength(1);
    expect(bff.calls.some((call) => /location|authorization/u.test(call.url))).toBe(false);
  });

  it.each([
    ["failed", "could not tailor your resume this time"],
    ["timed_out", "not ready within 3 minutes"],
    ["no_resume", "could not find a resume to tailor"],
  ] as const)("shows a clear %s failure and never tries again by itself", async (mode, copy) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const bff = new FakeBff();
    bff.mode = mode;
    await mount(bff);
    await tailor();
    await advance(6_500);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(copy);
    expect(button("Try again")).toBeDefined();
    expect(Boolean(container.querySelector('a[href="/resume"]'))).toBe(mode === "no_resume");
    const reads = bff.calls.length;
    await advance(10_000);
    expect(bff.calls.length).toBe(reads);
    await reopen(bff);
    await advance(10_000);
    expect(bff.generationsStarted).toBe(1);
    // The own resume is still there to apply with.
    await pick(OWN);
    expect(button("Apply")?.disabled).toBe(false);
  });

  it("tries a failed resume again with a fresh request, on a press", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const bff = new FakeBff();
    bff.mode = "failed";
    await mount(bff);
    await tailor();
    await advance(6_500);
    bff.mode = "ready";
    await click("Try again");
    expect(bff.packetRequests()).toHaveLength(2);
    await advance(6_500);
    expect(container.querySelector('[role="img"]')).not.toBeNull();
  });

  it("says calmly that a tailored resume timed out, and makes it again only on a press", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const bff = new FakeBff();
    await mount(bff);
    await tailor();
    await advance(6_500);
    await advance(1_800_000);
    expect(container.querySelector("h3")?.textContent).toBe("Your tailored resume timed out");
    expect(container.textContent).toContain(
      "We delete it after 30 minutes to protect your information.",
    );
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector('[role="img"]')).toBeNull();
    await reopen(bff);
    await advance(60_000);
    expect(bff.generationsStarted).toBe(1);
    await click("Make it again");
    expect(bff.generationsStarted).toBe(2);
  });

  it("goes back to the choice, without applying, when the own resume is picked after a timeout", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const bff = new FakeBff();
    await mount(bff);
    await tailor();
    await advance(6_500);
    await advance(1_800_000);
    await click("Use my own resume");
    expect(isChecked(OWN)).toBe(true);
    expect(bff.approvals()).toEqual([]);
    expect(window.open).not.toHaveBeenCalled();
    await click("Apply");
    expect(bff.packetRequests().at(-1)).toMatchObject({ resume: "uploaded" });
    expect(bff.app?.currentPacket?.temporaryMaterials).toBeUndefined();
    expect(bff.app?.status).toBe("approved");
  });

  it("offers the same way on when an approved tailored resume times out", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const bff = new FakeBff();
    await mount(bff);
    await tailor();
    await advance(6_500);
    await click("Apply");
    expect(bff.app?.status).toBe("approved");
    await advance(1_800_000);
    expect(container.querySelector("h3")?.textContent).toBe("Your tailored resume timed out");
    expect(container.textContent).toContain(
      "If you already submitted this application, do not apply again.",
    );
    expect(bff.generationsStarted).toBe(1);
    await click("Make it again");
    expect(bff.calls.some((call) => call.url.endsWith("/reopen"))).toBe(true);
    expect(bff.generationsStarted).toBe(2);
  });

  it("stops waiting after the polling limit and reports a timeout", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const bff = new FakeBff();
    bff.mode = "never";
    await mount(bff);
    await tailor();
    await advance(13 * 60_000);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "not ready within 3 minutes",
    );
  });

  it("says generation is unavailable when the server never started one", async () => {
    const bff = new FakeBff();
    const base = bff.fetch.getMockImplementation();
    bff.fetch.mockImplementation(async (input, init) => {
      const response = await base?.(input, init);
      if (!response || !String(input).endsWith("/packets")) return response as Response;
      const value = await response.json();
      delete value.resumeGeneration;
      return new Response(JSON.stringify(value), response);
    });
    await mount(bff);
    await tailor();
    expect(container.textContent).toContain("Tailoring is not available right now");
  });
});

describe("ApplicationsWorkspace: cover letter", () => {
  it("asks for the letter after the resume, from the one press that asked for both", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const bff = new FakeBff();
    await mount(bff, { coverLetterPreparationEnabled: true });
    await pick(TAILORED);
    await pick(LETTER_TICK);
    await click("Tailor my resume");
    expect(letterRequests(bff)).toHaveLength(0);
    expect(container.textContent).toContain(
      "We write your cover letter as soon as your resume is ready.",
    );
    await advance(6_500);
    expect(bff.letter?.state).toBe("queued");
    expect(letterRequests(bff)).toEqual([
      expect.objectContaining({
        coverLetter: {
          disclosure: { noticeVersion: "bedrock-cover-letter.v1", acknowledged: true },
        },
      }),
    ]);
    expect(container.textContent).toContain("You can apply when your cover letter is ready.");
    bff.finishLetter();
    await advance(2_100);
    expect(container.textContent).toContain("Synthetic letter text.");
    await advance(60_000);
    // One press, one resume, one letter.
    expect(bff.generationsStarted).toBe(1);
    expect(letterRequests(bff)).toHaveLength(1);
    await click("Apply");
    expect(bff.app?.status).toBe("approved");
  });

  it("keeps the letter ticked after a reload halfway, and asks for it only on a press", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const bff = new FakeBff();
    const props = { coverLetterPreparationEnabled: true };
    await mount(bff, props);
    await pick(TAILORED);
    await pick(LETTER_TICK);
    await click("Tailor my resume");
    await reopen(bff, props);
    expect(isChecked(LETTER_TICK)).toBe(true);
    expect(container.textContent).toContain(
      'When your resume is ready, press "Write my cover letter".',
    );
    await advance(6_500);
    await advance(30_000);
    expect(letterRequests(bff)).toHaveLength(0);
    await click("Write my cover letter");
    expect(letterRequests(bff)).toHaveLength(1);
    bff.finishLetter();
    await advance(2_100);
    await reopen(bff, props);
    await advance(30_000);
    expect(letterRequests(bff)).toHaveLength(1);
    expect(bff.generationsStarted).toBe(1);
  });

  it("asks for no letter when the resume fails, when it is unticked, or when the own resume is picked", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const props = { coverLetterPreparationEnabled: true };
    for (const change of ["fail", "untick", "own"] as const) {
      const bff = new FakeBff();
      if (change === "fail") bff.mode = "failed";
      await reopen(bff, props);
      await pick(TAILORED);
      await pick(LETTER_TICK);
      await click("Tailor my resume");
      if (change === "untick") await pick(LETTER_TICK);
      if (change === "own") await pick(OWN);
      await advance(6_500);
      await advance(30_000);
      expect(letterRequests(bff)).toHaveLength(0);
      if (change === "fail") {
        // The tick is still on, and the next press asks for both again.
        expect(isChecked(LETTER_TICK)).toBe(true);
        bff.mode = "ready";
        await click("Try again");
        await advance(6_500);
        expect(letterRequests(bff)).toHaveLength(1);
      }
      window.localStorage.clear();
    }
  });

  it("says in words that a letter goes only with a tailored resume", async () => {
    await mount(new FakeBff(), { coverLetterPreparationEnabled: true });
    const tick = container.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(tick?.disabled).toBe(true);
    expect(container.textContent).toContain(
      "A cover letter can only be added to a tailored resume.",
    );
  });

  /** An application whose tailored resume is ready, as the page finds it after a reload. */
  async function withResume(bff: FakeBff) {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await mount(bff, { coverLetterPreparationEnabled: true });
    await tailor();
    await advance(6_500);
    expect(container.querySelector('[role="img"]')).not.toBeNull();
  }
  const reload = (bff: FakeBff) => reopen(bff, { coverLetterPreparationEnabled: true });
  async function askForLetter() {
    if (!isChecked(LETTER_TICK)) await pick(LETTER_TICK);
    await click("Write my cover letter");
  }
  const resumeReads = (bff: FakeBff) =>
    bff.calls.filter((call) => call.url.includes("/resume/content")).length;

  it("still loads the resume when the cover letter is requested before it has loaded", async () => {
    const bff = new FakeBff();
    await withResume(bff);
    let release = () => undefined as void;
    bff.resumeGate = new Promise((resolve) => {
      release = resolve;
    });
    await reload(bff);
    expect(container.textContent).toContain("Loading your resume");
    await askForLetter();
    expect(container.textContent).toContain("Loading your resume");
    release();
    await settle();
    expect(container.querySelector('[role="img"]')).not.toBeNull();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).toContain("Your cover letter");
    bff.finishLetter();
    await advance(2_100);
    expect(container.textContent).toContain("Synthetic letter text.");
    expect(container.querySelector('[role="img"]')).not.toBeNull();
    expect(button("Apply")?.disabled).toBe(false);
  });

  it("keeps a resume already on screen, without reading it again, through the whole letter", async () => {
    const bff = new FakeBff();
    await withResume(bff);
    const reads = resumeReads(bff);
    await askForLetter();
    bff.finishLetter();
    await advance(2_100);
    expect(container.textContent).toContain("Synthetic letter text.");
    expect(container.querySelector('[role="img"]')).not.toBeNull();
    expect(resumeReads(bff)).toBe(reads);
    expect(button("Apply")?.disabled).toBe(false);
  });

  it("shows a cover letter still being written after a reload, then the letter, without a click", async () => {
    const bff = new FakeBff();
    await withResume(bff);
    await askForLetter();
    await reload(bff);
    expect(statusText()).toMatch(/Writing your cover letter|Your cover letter is next in line/u);
    expect(button("Write my cover letter")).toBeUndefined();
    bff.finishLetter();
    await advance(2_100);
    expect(container.textContent).toContain("Synthetic letter text.");
    expect(letterRequests(bff)).toHaveLength(1);
  });

  it("shows the status instead of nothing when this browser did not know a letter was being written", async () => {
    const bff = new FakeBff();
    await withResume(bff);
    await askForLetter();
    window.localStorage.clear();
    await reload(bff);
    await askForLetter();
    expect(statusText()).toContain("already being written");
    expect(button("Write my cover letter")).toBeUndefined();
    bff.finishLetter();
    await advance(3_100);
    expect(container.textContent).toContain("Synthetic letter text.");
    expect(statusText()).not.toContain("already being written");
  });

  it("offers another try when a letter it cannot follow does not arrive", async () => {
    const bff = new FakeBff();
    await withResume(bff);
    await askForLetter();
    window.localStorage.clear();
    await reload(bff);
    await askForLetter();
    bff.letter = { state: "failed" };
    await advance(5 * 60_000);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("did not arrive");
    await askForLetter();
    expect(bff.letter?.state).toBe("queued");
  });

  it("says why a letter failed after a reload and lets the candidate try again", async () => {
    const bff = new FakeBff();
    await withResume(bff);
    await askForLetter();
    bff.letter = { state: "failed" };
    await reload(bff);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "could not verify this draft",
    );
    await askForLetter();
    expect(bff.letter?.state).toBe("queued");
    expect(letterRequests(bff)).toHaveLength(2);
  });

  it("starts the letter when the application only changed since the page read it", async () => {
    const bff = new FakeBff();
    await withResume(bff);
    if (bff.app) bff.app = { ...bff.app, revision: bff.app.revision + 1 };
    await askForLetter();
    expect(bff.letter?.state).toBe("queued");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(statusText()).toMatch(/Writing your cover letter|Your cover letter is next in line/u);
  });

  it("does not request a cover letter when only the resume is asked for", async () => {
    const bff = new FakeBff();
    await withResume(bff);
    await advance(30_000);
    expect(letterRequests(bff)).toHaveLength(0);
  });
});

describe("ApplicationsWorkspace: an interrupted fill", () => {
  it("asks at once whether the candidate submitted, and records the answer for the open attempt", async () => {
    const bff = new FakeBff();
    const build = bff as unknown as {
      base(status: Application["status"], extras?: Record<string, unknown>): Application;
    };
    const attemptId = "00000000-0000-7000-8000-000000000012";
    bff.app = build.base("submitting", {
      attempts: [
        {
          id: attemptId,
          sequence: 1,
          status: "dispatched",
          adapterId: "greenhouse-application-v1",
          adapterVersion: "1.0.0",
          startedAt: new Date().toISOString(),
          dispatchedAt: new Date().toISOString(),
        },
      ],
    });
    await mount(bff);
    expect(container.textContent).toContain("has not reported back");
    // No wait for the platform's sweep: the question is already open.
    expect(container.textContent).not.toContain("15 minutes");
    expect(button("Check again")).toBeUndefined();
    expect(button("Apply")).toBeUndefined();
    expect(container.textContent).toContain("Did you submit it?");
    await click("I submitted it");
    // The answer goes to the attempt the page run left open, and no second attempt is started.
    const posts = bff.calls.filter((call) => call.method === "POST");
    expect(posts.some((call) => call.url.endsWith(`/attempts/${attemptId}/reconciliation`))).toBe(
      true,
    );
    expect(posts.some((call) => call.url.endsWith("/manual-submissions"))).toBe(false);
    expect(bff.app?.status).toBe("applied");
  });
});

describe("ApplicationsWorkspace: back from the employer's page", () => {
  type Build = {
    base(status: Application["status"], extras?: Record<string, unknown>): Application;
  };
  const CHECKING = "Checking whether your submission was recorded";
  const handedOver = (bff: FakeBff) =>
    (bff as unknown as Build).base("takeover", {
      currentPacket: bff.app?.currentPacket,
      attempts: [
        {
          id: "00000000-0000-7000-8000-000000000012",
          sequence: 1,
          status: "taken_over",
          adapterId: "greenhouse-application-v1",
          adapterVersion: "1.0.0",
          startedAt: new Date().toISOString(),
          dispatchedAt: new Date().toISOString(),
        },
      ],
    });
  async function look(state: "hidden" | "visible") {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await settle();
  }
  /** Applied here, then went to the employer's tab, where the extension filled the form. */
  async function away() {
    vi.useFakeTimers();
    const bff = new FakeBff();
    await mount(bff);
    await click("Apply");
    await look("hidden");
    bff.app = handedOver(bff);
    return bff;
  }
  afterEach(() => {
    vi.useRealTimers();
    Reflect.deleteProperty(document, "visibilityState");
  });

  it("shows Submitted when the extension recorded it while the candidate was away", async () => {
    const bff = await away();
    bff.app = (bff as unknown as Build).base("applied", {});
    await look("visible");
    expect(container.textContent).toBe("Submitted");
    expect(bff.calls.some((call) => call.url.endsWith("/reconciliation"))).toBe(false);
  });

  it("waits a moment for a report that is still on its way", async () => {
    const bff = await away();
    await look("visible");
    expect(container.textContent).toContain(CHECKING);
    bff.app = (bff as unknown as Build).base("applied", {});
    await advance(2_000);
    expect(container.textContent).toBe("Submitted");
  });

  it("asks in place, and stops checking when nothing was recorded", async () => {
    const bff = await away();
    await look("visible");
    expect(container.textContent).toContain("Did you submit it?");
    expect(button("I submitted it")?.disabled).toBe(false);
    await advance(9_000);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(container.textContent).toContain("Did you submit it?");
    expect(container.textContent).not.toContain(CHECKING);
    expect(bff.app?.status).toBe("takeover");
  });

  it("treats an answer refused because the extension was first as submitted", async () => {
    const bff = await away();
    await look("visible");
    bff.recordedMeanwhile = true;
    await click("I submitted it");
    expect(container.textContent).toBe("Submitted");
  });
});

describe("ApplicationsWorkspace: Apply", () => {
  it("goes back to preparing after the candidate says it was not submitted", async () => {
    const bff = new FakeBff();
    await mount(bff);
    await click("Apply");
    await click("I did not");
    expect(container.textContent).toContain("applying again sends the employer a duplicate");
    expect(bff.calls.some((call) => call.url.endsWith("/reconciliation"))).toBe(false);
    await click("Yes, it was not submitted");
    expect(bff.calls.some((call) => call.url.endsWith("/reopen"))).toBe(true);
    expect(bff.app?.status).toBe("review_required");
    expect(button("Apply")).toBeDefined();
    expect(container.textContent).not.toContain("Finish on the employer's page");
  });

  describe("when Apply was pressed and nothing can be sent from it any more", () => {
    const pressed = async (change: Record<string, unknown>) => {
      const bff = new FakeBff();
      await mount(bff);
      await click("Apply");
      expect(bff.app?.status).toBe("approved");
      bff.app = { ...bff.app, ...change } as Application;
      act(() => root.unmount());
      root = createRoot(container);
      bff.calls.length = 0;
      return bff;
    };
    const view = (bff: FakeBff, jobGone: boolean) =>
      act(async () => {
        root.render(
          <ApplicationsWorkspace
            jobId={JOB}
            fetchImplementation={bff.fetch}
            {...(jobGone ? { jobGone } : { applyUrl: "https://boards.example.test/jobs/1" })}
          />,
        );
        for (let index = 0; index < 20; index += 1) await Promise.resolve();
      });
    const sent = (bff: FakeBff) =>
      bff.calls.filter(({ method, url }) => method === "POST" && !url.endsWith("/search"));
    const withheldNow = { packetAvailability: "withheld", currentPacket: undefined };

    it.each([
      ["a gone job", true, {}],
      ["a gone job and an approval that ran out", true, { currentAction: "re_review" }],
      ["a gone job and answers that cannot be read", true, withheldNow],
      ["an approval that ran out", false, { currentAction: "re_review" }],
      [
        "an approval that ran out since it was read",
        false,
        { approval: { expiresAt: "2026-01-01T00:00:00.000Z" } },
      ],
    ])("with %s, 'I did not' ends the approval", async (_name, gone, change) => {
      const bff = await pressed(change);
      await view(bff, gone);
      expect(container.querySelector("h4")?.textContent).toBe("Did you submit it?");
      await click("I did not");
      expect(sent(bff)).toEqual([]);
      await click("Yes, it was not submitted");
      expect(sent(bff).map(({ url }) => url.split("/").at(-1))).toEqual(["reopen"]);
      expect(bff.app && canRemove(bff.app)).toBe(true);
      expect(container.textContent).not.toContain("Did you submit it?");
      if (gone) expect(container.querySelector('a[href="/jobs?view=applications"]')).not.toBeNull();
    });

    it.each([
      ["a gone job", true, {}],
      ["a gone job and an approval that ran out", true, { currentAction: "re_review" }],
      ["an approval that ran out", false, { currentAction: "re_review" }],
      ["answers that cannot be read", false, withheldNow],
    ])("with %s, 'I submitted it' logs it in one call", async (_name, gone, change) => {
      const bff = await pressed(change);
      bff.record = "accept";
      const revision = bff.app?.revision;
      await view(bff, gone);
      await click("I submitted it");
      expect(sent(bff).map(({ url }) => url.split("/").at(-1))).toEqual(["recorded-submissions"]);
      expect(sent(bff)[0]?.body).toEqual({
        expectedRevision: revision,
        observedAt: expect.any(String),
        fingerprintSha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
      });
      expect(bff.app?.status).toBe("applied");
      expect(container.textContent).toContain("Submitted");
      expect(container.textContent).not.toContain("Did you submit it?");
    });

    // Starting an attempt instead would end the approval, and it could then be sent twice.
    it.each(["refuse", "down", "old_server"] as const)(
      "changes nothing when it could not be logged (%s), and the same answer can be sent again",
      async (record) => {
        const bff = await pressed({});
        bff.record = record;
        await view(bff, true);
        await click("I submitted it");
        expect(container.textContent).toContain("We could not record that.");
        expect(container.textContent).toContain("Do not apply again.");
        expect(bff.app?.status).toBe("approved");
        expect(bff.app && canRemove(bff.app)).toBe(false);
        bff.record = "accept";
        await click("I submitted it");
        const bodies = sent(bff).map(({ url, body }) => [url.split("/").at(-1), body]);
        expect(bodies).toHaveLength(2);
        expect(bodies[1]).toEqual(bodies[0]);
        expect(bff.app?.status).toBe("applied");
      },
    );
  });

  it.each([
    ["the job went while the page was open", "accept", ["recorded-submissions"]],
    [
      "the approval is still good",
      "refuse",
      ["recorded-submissions", "manual-submissions", "reconciliation"],
    ],
    [
      "the server does not know the route yet",
      "old_server",
      ["recorded-submissions", "manual-submissions", "reconciliation"],
    ],
    ["the platform cannot be reached", "down", ["recorded-submissions"]],
  ] as const)("logs 'I submitted it' when %s", async (_name, record, expected) => {
    const bff = new FakeBff();
    await mount(bff);
    await click("Apply");
    bff.record = record;
    bff.calls.length = 0;
    await click("I submitted it");
    const posts = bff.calls.filter(
      ({ method, url }) => method === "POST" && !url.endsWith("/search"),
    );
    expect(posts.map(({ url }) => url.split("/").at(-1))).toEqual(expected);
    expect(bff.app?.status).toBe(record === "down" ? "approved" : "applied");
  });

  it("lets the candidate start over from an approved application", async () => {
    const bff = new FakeBff();
    await mount(bff);
    await click("Apply");
    await click("Start over");
    expect(bff.app?.status).toBe("review_required");
    expect(button("Apply")).toBeDefined();
  });

  it("applies directly with the uploaded resume: packet, approval, then the employer page", async () => {
    const bff = new FakeBff();
    await mount(bff);
    await click("Apply");
    expect(bff.packetRequests()).toEqual([{ expectedRevision: 2, resume: "uploaded" }]);
    expect(bff.approvals()).toEqual([
      expect.objectContaining({ acknowledgedFieldKeys: ["documents.resume"] }),
    ]);
    // The tab was opened on the click, severed from this page, and only then pointed at the job.
    expect(window.open).toHaveBeenCalledWith("", "_blank");
    expect(openedTab.opener).toBeNull();
    expect(openedTab.location.replace).toHaveBeenCalledWith(APPLY_URL);
    expect(container.textContent).toContain("Finish on the employer's page");
    expect(container.textContent).toContain("Did you submit it?");
    expectNoRemovedCopy();
  });

  describe("with several own resumes", () => {
    let documents: unknown[];
    beforeEach(() => {
      documents = [OLDER_RESUME, OWN_RESUME];
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json({ documents })),
      );
    });
    const refocus = async () => {
      await act(async () => window.dispatchEvent(new Event("focus")));
      await settle();
    };
    const sentDocument = (bff: FakeBff) =>
      bff.app?.currentPacket?.fields.find((field) => field.fieldKey === "documents.resume")
        ?.sourceFactIds[0];

    it("changes nothing with one resume", async () => {
      documents = [OWN_RESUME];
      await mount(new FakeBff());
      expect(container.querySelector(".own-resumes")).toBeNull();
      expect(container.querySelector(".resume-options")?.textContent).toContain("pat-resume.pdf");
    });

    it("lists them with the newest chosen, and does not name the newest to the server", async () => {
      const bff = new FakeBff();
      await mount(bff);
      expect(
        Array.from(container.querySelectorAll(".own-resumes label"), (row) => row.textContent),
      ).toEqual([
        expect.stringContaining("pat-resume.pdfAdded "),
        expect.stringContaining("pat-older.pdfAdded "),
      ]);
      expect(isChecked("pat-resume.pdf")).toBe(true);
      await click("Apply");
      expect(bff.packetRequests()).toEqual([{ expectedRevision: 2, resume: "uploaded" }]);
      expect(bff.app?.status).toBe("approved");
    });

    it("sends the one that was picked, keeps it when answers are added, and shows it again", async () => {
      const bff = new FakeBff();
      bff.needsInput = true;
      await mount(bff);
      await pick("pat-older.pdf");
      await click("Apply");
      expect(bff.packetRequests().at(-1)).toMatchObject({ resumeDocumentId: OLDER_DOC });
      await reopen(bff);
      expect(isChecked("pat-older.pdf")).toBe(true);
      await write("li textarea", "The mission");
      await click("Save and apply");
      expect(bff.packetRequests().at(-1)).toMatchObject({
        resume: "uploaded",
        resumeDocumentId: OLDER_DOC,
      });
      expect(bff.app?.status).toBe("approved");
      expect(sentDocument(bff)).toBe(OLDER_DOC);
    });

    it("makes a new packet when the other resume is picked for a packet already made", async () => {
      const bff = new FakeBff();
      await mount(bff);
      await click("Apply");
      await click("Start over");
      await pick("pat-older.pdf");
      await click("Apply");
      expect(bff.packetRequests()).toHaveLength(2);
      expect(bff.approvals().at(-1)?.packetHash).toBe(bff.app?.currentPacket?.packetHash);
      expect(sentDocument(bff)).toBe(OLDER_DOC);
    });

    it("says so when the server refuses it, keeps the choice and approves nothing", async () => {
      const bff = new FakeBff();
      bff.refuseChosenResume = true;
      await mount(bff);
      await pick("pat-older.pdf");
      await click("Apply");
      expect(statusText()).toContain("We could not use the resume you chose");
      expect(isChecked("pat-older.pdf")).toBe(true);
      expect(bff.packetRequests()).toHaveLength(1);
      expect(bff.approvals()).toEqual([]);
      expect(openedTab.location.replace).not.toHaveBeenCalled();
    });

    it("never approves a packet that came back with another resume", async () => {
      const bff = new FakeBff();
      bff.ignoreChosenResume = true;
      await mount(bff);
      await pick("pat-older.pdf");
      await click("Apply");
      expect(statusText()).toContain("came back with a different resume");
      expect(isChecked("pat-older.pdf")).toBe(true);
      expect(bff.approvals()).toEqual([]);
      expect(openedTab.location.replace).not.toHaveBeenCalled();
    });

    it("asks again, and sends nothing, when the picked resume was deleted", async () => {
      const bff = new FakeBff();
      await mount(bff);
      await pick("pat-older.pdf");
      documents = [OWN_RESUME];
      await refocus();
      expect(statusText()).toContain("is not on your Resume page any more");
      expect(isChecked("pat-resume.pdf")).toBe(false);
      expect(button("Apply")?.disabled).toBe(true);
      await pick("pat-resume.pdf");
      await click("Apply");
      expect(sentDocument(bff)).toBe(DOC);
      expect(bff.app?.status).toBe("approved");
    });

    it("makes a new packet when the chosen resume was replaced under the same id", async () => {
      const bff = new FakeBff();
      await mount(bff);
      await click("Apply");
      await click("Start over");
      documents = [{ ...OWN_RESUME, sha256: "8".repeat(64) }, OLDER_RESUME];
      await refocus();
      await click("Apply");
      // The stand-in still answers with the old file, which is not the one on the card.
      expect(bff.packetRequests()).toHaveLength(2);
      expect(bff.approvals()).toHaveLength(1);
    });

    it("says which resume is tailored", async () => {
      await mount(new FakeBff());
      await pick("pat-older.pdf");
      await pick(TAILORED);
      expect(container.querySelector(".own-resumes")).toBeNull();
      expect(container.textContent).toContain("Starts from your newest resume, pat-resume.pdf.");
    });
  });

  describe("from the comparison", () => {
    const sheetButton = () =>
      Array.from(document.querySelectorAll<HTMLButtonElement>(".resume-sheet button")).find(
        (element) => element.textContent === "Apply with this resume",
      );
    async function compare(bff: FakeBff) {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const base = bff.fetch.getMockImplementation();
      bff.fetch.mockImplementation(async (input, init) =>
        String(input).includes("/resume/original")
          ? Response.json({
              documentId: DOC,
              fileName: "pat-resume.pdf",
              format: "pdf",
              mediaType: "application/pdf",
              sha256: PDF_SHA256,
              sizeBytes: PDF_BYTES.byteLength,
              contentBase64: PDF_BASE64,
            })
          : (base?.(input, init) as Promise<Response>),
      );
      await mount(bff);
      await tailor();
      await advance(6_500);
      await advance(100);
    }

    it("applies with one press, exactly like the card's own button", async () => {
      const bff = new FakeBff();
      await compare(bff);
      await act(async () => sheetButton()?.click());
      await settle();
      expect(document.querySelector(".resume-sheet")).toBeNull();
      expect(window.open).toHaveBeenCalledWith("", "_blank");
      expect(bff.packetRequests()).toHaveLength(1);
      expect(bff.approvals()).toEqual([
        expect.objectContaining({
          packetHash: bff.app?.currentPacket?.packetHash,
          acknowledgedFieldKeys: ["documents.resume"],
        }),
      ]);
      expect(openedTab.location.replace).toHaveBeenCalledWith(APPLY_URL);
    });

    it("leads to the open questions first and approves nothing", async () => {
      const bff = new FakeBff();
      bff.needsInput = true;
      await compare(bff);
      expect(document.querySelector(".resume-sheet-foot")?.textContent).toContain(
        "The employer needs an answer from you first.",
      );
      await act(async () => sheetButton()?.click());
      await settle();
      expect(document.activeElement?.textContent).toBe("1 question before you apply");
      expect(window.open).not.toHaveBeenCalled();
      expect(bff.approvals()).toEqual([]);
    });

    it("is not offered when the card cannot apply", async () => {
      const bff = new FakeBff();
      vi.useFakeTimers({ shouldAdvanceTime: true });
      await compare(bff);
      expect(sheetButton()).toBeDefined();
      await act(async () =>
        root.render(
          <ApplicationsWorkspace
            jobId={JOB}
            applyUrl="javascript:alert(1)"
            fetchImplementation={bff.fetch}
            coverLetterPreparationEnabled={false}
          />,
        ),
      );
      expect(document.querySelector(".resume-sheet")).not.toBeNull();
      expect(sheetButton()).toBeUndefined();
    });
  });

  it("applies with the tailored PDF once it is ready and shown, without a new packet", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const bff = new FakeBff();
    await mount(bff);
    await tailor();
    await advance(6_500);
    expect(button("Apply")?.disabled).toBe(false);
    await click("Apply");
    expect(bff.packetRequests()).toHaveLength(1);
    expect(bff.approvals()).toEqual([
      expect.objectContaining({ acknowledgedFieldKeys: ["documents.resume"] }),
    ]);
    expect(openedTab.location.replace).toHaveBeenCalledWith(APPLY_URL);
  });

  it("will not apply with a tailored resume whose exact preview was not shown", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const bff = new FakeBff();
    bff.failPreview = true;
    await mount(bff);
    await tailor();
    await advance(6_500);
    expect(container.textContent).toContain("could not be loaded right now");
    expect(button("Apply")?.disabled).toBe(true);
  });

  it("lets the candidate skip a slow generation and apply with the uploaded resume", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const bff = new FakeBff();
    bff.mode = "never";
    await mount(bff);
    await tailor();
    await advance(3_100);
    await pick(OWN);
    await click("Apply");
    expect(bff.packetRequests().at(-1)).toMatchObject({ resume: "uploaded" });
    expect(bff.app?.status).toBe("approved");
    expect(openedTab.location.replace).toHaveBeenCalledWith(APPLY_URL);
  });

  it("keeps just the word Submitted once the submission is logged", async () => {
    const bff = new FakeBff();
    await mount(bff);
    await click("Apply");
    await click("I submitted it");
    expect(container.textContent).toBe("Submitted");
  });

  it("hands the submitted state to its caller instead of drawing it", async () => {
    const bff = new FakeBff();
    const onApplied = vi.fn();
    await mount(bff, { onApplied });
    await click("Apply");
    await click("I submitted it");
    expect(onApplied).toHaveBeenCalled();
    expect(container.textContent).toBe("");
  });

  it("blocks Apply while an answer only the candidate can give is missing, and asks for no per-answer checks", async () => {
    const bff = new FakeBff();
    bff.needsInput = true;
    bff.sensitive = true;
    await mount(bff);
    // Preparing the packet is part of Apply; with answers needed it stops before approval.
    await click("Apply");
    expect(bff.approvals()).toEqual([]);
    expect(container.textContent).not.toContain("Check these answers");
    expect(container.querySelector('input[type="checkbox"]')).toBeNull();
    expect(button("Apply")).toBeUndefined();
    expect(container.textContent).toContain("1 question before you apply");
    expect(document.activeElement?.textContent).toBe("1 question before you apply");
    expect(container.textContent).not.toContain("still need your check");
    expect(openedTab.location.replace).not.toHaveBeenCalled();
    expect(openedTab.close).toHaveBeenCalled();
  });

  it("saves the open answers and applies with one press, under a new approval", async () => {
    const bff = new FakeBff();
    bff.needsInput = true;
    await mount(bff);
    await click("Apply");
    const input = container.querySelector<HTMLTextAreaElement>("li textarea");
    expect(container.querySelector(`label[for="${input?.id}"]`)?.textContent).toBe(
      "Why this company?",
    );
    openedTab.closed = false;
    // Without an answer the press says so and sends nothing.
    await click("Save and apply");
    expect(container.textContent).toContain("Answer this to go on.");
    expect(document.activeElement).toBe(input);
    expect(bff.packetRequests()).toHaveLength(1);
    await write("li textarea", "The mission");
    await click("Save and apply");
    expect(bff.packetRequests().at(-1)).toMatchObject({
      resume: "uploaded",
      userEntries: expect.arrayContaining([
        { fieldKey: "questions.why_company", value: "The mission" },
      ]),
    });
    expect(bff.approvals()).toEqual([
      expect.objectContaining({
        packetHash: bff.app?.currentPacket?.packetHash,
        acknowledgedFieldKeys: ["documents.resume", "questions.why_company"],
      }),
    ]);
    expect(openedTab.location.replace).toHaveBeenCalledWith(APPLY_URL);
  });

  it("keeps the tailored resume the candidate saw when it saves the open answers", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const bff = new FakeBff();
    bff.needsInput = true;
    await mount(bff);
    await tailor();
    await advance(6_500);
    await write("li textarea", "The mission");
    await click("Save and apply");
    expect(bff.packetRequests().at(-1)).not.toHaveProperty("resume");
    expect(bff.generationsStarted).toBe(1);
    expect(bff.app?.status).toBe("approved");
    expect(bff.app?.currentPacket?.artifactHashes.resume).toBe(CONTENT_HASH);
  });

  it("stops, and makes no resume, when the tailored one is about to be deleted", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const bff = new FakeBff();
    bff.needsInput = true;
    await mount(bff);
    await tailor();
    await advance(6_500);
    await write("li textarea", "The mission");
    await advance(1_800_000 - 60_000);
    await click("Save and apply");
    expect(container.textContent).toContain("Your tailored resume is about to be deleted");
    expect(bff.packetRequests()).toHaveLength(1);
    expect(bff.generationsStarted).toBe(1);
    expect(bff.approvals()).toEqual([]);
    expect(openedTab.close).toHaveBeenCalled();
  });

  it("keeps typed answers when the job is left and opened again, and never stores them", async () => {
    const bff = new FakeBff();
    bff.needsInput = true;
    await mount(bff);
    await click("Apply");
    await write("li textarea", "A private reason");
    await reopen(bff);
    expect(container.querySelector<HTMLTextAreaElement>("li textarea")?.value).toBe(
      "A private reason",
    );
    for (const storage of [window.localStorage, window.sessionStorage])
      expect(JSON.stringify({ ...storage })).not.toContain("A private reason");
    // Signing out forgets them.
    const logout = document.createElement("a");
    logout.href = "/auth/logout";
    logout.addEventListener("click", (event) => event.preventDefault());
    document.body.append(logout);
    await act(async () => logout.click());
    logout.remove();
    expect(container.querySelector<HTMLTextAreaElement>("li textarea")?.value).toBe("");
    await reopen(bff);
    expect(container.querySelector<HTMLTextAreaElement>("li textarea")?.value).toBe("");
  });

  it("sends the candidate's own saved answers as confirmed, without asking again", async () => {
    const bff = new FakeBff();
    bff.sensitive = true;
    await mount(bff);
    await tailor();
    // Make the generated state irrelevant: apply with the uploaded resume once the packet exists.
    bff.mode = "never";
    await pick(OWN);
    await click("Apply");
    expect(container.querySelector('input[type="checkbox"]')).toBeNull();
    expect(bff.approvals()).toEqual([
      expect.objectContaining({
        acknowledgedFieldKeys: ["authorization.work_in_country", "documents.resume"],
      }),
    ]);
  });

  it("closes the pre-opened tab and shows fixed copy when Apply fails", async () => {
    const bff = new FakeBff();
    const base = bff.fetch.getMockImplementation();
    bff.fetch.mockImplementation(async (input, init) =>
      String(input).endsWith("/approval")
        ? new Response(JSON.stringify({ code: "application_approval_refused", detail: "SECRET" }), {
            status: 409,
            headers: { "content-type": "application/problem+json" },
          })
        : (base?.(input, init) as Promise<Response>),
    );
    await mount(bff);
    await click("Apply");
    expect(container.textContent).toContain("That approval was not accepted");
    expect(container.textContent).not.toContain("SECRET");
    expect(openedTab.location.replace).not.toHaveBeenCalled();
    expect(openedTab.close).toHaveBeenCalled();
  });

  it("ignores a second click while Apply is working", async () => {
    const bff = new FakeBff();
    await mount(bff);
    await act(async () => {
      button("Apply")?.click();
      button("Apply")?.click();
    });
    await settle(8);
    expect(bff.packetRequests()).toHaveLength(1);
    expect(bff.approvals()).toHaveLength(1);
    // The second click must not leave a second, blank employer tab behind.
    expect(window.open).toHaveBeenCalledTimes(1);
  });

  it("approves the packet it rebuilt during Apply with that packet's own answers", async () => {
    const bff = new FakeBff();
    bff.sensitive = true;
    bff.mode = "never";
    await mount(bff);
    await tailor();
    // The generated packet is still preparing, so Apply rebuilds it for the uploaded resume. There
    // are no per-answer checks to carry over: the saved answers travel with the packet itself.
    await pick(OWN);
    await click("Apply");
    expect(bff.approvals()).toEqual([
      expect.objectContaining({
        acknowledgedFieldKeys: ["authorization.work_in_country", "documents.resume"],
      }),
    ]);
  });

  it("opens the missing basics only when Apply or Tailor is pressed too early, and sends the candidate to the unfilled part of their profile", async () => {
    const bff = new FakeBff();
    const profileJson = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: {
          "content-type": status === 200 ? "application/json" : "application/problem+json",
        },
      });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) =>
        String(input).endsWith("/personal") || String(input).includes("job-preferences")
          ? profileJson({ code: "not_found" }, 404)
          : String(input).endsWith("/resumes")
            ? profileJson({ documents: [] })
            : String(input).includes("-entries")
              ? profileJson({ entries: [] })
              : profileJson({ answers: [] }),
      ),
    );
    try {
      await mount(bff, { requireBasics: true });
      const dialog = container.querySelector("dialog");
      // It does not open by itself.
      expect(dialog?.hasAttribute("open")).toBe(false);
      await click("Apply");
      expect(dialog?.hasAttribute("open")).toBe(true);
      expect(dialog?.textContent).toContain("Finish your profile to apply");
      expect(dialog?.querySelector("a")?.getAttribute("href")).toBe("/resume?from=apply");
      expect(container.textContent).not.toContain("Check these answers");
      // Closing it does not let the candidate through: Apply opens it again and approves nothing.
      await act(async () =>
        (Array.from(dialog?.querySelectorAll("button") ?? []).at(-1) as HTMLElement).click(),
      );
      expect(container.querySelector("dialog")?.hasAttribute("open")).toBe(false);
      await tailor();
      expect(container.querySelector("dialog")?.hasAttribute("open")).toBe(true);
      expect(bff.packetRequests()).toEqual([]);
      expect(bff.approvals()).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  describe("the candidate's profile on the application", () => {
    it("carries the desired salary into the packet, for the extension to answer salary questions", async () => {
      const bff = new FakeBff();
      profile([{ question: SALARY_QUESTION, answer: "125000" }]);
      try {
        await mount(bff, { requireBasics: true });
        expect(container.querySelector("dialog")?.hasAttribute("open")).toBe(false);
        await click("Apply");
        expect(bff.packetRequests().at(-1)).toMatchObject({
          userEntries: expect.arrayContaining([
            { fieldKey: "job.salary_expectation", value: 125_000 },
          ]),
        });
      } finally {
        vi.unstubAllGlobals();
      }
    });

    /** Approved with one salary; then the Profile got another before the job was opened again. */
    async function approvedThenChanged(bff: FakeBff) {
      profile([{ question: SALARY_QUESTION, answer: "120000" }]);
      await mount(bff, { requireBasics: true });
      await click("Apply");
      expect(bff.app?.status).toBe("approved");
      expect(container.textContent).toContain("Finish on the employer's page");
      vi.mocked(window.open).mockClear();
      profile([{ question: SALARY_QUESTION, answer: "125000" }]);
      await reopen(bff, { requireBasics: true });
    }

    it("shows which answers changed after an approval and approves again only on the press", async () => {
      const bff = new FakeBff();
      await approvedThenChanged(bff);
      const earlier = bff.approvals()[0]?.packetHash;
      expect(container.querySelector(".apply-flow > h3")?.textContent).toBe("Your profile changed");
      expect(container.querySelector("dt")?.textContent).toBe("Salary expectation");
      expect(container.querySelector("dd")?.textContent).toBe("$125,000 (was $120,000)");
      // Nothing is changed or approved until the press, and there is no way past it by accident.
      expect(bff.packetRequests()).toHaveLength(1);
      expect(bff.approvals()).toHaveLength(1);
      expect(container.querySelector(`a[href="${APPLY_URL}"]`)).toBeNull();
      await click("Update and apply");
      expect(bff.calls.some((call) => call.url.endsWith("/reopen"))).toBe(true);
      expect(bff.packetRequests().at(-1)).toMatchObject({
        userEntries: expect.arrayContaining([
          { fieldKey: "job.salary_expectation", value: 125_000 },
        ]),
      });
      const approvals = bff.approvals();
      expect(approvals).toHaveLength(2);
      expect(approvals[1]?.packetHash).toBe(bff.app?.currentPacket?.packetHash);
      expect(approvals[1]?.packetHash).not.toBe(earlier);
      expect(openedTab.location.replace).toHaveBeenCalledWith(APPLY_URL);
      expect(container.textContent).toContain("Finish on the employer's page");
    });

    it("does not approve an answer that changed without being shown: it lists it and waits", async () => {
      const bff = new FakeBff();
      bff.noticePeriod = "2 weeks";
      await approvedThenChanged(bff);
      bff.noticePeriod = "3 months";
      await click("Update and apply");
      expect(bff.approvals()).toHaveLength(1);
      expect(openedTab.location.replace).toHaveBeenCalledTimes(1);
      expect(container.textContent).toContain("Check what changed");
      expect(container.textContent).toContain("3 months (was 2 weeks)");
      await click("Apply");
      expect(bff.approvals()).toHaveLength(2);
      expect(bff.app?.status).toBe("approved");
    });

    it("lets a candidate who already submitted with the earlier answers say so", async () => {
      const bff = new FakeBff();
      await approvedThenChanged(bff);
      await click("I already used the earlier answers");
      expect(container.textContent).toContain("Did you submit it?");
      expect(bff.packetRequests()).toHaveLength(1);
      await click("I submitted it");
      expect(bff.app?.status).toBe("applied");
    });

    it("holds Apply back until a salary is set, and sends the candidate to the Salary tab", async () => {
      const bff = new FakeBff();
      profile([]);
      try {
        await mount(bff, { requireBasics: true });
        await click("Apply");
        const dialog = container.querySelector("dialog");
        expect(dialog?.hasAttribute("open")).toBe(true);
        expect(dialog?.textContent).toContain("Still needed: salary");
        expect(dialog?.querySelector("a")?.getAttribute("href")).toBe(
          "/profile?tab=salary&from=apply",
        );
        expect(bff.approvals()).toEqual([]);
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  it("opens an already approved application at the employer step", async () => {
    const bff = new FakeBff();
    await mount(bff);
    await click("Apply");
    act(() => root.unmount());
    root = createRoot(container);
    await mount(bff);
    expect(container.textContent).toContain("Finish on the employer's page");
    expect(button("Apply")).toBeUndefined();
  });
});

describe("ApplicationsWorkspace: extension hand-off", () => {
  function extension(answers: Array<"unselected" | "ok">) {
    const messages: Array<Record<string, unknown>> = [];
    const queue = [...answers];
    Object.defineProperty(window, "chrome", {
      configurable: true,
      value: {
        runtime: {
          sendMessage(
            target: string,
            message: Record<string, unknown>,
            callback: (value: unknown) => void,
          ) {
            expect(target).toBe(EXTENSION_ID);
            messages.push(message);
            if (message.schema === "application-apply-intent.v1")
              callback({
                schema: "application-apply-intent-receipt.v1",
                expiresAtMs: Date.now() + 600_000,
              });
            else if (message.schema === "application-native-transfer-begin.v1") {
              // An extension that already holds a ready resume (or no selection) refuses a begin.
              if ((queue.shift() ?? "unselected") === "unselected")
                callback({ error: "unavailable" });
              else
                callback({
                  ...message,
                  schema: "application-native-transfer-admission.v1",
                  nonce: "f".repeat(64),
                  expiresAtMs: Date.now() + 30_000,
                  approvalId: "00000000-0000-7000-8000-000000000011",
                  revision: extensionRevision(),
                  materials: extensionMaterials(),
                });
            } else if (message.schema === "application-native-transfer-commit.v1") {
              const admission = message.admission as Record<string, unknown>;
              callback({
                schema: "application-native-transfer-receipt.v1",
                nonce: admission.nonce,
                applicationId: admission.applicationId,
                packetId: admission.packetId,
                packetHash: admission.packetHash,
                expiresAtMs: Math.min(
                  Date.now() + 1_800_000,
                  ...(admission.materials as ApplicationTemporaryMaterial[]).map(
                    (item) => item.expiresAtMs,
                  ),
                ),
              });
            } else callback({ ok: true });
          },
        },
      },
    });
    return messages;
  }

  let currentBff: FakeBff;
  const extensionRevision = () => currentBff.app?.revision ?? 0;
  const extensionMaterials = () => (currentBff.material ? [currentBff.material] : []);

  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_APPLICATION_EXTENSION_TRANSFER_ENABLED", "true");
    vi.stubEnv("NEXT_PUBLIC_APPLICATION_EXTENSION_ID", EXTENSION_ID);
  });

  it("arms the extension with identifiers only when applying with the uploaded resume", async () => {
    currentBff = new FakeBff();
    const messages = extension([]);
    await mount(currentBff);
    await click("Apply");
    const intent = messages.find((message) => message.schema === "application-apply-intent.v1");
    expect(intent).toEqual({
      schema: "application-apply-intent.v1",
      applicationId: APP,
      jobId: JOB,
      packetId: currentBff.app?.currentPacket?.id,
      packetHash: currentBff.app?.currentPacket?.packetHash,
    });
    // The page identifies itself by its review link, and nothing else is sent for an uploaded file.
    expect(window.location.pathname + window.location.search).toBe(
      `/jobs?application=${APP}&job=${JOB}`,
    );
    expect(messages.some((message) => String(message.schema).includes("transfer"))).toBe(false);
    expect(statusText()).toContain("own resume");
    expect(JSON.stringify(messages)).not.toMatch(/token|authorization|candidate@example/iu);
  });

  it("asks the extension to open its side panel in the turn of the Apply click, with no data", async () => {
    currentBff = new FakeBff();
    const messages = extension([]);
    await mount(currentBff);
    const apply = button("Apply");
    if (!apply) throw new Error("No Apply button");
    // Nothing is awaited between the click and the request: the browser opens a panel only then.
    act(() => apply.click());
    expect(messages).toEqual([{ schema: "application-open-panel.v1" }]);
    await settle();
  });

  it("asks for the panel before it opens the employer page, which would use up the click", async () => {
    currentBff = new FakeBff();
    const order: string[] = [];
    extension([]);
    const send = (window as unknown as { chrome: { runtime: { sendMessage: unknown } } }).chrome
      .runtime.sendMessage as (...args: unknown[]) => void;
    (
      window as unknown as { chrome: { runtime: { sendMessage: unknown } } }
    ).chrome.runtime.sendMessage = (...args: unknown[]) => {
      order.push(`message:${String((args[1] as { schema?: string }).schema)}`);
      send(...args);
    };
    const open = vi.spyOn(window, "open").mockImplementation(() => {
      order.push("window.open");
      return null;
    });
    await mount(currentBff);
    const apply = button("Apply");
    if (!apply) throw new Error("No Apply button");
    act(() => apply.click());
    expect(order.slice(0, 2)).toEqual(["message:application-open-panel.v1", "window.open"]);
    open.mockRestore();
    await settle();
  });

  it("does not ask for the panel when no extension is configured", async () => {
    vi.stubEnv("NEXT_PUBLIC_APPLICATION_EXTENSION_TRANSFER_ENABLED", "false");
    currentBff = new FakeBff();
    const messages = extension([]);
    await mount(currentBff);
    await click("Apply");
    expect(messages).toEqual([]);
  });

  it("sends the generated PDF once the extension asks, and only as PDF", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    currentBff = new FakeBff();
    const messages = extension(["unselected", "unselected", "ok"]);
    profile([{ question: SALARY_QUESTION, answer: "125000" }]);
    await mount(currentBff, { jobTitle: "Billing Engineer", requireBasics: true });
    await tailor();
    await advance(6_500);
    await click("Apply");
    expect(container.textContent).toContain("click the ApplyDash icon");
    await advance(2_100);
    await advance(2_100);
    await advance(2_100);
    const schemas = messages.map((message) => message.schema);
    expect(
      schemas.filter((schema) => schema === "application-native-transfer-begin.v1").length,
    ).toBeGreaterThanOrEqual(3);
    const commit = messages.find(
      (message) => message.schema === "application-native-transfer-commit.v1",
    );
    expect(commit).toBeDefined();
    const files = (commit?.files ?? []) as Array<Record<string, unknown>>;
    expect(files).toHaveLength(1);
    // The employer sees User_Job_Name_ID with the name saved in the Profile, not the generator's own file name.
    expect(files[0]).toMatchObject({
      format: "pdf",
      mediaType: "application/pdf",
      fileName: `Pat_Candidate_Billing_Engineer_${APP}.pdf`,
    });
    expect(JSON.stringify(messages)).not.toMatch(/docx|wordprocessingml/iu);
    expect(container.textContent).toContain("It uses your tailored resume (PDF)");
  });

  it("keeps offering the resume after the first delivery, so a page that reloads gets it again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    currentBff = new FakeBff();
    // The extension takes the resume, later drops it (the employer page reloaded or its worker was
    // stopped), selects the page again and asks again.
    const messages = extension(["ok", "unselected", "unselected", "ok"]);
    await mount(currentBff, { jobTitle: "Billing Engineer" });
    await tailor();
    await advance(6_500);
    await click("Apply");
    for (let i = 0; i < 4; i++) await advance(2_100);
    const commits = messages.filter(
      (message) => message.schema === "application-native-transfer-commit.v1",
    );
    expect(commits).toHaveLength(2);
    expect(container.textContent).toContain("It uses your tailored resume (PDF)");
    // Nothing more is sent once the page is left.
    act(() => root.unmount());
    root = createRoot(container);
    const sent = messages.length;
    await advance(10_000);
    expect(messages.length).toBe(sent);
  });

  it("tells the candidate to finish by hand when no extension answers", async () => {
    currentBff = new FakeBff();
    Object.defineProperty(window, "chrome", {
      configurable: true,
      value: {
        runtime: {
          sendMessage: (_t: string, _m: unknown, cb: (v: unknown) => void) => cb(undefined),
        },
      },
    });
    await mount(currentBff);
    await click("Apply");
    expect(container.textContent).toContain("The extension did not answer");
  });

  describe("without the extension", () => {
    const notice = "Add the extension once";

    it("suggests it before the first Apply, and Apply without it goes on and is remembered", async () => {
      const bff = new FakeBff();
      await mount(bff);
      expect(container.textContent).not.toContain(notice);
      await click("Apply");
      expect(container.querySelector("h3")?.textContent).toBe(notice);
      expect(document.activeElement?.textContent).toBe(notice);
      expect(window.open).not.toHaveBeenCalled();
      expect(bff.packetRequests()).toEqual([]);
      // No public address is known, so it leads to the help page. None is made up.
      expect(container.querySelector("a.apply-main")?.getAttribute("href")).toBe(
        "/extension-support",
      );
      await click("Apply without it");
      expect(bff.app?.status).toBe("approved");
      expect(openedTab.location.replace).toHaveBeenCalledWith(APPLY_URL);
      expect(container.textContent).toContain("Fill in the form there and submit it");
      await reopen(new FakeBff());
      await click("Apply");
      expect(container.textContent).not.toContain(notice);
    });

    it("carries the answers typed before it was suggested", async () => {
      const bff = new FakeBff();
      bff.needsInput = true;
      await mount(bff);
      await click("Apply");
      await click("Apply without it");
      await write("li textarea", "The mission");
      window.localStorage.clear();
      resetApplyMemory();
      await click("Save and apply");
      expect(container.textContent).toContain(notice);
      await click("Apply without it");
      expect(bff.packetRequests().at(-1)).toMatchObject({
        userEntries: [{ fieldKey: "questions.why_company", value: "The mission" }],
      });
      expect(bff.app?.status).toBe("approved");
    });

    it("says on a phone that filling works in Chrome on a computer", async () => {
      vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue("iPhone Mobile");
      const bff = new FakeBff();
      await mount(bff);
      await click("Apply");
      expect(container.textContent).toContain("In Chrome on a computer");
      expect(container.textContent).not.toContain("Get the Chrome extension");
      await click("Not now");
      expect(button("Apply")).toBeDefined();
      expect(bff.packetRequests()).toEqual([]);
      await click("Apply");
      await click("Apply on this phone");
      expect(bff.app?.status).toBe("approved");
    });

    it("says nothing when the feature is off", async () => {
      vi.stubEnv("NEXT_PUBLIC_APPLICATION_EXTENSION_TRANSFER_ENABLED", "false");
      const bff = new FakeBff();
      await mount(bff);
      await click("Apply");
      expect(container.textContent).not.toContain(notice);
      expect(bff.app?.status).toBe("approved");
    });
  });
});

describe("ApplicationsWorkspace: the bar on a phone", () => {
  let see: (visible: boolean) => Promise<void>;
  beforeEach(() => {
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(callback: (entries: Array<{ isIntersecting: boolean }>) => void) {
          see = async (visible) => {
            await act(async () => callback([{ isIntersecting: visible }]));
          };
        }
        observe() {}
        disconnect() {}
      },
    );
  });
  const bar = () => container.querySelector<HTMLElement>(".apply-bar");

  it("shows only while the card is out of view, and only leads back to it", async () => {
    const bff = new FakeBff();
    await mount(bff, { jobTitle: "Product Engineer" });
    expect(bar()?.hidden).toBe(true);
    await see(false);
    expect(bar()?.hidden).toBe(false);
    expect(bar()?.textContent).toContain("Product Engineer");
    const calls = bff.calls.length;
    await act(async () => bar()?.querySelector("button")?.click());
    await settle();
    expect(document.activeElement).toBe(container.querySelector(".apply-flow"));
    // It never applies.
    expect(bff.calls.length).toBe(calls);
    expect(window.open).not.toHaveBeenCalled();
    await see(true);
    expect(bar()?.hidden).toBe(true);
  });

  it("is absent when there is nothing to apply", async () => {
    const bff = new FakeBff();
    await mount(bff, { applyUrl: "javascript:alert(1)" });
    expect(bar()).toBeNull();
    await reopen(bff);
    expect(bar()).not.toBeNull();
    await click("Apply");
    expect(bff.app?.status).toBe("approved");
    expect(bar()).toBeNull();
  });
});
