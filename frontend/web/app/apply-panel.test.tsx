// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Application } from "@ai-job-apply/api-contracts";
import axe from "axe-core";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApplyPanel, type ExtensionHandoffState, safeApplyUrl } from "./apply-panel";

const APP = "00000000-0000-7000-8000-000000000001";
const HASH = "a".repeat(64);
const AT = "2026-10-20T12:00:00.000Z";

const uploadedField = {
  fieldKey: "documents.resume",
  value: HASH,
  origin: "confirmed_fact",
  sourceFactIds: ["00000000-0000-7000-8000-000000000030"],
  confidence: 1,
  disposition: "review",
  reasons: ["explicit_each_time"],
  requiresReview: true,
};

function approved(overrides: { generated?: boolean; fields?: unknown[] } = {}): Application {
  const material = {
    schemaVersion: 1,
    kind: "tailored_resume",
    generationId: "00000000-0000-7000-8000-000000000020",
    version: 1,
    contentSha256: HASH,
    completedAtMs: Date.now() - 60_000,
    expiresAtMs: Date.now() - 60_000 + 1_800_000,
  };
  return {
    id: APP,
    canonicalJobId: "00000000-0000-7000-8000-000000000002",
    status: "approved",
    revision: 3,
    currentAction: "ready_to_submit",
    attempts: [],
    createdAt: AT,
    updatedAt: AT,
    currentPacket: {
      id: "00000000-0000-7000-8000-000000000003",
      version: 1,
      packetHash: HASH,
      jobRevision: HASH,
      artifactHashes: { resume: HASH },
      ...(overrides.generated ? { temporaryMaterials: [material] } : {}),
      fields: overrides.fields ?? [
        {
          fieldKey: "contact.email",
          value: "candidate@example.test",
          origin: "confirmed_fact",
          sourceFactIds: [],
          confidence: 0.99,
          disposition: "auto",
          reasons: [],
          requiresReview: false,
        },
        {
          fieldKey: "job.notice_period",
          value: "2 weeks",
          origin: "user_entered",
          sourceFactIds: [],
          confidence: 1,
          disposition: "review",
          reasons: [],
          requiresReview: true,
        },
        ...(overrides.generated ? [] : [uploadedField]),
      ],
      createdAt: AT,
    },
  } as unknown as Application;
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function mount(props: Partial<Parameters<typeof ApplyPanel>[0]> = {}) {
  await act(async () => {
    root.render(
      <ApplyPanel
        application={approved()}
        applyUrl="https://boards.example.test/jobs/1"
        onRecordSubmission={() => undefined}
        {...props}
      />,
    );
  });
}

function button(label: string): HTMLButtonElement {
  const found = Array.from(container.querySelectorAll("button")).find(
    (element) => element.textContent === label || element.getAttribute("aria-label") === label,
  );
  if (!found) throw new Error(`No button ${label}`);
  return found;
}

describe("safeApplyUrl", () => {
  it("offers only a plain https link", () => {
    expect(safeApplyUrl("https://boards.example.test/jobs/1")).toBe(
      "https://boards.example.test/jobs/1",
    );
    for (const unsafe of [
      undefined,
      "",
      "javascript:alert(1)",
      "http://boards.example.test/jobs/1",
      "https://user:pass@boards.example.test/jobs/1",
      "not a url",
    ])
      expect(safeApplyUrl(unsafe)).toBeUndefined();
  });
  it("opens a hosted Ashby posting on its application tab", () => {
    const posting = "https://jobs.ashbyhq.com/acme/00000000-0000-4000-8000-000000000001";
    expect(safeApplyUrl(posting)).toBe(`${posting}/application`);
    expect(safeApplyUrl(`${posting}/`)).toBe(`${posting}/application`);
    expect(safeApplyUrl(`${posting}/application`)).toBe(`${posting}/application`);
    // Anything else on that host, or another host with the same shape, is left alone.
    expect(safeApplyUrl("https://jobs.ashbyhq.com/acme")).toBe("https://jobs.ashbyhq.com/acme");
    expect(
      safeApplyUrl("https://jobs.example.invalid/acme/00000000-0000-4000-8000-000000000001"),
    ).toBe("https://jobs.example.invalid/acme/00000000-0000-4000-8000-000000000001");
  });
  it("opens a Workday posting on its apply-manually page (ADR-063)", () => {
    const posting = "https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Remote/Engineer_JR-1";
    expect(safeApplyUrl(posting)).toBe(`${posting}/apply/applyManually`);
    expect(safeApplyUrl(`${posting}/`)).toBe(`${posting}/apply/applyManually`);
    expect(safeApplyUrl(`${posting}/apply/autofillWithResume`)).toBe(
      `${posting}/apply/autofillWithResume`,
    );
    // The site's job list, and another host with the same path, are left alone.
    expect(safeApplyUrl("https://acme.wd5.myworkdayjobs.com/en-US/Careers")).toBe(
      "https://acme.wd5.myworkdayjobs.com/en-US/Careers",
    );
    expect(
      safeApplyUrl("https://jobs.example.invalid/en-US/Careers/job/Remote/Engineer_JR-1"),
    ).toBe("https://jobs.example.invalid/en-US/Careers/job/Remote/Engineer_JR-1");
  });
  it("opens a hosted Lever posting on its application page", () => {
    const posting = "https://jobs.lever.co/acme/00000000-0000-4000-8000-000000000001";
    expect(safeApplyUrl(posting)).toBe(`${posting}/apply`);
    expect(safeApplyUrl(`${posting}/`)).toBe(`${posting}/apply`);
    expect(safeApplyUrl(`${posting}/apply`)).toBe(`${posting}/apply`);
    expect(safeApplyUrl("https://jobs.lever.co/acme")).toBe("https://jobs.lever.co/acme");
  });
});

describe("ApplyPanel", () => {
  it("offers Start over before anything is recorded, only when the caller can reopen", async () => {
    const onStartOver = vi.fn();
    await mount({ onStartOver });
    await act(async () => {
      button("Start over").click();
    });
    expect(onStartOver).toHaveBeenCalledTimes(1);
    await mount({ application: { ...approved(), status: "takeover" } });
    expect(container.textContent).not.toContain("Start over");
  });

  it("is one place: the employer link, then the question with its two answers", async () => {
    await mount();
    const link = container.querySelector("a");
    expect(link?.getAttribute("href")).toBe("https://boards.example.test/jobs/1");
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(link?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link?.className).toContain("apply-main");
    expect(container.querySelector("h3")?.textContent).toBe("Finish on the employer's page");
    expect(container.querySelector("h4")?.textContent).toBe("Did you submit it?");
    expect(Array.from(container.querySelectorAll("button")).map((b) => b.textContent)).toEqual([
      "I submitted it",
      "I did not",
    ]);
    expect(container.textContent).not.toMatch(
      /Stop waiting|different resume|review link|copy by hand|Record what happened|DOCX|Download Word/iu,
    );
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it("says so plainly when there is no safe link", async () => {
    await mount({ applyUrl: "javascript:alert(1)" });
    expect(container.querySelector("a")).toBeNull();
    expect(container.textContent).toContain("We do not have a safe link");
  });

  it.each([
    ["armed", "own resume", approved()],
    ["armed", "tailored resume (PDF)", approved({ generated: true })],
    ["waiting_for_extension", "tailored resume (PDF)", approved({ generated: true })],
    ["resume_sent", "tailored resume (PDF)", approved({ generated: true })],
  ] as const)(
    "tells the candidate which resume the extension will use (%s)",
    async (phase, copy, application) => {
      await mount({ application, handoff: { phase } as ExtensionHandoffState });
      expect(container.querySelector("[role=status]")?.textContent).toContain(copy);
    },
  );

  it("names both of the extension's buttons as they are written there, in three steps", async () => {
    await mount({ handoff: { phase: "armed" }, resumeFileName: "pat-older.pdf" });
    const panel = readFileSync(
      join(import.meta.dirname, "../../extension/static/popup.html"),
      "utf8",
    );
    expect(container.querySelectorAll(".apply-steps li")).toHaveLength(3);
    const named = Array.from(
      container.querySelectorAll(".apply-steps strong"),
      (b) => b.textContent,
    );
    expect(named).toEqual(["Fill only, I will submit", "Fill and submit my application"]);
    for (const label of named) expect(panel).toContain(`>${label}</button>`);
    expect(container.textContent).toContain("own resume, pat-older.pdf");
  });

  it("gives no extension steps to someone without it, or when the result is not known", async () => {
    await mount({ handoff: { phase: "by_hand" } });
    expect(container.querySelector(".apply-steps")).toBeNull();
    expect(container.textContent).toContain("Fill in the form there and submit it");
    await mount({
      application: { ...approved(), status: "reconciliation_required" },
      handoff: { phase: "armed" },
    });
    expect(container.querySelector(".apply-steps")).toBeNull();
    expect(button("I submitted it").disabled).toBe(false);
  });

  it("falls back to a plain instruction when the extension did not answer", async () => {
    await mount({ handoff: { phase: "unavailable" } });
    expect(container.textContent).toContain("The extension did not answer");
  });

  it("shows a tailored resume that timed out, with no employer link or answer", async () => {
    const application = approved({ generated: true });
    const material = application.currentPacket?.temporaryMaterials?.[0];
    if (!material) throw Error("Missing fixture material");
    material.completedAtMs = Date.now() - 3_600_000;
    material.expiresAtMs = material.completedAtMs + 1_800_000;
    await mount({ application, handoff: { phase: "armed" } });
    expect(container.textContent).toContain("Your tailored resume timed out and was deleted");
    expect(container.querySelector("a")).toBeNull();
    expect(container.querySelectorAll("button")).toHaveLength(0);
  });

  it("records a submission with one press", async () => {
    const onRecordSubmission = vi.fn(async () => undefined);
    await mount({ onRecordSubmission });
    await act(async () => button("I submitted it").click());
    expect(onRecordSubmission).toHaveBeenCalledWith({
      outcome: "submitted",
      observation: undefined,
    });
  });

  it("warns about a duplicate and asks again before it records that it was not submitted", async () => {
    const onRecordSubmission = vi.fn(async () => undefined);
    await mount({ onRecordSubmission });
    await act(async () => button("I did not").click());
    expect(onRecordSubmission).not.toHaveBeenCalled();
    expect(document.activeElement?.textContent).toContain(
      "applying again sends the employer a duplicate",
    );
    // Going back records nothing and returns to the question.
    await act(async () => button("Go back").click());
    await act(
      async () => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))),
    );
    expect(document.activeElement).toBe(button("I did not"));
    expect(onRecordSubmission).not.toHaveBeenCalled();
    await act(async () => button("I did not").click());
    await act(async () => button("Yes, it was not submitted").click());
    expect(onRecordSubmission).toHaveBeenCalledOnce();
    expect(onRecordSubmission).toHaveBeenCalledWith({
      outcome: "not_submitted",
      observation: undefined,
    });
  });

  it.each(["takeover", "reconciliation_required"] as const)(
    "asks only for the outcome once an attempt is open (%s)",
    async (status) => {
      const application = { ...approved({ generated: true }), status } as Application;
      const material = application.currentPacket?.temporaryMaterials?.[0];
      if (!material) throw Error("Missing fixture material");
      // An expired generated resume no longer matters: nothing is attached any more.
      material.completedAtMs = Date.now() - 3_600_000;
      material.expiresAtMs = material.completedAtMs + 1_800_000;
      const onRecordSubmission = vi.fn(async () => undefined);
      await mount({ application, onRecordSubmission });
      expect(container.textContent).not.toContain("timed out");
      await act(async () => button("I submitted it").click());
      expect(onRecordSubmission).toHaveBeenCalledOnce();
    },
  );

  it("does not make opening the page again the main step when the result is not known", async () => {
    await mount({ application: { ...approved(), status: "reconciliation_required" } });
    expect(container.querySelector("h3")?.textContent).toBe("Check whether it was submitted");
    expect(container.querySelector("a")?.className).toContain("secondary-button");
  });

  it("shows fixed copy when recording cannot start", async () => {
    await mount({
      onRecordSubmission: async () => {
        throw new Error("SECRET upstream detail");
      },
    });
    await act(async () => button("I submitted it").click());
    expect(container.textContent).toContain("That did not go through");
    expect(container.textContent).not.toContain("SECRET");
  });

  it("renders nothing for a withheld packet", async () => {
    const application = approved();
    (application as { packetAvailability?: string }).packetAvailability = "withheld";
    await mount({ application });
    expect(container.textContent).toBe("");
  });

  it("still asks for the outcome of an open attempt when the packet is withheld", async () => {
    const application = { ...approved(), status: "takeover" } as Application;
    (application as { packetAvailability?: string }).packetAvailability = "withheld";
    await mount({ application });
    expect(container.querySelector("a")).toBeNull();
    expect(button("I submitted it").disabled).toBe(false);
  });

  it("has no automated accessibility violations, before or after I did not", async () => {
    await mount({ handoff: { phase: "armed" } });
    const rules = { rules: { "color-contrast": { enabled: false } } };
    expect((await axe.run(container, rules)).violations.map((v) => v.id)).toEqual([]);
    await act(async () => button("I did not").click());
    expect((await axe.run(container, rules)).violations.map((v) => v.id)).toEqual([]);
  });
});

it("requires a fresh explicit form match before recording a form-bound approved packet", async () => {
  const application = approved();
  if (!application.currentPacket) throw new Error("Missing fixture packet");
  application.currentPacket.form = {
    adapterId: "generic-assisted-v1",
    variantId: "generic",
    formHash: HASH,
  };
  const record = vi.fn();
  await mount({ application, onRecordSubmission: record });
  expect(button("I submitted it").disabled).toBe(true);
  expect(button("I did not").disabled).toBe(true);
  await act(async () => button("I submitted it").click());
  await act(async () => button("I did not").click());
  expect(record).not.toHaveBeenCalled();
  expect(container.textContent).toContain("questions are still the ones you approved");
});
