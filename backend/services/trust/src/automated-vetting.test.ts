import { describe, expect, it, vi } from "vitest";
import { TrustApplicationError, TrustApplicationService } from "./application.js";
import { AutomatedSourceVetting } from "./automated-vetting.js";
import {
  type AutomatedReviewRecord,
  decideAutomatedReview,
  type TrustCase,
  TrustPolicyError,
} from "./policy.js";

const REVIEWER = "019d04cf-1f80-7000-8000-00000000a001";
const OTHER_REVIEWER = "019d04cf-1f80-7000-8000-00000000a002";
const CONTRIBUTOR = "019d04cf-1f80-7000-8000-00000000b001";
const CASE_ID = "019d04cf-1f80-8000-8000-00000000c001";
const CONTRIBUTION = "019d04cf-1f80-7000-8000-00000000d001";
const DIGEST = "a".repeat(64);
const NOW = new Date("2026-12-23T12:00:00.000Z");
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 60 * 60_000);

const pendingCase = (overrides: Partial<TrustCase> = {}): TrustCase => ({
  id: CASE_ID,
  contributionId: CONTRIBUTION,
  contributorUserId: CONTRIBUTOR,
  policyVersion: "synthetic-v1",
  appealWindowMilliseconds: 86_400_000,
  state: "needs_review",
  version: 1,
  appealCount: 0,
  adverseDecision: null,
  pendingAppealEvidenceDigestSha256: null,
  independentEvidenceDigestSha256: null,
  createdAt: hoursAgo(1),
  updatedAt: hoursAgo(1),
  ...overrides,
});

const answer = (overrides: Partial<AutomatedReviewRecord> = {}): AutomatedReviewRecord => ({
  decision: "accept",
  concerns: [],
  confidence: 0.95,
  provider: "openai",
  model: "gpt-6-luna",
  modelVersion: "gpt-6-luna",
  promptId: "source-vetting",
  promptVersion: "source-vetting-v2",
  ...overrides,
});

function setup(
  options: {
    enabled?: () => boolean;
    trustCase?: Partial<TrustCase>;
    answer?: AutomatedReviewRecord | Error;
    origin?: "independent_provider_fetch" | "contributed_page";
    verifiedAt?: Date;
    automatedReviewerId?: string | null;
    eligible?: boolean;
    verified?: boolean;
  } = {},
) {
  let stored = pendingCase(options.trustCase);
  const transitions: ReturnType<typeof decideAutomatedReview>[] = [];
  const application = new TrustApplicationService({
    store: {
      readReviewerCase: async () => stored,
      listReviewerCases: async () => [stored],
      reviewAutomatically: async (
        _id: string,
        _version: number,
        input: Parameters<typeof decideAutomatedReview>[1],
      ) => {
        const transition = decideAutomatedReview(stored, input);
        transitions.push(transition);
        stored = transition.trustCase;
        return stored;
      },
    } as never,
    reviewerAuthority: {
      authorize: async ({ reviewerId, role }) => reviewerId === REVIEWER && role === "case_reader",
    },
    contributionEvidence: {
      readEligibility: async () => ({
        contributionId: CONTRIBUTION,
        contributorUserId: CONTRIBUTOR,
        eligibleForTrustReview: options.eligible !== false,
      }),
      verifyEvidence: async () => options.verified !== false,
      readReviewEvidence: async () => ({
        contributionId: CONTRIBUTION,
        evidenceDigestSha256: DIGEST,
        verifiedAt: (options.verifiedAt ?? hoursAgo(1)).toISOString(),
        origin: options.origin ?? "independent_provider_fetch",
        provider: options.origin === "contributed_page" ? "workday" : "greenhouse",
        sourceUrl: "https://job-boards.greenhouse.io/acme/jobs/1",
        title: "Backend Engineer",
        companyName: "Acme",
        description: "Build services.",
        locations: ["Remote"],
      }),
    },
    ...(options.automatedReviewerId === null
      ? {}
      : { automatedReviewerId: options.automatedReviewerId ?? REVIEWER }),
    now: () => NOW,
  });
  const assessor = {
    assess: vi.fn(async (_posting: unknown) => {
      const value = options.answer ?? answer();
      if (value instanceof Error) throw value;
      return value;
    }),
  };
  const service = new AutomatedSourceVetting({
    application,
    assessor,
    reviewerId: REVIEWER,
    enabled: options.enabled ?? (() => true),
    now: () => NOW,
  });
  return { service, application, assessor, transitions, state: () => stored.state };
}

describe("AI review of shared jobs (ADR-066)", () => {
  it("does nothing at all while the kill switch is off", async () => {
    const { service, assessor, transitions } = setup({ enabled: () => false });
    await expect(service.vet(CASE_ID)).resolves.toMatchObject({ outcome: "disabled" });
    await expect(service.vetPending()).resolves.toEqual({ examined: 0, results: [] });
    expect(assessor.assess).not.toHaveBeenCalled();
    expect(transitions).toEqual([]);
  });

  it("decides nothing when the switch is turned off while the model is answering", async () => {
    let on = true;
    const { service, assessor, transitions } = setup({ enabled: () => on });
    assessor.assess.mockImplementationOnce(async () => {
      on = false;
      return answer();
    });
    await expect(service.vet(CASE_ID)).resolves.toMatchObject({ outcome: "disabled" });
    expect(transitions).toEqual([]);
  });

  it.each([
    ["independent_provider_fetch", "independently_verified", true],
    ["contributed_page", "ai_checked_contributed_page", false],
  ] as const)(
    "accepts a clean answer for %s and says how it was checked",
    async (origin, reason, ok) => {
      const { service, assessor, transitions } = setup({ origin });
      await expect(service.vet(CASE_ID)).resolves.toMatchObject({ outcome: "accepted" });
      expect(transitions[0]).toMatchObject({
        reasonCode: reason,
        actorId: REVIEWER,
        automated: true,
        automatedReview: answer(),
      });
      expect(assessor.assess.mock.calls[0]?.[0]).toMatchObject({ confirmedWithEmployer: ok });
    },
  );

  it("sends the model only the posting, never who shared it", async () => {
    const { service, assessor } = setup();
    await service.vet(CASE_ID);
    const sent = JSON.stringify(assessor.assess.mock.calls);
    for (const hidden of [CONTRIBUTOR, CONTRIBUTION, CASE_ID, REVIEWER, DIGEST])
      expect(sent).not.toContain(hidden);
  });

  it.each([
    ["a refusal", answer({ decision: "reject" }), "insufficient_evidence"],
    ["low confidence", answer({ confidence: 0.89 }), "insufficient_evidence"],
    [
      "an accept that still names a concern",
      answer({ concerns: ["possible_scam"] }),
      "malicious_or_deceptive",
    ],
    [
      "text that tries to steer the review",
      answer({ concerns: ["embedded_instructions"], confidence: 1 }),
      "malicious_or_deceptive",
    ],
    [
      "a rights concern",
      answer({ concerns: ["license_or_rights_concern"] }),
      "license_or_policy_block",
    ],
    ["not a job", answer({ concerns: ["not_a_job_posting"] }), "content_mismatch"],
    ["an unknown concern", answer({ concerns: ["something_new"] }), "insufficient_evidence"],
  ])("rejects %s", async (_name, value, reasonCode) => {
    const { service, transitions, state } = setup({ answer: value });
    await expect(service.vet(CASE_ID)).resolves.toMatchObject({ outcome: "rejected" });
    expect(state()).toBe("rejected");
    expect(transitions[0]).toMatchObject({ reasonCode, automatedReview: value });
  });

  it("decides nothing when the model fails inside the review window", async () => {
    const { service, state } = setup({ answer: new Error("model down") });
    await expect(service.vet(CASE_ID)).resolves.toMatchObject({ outcome: "unavailable" });
    expect(state()).toBe("needs_review");
  });

  it.each([
    ["the model still fails", { verifiedAt: hoursAgo(1) }, 1],
    ["the evidence is too old", { verifiedAt: hoursAgo(25) }, 0],
  ])("rejects, and never accepts, after 24 hours when %s", async (_name, extra, calls) => {
    const { service, assessor, transitions, state } = setup({
      trustCase: { createdAt: hoursAgo(24), updatedAt: hoursAgo(24) },
      answer: new Error("model down"),
      ...extra,
    });
    await expect(service.vet(CASE_ID)).resolves.toMatchObject({ outcome: "expired" });
    expect(assessor.assess).toHaveBeenCalledTimes(calls);
    expect(state()).toBe("rejected");
    expect(transitions[0]?.reasonCode).toBe("review_window_expired");
    expect(transitions[0]).not.toHaveProperty("automatedReview");
  });

  it("waits without a model call when the evidence is too old but the window is open", async () => {
    const { service, assessor, state } = setup({ verifiedAt: hoursAgo(25) });
    await expect(service.vet(CASE_ID)).resolves.toMatchObject({ outcome: "waiting" });
    expect(assessor.assess).not.toHaveBeenCalled();
    expect(state()).toBe("needs_review");
  });

  it.each([
    ["no automated reviewer is configured", { automatedReviewerId: null }],
    ["another identity is configured", { automatedReviewerId: OTHER_REVIEWER }],
    ["the contribution is no longer eligible", { eligible: false }],
    ["the evidence cannot be verified", { verified: false }],
    ["the answer is malformed", { answer: answer({ confidence: Number.NaN }) }],
  ])("decides nothing when %s", async (_name, options) => {
    const { service, state } = setup(options);
    await expect(service.vet(CASE_ID)).resolves.toMatchObject({ outcome: "unavailable" });
    expect(state()).toBe("needs_review");
  });

  it("does not let an early expiry or stale evidence through the application itself", async () => {
    const input = { reviewerId: REVIEWER, caseId: CASE_ID, expectedVersion: 1 };
    await expect(
      setup().application.decideAutomatedReview({
        ...input,
        evidenceDigestSha256: DIGEST,
        review: null,
      }),
    ).rejects.toMatchObject({ code: "invalid_state" });
    await expect(
      setup({ verifiedAt: hoursAgo(25) }).application.decideAutomatedReview({
        ...input,
        evidenceDigestSha256: DIGEST,
        review: answer(),
      }),
    ).rejects.toMatchObject({ code: "evidence_not_verified" });
    await expect(
      setup().application.decideAutomatedReview({
        ...input,
        evidenceDigestSha256: "b".repeat(64),
        review: answer(),
      }),
    ).rejects.toMatchObject({ code: "evidence_not_verified" });
  });

  it("refuses the AI's reason to a person deciding through the ordinary review", async () => {
    await expect(
      setup({ origin: "contributed_page" }).application.decideInitialReview({
        reviewerId: REVIEWER,
        caseId: CASE_ID,
        expectedVersion: 1,
        outcome: "accepted",
        reasonCode: "ai_checked_contributed_page" as never,
        evidenceDigestSha256: DIGEST,
      }),
    ).rejects.toBeInstanceOf(TrustApplicationError);
  });

  it("skips a case that is not waiting for review and refuses a second decision", async () => {
    const { service, assessor } = setup({ trustCase: { state: "accepted" } });
    await expect(service.vet(CASE_ID)).resolves.toMatchObject({ outcome: "not_pending" });
    expect(assessor.assess).not.toHaveBeenCalled();
    expect(() =>
      decideAutomatedReview(pendingCase({ state: "rejected" }), {
        reviewerId: REVIEWER,
        review: answer(),
        origin: "contributed_page",
        evidenceDigestSha256: DIGEST,
        occurredAt: NOW,
      }),
    ).toThrow(TrustPolicyError);
  });

  it("passes over cases it cannot decide yet, so they never block the ones behind them", async () => {
    const stuck = Array.from({ length: 26 }, (_, index) => `stuck-${index}`);
    const ready = ["ready-1", "ready-2", "ready-3"];
    const waiting = [...stuck, ...ready];
    const assess = vi.fn(async () => answer());
    const service = new AutomatedSourceVetting({
      application: {
        listReviewerCases: async ({ cursor }: { cursor?: string }) => {
          const start = Number(cursor ?? 0);
          return {
            items: waiting.slice(start, start + 25).map((id) => pendingCase({ id })),
            ...(start + 25 < waiting.length ? { nextCursor: String(start + 25) } : {}),
          };
        },
        readReviewerCase: async ({ caseId }: { caseId: string }) => pendingCase({ id: caseId }),
        readReviewerEvidence: async ({ caseId }: { caseId: string }) => {
          if (caseId.startsWith("stuck")) throw new Error("unreadable");
          return {
            caseVersion: 1,
            evidence: { verifiedAt: NOW.toISOString(), evidenceDigestSha256: DIGEST },
          };
        },
        decideAutomatedReview: async () => pendingCase({ state: "accepted" }),
      } as never,
      assessor: { assess },
      reviewerId: REVIEWER,
      enabled: () => true,
      now: () => NOW,
    });
    const pass = await service.vetPending(2);
    expect(assess).toHaveBeenCalledTimes(2);
    expect(pass.results.filter(({ outcome }) => outcome === "accepted")).toEqual([
      { caseId: "ready-1", outcome: "accepted" },
      { caseId: "ready-2", outcome: "accepted" },
    ]);
    await expect(service.vetPending(2, () => false)).resolves.toEqual({ examined: 0, results: [] });
  });

  it("reviews a bounded pass and requires an explicit identity", async () => {
    const { service, application } = setup();
    await expect(service.vetPending(3)).resolves.toEqual({
      examined: 1,
      results: [{ caseId: CASE_ID, outcome: "accepted" }],
    });
    expect(
      () =>
        new AutomatedSourceVetting({
          application,
          assessor: { assess: vi.fn() },
          reviewerId: "not-a-uuid",
          enabled: () => true,
        }),
    ).toThrow(TypeError);
  });
});
