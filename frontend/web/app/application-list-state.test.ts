import type { Application } from "@ai-job-apply/api-contracts";
import { describe, expect, it } from "vitest";
import { applicationWaiting } from "./application-list-state";

const NOW = Date.parse("2027-01-01T12:00:00.000Z");
const MINUTE = 60_000;

const resume = (minutesLeft: number) => ({
  kind: "tailored_resume",
  completedAtMs: NOW + (minutesLeft - 30) * MINUTE,
  expiresAtMs: NOW + minutesLeft * MINUTE,
});
const question = (fieldKey: string) => ({ fieldKey, value: null, disposition: "user_action" });

function waiting(
  overrides: Record<string, unknown>,
  packet: { fields?: unknown[]; temporaryMaterials?: unknown[] } | null = {},
) {
  return applicationWaiting(
    {
      status: "review_required",
      currentAction: "review_and_approve",
      attempts: [],
      ...(packet ? { currentPacket: { fields: [], artifactHashes: {}, ...packet } } : {}),
      ...overrides,
    } as unknown as Application,
    true,
    NOW,
  );
}

describe("what an application is waiting for", () => {
  it.each([
    ["an unclear outcome", waiting({ status: "reconciliation_required" }), "Did you submit it?"],
    ["a takeover", waiting({ status: "takeover" }), "Finish on the employer's page"],
    ["a fill under way", waiting({ status: "submitting" }), "Finish on the employer's page"],
    ["one question", waiting({}, { fields: [question("questions.a")] }), "1 question to answer"],
    [
      "questions with a resume running out",
      waiting(
        {},
        {
          fields: [question("questions.a"), question("questions.b")],
          temporaryMaterials: [resume(12)],
        },
      ),
      "2 questions to answer, resume has 12 min left",
    ],
    [
      "saved history that is never asked here",
      waiting({}, { fields: [question("history.work.1.title")] }),
      "Ready to check",
    ],
    [
      "a tailored resume",
      waiting({}, { temporaryMaterials: [resume(12)] }),
      "Resume ready, 12 min left",
    ],
    [
      "a resume past its time",
      waiting({}, { temporaryMaterials: [resume(0)] }),
      "Resume timed out",
    ],
    ["a deleted resume", waiting({ resumeGeneration: { state: "expired" } }), "Resume timed out"],
    [
      "a failed resume",
      waiting({ resumeGeneration: { state: "failed" } }),
      "Resume could not be made",
    ],
    [
      "a resume being made",
      waiting({ resumeGeneration: { state: "preparing" } }),
      "Tailoring your resume",
    ],
    [
      "an approval",
      waiting({ status: "approved", currentAction: "ready_to_submit" }),
      "Ready to submit",
    ],
    [
      "an approval that ran out",
      waiting({ status: "approved", currentAction: "re_review" }),
      "Ready to check",
    ],
    [
      "changed answers",
      waiting({ packetAvailability: "withheld" }, null),
      "Your saved answers changed",
    ],
    ["nothing prepared", waiting({ status: "preparing" }, null), "Started"],
  ])("says so for %s", (_name, result, text) => {
    expect(result.text).toBe(text);
  });

  it("puts what the person must settle first", () => {
    const order = [
      waiting({ status: "reconciliation_required" }),
      waiting({ status: "takeover" }),
      waiting({}, { fields: [question("questions.a")] }),
      waiting({}, { temporaryMaterials: [resume(12)] }),
      waiting({}),
      waiting({ resumeGeneration: { state: "expired" } }),
      waiting({ status: "preparing" }, null),
      waiting({ resumeGeneration: { state: "preparing" } }),
    ].map((entry) => entry.order);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(new Set(order).size).toBe(order.length);
  });
});
