// @vitest-environment jsdom

import { createHash } from "node:crypto";
import type { Application, ApplicationTemporaryMaterial } from "@ai-job-apply/api-contracts";
import axe from "axe-core";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SALARY_QUESTION } from "../lib/salary-expectation";
import { SCREENING_QUESTIONS } from "../lib/screening-questions";
import {
  cachedUploadedResume,
  dropUploadedResume,
  holdUploadedResume,
  uploadedResumeKey,
} from "../lib/uploaded-resume-cache";
import { ApplicationsWorkspace, resetBasicsAnnouncement } from "./applications-workspace";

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
  letter: { state: "queued" | "succeeded" | "failed"; result?: unknown } | undefined;
  /** The extension's report lands just before the candidate's own answer does. */
  recordedMeanwhile = false;

  private packet(
    resume: "generate" | "uploaded",
    userEntries: ReadonlyArray<{ fieldKey: string; value: unknown }> = [],
  ) {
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
        value: UPLOADED_HASH,
        origin: "confirmed_fact",
        sourceFactIds: [DOC],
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
      artifactHashes: resume === "uploaded" ? { resume: UPLOADED_HASH } : {},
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
      const packet = this.packet(
        resume,
        (body?.userEntries ?? []) as Array<{ fieldKey: string; value: unknown }>,
      );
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
          ? { documents: [{ status: "parsed" }] }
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
  resetBasicsAnnouncement();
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

describe("ApplicationsWorkspace: generate, then apply", () => {
  it("starts with Generate resume and Apply, with no approval ceremony", async () => {
    const bff = new FakeBff();
    await mount(bff);
    expect(button("Generate resume")).toBeDefined();
    expect(button("Apply")?.disabled).toBe(false);
    expect(container.textContent).toContain("Apply will use your own uploaded resume, unchanged.");
    expectNoRemovedCopy();
    expect(bff.calls.map((call) => call.url)).toEqual(["/api/platform/applications/search"]);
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

  it("Generate shows a loading state that resolves to the resume by itself", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const bff = new FakeBff();
    await mount(bff);
    await click("Generate resume");
    expect(bff.packetRequests()).toEqual([{ expectedRevision: 2 }]);
    const status = container.querySelector('[role="status"]');
    expect(status?.textContent).toContain("Generating your resume");
    expect(status?.textContent).toContain("1 to 2 minutes");
    // Apply stays available while generating: it then uses the uploaded resume, and says so.
    expect(button("Apply")?.disabled).toBe(false);
    expect(container.textContent).toContain("Apply now uses your own uploaded resume");
    expectNoRemovedCopy();
    await advance(3_100);
    expect(container.textContent).toContain("Generating your resume");
    await advance(3_100);
    expect(container.querySelector('[role="img"]')).not.toBeNull();
    expect(container.textContent).toContain("deleted 30 minutes after it was made");
    expect(container.textContent).not.toContain("Generating your resume");
    expect(button("Apply")?.disabled).toBe(false);
    expect(container.textContent).toContain("Apply will use your generated resume (PDF)");
    expectNoRemovedCopy();
    expect(button("Download PDF")).toBeDefined();
    expect(button("See what changed")).toBeDefined();
    // The only reads are the application itself and the BFF-proxied preview: no sign-in step.
    expect(
      bff.calls.filter((call) => call.url.includes("/content")).map((call) => call.url),
    ).toHaveLength(1);
    expect(bff.calls.some((call) => /location|authorization/u.test(call.url))).toBe(false);
  });

  it.each([
    ["failed", "failed", "could not generate your resume this time", true],
    ["timed_out", "timed_out", "not ready within 3 minutes", true],
    ["no_resume", "no_resume", "could not find an uploaded resume", true],
  ] as const)(
    "shows a clear %s failure instead of 'still preparing'",
    async (_name, mode, copy, retry) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const bff = new FakeBff();
      bff.mode = mode;
      await mount(bff);
      await click("Generate resume");
      await advance(6_500);
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(copy);
      expectNoRemovedCopy();
      expect(Boolean(button("Try again"))).toBe(retry);
      // Polling stopped once the state resolved.
      const reads = bff.calls.length;
      await advance(10_000);
      expect(bff.calls.length).toBe(reads);
      // Without an uploaded resume the way on is to add one, not to apply with it.
      expect(Boolean(button("Apply with my uploaded resume"))).toBe(mode !== "no_resume");
      expect(Boolean(container.querySelector('a[href="/resume"]'))).toBe(mode === "no_resume");
    },
  );

  it("retries a failed generation with a fresh preparation request", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const bff = new FakeBff();
    bff.mode = "failed";
    await mount(bff);
    await click("Generate resume");
    await advance(6_500);
    bff.mode = "ready";
    await click("Try again");
    expect(bff.packetRequests()).toHaveLength(2);
    await advance(6_500);
    expect(container.querySelector('[role="img"]')).not.toBeNull();
  });

  it("shows expiry and regenerates in one click", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const bff = new FakeBff();
    await mount(bff);
    await click("Generate resume");
    await advance(6_500);
    expect(container.querySelector('[role="img"]')).not.toBeNull();
    await advance(1_800_000);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "expired and was deleted",
    );
    expect(container.querySelector('[role="img"]')).toBeNull();
    expect(container.textContent).toContain("Apply will use your own uploaded resume");
    expect(button("Apply")?.disabled).toBe(false);
    await click("Generate again");
    expect(bff.packetRequests()).toHaveLength(2);
  });

  it("stops waiting after the polling limit and reports a timeout", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const bff = new FakeBff();
    bff.mode = "never";
    await mount(bff);
    await click("Generate resume");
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
    await click("Generate resume");
    expect(container.textContent).toContain("Resume generation is not available right now");
  });
});

describe("ApplicationsWorkspace: cover letter", () => {
  it("has its own Generate step with no consent checkbox, and sends the disclosure on that click", async () => {
    const bff = new FakeBff();
    await mount(bff, { coverLetterPreparationEnabled: true });
    expect(container.querySelector('input[type="checkbox"]')).toBeNull();
    expect(container.textContent).toContain("Cover letter (optional)");
    expect(container.textContent).not.toMatch(/using these terms|requires a new choice/u);
    await click("Generate cover letter");
    expect(bff.packetRequests().at(-1)).toMatchObject({
      coverLetter: { disclosure: { noticeVersion: "bedrock-cover-letter.v1", acknowledged: true } },
    });
  });

  it("keeps the resume on screen while the cover letter is written", async () => {
    const bff = new FakeBff();
    await mount(bff, { coverLetterPreparationEnabled: true });
    await click("Generate cover letter");
    expect(container.textContent).toContain("Your resume for this job");
    // The letter's own section shows its progress; the resume panel and its heading stay.
    expect(container.querySelectorAll('section[aria-label="Your cover letter"]')).toHaveLength(1);
    expect(container.textContent).not.toContain("Cover letter (optional)");
    expect(button("Generate resume")?.disabled).toBe(true);
    expect(button("Apply")?.disabled).toBe(true);
  });

  /** An application whose generated resume is ready, as the page finds it after a reload. */
  async function withResume(bff: FakeBff) {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await mount(bff, { coverLetterPreparationEnabled: true });
    await click("Generate resume");
    await advance(6_500);
    expect(container.querySelector('[role="img"]')).not.toBeNull();
  }
  async function reload(bff: FakeBff) {
    act(() => root.unmount());
    root = createRoot(container);
    await mount(bff, { coverLetterPreparationEnabled: true });
  }
  const letterRequests = (bff: FakeBff) => bff.packetRequests().filter((body) => body?.coverLetter);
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
    await click("Generate cover letter");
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
    await click("Generate cover letter");
    bff.finishLetter();
    await advance(2_100);
    expect(container.textContent).toContain("Synthetic letter text.");
    expect(container.querySelector('[role="img"]')).not.toBeNull();
    expect(resumeReads(bff)).toBe(reads);
    expect(button("Apply")?.disabled).toBe(false);
  });

  it("makes the cover letter wait, in words, while the resume is being generated", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const bff = new FakeBff();
    await mount(bff, { coverLetterPreparationEnabled: true });
    await click("Generate resume");
    expect(button("Generate cover letter")?.disabled).toBe(true);
    expect(container.textContent).toContain("Your resume is being generated first.");
    await advance(6_500);
    expect(container.querySelector('[role="img"]')).not.toBeNull();
    expect(button("Generate cover letter")?.disabled).toBe(false);
  });

  it("shows a cover letter still being written after a reload, then the letter, without a click", async () => {
    const bff = new FakeBff();
    await withResume(bff);
    await click("Generate cover letter");
    await reload(bff);
    expect(statusText()).toMatch(/Writing your cover letter|Cover letter queued/u);
    expect(button("Generate cover letter")).toBeUndefined();
    bff.finishLetter();
    await advance(2_100);
    expect(container.textContent).toContain("Synthetic letter text.");
    expect(letterRequests(bff)).toHaveLength(1);
  });

  it("shows the status instead of nothing when this browser did not know a letter was being written", async () => {
    const bff = new FakeBff();
    await withResume(bff);
    await click("Generate cover letter");
    window.localStorage.clear();
    await reload(bff);
    await click("Generate cover letter");
    expect(statusText()).toContain("already being written");
    expect(button("Generate cover letter")).toBeUndefined();
    bff.finishLetter();
    await advance(3_100);
    expect(container.textContent).toContain("Synthetic letter text.");
    expect(statusText()).not.toContain("already being written");
  });

  it("offers another try when a letter it cannot follow does not arrive", async () => {
    const bff = new FakeBff();
    await withResume(bff);
    await click("Generate cover letter");
    window.localStorage.clear();
    await reload(bff);
    await click("Generate cover letter");
    bff.letter = { state: "failed" };
    await advance(5 * 60_000);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("did not arrive");
    await click("Generate cover letter");
    expect(bff.letter?.state).toBe("queued");
  });

  it("says why a letter failed after a reload and lets the candidate try again", async () => {
    const bff = new FakeBff();
    await withResume(bff);
    await click("Generate cover letter");
    bff.letter = { state: "failed" };
    await reload(bff);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "could not verify this draft",
    );
    await click("Generate cover letter");
    expect(bff.letter?.state).toBe("queued");
    expect(letterRequests(bff)).toHaveLength(2);
  });

  it("starts the letter when the application only changed since the page read it", async () => {
    const bff = new FakeBff();
    await withResume(bff);
    if (bff.app) bff.app = { ...bff.app, revision: bff.app.revision + 1 };
    await click("Generate cover letter");
    expect(bff.letter?.state).toBe("queued");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(statusText()).toMatch(/Writing your cover letter|Cover letter queued/u);
  });

  it("does not request a cover letter when only the resume is generated", async () => {
    const bff = new FakeBff();
    await mount(bff, { coverLetterPreparationEnabled: true });
    await click("Generate resume");
    expect(bff.packetRequests().at(-1)).not.toHaveProperty("coverLetter");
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
    expect(container.textContent).toContain(
      "Did you submit the application on the employer's site?",
    );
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
  const DIALOG = '[role="dialog"]';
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

  it("shows Submitted and never asks when the extension recorded it while the candidate was away", async () => {
    const bff = await away();
    expect(container.querySelector(DIALOG)).toBeNull();
    bff.app = (bff as unknown as Build).base("applied", {});
    await look("visible");
    expect(container.querySelector(DIALOG)).toBeNull();
    expect(container.textContent).toBe("Submitted");
    expect(bff.calls.some((call) => call.url.endsWith("/reconciliation"))).toBe(false);
  });

  it("waits a moment for a report that is still on its way", async () => {
    const bff = await away();
    await look("visible");
    expect(container.querySelector(DIALOG)).toBeNull();
    expect(container.textContent).toContain(CHECKING);
    bff.app = (bff as unknown as Build).base("applied", {});
    await advance(2_000);
    expect(container.textContent).toBe("Submitted");
  });

  it("asks when nothing was recorded, and at once when the candidate wants to answer", async () => {
    const bff = await away();
    await look("visible");
    expect(container.querySelector(DIALOG)).toBeNull();
    await click("Record submission");
    expect(container.querySelector(DIALOG)).not.toBeNull();
    await look("hidden");
    await look("visible");
    // The candidate opened this one, so nothing takes it away.
    expect(container.querySelector(DIALOG)).not.toBeNull();

    act(() => root.unmount());
    root = createRoot(container);
    await away();
    await look("visible");
    await advance(9_000);
    expect(container.querySelector(DIALOG)).not.toBeNull();
    expect(container.textContent).not.toContain(CHECKING);
    expect(bff.app?.status).toBe("takeover");
  });

  it("treats an answer refused because the extension was first as submitted", async () => {
    const bff = await away();
    await look("visible");
    bff.recordedMeanwhile = true;
    await click("Record submission");
    await click("I submitted it");
    expect(container.textContent).toBe("Submitted");
  });
});

describe("ApplicationsWorkspace: Apply", () => {
  it("goes back to preparing after the candidate says it was not submitted", async () => {
    const bff = new FakeBff();
    await mount(bff);
    await click("Apply");
    await click("Record submission");
    await click("It was not submitted");
    expect(bff.calls.some((call) => call.url.endsWith("/reopen"))).toBe(true);
    expect(bff.app?.status).toBe("review_required");
    expect(button("Apply")).toBeDefined();
    expect(container.textContent).not.toContain("Finish on the employer's page");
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
    expect(container.textContent).toContain("Record submission");
    expectNoRemovedCopy();
  });

  it("applies with the generated PDF once it is ready and shown, without a new packet", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const bff = new FakeBff();
    await mount(bff);
    await click("Generate resume");
    await advance(6_500);
    expect(button("Apply")?.disabled).toBe(false);
    await click("Apply");
    expect(bff.packetRequests()).toHaveLength(1);
    expect(bff.approvals()).toEqual([
      expect.objectContaining({ acknowledgedFieldKeys: ["documents.resume"] }),
    ]);
    expect(openedTab.location.replace).toHaveBeenCalledWith(APPLY_URL);
  });

  it("will not apply with a generated resume whose exact preview was not shown", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const bff = new FakeBff();
    bff.failPreview = true;
    await mount(bff);
    await click("Generate resume");
    await advance(6_500);
    expect(container.textContent).toContain("could not be loaded right now");
    expect(button("Apply")?.disabled).toBe(true);
  });

  it("falls back to the uploaded resume when the generated one expired", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const bff = new FakeBff();
    await mount(bff);
    await click("Generate resume");
    await advance(6_500);
    await advance(1_800_000);
    await click("Apply");
    // The expired packet is replaced by one bound to the uploaded file, never the expired file.
    expect(bff.packetRequests().at(-1)).toMatchObject({ resume: "uploaded" });
    const approval = bff.approvals().at(-1);
    expect(approval).toBeDefined();
    expect(bff.app?.currentPacket?.temporaryMaterials).toBeUndefined();
    expect(bff.app?.status).toBe("approved");
  });

  it("lets the candidate skip a slow generation and apply with the uploaded resume", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const bff = new FakeBff();
    bff.mode = "never";
    await mount(bff);
    await click("Generate resume");
    await advance(3_100);
    await click("Skip and apply with my uploaded resume");
    expect(bff.packetRequests().at(-1)).toMatchObject({ resume: "uploaded" });
    expect(bff.app?.status).toBe("approved");
    expect(openedTab.location.replace).toHaveBeenCalledWith(APPLY_URL);
  });

  it("opens the outcome dialog by itself after Apply, with no button to find", async () => {
    const bff = new FakeBff();
    await mount(bff);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    await click("Apply");
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain(
      "Did you submit the application",
    );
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
    expect(button("Apply")?.disabled).toBe(true);
    expect(container.textContent).toContain("1 answer still needs your input.");
    expect(container.textContent).not.toContain("still need your check");
    expect(openedTab.location.replace).not.toHaveBeenCalled();
    expect(openedTab.close).toHaveBeenCalled();
  });

  it("lists each open question in the Apply card, jumps to it, and enables Apply once it is saved", async () => {
    const bff = new FakeBff();
    bff.needsInput = true;
    await mount(bff);
    await click("Apply");
    expect(button("Apply")?.disabled).toBe(true);
    const card = container.querySelector('section[aria-label="Apply"]');
    expect(card?.textContent).toContain("1 open question");
    // The question is shown by its words, with its own labelled answer control.
    const input = card?.querySelector<HTMLInputElement>("li input");
    expect(input).toBeTruthy();
    expect(card?.querySelector(`label[for="${input?.id}"]`)?.textContent).toBe("Why this company?");
    await click("Answer the open question");
    expect(document.activeElement).toBe(input);
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "The mission");
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("Save answer");
    expect(bff.packetRequests().at(-1)).toMatchObject({
      userEntries: expect.arrayContaining([
        { fieldKey: "questions.why_company", value: "The mission" },
      ]),
    });
    expect(container.textContent).not.toContain("open question");
    expect(container.textContent).not.toContain("still needs your input");
    expect(button("Apply")?.disabled).toBe(false);
  });

  it("sends the candidate's own saved answers as confirmed, without asking again", async () => {
    const bff = new FakeBff();
    bff.sensitive = true;
    await mount(bff);
    await click("Generate resume");
    // Make the generated state irrelevant: apply with the uploaded resume once the packet exists.
    bff.mode = "never";
    await click("Skip and apply with my uploaded resume");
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
    await click("Generate resume");
    // The generated packet is still preparing, so Apply rebuilds it for the uploaded resume. There
    // are no per-answer checks to carry over: the saved answers travel with the packet itself.
    await click("Apply");
    expect(bff.approvals()).toEqual([
      expect.objectContaining({
        acknowledgedFieldKeys: ["authorization.work_in_country", "documents.resume"],
      }),
    ]);
  });

  it("holds Apply back with a popup that sends the candidate to the unfilled part of their profile", async () => {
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
      expect(dialog?.hasAttribute("open")).toBe(true);
      expect(dialog?.textContent).toContain("Finish your profile to apply");
      expect(dialog?.querySelector("a")?.getAttribute("href")).toBe(
        "/profile?tab=personal&from=apply",
      );
      expect(container.textContent).not.toContain("Check these answers");
      // Closing it does not let the candidate through: Apply opens it again and approves nothing.
      await act(async () =>
        (Array.from(dialog?.querySelectorAll("button") ?? []).at(-1) as HTMLElement).click(),
      );
      expect(container.querySelector("dialog")?.hasAttribute("open")).toBe(false);
      await click("Apply");
      expect(container.querySelector("dialog")?.hasAttribute("open")).toBe(true);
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

    it("carries the salary into an application approved before it was set, once the candidate starts over", async () => {
      const bff = new FakeBff();
      // The application was prepared and approved while the Profile had no salary.
      await mount(bff);
      await click("Apply");
      expect(bff.packetRequests()).toHaveLength(1);
      expect(bff.app?.status).toBe("approved");
      act(() => root.unmount());
      root = createRoot(container);
      profile([{ question: SALARY_QUESTION, answer: "125000" }]);
      try {
        await mount(bff, { requireBasics: true });
        expect(container.textContent).toContain(
          "Your Profile has answers this application was approved without",
        );
        await click("Start over");
        await click("Apply");
        const requests = bff.packetRequests();
        expect(requests).toHaveLength(2);
        expect(requests.at(-1)).toMatchObject({
          userEntries: expect.arrayContaining([
            { fieldKey: "job.salary_expectation", value: 125_000 },
          ]),
        });
        expect(bff.app?.currentPacket?.fields).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ fieldKey: "job.salary_expectation", value: 125_000 }),
          ]),
        );
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it("holds Apply back until a salary is set, and sends the candidate to the Salary tab", async () => {
      const bff = new FakeBff();
      profile([]);
      try {
        await mount(bff, { requireBasics: true });
        const dialog = container.querySelector("dialog");
        expect(dialog?.hasAttribute("open")).toBe(true);
        expect(dialog?.textContent).toContain("Your desired annual salary");
        expect(dialog?.querySelector("a")?.getAttribute("href")).toBe(
          "/profile?tab=salary&from=apply",
        );
        await click("Apply");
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
    expect(statusText()).toContain("uploaded resume");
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
    await click("Generate resume");
    await advance(6_500);
    await click("Apply");
    expect(container.textContent).toContain("open the ApplyDash extension");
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
    expect(container.textContent).toContain("It will use your generated resume (PDF)");
  });

  it("keeps offering the resume after the first delivery, so a page that reloads gets it again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    currentBff = new FakeBff();
    // The extension takes the resume, later drops it (the employer page reloaded or its worker was
    // stopped), selects the page again and asks again.
    const messages = extension(["ok", "unselected", "unselected", "ok"]);
    await mount(currentBff, { jobTitle: "Billing Engineer" });
    await click("Generate resume");
    await advance(6_500);
    await click("Apply");
    for (let i = 0; i < 4; i++) await advance(2_100);
    const commits = messages.filter(
      (message) => message.schema === "application-native-transfer-commit.v1",
    );
    expect(commits).toHaveLength(2);
    expect(container.textContent).toContain("It will use your generated resume (PDF)");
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
});
