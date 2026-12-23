import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import postgres from "postgres";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PostgresTrustDecisionSignalStore } from "./decision-signal-store.js";
import { PostgresTrustStore, TrustVersionConflictError } from "./store.js";

const databaseUrl = process.env.DATABASE_URL;
const describeWithDatabase = databaseUrl ? describe : describe.skip;
const execFileAsync = promisify(execFile);

describeWithDatabase("PostgreSQL UGC trust foundation", () => {
  const client = postgres(databaseUrl ?? "postgres://invalid", {
    max: 2,
    onnotice: () => undefined,
  });
  const store = new PostgresTrustStore(client);
  const signals = new PostgresTrustDecisionSignalStore(client);
  const owner = uuidv7();
  const otherOwner = uuidv7();
  const systemActor = uuidv7();
  const firstReviewer = uuidv7();
  const appealReviewer = uuidv7();
  const migrationExecutable = fileURLToPath(new URL("../dist/src/migrate.js", import.meta.url));
  const profileMigrationExecutable = fileURLToPath(
    new URL("../../profile/dist/src/migrate.js", import.meta.url),
  );

  beforeAll(async () => {
    // Deletion guards use the Profile-owned privacy boundary, regardless of suite order.
    const profile = await execFileAsync(process.execPath, [profileMigrationExecutable], {
      env: { ...process.env, DATABASE_URL: databaseUrl },
    });
    expect(profile.stdout.trim()).toBe(
      "Database migrations through 0015_profile_personal_pronouns_languages applied and verified.",
    );
    const first = await execFileAsync(process.execPath, [migrationExecutable], {
      env: { ...process.env, DATABASE_URL: databaseUrl },
    });
    const replay = await execFileAsync(process.execPath, [migrationExecutable], {
      env: { ...process.env, DATABASE_URL: databaseUrl },
    });
    expect(first.stdout.trim()).toBe(
      "Trust migrations through 0007_automated_review applied and verified.",
    );
    expect(replay.stdout.trim()).toBe(first.stdout.trim());
    await store.ping();
  });

  afterAll(async () => {
    await client.end();
  });

  it("persists a distinct test removal and retains independent appeal enforcement", async () => {
    const caseId = uuidv7();
    const contributionId = uuidv7();
    const base = Date.now() - 10_000;
    await store.open({
      caseId,
      contributionId,
      contributorUserId: owner,
      systemActorId: systemActor,
      policy: { version: "development-test-v1", appealWindowMilliseconds: 86_400_000 },
      occurredAt: new Date(base),
    });
    await store.review(caseId, 1, {
      reviewerId: firstReviewer,
      outcome: "accepted",
      reasonCode: "independently_verified",
      evidenceDigestSha256: "a".repeat(64),
      independentEvidenceDigestSha256: "a".repeat(64),
      occurredAt: new Date(base + 1000),
    });
    await store.takeDown(caseId, 2, {
      reviewerId: firstReviewer,
      reasonCode: "development_test_removal",
      evidenceDigestSha256: "b".repeat(64),
      occurredAt: new Date(base + 2000),
    });
    const [event] = await client<
      { reason: string }[]
    >`SELECT reason_code AS reason FROM trust.case_events WHERE case_id=${caseId} AND case_version=3`;
    expect(event?.reason).toBe("development_test_removal");
    await store.appeal(caseId, 3, {
      contributorUserId: owner,
      evidenceDigestSha256: "c".repeat(64),
      occurredAt: new Date(base + 3000),
    });
    await expect(
      store.resolveAppeal(caseId, 4, {
        reviewerId: firstReviewer,
        outcome: "upheld",
        evidenceDigestSha256: "d".repeat(64),
        occurredAt: new Date(base + 4000),
      }),
    ).rejects.toThrow();
    const result = await store.resolveAppeal(caseId, 4, {
      reviewerId: appealReviewer,
      outcome: "reversed",
      evidenceDigestSha256: "d".repeat(64),
      independentEvidenceDigestSha256: "a".repeat(64),
      occurredAt: new Date(base + 4000),
    });
    expect(result).toMatchObject({ state: "accepted", version: 5, appealCount: 1 });
  });

  it("stores an AI decision with its answer and refuses an AI acceptance without a clean one", async () => {
    const base = Date.now() - 30_000;
    const digest = "a".repeat(64);
    const review = {
      decision: "accept" as const,
      concerns: [] as string[],
      confidence: 0.95,
      provider: "openai",
      model: "gpt-6-luna",
      modelVersion: "gpt-6-luna",
      promptId: "source-vetting",
      promptVersion: "source-vetting-v2",
    };
    const open = async () => {
      const caseId = uuidv7();
      await store.open({
        caseId,
        contributionId: uuidv7(),
        contributorUserId: owner,
        systemActorId: systemActor,
        policy: { version: "synthetic-ai-v1", appealWindowMilliseconds: 86_400_000 },
        occurredAt: new Date(base),
      });
      return caseId;
    };
    const decide = (caseId: string, value: typeof review | null) =>
      store.reviewAutomatically(caseId, 1, {
        reviewerId: firstReviewer,
        review: value as never,
        origin: "contributed_page",
        evidenceDigestSha256: digest,
        occurredAt: new Date(base + 1_000),
      });

    const acceptedId = await open();
    await expect(decide(acceptedId, review)).resolves.toMatchObject({ state: "accepted" });
    const [event] = await client<{ reason: string; review: unknown }[]>`
      SELECT reason_code AS reason, automated_review::text AS review FROM trust.case_events
      WHERE case_id = ${acceptedId} AND case_version = 2`;
    expect(event?.reason).toBe("ai_checked_contributed_page");
    expect(JSON.parse(event?.review as string)).toEqual(review);

    // A batch is found by time, model and prompt, and never includes a person's acceptance.
    const batch = { acceptedFrom: new Date(base), acceptedUntil: new Date() };
    const found = async (filter: { model?: string; promptVersion?: string }) =>
      (await store.listAutomatedAcceptances({ ...batch, ...filter }, 25)).cases.map(({ id }) => id);
    const personalId = await open();
    await store.review(personalId, 1, {
      reviewerId: firstReviewer,
      outcome: "accepted",
      reasonCode: "independently_verified",
      evidenceDigestSha256: digest,
      independentEvidenceDigestSha256: digest,
      occurredAt: new Date(base + 1_000),
    });
    expect(await found({ model: "gpt-6-luna", promptVersion: "source-vetting-v2" })).toEqual([
      acceptedId,
    ]);
    expect(await found({})).not.toContain(personalId);
    expect(await found({ model: "another-model" })).toEqual([]);
    expect(await found({ promptVersion: "source-vetting-v1" })).toEqual([]);

    const rejectedId = await open();
    await expect(
      decide(rejectedId, { ...review, concerns: ["possible_scam"] }),
    ).resolves.toMatchObject({ state: "rejected" });
    const [signals] = await client<{ count: number }[]>`
      SELECT count(*)::int AS count FROM trust.reputation_evidence WHERE case_id = ${rejectedId}`;
    expect(signals?.count).toBe(0);

    const expiredId = await open();
    await expect(decide(expiredId, null)).resolves.toMatchObject({ state: "rejected" });

    const [exported] = await client<{ events: { automatedReview: unknown }[] }[]>`
      SELECT trust.export_candidate_data(${owner}::uuid)->'trust'->'caseEvents' AS events`;
    expect(exported?.events.map((item) => item.automatedReview)).toContainEqual(review);

    const directId = await open();
    const accept = (value: unknown, reason = "ai_checked_contributed_page") =>
      client`UPDATE trust.contribution_cases SET state = 'accepted', version = 2,
        last_action = 'review_accepted', last_actor_kind = 'reviewer',
        last_actor_id = ${firstReviewer}, last_reason_code = ${reason},
        last_evidence_digest_sha256 = ${digest}, independent_evidence_digest_sha256 = ${digest},
        automated_review = ${value === null ? null : JSON.stringify(value)}::text::jsonb,
        updated_at = ${new Date(base + 1_000)}
        WHERE id = ${directId}`;
    for (const refused of [
      null,
      { ...review, decision: "reject" },
      { ...review, concerns: ["possible_scam"] },
      { ...review, confidence: 0.89 },
      { ...review, confidence: 2 },
      { ...review, confidence: "1" },
      { ...review, concerns: "none" },
      { ...review, concerns: [1] },
      { ...review, model: "" },
      { ...review, note: "free text" },
      { decision: "accept", concerns: [], confidence: 1 },
      "accept",
      [],
    ])
      await expect(accept(refused), JSON.stringify(refused)).rejects.toThrow("trust automated");
    await expect(accept(review, "reviewer_checked_public_page")).rejects.toThrow("trust automated");
    expect(await store.readReviewerCase(directId)).toMatchObject({ state: "needs_review" });
    await expect(accept(review)).resolves.toBeDefined();
  });

  it("preserves historical acceptance without manufacturing a basis during the forward migration", async () => {
    const namespace = `trust_history_${uuidv7().replaceAll("-", "")}`;
    const rollback = new Error("rollback isolated synthetic historical Trust schema");
    await expect(
      client.begin(async (transaction) => {
        const migration = async (name: string) => {
          const source = await readFile(
            new URL(`../migrations/${name}.sql`, import.meta.url),
            "utf8",
          );
          await transaction.unsafe(
            source
              .replaceAll("trust.", `${namespace}.`)
              .replaceAll("SCHEMA IF NOT EXISTS trust;", `SCHEMA IF NOT EXISTS ${namespace};`)
              .replaceAll("pg_catalog, trust", `pg_catalog, ${namespace}`)
              .replaceAll("pg_catalog, privacy, trust", `pg_catalog, privacy, ${namespace}`),
          );
        };
        await migration("0001_ugc_trust_foundation");
        await migration("0002_candidate_rights");
        await migration("0003_decision_signals");
        const caseId = uuidv7();
        const contributionId = uuidv7();
        await transaction.unsafe(
          `INSERT INTO ${namespace}.contribution_cases (
        id, contribution_id, contributor_user_id, policy_version, appeal_window_milliseconds,
        state, version, appeal_count, last_action, last_actor_kind, last_actor_id,
        last_reason_code, created_at, updated_at
      ) VALUES ($1,$2,$3,'synthetic-history-v1',86400000,'needs_review',1,0,
        'opened','system',$4,'queued_for_review','2020-01-01','2020-01-01')`,
          [caseId, contributionId, owner, systemActor],
        );
        await transaction.unsafe(
          `UPDATE ${namespace}.contribution_cases SET state='accepted',
        version=2,last_action='review_accepted',last_actor_kind='reviewer',last_actor_id=$2,
        last_reason_code='independently_verified',last_evidence_digest_sha256=$3,
        updated_at='2020-01-02' WHERE id=$1`,
          [caseId, firstReviewer, "a".repeat(64)],
        );
        const before = await transaction.unsafe(
          `SELECT to_jsonb(event) AS event FROM ${namespace}.case_events event ORDER BY case_version`,
        );
        await migration("0004_accepted_independent_evidence");
        const after = await transaction.unsafe(
          `SELECT to_jsonb(event) AS event FROM ${namespace}.case_events event ORDER BY case_version`,
        );
        expect(after).toEqual(
          before.map((row) => ({
            event: { ...row.event, independent_evidence_digest_sha256: null },
          })),
        );
        const [restored] = await transaction.unsafe(
          `SELECT independent_evidence_digest_sha256 AS basis FROM ${namespace}.contribution_cases WHERE id=$1`,
          [caseId],
        );
        expect(restored?.basis).toBeNull();
        throw rollback;
      }),
    ).rejects.toBe(rollback);
    const [cleaned] = await client<
      { absent: boolean }[]
    >`SELECT to_regnamespace(${namespace}) IS NULL AS absent`;
    expect(cleaned?.absent).toBe(true);
  });

  it("binds new acceptance into immutable event truth and rejects direct SQL basis mismatches", async () => {
    const caseId = uuidv7();
    const contributionId = uuidv7();
    const base = Date.now() - 30_000;
    await store.open({
      caseId,
      contributionId,
      contributorUserId: owner,
      systemActorId: systemActor,
      policy: { version: "synthetic-basis-v1", appealWindowMilliseconds: 86_400_000 },
      occurredAt: new Date(base),
    });
    for (const basis of [null, "b".repeat(64)]) {
      await expect(client`UPDATE trust.contribution_cases SET state='accepted',version=2,
        last_action='review_accepted',last_actor_kind='reviewer',last_actor_id=${firstReviewer},
        last_reason_code='independently_verified',last_evidence_digest_sha256=${"a".repeat(64)},
        independent_evidence_digest_sha256=${basis},updated_at=${new Date(base + 1_000)}
        WHERE id=${caseId}`).rejects.toThrow("acceptance requires a bound independent evidence");
    }
    expect(await store.readReviewerCase(caseId)).toMatchObject({
      version: 1,
      independentEvidenceDigestSha256: null,
    });
    const accepted = await store.review(caseId, 1, {
      reviewerId: firstReviewer,
      outcome: "accepted",
      reasonCode: "independently_verified",
      evidenceDigestSha256: "a".repeat(64),
      independentEvidenceDigestSha256: "a".repeat(64),
      occurredAt: new Date(base + 1_000),
    });
    expect(accepted.independentEvidenceDigestSha256).toBe("a".repeat(64));
    const decision = await signals.readLatestDecision({ contributionId, contributorUserId: owner });
    expect(decision).toMatchObject({
      status: "accepted",
      evidenceDigestSha256: "a".repeat(64),
      independentEvidenceDigestSha256: "a".repeat(64),
    });
    if (!decision) throw new Error("Expected synthetic accepted decision");
    await expect(client`UPDATE trust.case_events SET independent_evidence_digest_sha256=${"b".repeat(64)}
      WHERE case_id=${caseId}`).rejects.toThrow("append-only");
    await expect(client`INSERT INTO trust.case_events (
      event_id,case_id,case_version,contribution_id,policy_version,prior_state,resulting_state,
      action,actor_kind,actor_id,reason_code,evidence_digest_sha256,independent_evidence_digest_sha256,occurred_at)
      SELECT event_id,case_id,case_version,contribution_id,policy_version,prior_state,resulting_state,
        action,actor_kind,actor_id,reason_code,evidence_digest_sha256,${"b".repeat(64)},occurred_at
      FROM trust.case_events WHERE case_id=${caseId} AND case_version=2`).rejects.toThrow(
      "bind the exact case evidence",
    );
    await expect(client`UPDATE trust.contribution_cases SET state='taken_down',version=3,
      adverse_state='taken_down',adverse_reviewer_id=${firstReviewer},adverse_decision_at=${new Date(base + 2_000)},
      appeal_deadline_at=${new Date(base + 2_000 + 86_400_000)},last_action='taken_down',
      last_actor_kind='reviewer',last_actor_id=${firstReviewer},last_reason_code='credible_safety_risk',
      last_evidence_digest_sha256=${"b".repeat(64)},independent_evidence_digest_sha256=${"c".repeat(64)},
      updated_at=${new Date(base + 2_000)} WHERE id=${caseId}`).rejects.toThrow(
      "nonaccepting transition cannot change",
    );
    await store.takeDown(caseId, 2, {
      reviewerId: firstReviewer,
      reasonCode: "credible_safety_risk",
      evidenceDigestSha256: "b".repeat(64),
      occurredAt: new Date(base + 2_000),
    });
    expect(
      await signals.readDecision({
        decisionId: decision.decisionId,
        contributionId,
        contributorUserId: owner,
      }),
    ).toEqual(decision);
    expect(
      await signals.readLatestDecision({ contributionId, contributorUserId: owner }),
    ).not.toHaveProperty("independentEvidenceDigestSha256");
    await store.withdraw(caseId, 3, {
      contributorUserId: owner,
      occurredAt: new Date(base + 3_000),
    });
    expect(await store.readReviewerCase(caseId)).toMatchObject({
      state: "withdrawn",
      independentEvidenceDigestSha256: null,
    });
    expect(await store.readOwnerCase(owner, caseId)).not.toHaveProperty(
      "independentEvidenceDigestSha256",
    );
  });

  it("lets the database refuse a reviewer-check reason that misstates who reviewed (ADR-064)", async () => {
    const open = async () => {
      const caseId = uuidv7();
      await store.open({
        caseId,
        contributionId: uuidv7(),
        contributorUserId: owner,
        systemActorId: systemActor,
        policy: { version: "synthetic-page-check-v1", appealWindowMilliseconds: 86_400_000 },
        occurredAt: new Date(Date.now() - 20_000),
      });
      return caseId;
    };
    const accept = (caseId: string, reviewer: string, reason: string) =>
      client`UPDATE trust.contribution_cases SET state='accepted',version=2,
        last_action='review_accepted',last_actor_kind='reviewer',last_actor_id=${reviewer},
        last_reason_code=${reason},last_evidence_digest_sha256=${"a".repeat(64)},
        independent_evidence_digest_sha256=${"a".repeat(64)},updated_at=${new Date()}
        WHERE id=${caseId}`;
    const refused = await open();
    await expect(accept(refused, owner, "reviewer_checked_public_page")).rejects.toThrow(
      "trust acceptance attribution is invalid",
    );
    await expect(
      accept(refused, firstReviewer, "reviewer_self_checked_public_page"),
    ).rejects.toThrow("trust acceptance attribution is invalid");
    await expect(accept(refused, firstReviewer, "content_mismatch")).rejects.toThrow(
      "trust acceptance attribution is invalid",
    );

    const checked = await open();
    await store.review(checked, 1, {
      reviewerId: firstReviewer,
      outcome: "accepted",
      reasonCode: "reviewer_checked_public_page",
      evidenceDigestSha256: "a".repeat(64),
      independentEvidenceDigestSha256: "a".repeat(64),
      occurredAt: new Date(),
    });
    const selfChecked = await open();
    await store.review(selfChecked, 1, {
      reviewerId: owner,
      outcome: "accepted",
      reasonCode: "reviewer_self_checked_public_page",
      evidenceDigestSha256: "a".repeat(64),
      independentEvidenceDigestSha256: "a".repeat(64),
      occurredAt: new Date(),
    });
    const events = await client<{ caseId: string; reasonCode: string }[]>`
      SELECT case_id AS "caseId", reason_code AS "reasonCode" FROM trust.case_events
      WHERE case_id IN (${checked}, ${selfChecked}) AND action = 'review_accepted'`;
    expect(new Map(events.map((event) => [event.caseId, event.reasonCode]))).toEqual(
      new Map([
        [checked, "reviewer_checked_public_page"],
        [selfChecked, "reviewer_self_checked_public_page"],
      ]),
    );
  });

  it("pages the fixed review queue with a stable keyset and no unrelated case states", async () => {
    const at = new Date("2020-01-01T00:00:00.000Z");
    const ids = [uuidv7(), uuidv7(), uuidv7()].sort();
    const firstId = ids[0];
    if (!firstId) throw new Error("Expected a synthetic queue case");
    for (const caseId of ids)
      await store.open({
        caseId,
        contributionId: uuidv7(),
        contributorUserId: owner,
        systemActorId: systemActor,
        policy: { version: "synthetic-review-queue-v1", appealWindowMilliseconds: 1_000 },
        occurredAt: at,
      });
    const first = await store.listReviewerCases({ state: "needs_review", pageSize: 1 });
    expect(first).toHaveLength(2); // One bounded lookahead row.
    expect(first.map((item) => item.id)).toEqual(ids.slice(0, 2));
    const next = await store.listReviewerCases({
      state: "needs_review",
      pageSize: 1,
      after: { updatedAt: at.toISOString(), id: firstId },
    });
    expect(next.map((item) => item.id)).toEqual(ids.slice(1));
    expect(await store.listReviewerCases({ state: "appeal_pending", pageSize: 25 })).toEqual([]);
    await expect(
      store.listReviewerCases({ state: "needs_review", pageSize: 26 }),
    ).rejects.toThrow();
  });

  it("persists an owner-private, independently reviewed, immutable one-appeal lifecycle", async () => {
    const caseId = uuidv7();
    const contributionId = uuidv7();
    const base = Date.now() - 10_000;
    const openInput = {
      caseId,
      contributionId,
      contributorUserId: owner,
      systemActorId: systemActor,
      policy: {
        version: "synthetic-appeal-policy-v1",
        appealWindowMilliseconds: 14 * 24 * 60 * 60 * 1_000,
      },
      occurredAt: new Date(base),
    };
    const opened = await store.open(openInput);
    const ambiguousRetry = await store.open(openInput);
    expect(opened.state).toBe("needs_review");
    expect(ambiguousRetry).toEqual(opened);
    expect(await store.readOwnerCase(owner, caseId)).toMatchObject({ state: "needs_review" });
    expect(await store.readOwnerCase(otherOwner, caseId)).toBeNull();
    expect(await store.readOwnerCaseByContribution(owner, contributionId)).toMatchObject({
      id: caseId,
      state: "needs_review",
    });
    expect(await store.readOwnerCaseByContribution(otherOwner, contributionId)).toBeNull();
    const [openEventCount] = await client<{ count: string }[]>`
      SELECT count(*)::text AS count FROM trust.case_events WHERE case_id = ${caseId}
    `;
    expect(openEventCount?.count).toBe("1");
    const [openedSignal] = await client<{ decisionId: string }[]>`
      SELECT event_id AS "decisionId" FROM trust.case_events
      WHERE case_id = ${caseId} AND case_version = 1
    `;
    expect(openedSignal?.decisionId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    if (!openedSignal) throw new Error("Expected the deterministic open decision signal");
    expect(await signals.readSignal(openedSignal.decisionId)).toEqual({
      decisionId: openedSignal.decisionId,
      contributionId,
    });
    expect(
      await signals.readDecision({
        decisionId: openedSignal.decisionId,
        contributionId,
        contributorUserId: owner,
      }),
    ).toMatchObject({ status: "needs_review", contributionId });
    expect(
      await signals.readDecision({
        decisionId: openedSignal.decisionId,
        contributionId,
        contributorUserId: otherOwner,
      }),
    ).toBeNull();

    const rejected = await store.review(caseId, 1, {
      reviewerId: firstReviewer,
      outcome: "rejected",
      reasonCode: "content_mismatch",
      evidenceDigestSha256: "a".repeat(64),
      occurredAt: new Date(base + 1_000),
    });
    expect(rejected.state).toBe("rejected");

    await store.recordReputationEvidence({
      id: uuidv7(),
      caseId,
      expectedCaseVersion: 2,
      reviewerId: firstReviewer,
      subject: { kind: "source", sourceKeySha256: "c".repeat(64) },
      signalCode: "source_content_conflict",
      referenceDigestSha256: "d".repeat(64),
      occurredAt: new Date(base + 2_001),
    });
    expect(await store.readOwnerReputationEvidence(owner, caseId)).toEqual([
      expect.objectContaining({
        contributionId,
        signalCode: "contributor_submission_incorrect",
        occurredAt: new Date(base + 1_000).toISOString(),
      }),
    ]);
    expect(await store.readOwnerReputationEvidence(otherOwner, caseId)).toEqual([]);

    const appealed = await store.appeal(caseId, 2, {
      contributorUserId: owner,
      evidenceDigestSha256: "e".repeat(64),
      occurredAt: new Date(base + 3_000),
    });
    expect(appealed).toMatchObject({ state: "appeal_pending", appealCount: 1, version: 3 });

    await expect(
      client`
        UPDATE trust.contribution_cases SET state = 'accepted', version = 4,
          pending_appeal_evidence_digest_sha256 = null,
          last_action = 'appeal_reversed', last_actor_kind = 'reviewer',
          last_actor_id = ${firstReviewer}, last_reason_code = 'decision_reversed',
          last_evidence_digest_sha256 = ${"f".repeat(64)}, updated_at = ${new Date(base + 4_000)}
        WHERE id = ${caseId}
      `,
    ).rejects.toThrow("appeal decision is invalid");

    const reversed = await store.resolveAppeal(caseId, 3, {
      reviewerId: appealReviewer,
      outcome: "reversed",
      evidenceDigestSha256: "f".repeat(64),
      independentEvidenceDigestSha256: "b".repeat(64),
      occurredAt: new Date(base + 4_000),
    });
    expect(reversed).toMatchObject({ state: "accepted", appealCount: 1, version: 4 });
    expect(await store.readOwnerReputationEvidence(owner, caseId)).toEqual([
      expect.objectContaining({ signalCode: "contributor_submission_incorrect" }),
      expect.objectContaining({ signalCode: "adverse_decision_reversed" }),
    ]);
    expect(
      await signals.readLatestDecision({ contributionId, contributorUserId: owner }),
    ).toMatchObject({
      status: "accepted",
      contributionId,
      evidenceDigestSha256: "f".repeat(64),
      independentEvidenceDigestSha256: "b".repeat(64),
    });
    expect(
      await signals.readLatestDecision({ contributionId, contributorUserId: otherOwner }),
    ).toBeNull();
    await expect(
      store.appeal(caseId, 4, {
        contributorUserId: owner,
        evidenceDigestSha256: "0".repeat(64),
        occurredAt: new Date(base + 5_000),
      }),
    ).rejects.toThrow("Only one appeal");
    await expect(
      store.review(caseId, 3, {
        reviewerId: appealReviewer,
        outcome: "accepted",
        reasonCode: "independently_verified",
        evidenceDigestSha256: "0".repeat(64),
        occurredAt: new Date(base + 5_000),
      }),
    ).rejects.toBeInstanceOf(TrustVersionConflictError);

    const [counts] = await client<
      {
        events: string;
        decisionOutbox: string;
        decisionDeliveries: string;
        contributorSignals: string;
        sourceSignals: string;
      }[]
    >`
      SELECT
        (SELECT count(*)::text FROM trust.case_events WHERE case_id = ${caseId}) AS events,
        (SELECT count(*)::text FROM trust.contribution_decision_outbox
          WHERE case_id = ${caseId}) AS "decisionOutbox",
        (SELECT count(*)::text FROM trust.contribution_decision_deliveries AS delivery
          JOIN trust.contribution_decision_outbox AS event ON event.id = delivery.event_id
          WHERE event.case_id = ${caseId}) AS "decisionDeliveries",
        (SELECT count(*)::text FROM trust.reputation_evidence
          WHERE case_id = ${caseId} AND subject_kind = 'contributor') AS "contributorSignals",
        (SELECT count(*)::text FROM trust.reputation_evidence
          WHERE case_id = ${caseId} AND subject_kind = 'source') AS "sourceSignals"
    `;
    expect(counts).toEqual({
      events: "4",
      decisionOutbox: "4",
      decisionDeliveries: "4",
      contributorSignals: "2",
      sourceSignals: "1",
    });

    await expect(
      client`UPDATE trust.contribution_decision_outbox SET event_type = event_type
        WHERE case_id = ${caseId}`,
    ).rejects.toThrow("append-only");
    await expect(
      client`DELETE FROM trust.contribution_decision_deliveries
        WHERE event_id = ${openedSignal.decisionId}`,
    ).rejects.toThrow("candidate deletion authority");

    await expect(
      client`UPDATE trust.case_events SET reason_code = 'decision_upheld'
        WHERE case_id = ${caseId} AND case_version = 2`,
    ).rejects.toThrow("append-only");
    await expect(
      client`UPDATE trust.reputation_evidence SET signal_code = 'contributor_submission_verified'
        WHERE case_id = ${caseId} AND subject_kind = 'contributor'`,
    ).rejects.toThrow("append-only");

    const dependencies = await client<{ forbiddenCount: number }[]>`
      SELECT count(*)::int AS "forbiddenCount"
      FROM pg_depend dependency
      INNER JOIN pg_class dependent ON dependent.oid = dependency.objid
      INNER JOIN pg_namespace dependent_namespace ON dependent_namespace.oid = dependent.relnamespace
      INNER JOIN pg_class referenced ON referenced.oid = dependency.refobjid
      INNER JOIN pg_namespace referenced_namespace ON referenced_namespace.oid = referenced.relnamespace
      WHERE dependent_namespace.nspname = 'trust' AND referenced_namespace.nspname = 'jobs'
    `;
    expect(dependencies[0]?.forbiddenCount).toBe(0);
  });

  it("records only semantically justified contributor reputation in the transition transaction", async () => {
    const base = Date.now() - 10_000;
    const acceptedCaseId = uuidv7();
    const acceptedContributionId = uuidv7();
    await store.open({
      caseId: acceptedCaseId,
      contributionId: acceptedContributionId,
      contributorUserId: owner,
      systemActorId: systemActor,
      policy: { version: "synthetic-reputation-v1", appealWindowMilliseconds: 86_400_000 },
      occurredAt: new Date(base),
    });
    await store.review(acceptedCaseId, 1, {
      reviewerId: firstReviewer,
      outcome: "accepted",
      reasonCode: "independently_verified",
      evidenceDigestSha256: "1".repeat(64),
      independentEvidenceDigestSha256: "1".repeat(64),
      occurredAt: new Date(base + 1_000),
    });
    await store.takeDown(acceptedCaseId, 2, {
      reviewerId: firstReviewer,
      reasonCode: "verified_requester_takedown",
      evidenceDigestSha256: "2".repeat(64),
      occurredAt: new Date(base + 2_000),
    });

    const deceptiveCaseId = uuidv7();
    await store.open({
      caseId: deceptiveCaseId,
      contributionId: uuidv7(),
      contributorUserId: owner,
      systemActorId: systemActor,
      policy: { version: "synthetic-reputation-v1", appealWindowMilliseconds: 86_400_000 },
      occurredAt: new Date(base + 3_000),
    });
    await store.review(deceptiveCaseId, 1, {
      reviewerId: firstReviewer,
      outcome: "rejected",
      reasonCode: "malicious_or_deceptive",
      evidenceDigestSha256: "3".repeat(64),
      occurredAt: new Date(base + 4_000),
    });

    const policyCaseId = uuidv7();
    await store.open({
      caseId: policyCaseId,
      contributionId: uuidv7(),
      contributorUserId: owner,
      systemActorId: systemActor,
      policy: { version: "synthetic-reputation-v1", appealWindowMilliseconds: 86_400_000 },
      occurredAt: new Date(base + 5_000),
    });
    await store.review(policyCaseId, 1, {
      reviewerId: firstReviewer,
      outcome: "rejected",
      reasonCode: "license_or_policy_block",
      evidenceDigestSha256: "4".repeat(64),
      occurredAt: new Date(base + 6_000),
    });

    const rows = await client<
      { caseId: string; signalCode: string; referenceDigestSha256: string }[]
    >`
      SELECT case_id AS "caseId", signal_code AS "signalCode",
        reference_digest_sha256 AS "referenceDigestSha256"
      FROM trust.reputation_evidence
      WHERE case_id IN (${acceptedCaseId}, ${deceptiveCaseId}, ${policyCaseId})
      ORDER BY case_id, signal_code
    `;
    expect(rows).toEqual(
      expect.arrayContaining([
        {
          caseId: acceptedCaseId,
          signalCode: "contributor_submission_verified",
          referenceDigestSha256: "1".repeat(64),
        },
        {
          caseId: deceptiveCaseId,
          signalCode: "contributor_abuse_detected",
          referenceDigestSha256: "3".repeat(64),
        },
      ]),
    );
    expect(rows).toHaveLength(2);
  });
});
