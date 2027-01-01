import { execFile } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { TemporaryMaterialReference } from "@ai-job-apply/domain";
import postgres from "postgres";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type ConfirmationEvidence, SUBMIT_RUN_HOLD_MS } from "./attempt.js";
import { MAX_APPROVAL_AGE_MS } from "./packet.js";
import {
  createFixtureApplication,
  createIntegrationApplicationStore,
} from "./restricted-packet-integration-support.js";
import { toApiApplication } from "./service.js";
import {
  ApplicationAlreadyExistsError,
  ApplicationIdempotencyConflictError,
  ApplicationNotFoundError,
  ApplicationRevisionConflictError,
  StalePacketError,
} from "./store.js";
import { definitions, FACT_A, HASH_A, HASH_B, HASH_C, proposal } from "./test-support.js";

const databaseUrl = process.env.DATABASE_URL;
const describeWithDatabase = databaseUrl ? describe : describe.skip;
const execFileAsync = promisify(execFile);

const key = (label: string) => `${label}-${uuidv7()}`.slice(0, 64).padEnd(16, "x");
const bindings = { jobRevision: HASH_A, formHash: HASH_B, resumeHash: HASH_C };
const disposableDispatchDatabase = (() => {
  if (!databaseUrl) return false;
  const url = new URL(databaseUrl);
  return (
    url.protocol === "postgres:" &&
    url.hostname === "127.0.0.1" &&
    /^\/application_dispatch_[a-z0-9_]{1,40}$/u.test(url.pathname) &&
    !url.search &&
    !url.hash
  );
})();

describeWithDatabase("PostgresApplicationStore", () => {
  const client = postgres(databaseUrl ?? "postgres://invalid", {
    max: 6,
    onnotice: () => undefined,
  });
  let now = new Date("2026-09-18T12:00:00.000Z");
  const store = createIntegrationApplicationStore(client, () => now, { definitions });
  const evidence: ConfirmationEvidence = {
    kind: "provider_confirmation_page",
    observedAt: new Date("2026-09-18T12:00:05.000Z"),
    fingerprintSha256: HASH_A,
    adapterId: "greenhouse",
    adapterVersion: "1.0.0",
  };

  beforeAll(async () => {
    const migrationExecutable = fileURLToPath(new URL("../dist/src/migrate.js", import.meta.url));
    const env = { ...process.env, DATABASE_URL: databaseUrl };
    // Delete guards require Profile's privacy authorization even when this suite runs first.
    const profile = await execFileAsync(
      process.execPath,
      [fileURLToPath(new URL("../../profile/dist/src/migrate.js", import.meta.url))],
      { env },
    );
    expect(profile.stdout.trim()).toContain("applied and verified.");
    const first = await execFileAsync(process.execPath, [migrationExecutable], { env });
    const replay = await execFileAsync(process.execPath, [migrationExecutable], { env });
    const expected =
      "Applications migrations through 0018_application_job_copy applied and verified.";
    expect(first.stdout.trim()).toBe(expected);
    expect(replay.stdout.trim()).toBe(expected);
    await store.ping();
  });

  afterAll(async () => {
    await client.end({ timeout: 5 });
  });

  async function prepared(options: { restricted?: boolean } = {}) {
    const ownerUserId = uuidv7();
    const created = await createFixtureApplication(store, client, {
      ownerUserId,
      canonicalJobId: uuidv7(),
      idempotencyKey: key("create"),
    });
    const fields = [
      proposal(),
      ...(options.restricted
        ? [
            proposal({
              fieldKey: "authorization.us_authorized",
              value: true,
              origin: "answer_vault",
              sourceFactIds: [FACT_A],
            }),
          ]
        : []),
    ];
    const packeted = await store.createPacket({
      ownerUserId,
      applicationId: created.view.application.id,
      expectedRevision: created.view.application.revision,
      idempotencyKey: key("packet"),
      packet: {
        jobRevision: HASH_A,
        form: { adapterId: "greenhouse", variantId: "synthetic-v1", formHash: HASH_B },
        fields,
        artifactHashes: { resume: HASH_C },
      },
    });
    return { ownerUserId, applicationId: created.view.application.id, packeted };
  }

  async function approved(options: { restricted?: boolean } = {}) {
    const context = await prepared(options);
    const packet = context.packeted.view.currentPacket;
    if (!packet) throw new Error("packet expected");
    const result = await store.approve({
      ownerUserId: context.ownerUserId,
      applicationId: context.applicationId,
      expectedRevision: context.packeted.view.application.revision,
      idempotencyKey: key("approve"),
      request: {
        packetHash: packet.packetHash,
        consentId: uuidv7(),
        acknowledgedFieldKeys: options.restricted ? ["authorization.us_authorized"] : [],
      },
      current: bindings,
    });
    return { ...context, approvedView: result.view };
  }

  async function started(context: Awaited<ReturnType<typeof approved>>) {
    const result = await store.startAttempt({
      ownerUserId: context.ownerUserId,
      applicationId: context.applicationId,
      expectedRevision: context.approvedView.application.revision,
      idempotencyKey: key("start"),
      current: bindings,
      adapterId: "greenhouse",
      adapterVersion: "1.0.0",
    });
    if (result.kind !== "started") throw new Error("attempt expected");
    return result;
  }

  describe("original temporary material SQL admission", () => {
    async function materialPacket(completedAtMs = Date.now() - 1) {
      now = new Date(completedAtMs + 1);
      const ownerUserId = uuidv7();
      const created = await createFixtureApplication(store, client, {
        ownerUserId,
        canonicalJobId: uuidv7(),
        idempotencyKey: key("material-create"),
      });
      const applicationId = created.view.application.id;
      const reference: TemporaryMaterialReference = {
        schemaVersion: 1,
        kind: "tailored_resume",
        generationId: uuidv7(),
        ownerUserId,
        applicationId,
        version: 1,
        contentSha256: HASH_C,
        completedAtMs,
        expiresAtMs: completedAtMs + 1_800_000,
      };
      const packetInput = {
        jobRevision: HASH_A,
        form: { adapterId: "greenhouse", variantId: "synthetic-v1", formHash: HASH_B },
        fields: [proposal()],
        artifactHashes: { resume: HASH_C },
        temporaryMaterials: [reference],
      };
      const packeted = await store.createPacket({
        ownerUserId,
        applicationId,
        expectedRevision: created.view.application.revision,
        idempotencyKey: key("material-packet"),
        packet: packetInput,
      });
      const packet = packeted.view.currentPacket;
      if (!packet) throw Error("SyntheticPacketMissing");
      const current = { ...bindings, temporaryMaterials: [reference] };
      const approvalCommand = {
        ownerUserId,
        applicationId,
        expectedRevision: packeted.view.application.revision,
        idempotencyKey: key("material-approve"),
        request: { packetHash: packet.packetHash, consentId: uuidv7(), acknowledgedFieldKeys: [] },
        current,
      };
      return {
        ownerUserId,
        applicationId,
        reference,
        packetInput,
        packeted,
        packet,
        current,
        approvalCommand,
      };
    }

    it("round-trips original metadata, caps approval and redacts portable ownership", async () => {
      const context = await materialPacket();
      const approved = await store.approve(context.approvalCommand);
      expect(approved.view.approval?.expiresAt.getTime()).toBe(context.reference.expiresAtMs);
      const view = await store.getApplication(context.ownerUserId, context.applicationId);
      expect(view.currentPacket?.temporaryMaterials).toEqual([context.reference]);
      const { ownerUserId: _owner, applicationId: _application, ...portable } = context.reference;
      expect(toApiApplication(view).currentPacket?.temporaryMaterials).toEqual([portable]);
      const [exported] =
        await client`SELECT applications.export_candidate_data(${context.ownerUserId}::uuid) AS data`;
      expect(exported?.data.applications.packets[0].temporaryMaterials).toEqual([portable]);
      expect(JSON.stringify(exported?.data)).not.toContain(context.ownerUserId);
    });

    it.each(["missing", "different_generation"])(
      "refuses %s live memory without persisting approval",
      async (fault) => {
        const context = await materialPacket();
        const current = {
          ...context.current,
          temporaryMaterials:
            fault === "missing" ? [] : [{ ...context.reference, generationId: uuidv7() }],
        };
        await expect(store.approve({ ...context.approvalCommand, current })).rejects.toMatchObject({
          reasons: ["temporary_material_changed"],
        });
        const view = await store.getApplication(context.ownerUserId, context.applicationId);
        expect(view.application.revision).toBe(context.packeted.view.application.revision);
        expect(view.approval).toBeNull();
      },
    );

    it("refuses approval exactly at expiry without a durable mutation", async () => {
      const context = await materialPacket();
      now = new Date(context.reference.expiresAtMs);
      await expect(store.approve(context.approvalCommand)).rejects.toMatchObject({
        reasons: ["temporary_material_expired"],
      });
      const view = await store.getApplication(context.ownerUserId, context.applicationId);
      expect(view.application.revision).toBe(context.packeted.view.application.revision);
      expect(view.approval).toBeNull();
    });

    it.each(["start", "dispatch"])(
      "invalidates expired authority atomically at %s",
      async (stage) => {
        const context = await materialPacket();
        const approved = await store.approve(context.approvalCommand);
        const command = {
          ownerUserId: context.ownerUserId,
          applicationId: context.applicationId,
          expectedRevision: approved.view.application.revision,
          idempotencyKey: key("material-start"),
          current: context.current,
          adapterId: "greenhouse",
          adapterVersion: "1.0.0",
        };
        const start = stage === "dispatch" ? await store.startAttempt(command) : undefined;
        now = new Date(context.reference.expiresAtMs);
        if (stage === "start") {
          await expect(store.startAttempt(command)).resolves.toMatchObject({
            kind: "approval_invalidated",
            reasons: expect.arrayContaining(["temporary_material_expired"]),
          });
        } else {
          if (start?.kind !== "started") throw Error("SyntheticAttemptMissing");
          await expect(
            store.dispatchAttempt({
              ownerUserId: context.ownerUserId,
              applicationId: context.applicationId,
              attemptId: start.attempt.id,
              current: context.current,
            }),
          ).rejects.toMatchObject({
            reasons: expect.arrayContaining(["temporary_material_expired"]),
          });
        }
        const view = await store.getApplication(context.ownerUserId, context.applicationId);
        expect(view.application.status).toBe("review_required");
        expect(view.approval).toBeNull();
        expect(view.attempts).toHaveLength(stage === "start" ? 0 : 1);
        if (stage === "dispatch")
          expect(view.attempts[0]).toMatchObject({ status: "failed_no_effect" });
        const [row] =
          await client`SELECT invalidation_reason FROM applications.approvals WHERE application_id = ${context.applicationId}`;
        expect(row?.invalidation_reason).toBe("temporary_material_expired");
        const history = await store.getHistory(context.ownerUserId, context.applicationId);
        expect(history.entries.some((entry) => entry.kind === "attempt_dispatched")).toBe(false);
      },
    );

    it("carries the original deadline across field edits and refuses same-generation renewal", async () => {
      const context = await materialPacket();
      const command = {
        ownerUserId: context.ownerUserId,
        applicationId: context.applicationId,
        expectedRevision: context.packeted.view.application.revision,
        idempotencyKey: key("material-edit"),
      };
      const { temporaryMaterials: _refs, ...legacyInput } = context.packetInput;
      const edited = await store.createPacket({
        ...command,
        packet: { ...legacyInput, fields: [proposal({ value: "synthetic corrected answer" })] },
      });
      expect(edited.view.currentPacket?.temporaryMaterials).toEqual([context.reference]);
      expect(edited.view.currentPacket?.packetHash).not.toBe(context.packet.packetHash);
      await expect(
        store.createPacket({
          ...command,
          expectedRevision: edited.view.application.revision,
          idempotencyKey: key("material-renew"),
          packet: {
            ...context.packetInput,
            temporaryMaterials: [
              {
                ...context.reference,
                completedAtMs: context.reference.completedAtMs + 1,
                expiresAtMs: context.reference.expiresAtMs + 1,
              },
            ],
          },
        }),
      ).rejects.toThrow("Invalid original temporary material replacement");
      await expect(
        store.createPacket({
          ...command,
          expectedRevision: edited.view.application.revision,
          idempotencyKey: key("material-strip"),
          packet: { ...legacyInput, artifactHashes: { resume: HASH_B } },
        }),
      ).rejects.toThrow("Invalid original temporary material replacement");
    });

    it.each(["start", "manual_start", "dispatch"])(
      "native %s admission uses the database clock independently of the caller clock",
      async (stage) => {
        const context = await materialPacket(Date.now() - 1_797_000);
        const approved = await store.approve(context.approvalCommand);
        const command = {
          ownerUserId: context.ownerUserId,
          applicationId: context.applicationId,
          expectedRevision: approved.view.application.revision,
          idempotencyKey: key("native-material-start"),
          current: context.current,
          adapterId: "greenhouse",
          adapterVersion: "1.0.0",
          ...(stage === "manual_start" ? { manual: true } : {}),
        };
        const start = stage === "dispatch" ? await store.startAttempt(command) : undefined;
        await delay(Math.max(0, context.reference.expiresAtMs - Date.now() + 25));
        // The application clock remains inside the original window: only native SQL can refuse this.
        if (stage === "dispatch") {
          if (start?.kind !== "started") throw Error("SyntheticAttemptMissing");
          await expect(
            store.dispatchAttempt({
              ownerUserId: context.ownerUserId,
              applicationId: context.applicationId,
              attemptId: start.attempt.id,
              current: context.current,
            }),
          ).rejects.toMatchObject({
            code: "55000",
            message: "temporary material admission unavailable",
          });
        } else
          await expect(store.startAttempt(command)).rejects.toMatchObject({
            code: "55000",
            message: "temporary material admission unavailable",
          });
        const view = await store.getApplication(context.ownerUserId, context.applicationId);
        expect(view.application.revision).toBe(
          stage === "dispatch"
            ? start?.view.application.revision
            : approved.view.application.revision,
        );
        expect(view.attempts).toHaveLength(stage === "dispatch" ? 1 : 0);
        if (stage === "dispatch") expect(view.attempts[0]?.dispatchedAt).toBeUndefined();
      },
    );

    it.each(["past", "future"])(
      "native admission refuses a %s window despite a forged application clock",
      async (direction) => {
        const context = await materialPacket(
          Date.now() + (direction === "past" ? -1_800_001 : 60_000),
        );
        await expect(store.approve(context.approvalCommand)).rejects.toMatchObject({
          code: "55000",
          message: "temporary material admission unavailable",
        });
        const view = await store.getApplication(context.ownerUserId, context.applicationId);
        expect(view.approval).toBeNull();
        expect(view.application.revision).toBe(context.packeted.view.application.revision);
      },
    );

    it.each(["drop", "renew", "content"])(
      "native packet insertion refuses %s without changing the current packet",
      async (fault) => {
        const context = await materialPacket();
        const refs =
          fault === "drop"
            ? []
            : [
                {
                  ...context.reference,
                  ...(fault === "renew"
                    ? {
                        completedAtMs: context.reference.completedAtMs + 1,
                        expiresAtMs: context.reference.expiresAtMs + 1,
                      }
                    : { text: "synthetic forbidden draft" }),
                },
              ];
        await expect(client`INSERT INTO applications.packets
        (id, application_id, owner_user_id, version, packet_hash, job_revision, form_adapter_id,
        form_variant_id, form_hash, resume_hash, cover_letter_hash, fields, created_at, temporary_materials)
        SELECT ${uuidv7()}, application_id, owner_user_id, version + 1, ${HASH_A}, job_revision,
        form_adapter_id, form_variant_id, form_hash, resume_hash, cover_letter_hash, fields,
        created_at, ${client.json(refs)} FROM applications.packets WHERE id = ${context.packet.id}`).rejects.toMatchObject(
          { code: "55000" },
        );
        expect(
          (await store.getApplication(context.ownerUserId, context.applicationId)).currentPacket
            ?.id,
        ).toBe(context.packet.id);
      },
    );

    it.each(["confirmed", "ambiguous"])(
      "preserves %s submission evidence and duplicate guards after expiry",
      async (outcome) => {
        const context = await materialPacket();
        const approved = await store.approve(context.approvalCommand);
        const start = await store.startAttempt({
          ownerUserId: context.ownerUserId,
          applicationId: context.applicationId,
          expectedRevision: approved.view.application.revision,
          idempotencyKey: key("material-result-start"),
          current: context.current,
          adapterId: "greenhouse",
          adapterVersion: "1.0.0",
        });
        if (start.kind !== "started") throw Error("SyntheticAttemptMissing");
        await store.dispatchAttempt({
          ownerUserId: context.ownerUserId,
          applicationId: context.applicationId,
          attemptId: start.attempt.id,
          current: context.current,
        });
        now = new Date(context.reference.expiresAtMs);
        const result = await store.recordResult({
          ownerUserId: context.ownerUserId,
          applicationId: context.applicationId,
          attemptId: start.attempt.id,
          idempotencyKey: key("material-result"),
          result:
            outcome === "confirmed"
              ? { kind: "confirmed", evidence: { ...evidence, observedAt: now } }
              : { kind: "timeout" },
        });
        expect(result.view.attempts[0]?.status).toBe(outcome);
        expect(result.view.currentPacket?.temporaryMaterials).toEqual([context.reference]);
        await expect(
          store.dispatchAttempt({
            ownerUserId: context.ownerUserId,
            applicationId: context.applicationId,
            attemptId: start.attempt.id,
            current: context.current,
          }),
        ).rejects.toMatchObject({ code: "ILLEGAL_ATTEMPT_TRANSITION" });
      },
    );
  });

  it.each([
    { label: "expiry", reason: "approval_expired", current: bindings },
    { label: "job", reason: "job_changed", current: { ...bindings, jobRevision: HASH_B } },
    { label: "form", reason: "form_changed", current: { ...bindings, formHash: HASH_C } },
    { label: "resume", reason: "resume_changed", current: { ...bindings, resumeHash: HASH_A } },
    {
      label: "cover letter",
      reason: "cover_letter_changed",
      current: { ...bindings, coverLetterHash: HASH_A },
    },
  ] as const)(
    "refuses dispatch after $label changes and durably returns to review",
    async ({ label, reason, current }) => {
      now = new Date("2026-09-18T12:00:00.000Z");
      const context = await approved();
      const start = await started(context);
      if (label === "expiry") now = new Date(now.getTime() + MAX_APPROVAL_AGE_MS);
      const command = {
        ownerUserId: context.ownerUserId,
        applicationId: context.applicationId,
        attemptId: start.attempt.id,
        current,
      };
      await expect(store.dispatchAttempt(command)).rejects.toMatchObject({ reasons: [reason] });
      const view = await store.getApplication(context.ownerUserId, context.applicationId);
      expect(view.application).toMatchObject({
        status: "review_required",
        revision: start.view.application.revision + 1,
      });
      expect(view.approval).toBeNull();
      expect(view.currentAction).toBe("review_and_approve");
      expect(view.attempts[0]).toMatchObject({ status: "failed_no_effect" });
      expect(view.attempts[0]?.dispatchedAt).toBeUndefined();
      const [approval] = await client`SELECT invalidation_reason FROM applications.approvals
      WHERE application_id = ${context.applicationId}`;
      expect(approval?.invalidation_reason).toBe(reason);
      const history = await store.getHistory(context.ownerUserId, context.applicationId);
      expect(
        history.entries.filter((item) => item.kind === "attempt_failed_no_effect"),
      ).toHaveLength(1);
      expect(history.entries.some((item) => item.kind === "attempt_dispatched")).toBe(false);
      const [outbox] = await client`SELECT count(*)::int AS count FROM applications.outbox
      WHERE application_id = ${context.applicationId} AND application_revision = ${view.application.revision}
        AND payload->>'status' = 'review_required'`;
      expect(outbox?.count).toBe(1);
      const [noIntermediate] = await client`SELECT count(*)::int AS count FROM applications.outbox
        WHERE application_id = ${context.applicationId} AND application_revision > ${start.view.application.revision}
          AND payload->>'status' = 'approved'`;
      expect(noIntermediate?.count).toBe(0);
      await expect(store.dispatchAttempt(command)).rejects.toMatchObject({
        code: "ILLEGAL_ATTEMPT_TRANSITION",
      });
      now = new Date("2026-09-18T12:00:00.000Z");
    },
  );

  it("concurrent stale deliveries settle once without any dispatch receipt", async () => {
    const context = await approved();
    const start = await started(context);
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () =>
        store.dispatchAttempt({
          ownerUserId: context.ownerUserId,
          applicationId: context.applicationId,
          attemptId: start.attempt.id,
          current: { ...bindings, jobRevision: HASH_B },
        }),
      ),
    );
    expect(results.every((result) => result.status === "rejected")).toBe(true);
    expect(
      results.filter(
        (result) => result.status === "rejected" && result.reason instanceof StalePacketError,
      ),
    ).toHaveLength(1);
    const view = await store.getApplication(context.ownerUserId, context.applicationId);
    expect(view.application).toMatchObject({
      status: "review_required",
      revision: start.view.application.revision + 1,
    });
    expect(view.attempts[0]).toMatchObject({ status: "failed_no_effect" });
    expect(view.attempts[0]?.dispatchedAt).toBeUndefined();
    const history = await store.getHistory(context.ownerUserId, context.applicationId);
    expect(history.entries.filter((entry) => entry.kind === "approval_invalidated")).toHaveLength(
      1,
    );
    expect(history.entries.some((entry) => entry.kind === "attempt_dispatched")).toBe(false);
  });

  it("detaches a stale binding snapshot before waiting for the application lock", async () => {
    const context = await approved();
    const start = await started(context);
    let unlock: () => void = () => undefined;
    let ready: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    const locked = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const holder = client.begin(async (tx) => {
      await tx`SELECT id FROM applications.applications WHERE id = ${context.applicationId} FOR UPDATE`;
      ready();
      await held;
    });
    await locked;
    const mutable = { ...bindings, jobRevision: HASH_B };
    const pending = store.dispatchAttempt({
      ownerUserId: context.ownerUserId,
      applicationId: context.applicationId,
      attemptId: start.attempt.id,
      current: mutable,
    });
    mutable.jobRevision = HASH_A;
    unlock();
    await holder;
    await expect(pending).rejects.toMatchObject({ reasons: ["job_changed"] });
    expect(
      (await store.getApplication(context.ownerUserId, context.applicationId)).application.status,
    ).toBe("review_required");
  });

  it("refuses approval that expires while the dispatch waits for an application lock", async () => {
    const context = await approved();
    const start = await started(context);
    let localNow = new Date(now);
    const queuedStore = createIntegrationApplicationStore(client, () => localNow, { definitions });
    let unlock: () => void = () => undefined;
    let ready: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    const locked = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const holder = client.begin(async (tx) => {
      await tx`SELECT id FROM applications.applications WHERE id = ${context.applicationId} FOR UPDATE`;
      ready();
      await held;
    });
    await locked;
    const pending = queuedStore.dispatchAttempt({
      ownerUserId: context.ownerUserId,
      applicationId: context.applicationId,
      attemptId: start.attempt.id,
      current: bindings,
    });
    localNow = new Date(localNow.getTime() + MAX_APPROVAL_AGE_MS);
    unlock();
    await holder;
    await expect(pending).rejects.toMatchObject({ reasons: ["approval_expired"] });
    const view = await store.getApplication(context.ownerUserId, context.applicationId);
    expect(view.application.status).toBe("review_required");
    expect(view.attempts[0]?.dispatchedAt).toBeUndefined();
  });

  it.skipIf(!disposableDispatchDatabase)(
    "rolls back the entire refusal when its final outbox write fails",
    async () => {
      const context = await approved();
      const start = await started(context);
      const command = {
        ownerUserId: context.ownerUserId,
        applicationId: context.applicationId,
        attemptId: start.attempt.id,
        current: { ...bindings, jobRevision: HASH_B },
      };
      const name = `dispatch_fault_${uuidv7().replaceAll("-", "")}`;
      const [before] = await client`SELECT
      (SELECT count(*)::int FROM applications.history WHERE application_id = ${context.applicationId}) AS history,
      (SELECT count(*)::int FROM applications.outbox WHERE application_id = ${context.applicationId}) AS outbox`;
      // Only this loopback disposable database permits the generated, exact-application test trigger.
      // Native PostgreSQL raises on the final lifecycle write; the earlier no-effect settlement
      // and approval invalidation must roll back too. No service/table guard is replaced.
      await client.unsafe(`CREATE FUNCTION applications.${name}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.application_id = '${context.applicationId}'::uuid AND NEW.payload->>'status' = 'review_required' THEN
          RAISE EXCEPTION 'SyntheticDispatchOutboxFailure';
        END IF;
        RETURN NEW;
      END; $$`);
      try {
        await client.unsafe(`CREATE TRIGGER ${name} BEFORE INSERT ON applications.outbox
        FOR EACH ROW EXECUTE FUNCTION applications.${name}()`);
        await expect(store.dispatchAttempt(command)).rejects.toThrow(
          "SyntheticDispatchOutboxFailure",
        );
        const view = await store.getApplication(context.ownerUserId, context.applicationId);
        expect(view.application).toMatchObject({
          status: "submitting",
          revision: start.view.application.revision,
        });
        expect(view.approval?.id).toBe(start.view.approval?.id);
        expect(view.attempts[0]).toMatchObject({ status: "started" });
        expect(view.attempts[0]?.dispatchedAt).toBeUndefined();
        const [after] = await client`SELECT
        (SELECT count(*)::int FROM applications.history WHERE application_id = ${context.applicationId}) AS history,
        (SELECT count(*)::int FROM applications.outbox WHERE application_id = ${context.applicationId}) AS outbox`;
        expect(after).toEqual(before);
      } finally {
        await client.unsafe(`DROP TRIGGER IF EXISTS ${name} ON applications.outbox`);
        await client.unsafe(`DROP FUNCTION applications.${name}()`);
      }
      await expect(store.dispatchAttempt(command)).rejects.toMatchObject({
        reasons: ["job_changed"],
      });
      expect(
        (await store.getApplication(context.ownerUserId, context.applicationId)).application.status,
      ).toBe("review_required");
    },
  );

  it("creates idempotently, isolates owners, and refuses duplicates", async () => {
    const ownerUserId = uuidv7();
    const canonicalJobId = uuidv7();
    const idempotencyKey = key("create");
    const first = await createFixtureApplication(store, client, {
      ownerUserId,
      canonicalJobId,
      idempotencyKey,
    });
    expect(first.replayed).toBe(false);
    expect(first.view.application.status).toBe("preparing");
    expect(first.view.currentAction).toBe("prepare_packet");

    const replay = await createFixtureApplication(store, client, {
      ownerUserId,
      canonicalJobId,
      idempotencyKey,
    });
    expect(replay.replayed).toBe(true);
    expect(replay.view.application.id).toBe(first.view.application.id);

    await expect(
      createFixtureApplication(store, client, {
        ownerUserId,
        canonicalJobId: uuidv7(),
        idempotencyKey,
      }),
    ).rejects.toThrow(ApplicationIdempotencyConflictError);
    await expect(
      createFixtureApplication(store, client, {
        ownerUserId,
        canonicalJobId,
        idempotencyKey: key("second"),
      }),
    ).rejects.toThrow(ApplicationAlreadyExistsError);

    // Another candidate can neither read nor mutate it, and cannot tell it exists.
    const other = uuidv7();
    await expect(store.getApplication(other, first.view.application.id)).rejects.toThrow(
      ApplicationNotFoundError,
    );
    await expect(
      store.cancel({
        ownerUserId: other,
        applicationId: first.view.application.id,
        expectedRevision: 1,
        idempotencyKey: key("cancel"),
      }),
    ).rejects.toThrow(ApplicationNotFoundError);
    await expect(store.getHistory(other, first.view.application.id)).rejects.toThrow(
      ApplicationNotFoundError,
    );
    expect((await store.listApplications(other)).items).toHaveLength(0);
  });

  it.each(["started", "dispatched"] as const)(
    "keeps edit-again forbidden while an attempt is %s",
    async (status) => {
      const context = await approved();
      const start = await started(context);
      if (status === "dispatched")
        await store.dispatchAttempt({
          ownerUserId: context.ownerUserId,
          applicationId: context.applicationId,
          attemptId: start.attempt.id,
          current: bindings,
        });
      await expect(
        store.reopenForEdit({
          ownerUserId: context.ownerUserId,
          applicationId: context.applicationId,
          expectedRevision: start.view.application.revision,
          idempotencyKey: key("reopen-in-flight"),
        }),
      ).rejects.toMatchObject({
        from: "submitting",
        event: "approval_invalidated",
      });
      const view = await store.getApplication(context.ownerUserId, context.applicationId);
      expect(view.application.status).toBe("submitting");
      expect(view.attempts[0]?.status).toBe(status);
      expect(view.approval).not.toBeNull();
    },
  );

  it("permits one fresh reviewed packet after a refused stale dispatch", async () => {
    const context = await approved();
    const start = await started(context);
    const fresh = { ...bindings, jobRevision: HASH_B };
    await expect(
      store.dispatchAttempt({
        ownerUserId: context.ownerUserId,
        applicationId: context.applicationId,
        attemptId: start.attempt.id,
        current: fresh,
      }),
    ).rejects.toBeInstanceOf(StalePacketError);
    const refused = await store.getApplication(context.ownerUserId, context.applicationId);
    const packeted = await store.createPacket({
      ownerUserId: context.ownerUserId,
      applicationId: context.applicationId,
      expectedRevision: refused.application.revision,
      idempotencyKey: key("fresh-packet"),
      packet: {
        jobRevision: HASH_B,
        form: { adapterId: "greenhouse", variantId: "synthetic-v1", formHash: HASH_B },
        fields: [proposal()],
        artifactHashes: { resume: HASH_C },
      },
    });
    const packet = packeted.view.currentPacket;
    if (!packet) throw Error("SyntheticPacketMissing");
    expect(packet.packetHash).not.toBe(start.attempt.packetHash);
    const reviewed = await store.approve({
      ownerUserId: context.ownerUserId,
      applicationId: context.applicationId,
      expectedRevision: packeted.view.application.revision,
      idempotencyKey: key("fresh-approval"),
      current: fresh,
      request: { packetHash: packet.packetHash, consentId: uuidv7(), acknowledgedFieldKeys: [] },
    });
    const resumed = await store.startAttempt({
      ownerUserId: context.ownerUserId,
      applicationId: context.applicationId,
      expectedRevision: reviewed.view.application.revision,
      idempotencyKey: key("fresh-attempt"),
      current: fresh,
      adapterId: "greenhouse",
      adapterVersion: "1.0.0",
    });
    if (resumed.kind !== "started") throw Error("SyntheticAttemptMissing");
    expect(resumed.attempt.id).not.toBe(start.attempt.id);
    await expect(
      store.dispatchAttempt({
        ownerUserId: context.ownerUserId,
        applicationId: context.applicationId,
        attemptId: resumed.attempt.id,
        current: fresh,
      }),
    ).resolves.toMatchObject({ status: "dispatched" });
    const view = await store.getApplication(context.ownerUserId, context.applicationId);
    expect(view.attempts.filter((attempt) => attempt.status === "dispatched")).toHaveLength(1);
    expect(
      view.attempts.find((attempt) => attempt.id === start.attempt.id)?.dispatchedAt,
    ).toBeUndefined();
  });

  it("builds an immutable packet, enforces revisions, and refuses unresolved approval", async () => {
    const context = await prepared();
    const packet = context.packeted.view.currentPacket;
    expect(packet?.version).toBe(1);
    expect(context.packeted.view.application.status).toBe("review_required");
    expect(context.packeted.view.currentAction).toBe("review_and_approve");

    // Stale expected revision is refused without side effects.
    await expect(
      store.createPacket({
        ownerUserId: context.ownerUserId,
        applicationId: context.applicationId,
        expectedRevision: 1,
        idempotencyKey: key("stale"),
        packet: { jobRevision: HASH_A, form: null, fields: [], artifactHashes: {} },
      }),
    ).rejects.toThrow(ApplicationRevisionConflictError);

    // Packets are append-only at the database.
    await expect(
      client`UPDATE applications.packets SET job_revision = ${HASH_B} WHERE application_id = ${context.applicationId}`,
    ).rejects.toThrow(/append-only/);
    await expect(
      client`DELETE FROM applications.packets WHERE application_id = ${context.applicationId}`,
    ).rejects.toThrow(/append-only/);

    // A field needing direct candidate action blocks approval and keeps the value out.
    const unresolved = await store.createPacket({
      ownerUserId: context.ownerUserId,
      applicationId: context.applicationId,
      expectedRevision: context.packeted.view.application.revision,
      idempotencyKey: key("packet2"),
      packet: {
        jobRevision: HASH_A,
        form: null,
        fields: [proposal({ fieldKey: "attestation.truthful", value: true, origin: "derived" })],
        artifactHashes: {},
      },
    });
    expect(unresolved.view.currentPacket?.version).toBe(2);
    expect(unresolved.view.currentAction).toBe("resolve_fields");
    expect(unresolved.view.currentPacket?.fields[0]?.value).toBeNull();
    await expect(
      store.approve({
        ownerUserId: context.ownerUserId,
        applicationId: context.applicationId,
        expectedRevision: unresolved.view.application.revision,
        idempotencyKey: key("approve"),
        request: {
          packetHash: unresolved.view.currentPacket?.packetHash ?? "",
          consentId: uuidv7(),
          acknowledgedFieldKeys: ["attestation.truthful"],
        },
        current: bindings,
      }),
    ).rejects.toMatchObject({ code: "UNRESOLVED_FIELD" });
  });

  it("refuses to approve a packet whose job or form changed since it was prepared", async () => {
    const context = await prepared();
    const packet = context.packeted.view.currentPacket;
    await expect(
      store.approve({
        ownerUserId: context.ownerUserId,
        applicationId: context.applicationId,
        expectedRevision: context.packeted.view.application.revision,
        idempotencyKey: key("approve"),
        request: {
          packetHash: packet?.packetHash ?? "",
          consentId: uuidv7(),
          acknowledgedFieldKeys: [],
        },
        current: { ...bindings, jobRevision: HASH_B },
      }),
    ).rejects.toThrow(StalePacketError);
  });

  it("completes the happy path to applied with history, outbox, and a terminal state", async () => {
    const context = await approved({ restricted: true });
    expect(context.approvedView.currentAction).toBe("ready_to_submit");
    const start = await started(context);
    expect(start.view.application.status).toBe("submitting");

    const dispatched = await store.dispatchAttempt({
      current: bindings,
      ownerUserId: context.ownerUserId,
      applicationId: context.applicationId,
      attemptId: start.attempt.id,
    });
    expect(dispatched.status).toBe("dispatched");
    // Write-ahead dispatch can happen exactly once.
    await expect(
      store.dispatchAttempt({
        current: bindings,
        ownerUserId: context.ownerUserId,
        applicationId: context.applicationId,
        attemptId: start.attempt.id,
      }),
    ).rejects.toMatchObject({ code: "ALREADY_DISPATCHED" });

    const done = await store.recordResult({
      ownerUserId: context.ownerUserId,
      applicationId: context.applicationId,
      attemptId: start.attempt.id,
      idempotencyKey: key("result"),
      result: { kind: "confirmed", evidence },
    });
    expect(done.view.application.status).toBe("applied");
    expect(done.view.currentAction).toBe("none");
    expect(done.view.attempts[0]?.evidence?.fingerprintSha256).toBe(HASH_A);

    const history = await store.getHistory(context.ownerUserId, context.applicationId);
    expect(history.entries.map((entry) => entry.kind)).toEqual([
      "application_created",
      "packet_created",
      "approval_recorded",
      "attempt_started",
      "attempt_dispatched",
      "submission_confirmed",
    ]);
    expect(history.entries.at(-1)?.toStatus).toBe("applied");
    expect(history.entries.map((entry) => entry.seq)).toEqual([1, 2, 3, 4, 5, 6]);

    const outbox = await client<{ event_type: string; payload: Record<string, unknown> }[]>`
      SELECT event_type, payload FROM applications.outbox
      WHERE application_id = ${context.applicationId} ORDER BY application_revision, event_type
    `;
    expect(outbox.map((row) => row.event_type)).toContain("application.applied.v1");
    for (const row of outbox) {
      expect(Object.keys(row.payload).sort()).toEqual([
        "applicationId",
        "revision",
        "status",
        "userId",
      ]);
    }

    // applied is terminal at the database as well as in the domain.
    await expect(
      client`UPDATE applications.applications SET status = 'approved', revision = revision + 1 WHERE id = ${context.applicationId}`,
    ).rejects.toThrow(/terminal state is immutable/);
    await expect(
      store.cancel({
        ownerUserId: context.ownerUserId,
        applicationId: context.applicationId,
        expectedRevision: done.view.application.revision,
        idempotencyKey: key("cancel"),
      }),
    ).rejects.toMatchObject({ name: "IllegalTransitionError" });
  });

  it("allows exactly one of two concurrent attempt starts", async () => {
    const context = await approved();
    const attemptStart = () =>
      store.startAttempt({
        ownerUserId: context.ownerUserId,
        applicationId: context.applicationId,
        expectedRevision: context.approvedView.application.revision,
        idempotencyKey: key("race"),
        current: bindings,
        adapterId: "greenhouse",
        adapterVersion: "1.0.0",
      });
    const results = await Promise.allSettled([attemptStart(), attemptStart()]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rows = await client`
      SELECT id FROM applications.attempts WHERE application_id = ${context.applicationId}
    `;
    expect(rows).toHaveLength(1);
  });

  it("replays a start with the same key and rejects a changed payload", async () => {
    const context = await approved();
    const idempotencyKey = key("start-replay");
    const command = {
      ownerUserId: context.ownerUserId,
      applicationId: context.applicationId,
      expectedRevision: context.approvedView.application.revision,
      idempotencyKey,
      current: bindings,
      adapterId: "greenhouse",
      adapterVersion: "1.0.0",
    };
    const first = await store.startAttempt(command);
    const replay = await store.startAttempt(command);
    expect(replay.replayed).toBe(true);
    expect(replay.kind).toBe("started");
    if (first.kind === "started" && replay.kind === "started") {
      expect(replay.attempt.id).toBe(first.attempt.id);
    }
    await expect(store.startAttempt({ ...command, adapterVersion: "2.0.0" })).rejects.toThrow(
      ApplicationIdempotencyConflictError,
    );
  });

  it("never re-submits after an ambiguous result until it is reconciled", async () => {
    const context = await approved();
    const start = await started(context);
    await store.dispatchAttempt({
      current: bindings,
      ownerUserId: context.ownerUserId,
      applicationId: context.applicationId,
      attemptId: start.attempt.id,
    });
    const ambiguous = await store.recordResult({
      ownerUserId: context.ownerUserId,
      applicationId: context.applicationId,
      attemptId: start.attempt.id,
      idempotencyKey: key("timeout"),
      result: { kind: "timeout" },
    });
    expect(ambiguous.view.application.status).toBe("reconciliation_required");
    expect(ambiguous.view.currentAction).toBe("confirm_submission_status");

    // No new attempt, and not even a fresh key, can start while it is ambiguous.
    await expect(
      store.startAttempt({
        ownerUserId: context.ownerUserId,
        applicationId: context.applicationId,
        expectedRevision: ambiguous.view.application.revision,
        idempotencyKey: key("retry"),
        current: bindings,
        adapterId: "greenhouse",
        adapterVersion: "1.0.0",
      }),
    ).rejects.toMatchObject({ code: "NOT_APPROVED" });
    // The database itself refuses a second scope-holding attempt for the same packet.
    await expect(
      client`
        INSERT INTO applications.attempts
          (id, application_id, owner_user_id, packet_id, packet_hash, approval_id, sequence,
           scope_key, status, adapter_id, adapter_version, started_at)
        SELECT ${uuidv7()}, application_id, owner_user_id, packet_id, packet_hash, approval_id, 99,
          scope_key, 'started', adapter_id, adapter_version, started_at
        FROM applications.attempts WHERE id = ${start.attempt.id}
      `,
    ).rejects.toThrow(/attempts_scope_holding_uq/);

    // Unacknowledged duplicate risk cannot reopen submission.
    await expect(
      store.reconcile({
        ownerUserId: context.ownerUserId,
        applicationId: context.applicationId,
        attemptId: start.attempt.id,
        idempotencyKey: key("reconcile-bad"),
        reconciliation: { kind: "user_attested_not_submitted", acknowledgesDuplicateRisk: false },
      }),
    ).rejects.toMatchObject({ code: "RECONCILIATION_REFUSED" });

    const notSubmitted = await store.reconcile({
      ownerUserId: context.ownerUserId,
      applicationId: context.applicationId,
      attemptId: start.attempt.id,
      idempotencyKey: key("reconcile"),
      reconciliation: {
        kind: "provider_absence_verified",
        observedAt: now,
        fingerprintSha256: HASH_A,
      },
    });
    expect(notSubmitted.view.application.status).toBe("approved");

    const second = await store.startAttempt({
      ownerUserId: context.ownerUserId,
      applicationId: context.applicationId,
      expectedRevision: notSubmitted.view.application.revision,
      idempotencyKey: key("second"),
      current: bindings,
      adapterId: "greenhouse",
      adapterVersion: "1.0.0",
    });
    expect(second.kind).toBe("started");
    if (second.kind === "started") expect(second.attempt.sequence).toBe(2);
  });

  it("settles an in-flight attempt on the candidate's answer and refuses the page run afterwards", async () => {
    const attested = {
      kind: "user_attested_submitted",
      evidence: { ...evidence, kind: "user_attested" },
    } as const;
    const notSubmitted = {
      kind: "user_attested_not_submitted",
      acknowledgesDuplicateRisk: true,
    } as const;

    // Dispatched, no report: "I submitted it" is recorded at once, exactly once.
    const sent = await approved();
    const sentStart = await started(sent);
    await store.dispatchAttempt({
      current: bindings,
      ownerUserId: sent.ownerUserId,
      applicationId: sent.applicationId,
      attemptId: sentStart.attempt.id,
    });
    // Provider evidence cannot take an attempt from its run.
    await expect(
      store.reconcile({
        ownerUserId: sent.ownerUserId,
        applicationId: sent.applicationId,
        attemptId: sentStart.attempt.id,
        idempotencyKey: key("inflight-provider"),
        reconciliation: { kind: "provider_confirmation", evidence },
      }),
    ).rejects.toMatchObject({ code: "RECONCILIATION_REFUSED" });
    const applied = await store.reconcile({
      ownerUserId: sent.ownerUserId,
      applicationId: sent.applicationId,
      attemptId: sentStart.attempt.id,
      idempotencyKey: key("inflight-submitted"),
      reconciliation: attested,
    });
    expect(applied.view.application.status).toBe("applied");
    expect(applied.view.attempts.find((a) => a.id === sentStart.attempt.id)).toMatchObject({
      status: "confirmed",
      evidence: { kind: "user_attested" },
    });
    // The run's late result, whatever it says, changes nothing.
    for (const result of [
      { kind: "confirmed", evidence },
      { kind: "unrecognized_response" },
    ] as const) {
      await expect(
        store.recordResult({
          ownerUserId: sent.ownerUserId,
          applicationId: sent.applicationId,
          attemptId: sentStart.attempt.id,
          idempotencyKey: key("late-result"),
          result,
        }),
      ).rejects.toMatchObject({ code: "ILLEGAL_ATTEMPT_TRANSITION" });
    }
    const sentKinds = (await store.getHistory(sent.ownerUserId, sent.applicationId)).entries.map(
      (entry) => entry.kind,
    );
    expect(sentKinds.filter((kind) => kind === "submission_confirmed")).toHaveLength(1);
    expect(sentKinds).toContain("submission_ambiguous");

    // Dispatched, no report: "not submitted" is refused while a submitting run could still click,
    // and the refusal leaves the attempt with its run.
    const held = await approved();
    const heldStart = await started(held);
    await store.dispatchAttempt({
      current: bindings,
      ownerUserId: held.ownerUserId,
      applicationId: held.applicationId,
      attemptId: heldStart.attempt.id,
    });
    await expect(
      store.reconcile({
        ownerUserId: held.ownerUserId,
        applicationId: held.applicationId,
        attemptId: heldStart.attempt.id,
        idempotencyKey: key("inflight-early"),
        reconciliation: notSubmitted,
      }),
    ).rejects.toMatchObject({ code: "RUN_MAY_BE_LIVE" });
    expect(
      (await store.getApplication(held.ownerUserId, held.applicationId)).application.status,
    ).toBe("submitting");
    now = new Date(now.getTime() + SUBMIT_RUN_HOLD_MS);
    const released = await store.reconcile({
      ownerUserId: held.ownerUserId,
      applicationId: held.applicationId,
      attemptId: heldStart.attempt.id,
      idempotencyKey: key("inflight-released"),
      reconciliation: notSubmitted,
    });
    expect(released.view.application.status).toBe("approved");
    expect(released.view.attempts.find((a) => a.id === heldStart.attempt.id)?.status).toBe(
      "reconciled_not_submitted",
    );
    // A confirmation the run reports after that is refused, never recorded over the answer.
    await expect(
      store.recordResult({
        ownerUserId: held.ownerUserId,
        applicationId: held.applicationId,
        attemptId: heldStart.attempt.id,
        idempotencyKey: key("late-confirmed"),
        result: { kind: "confirmed", evidence },
      }),
    ).rejects.toMatchObject({ code: "ILLEGAL_ATTEMPT_TRANSITION" });
    expect(
      (await store.getApplication(held.ownerUserId, held.applicationId)).application.status,
    ).toBe("approved");

    // Started, never dispatched: the candidate's answer takes it at once, and the run can no
    // longer dispatch, so it can never reach the employer's submit button.
    const unsent = await approved();
    const unsentStart = await started(unsent);
    const abandoned = await store.reconcile({
      ownerUserId: unsent.ownerUserId,
      applicationId: unsent.applicationId,
      attemptId: unsentStart.attempt.id,
      idempotencyKey: key("inflight-unsent"),
      reconciliation: notSubmitted,
    });
    expect(abandoned.view.application.status).toBe("approved");
    await expect(
      store.dispatchAttempt({
        current: bindings,
        ownerUserId: unsent.ownerUserId,
        applicationId: unsent.applicationId,
        attemptId: unsentStart.attempt.id,
      }),
    ).rejects.toMatchObject({ code: "ILLEGAL_ATTEMPT_TRANSITION" });

    // Another owner cannot answer for the attempt.
    const other = await approved();
    const otherStart = await started(other);
    await expect(
      store.reconcile({
        ownerUserId: sent.ownerUserId,
        applicationId: other.applicationId,
        attemptId: otherStart.attempt.id,
        idempotencyKey: key("inflight-foreign"),
        reconciliation: attested,
      }),
    ).rejects.toThrow();
    expect(
      (await store.getApplication(other.ownerUserId, other.applicationId)).application.status,
    ).toBe("submitting");
  });

  it("confirms an ambiguous attempt from provider evidence and ends at applied", async () => {
    const context = await approved();
    const start = await started(context);
    await store.dispatchAttempt({
      current: bindings,
      ownerUserId: context.ownerUserId,
      applicationId: context.applicationId,
      attemptId: start.attempt.id,
    });
    await store.recordResult({
      ownerUserId: context.ownerUserId,
      applicationId: context.applicationId,
      attemptId: start.attempt.id,
      idempotencyKey: key("unknown"),
      result: { kind: "unrecognized_response" },
    });
    const confirmed = await store.reconcile({
      ownerUserId: context.ownerUserId,
      applicationId: context.applicationId,
      attemptId: start.attempt.id,
      idempotencyKey: key("confirm"),
      reconciliation: { kind: "provider_confirmation", evidence },
    });
    expect(confirmed.view.application.status).toBe("applied");
  });

  it("settles a handed-over attempt once when the candidate and the extension both report it", async () => {
    const byExtension = { kind: "provider_confirmation", evidence } as const;
    const byCandidate = {
      kind: "user_attested_submitted",
      evidence: { ...evidence, kind: "user_attested" },
    } as const;
    const handedOver = async () => {
      const context = await approved();
      const start = await started(context);
      const ids = {
        ownerUserId: context.ownerUserId,
        applicationId: context.applicationId,
        attemptId: start.attempt.id,
      };
      await store.dispatchAttempt({ current: bindings, ...ids });
      const taken = await store.recordResult({
        ...ids,
        idempotencyKey: key("handover"),
        result: { kind: "challenge_required" },
      });
      expect(taken.view.application.status).toBe("takeover");
      return ids;
    };
    for (const [first, second] of [
      [byExtension, byCandidate],
      [byCandidate, byExtension],
    ] as const) {
      const ids = await handedOver();
      const report = { ...ids, idempotencyKey: key("first"), reconciliation: first };
      expect((await store.reconcile(report)).view.application.status).toBe("applied");
      // The same report sent again is the same command.
      expect((await store.reconcile(report)).view.application.status).toBe("applied");
      await expect(
        store.reconcile({ ...ids, idempotencyKey: key("second"), reconciliation: second }),
      ).rejects.toThrow();
      const { entries } = await store.getHistory(ids.ownerUserId, ids.applicationId);
      expect(entries.filter((entry) => entry.kind === "submission_confirmed")).toHaveLength(1);
    }
    const ids = await handedOver();
    const race = await Promise.allSettled([
      store.reconcile({ ...ids, idempotencyKey: key("a"), reconciliation: byExtension }),
      store.reconcile({ ...ids, idempotencyKey: key("b"), reconciliation: byCandidate }),
    ]);
    expect(race.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
  });

  it("recovers a crashed dispatched attempt as ambiguous and a crashed unsent one as no-effect", async () => {
    const sent = await approved();
    const sentStart = await started(sent);
    await store.dispatchAttempt({
      current: bindings,
      ownerUserId: sent.ownerUserId,
      applicationId: sent.applicationId,
      attemptId: sentStart.attempt.id,
    });
    const unsent = await approved();
    await started(unsent);

    now = new Date(now.getTime() + 10 * 60 * 1000);
    const recovery = await store.recoverStaleAttempts(5 * 60 * 1000, 500);
    expect(recovery.recovered).toBeGreaterThanOrEqual(2);
    expect(
      (await store.getApplication(sent.ownerUserId, sent.applicationId)).application.status,
    ).toBe("reconciliation_required");
    expect(
      (await store.getApplication(unsent.ownerUserId, unsent.applicationId)).application.status,
    ).toBe("approved");
    // Replaying recovery is a no-op.
    expect((await store.recoverStaleAttempts(5 * 60 * 1000, 500)).recovered).toBe(0);
  });

  it("invalidates approval when the job changes and reports it consistently on replay", async () => {
    const context = await approved();
    const idempotencyKey = key("changed");
    const command = {
      ownerUserId: context.ownerUserId,
      applicationId: context.applicationId,
      expectedRevision: context.approvedView.application.revision,
      idempotencyKey,
      current: { ...bindings, jobRevision: HASH_B },
      adapterId: "greenhouse",
      adapterVersion: "1.0.0",
    };
    const result = await store.startAttempt(command);
    expect(result.kind).toBe("approval_invalidated");
    if (result.kind === "approval_invalidated") expect(result.reasons).toEqual(["job_changed"]);
    expect(result.view.application.status).toBe("review_required");
    expect(result.view.approval).toBeNull();

    const replay = await store.startAttempt(command);
    expect(replay.kind).toBe("approval_invalidated");
    expect(replay.replayed).toBe(true);
    expect(
      await client`SELECT id FROM applications.attempts WHERE application_id = ${context.applicationId}`,
    ).toHaveLength(0);
  });

  it("expires an approval by age", async () => {
    const context = await approved();
    const before = now;
    now = new Date(now.getTime() + MAX_APPROVAL_AGE_MS + 1);
    try {
      const result = await store.startAttempt({
        ownerUserId: context.ownerUserId,
        applicationId: context.applicationId,
        expectedRevision: context.approvedView.application.revision,
        idempotencyKey: key("expired"),
        current: bindings,
        adapterId: "greenhouse",
        adapterVersion: "1.0.0",
      });
      expect(result.kind).toBe("approval_invalidated");
      if (result.kind === "approval_invalidated") {
        expect(result.reasons).toContain("approval_expired");
      }
    } finally {
      now = before;
    }
  });

  it("hands a challenge to the candidate and lets them abandon or attest", async () => {
    const context = await approved();
    const start = await started(context);
    const takeover = await store.recordResult({
      ownerUserId: context.ownerUserId,
      applicationId: context.applicationId,
      attemptId: start.attempt.id,
      idempotencyKey: key("challenge"),
      result: { kind: "challenge_required" },
    });
    expect(takeover.view.application.status).toBe("takeover");
    expect(takeover.view.currentAction).toBe("complete_manually");
    const attested = await store.reconcile({
      ownerUserId: context.ownerUserId,
      applicationId: context.applicationId,
      attemptId: start.attempt.id,
      idempotencyKey: key("attest"),
      reconciliation: {
        kind: "user_attested_submitted",
        evidence: { ...evidence, kind: "user_attested" },
      },
    });
    expect(attested.view.application.status).toBe("applied");
    expect(attested.view.attempts[0]?.evidence?.kind).toBe("user_attested");
  });

  it("returns a failed-review attempt to review and never reuses its approval", async () => {
    const context = await approved();
    const start = await started(context);
    await store.dispatchAttempt({
      current: bindings,
      ownerUserId: context.ownerUserId,
      applicationId: context.applicationId,
      attemptId: start.attempt.id,
    });
    const rejected = await store.recordResult({
      ownerUserId: context.ownerUserId,
      applicationId: context.applicationId,
      attemptId: start.attempt.id,
      idempotencyKey: key("rejected"),
      result: { kind: "validation_rejected" },
    });
    expect(rejected.view.application.status).toBe("review_required");
    expect(rejected.view.approval).toBeNull();
  });

  it("cancels only before submission and lists owner-scoped current actions", async () => {
    const context = await prepared();
    const cancelled = await store.cancel({
      ownerUserId: context.ownerUserId,
      applicationId: context.applicationId,
      expectedRevision: context.packeted.view.application.revision,
      idempotencyKey: key("cancel"),
    });
    expect(cancelled.view.application.status).toBe("cancelled");
    const list = await store.listApplications(context.ownerUserId);
    expect(list.items.map((item) => item.currentAction)).toEqual(["none"]);
    // A cancelled application does not block starting again for the same job.
    const again = await createFixtureApplication(store, client, {
      ownerUserId: context.ownerUserId,
      canonicalJobId: cancelled.view.application.canonicalJobId,
      idempotencyKey: key("again"),
    });
    expect(again.view.application.status).toBe("preparing");
  });

  it("rejects history kinds that describe hiring outcomes at the database", async () => {
    const context = await prepared();
    await expect(
      client`
        INSERT INTO applications.history
          (id, application_id, owner_user_id, seq, kind, to_status, occurred_at)
        VALUES (${uuidv7()}, ${context.applicationId}, ${context.ownerUserId}, 99,
          'interview_scheduled', 'applied', now())
      `,
    ).rejects.toThrow(/history_kind_check/);
    await expect(
      client`
        INSERT INTO applications.outbox
          (id, application_id, owner_user_id, application_revision, event_type, subject, payload,
           occurred_at, available_at)
        VALUES (${uuidv7()}, ${context.applicationId}, ${context.ownerUserId}, 99,
          'application.offer_received.v1', ${`application/${context.applicationId}`},
          '{}'::jsonb, now(), now())
      `,
    ).rejects.toThrow(/outbox_event_type_check/);
  });

  describe("manual submission (D3-018)", () => {
    async function approvedManual() {
      const ownerUserId = uuidv7();
      const created = await createFixtureApplication(store, client, {
        ownerUserId,
        canonicalJobId: uuidv7(),
        idempotencyKey: key("create"),
      });
      const packeted = await store.createPacket({
        ownerUserId,
        applicationId: created.view.application.id,
        expectedRevision: created.view.application.revision,
        idempotencyKey: key("packet"),
        packet: {
          jobRevision: HASH_A,
          form: null,
          fields: [proposal()],
          artifactHashes: { resume: HASH_C },
        },
      });
      const packet = packeted.view.currentPacket;
      if (!packet) throw new Error("packet expected");
      const manualCurrent = { jobRevision: HASH_A, formHash: null, resumeHash: HASH_C };
      const approvedResult = await store.approve({
        ownerUserId,
        applicationId: created.view.application.id,
        expectedRevision: packeted.view.application.revision,
        idempotencyKey: key("approve"),
        request: { packetHash: packet.packetHash, consentId: uuidv7(), acknowledgedFieldKeys: [] },
        current: manualCurrent,
      });
      return {
        ownerUserId,
        applicationId: created.view.application.id,
        manualCurrent,
        approvedView: approvedResult.view,
      };
    }

    it("starts an attempt already taken over, with no dispatch, and ends at applied through the existing reconciliation route", async () => {
      const context = await approvedManual();
      const start = await store.startAttempt({
        ownerUserId: context.ownerUserId,
        applicationId: context.applicationId,
        expectedRevision: context.approvedView.application.revision,
        idempotencyKey: key("manual-start"),
        current: context.manualCurrent,
        adapterId: "manual",
        adapterVersion: "none",
        manual: true,
      });
      expect(start.kind).toBe("started");
      if (start.kind !== "started") throw new Error("started expected");
      expect(start.attempt.status).toBe("taken_over");
      expect(start.attempt.dispatchedAt).toBeUndefined();
      expect(start.view.application.status).toBe("takeover");
      expect(start.view.currentAction).toBe("complete_manually");

      // Dispatch is illegal: a manual attempt never goes through the automated dispatch step.
      await expect(
        store.dispatchAttempt({
          current: bindings,
          ownerUserId: context.ownerUserId,
          applicationId: context.applicationId,
          attemptId: start.attempt.id,
        }),
      ).rejects.toMatchObject({ code: "ILLEGAL_ATTEMPT_TRANSITION" });

      const reconciled = await store.reconcile({
        ownerUserId: context.ownerUserId,
        applicationId: context.applicationId,
        attemptId: start.attempt.id,
        idempotencyKey: key("manual-reconcile"),
        reconciliation: {
          kind: "user_attested_submitted",
          evidence: {
            kind: "user_attested",
            observedAt: now,
            fingerprintSha256: HASH_A,
          },
        },
      });
      expect(reconciled.view.application.status).toBe("applied");
      const manualAttempt = reconciled.view.attempts.find((a) => a.id === start.attempt.id);
      expect(manualAttempt).toMatchObject({ adapterId: "manual", status: "confirmed" });
    });

    it("lets the candidate attest a manual attempt was not submitted, returning to approved for a retry", async () => {
      const context = await approvedManual();
      const start = await store.startAttempt({
        ownerUserId: context.ownerUserId,
        applicationId: context.applicationId,
        expectedRevision: context.approvedView.application.revision,
        idempotencyKey: key("manual-start"),
        current: context.manualCurrent,
        adapterId: "manual",
        adapterVersion: "none",
        manual: true,
      });
      if (start.kind !== "started") throw new Error("started expected");

      await expect(
        store.reconcile({
          ownerUserId: context.ownerUserId,
          applicationId: context.applicationId,
          attemptId: start.attempt.id,
          idempotencyKey: key("manual-reconcile-refused"),
          reconciliation: { kind: "user_attested_not_submitted", acknowledgesDuplicateRisk: false },
        }),
      ).rejects.toMatchObject({ code: "RECONCILIATION_REFUSED" });

      const notSubmitted = await store.reconcile({
        ownerUserId: context.ownerUserId,
        applicationId: context.applicationId,
        attemptId: start.attempt.id,
        idempotencyKey: key("manual-reconcile-not-submitted"),
        reconciliation: { kind: "user_attested_not_submitted", acknowledgesDuplicateRisk: true },
      });
      expect(notSubmitted.view.application.status).toBe("approved");

      const retry = await store.startAttempt({
        ownerUserId: context.ownerUserId,
        applicationId: context.applicationId,
        expectedRevision: notSubmitted.view.application.revision,
        idempotencyKey: key("manual-retry"),
        current: context.manualCurrent,
        adapterId: "manual",
        adapterVersion: "none",
        manual: true,
      });
      expect(retry.kind).toBe("started");
      if (retry.kind === "started") expect(retry.attempt.sequence).toBe(2);
    });

    it("allows exactly one manual attempt when concurrent starts race", async () => {
      const context = await approvedManual();
      const raced = await Promise.allSettled(
        Array.from({ length: 8 }, (_, index) =>
          store.startAttempt({
            ownerUserId: context.ownerUserId,
            applicationId: context.applicationId,
            expectedRevision: context.approvedView.application.revision,
            idempotencyKey: key(`manual-race-${index}`),
            current: context.manualCurrent,
            adapterId: "manual",
            adapterVersion: "none",
            manual: true,
          }),
        ),
      );
      const accepted = raced.filter(
        (
          result,
        ): result is PromiseFulfilledResult<Awaited<ReturnType<typeof store.startAttempt>>> =>
          result.status === "fulfilled",
      );
      expect(accepted).toHaveLength(1);
      expect(accepted[0]?.value.kind).toBe("started");
      expect(accepted[0]?.value.view.attempts).toHaveLength(1);
      expect(raced.filter((result) => result.status === "rejected")).toHaveLength(7);
    });

    it("invalidates approval instead of starting manually when the packet was bound to an observed form", async () => {
      const context = await approved(); // the shared fixture always binds a form
      // The candidate now tries to submit manually even though the extension prepared this packet;
      // no form is observed here, so it is correctly treated as a changed binding.
      const manualCurrent = { ...bindings, formHash: null };
      const result = await store.startAttempt({
        ownerUserId: context.ownerUserId,
        applicationId: context.applicationId,
        expectedRevision: context.approvedView.application.revision,
        idempotencyKey: key("manual-mismatched-form"),
        current: manualCurrent,
        adapterId: "manual",
        adapterVersion: "none",
        manual: true,
      });
      expect(result.kind).toBe("approval_invalidated");
      if (result.kind === "approval_invalidated") {
        expect(result.reasons).toContain("form_changed");
      }
    });

    it("is idempotent: replaying the same manual start key returns the identical attempt, not a new one", async () => {
      const context = await approvedManual();
      const command = {
        ownerUserId: context.ownerUserId,
        applicationId: context.applicationId,
        expectedRevision: context.approvedView.application.revision,
        idempotencyKey: key("manual-replay"),
        current: context.manualCurrent,
        adapterId: "manual",
        adapterVersion: "none",
        manual: true,
      };
      const first = await store.startAttempt(command);
      const replay = await store.startAttempt(command);
      if (first.kind !== "started" || replay.kind !== "started") {
        throw new Error("started expected");
      }
      expect(replay.attempt.id).toBe(first.attempt.id);
      expect(replay.view.attempts).toHaveLength(1);
    });
  });

  describe("recording a submission that already happened (ADR-077)", () => {
    const attested: ConfirmationEvidence = {
      kind: "user_attested",
      observedAt: new Date("2026-09-18T12:00:05.000Z"),
      fingerprintSha256: HASH_A,
    };
    const goneJob = { ...bindings, jobRevision: "f".repeat(64), formHash: null };

    function recordOf(context: Awaited<ReturnType<typeof approved>>) {
      return {
        ownerUserId: context.ownerUserId,
        applicationId: context.applicationId,
        expectedRevision: context.approvedView.application.revision,
        idempotencyKey: key("record"),
        evidence: attested,
      };
    }

    async function expectUntouched(context: Awaited<ReturnType<typeof approved>>) {
      const view = await store.getApplication(context.ownerUserId, context.applicationId);
      expect(view.application).toEqual(context.approvedView.application);
      expect(view.approval).toEqual(context.approvedView.approval);
      expect(view.attempts).toHaveLength(0);
    }

    it("goes straight to applied for a gone job, bound to the approved packet and approval", async () => {
      const context = await approved();
      const { view, replayed } = await store.recordSubmission({
        ...recordOf(context),
        current: goneJob,
      });
      expect(replayed).toBe(false);
      expect(view.application.status).toBe("applied");
      expect(view.attempts).toHaveLength(1);
      expect(view.attempts[0]).toMatchObject({
        status: "confirmed",
        adapterId: "manual",
        packetHash: context.approvedView.currentPacket?.packetHash,
        approvalId: context.approvedView.approval?.id,
        evidence: { kind: "user_attested", fingerprintSha256: HASH_A },
      });
      expect(view.attempts[0]?.dispatchedAt).toBeUndefined();
      const history = await store.getHistory(context.ownerUserId, context.applicationId, {
        limit: 50,
      });
      expect(
        history.entries.slice(-3).map(({ kind, reasonCode }) => [kind, reasonCode ?? null]),
      ).toEqual([
        ["attempt_started", "job_changed"],
        ["takeover_requested", null],
        ["submission_confirmed", null],
      ]);
      const events = await client<{ event_type: string }[]>`
        SELECT event_type FROM applications.outbox
        WHERE application_id = ${context.applicationId} AND event_type = 'application.applied.v1'`;
      expect(events).toHaveLength(1);
    });

    it("records an expired approval without other bindings, and never lets it start one", async () => {
      const context = await approved();
      const other = await approved();
      const before = now;
      now = new Date(now.getTime() + MAX_APPROVAL_AGE_MS + 1);
      try {
        const { view } = await store.recordSubmission(recordOf(context));
        expect(view.application.status).toBe("applied");
        expect(view.attempts).toMatchObject([{ status: "confirmed" }]);
        const start = await store.startAttempt({
          ownerUserId: other.ownerUserId,
          applicationId: other.applicationId,
          expectedRevision: other.approvedView.application.revision,
          idempotencyKey: key("expired-start"),
          current: bindings,
          adapterId: "greenhouse",
          adapterVersion: "1.0.0",
        });
        expect(start.kind).toBe("approval_invalidated");
        expect(start.view.attempts).toHaveLength(0);
      } finally {
        now = before;
      }
    });

    it("refuses and changes nothing while the approval is good or only the form was not checked", async () => {
      const context = await approved();
      for (const current of [bindings, { ...bindings, formHash: null }, undefined]) {
        await expect(
          store.recordSubmission({ ...recordOf(context), ...(current ? { current } : {}) }),
        ).rejects.toMatchObject({ code: "APPROVAL_STILL_VALID" });
      }
      await expectUntouched(context);
    });

    it("replays a repeated answer, and refuses a different or later one", async () => {
      const context = await approved();
      const command = { ...recordOf(context), current: goneJob };
      const first = await store.recordSubmission(command);
      // The live bindings may have moved before the retry; they are not part of the request.
      const { current: _current, ...withoutBindings } = command;
      const same = await store.recordSubmission(withoutBindings);
      expect(same.replayed).toBe(true);
      expect(same.view).toEqual(first.view);
      await expect(
        store.recordSubmission({
          ...command,
          evidence: { ...attested, fingerprintSha256: HASH_B },
        }),
      ).rejects.toMatchObject({ name: "ApplicationIdempotencyConflictError" });
      await expect(store.recordSubmission(recordOf(context))).rejects.toMatchObject({
        name: "ApplicationRevisionConflictError",
      });
      await expect(
        store.recordSubmission({
          ...command,
          expectedRevision: first.view.application.revision,
          idempotencyKey: key("record-again"),
        }),
      ).rejects.toMatchObject({ code: "NOT_APPROVED" });
      const view = await store.getApplication(context.ownerUserId, context.applicationId);
      expect(view.attempts).toHaveLength(1);
    });

    it("keeps one record when two answers race, and blocks another application for the job", async () => {
      const context = await approved();
      const results = await Promise.allSettled(
        [0, 1, 2, 3].map(() => store.recordSubmission({ ...recordOf(context), current: goneJob })),
      );
      expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
      const view = await store.getApplication(context.ownerUserId, context.applicationId);
      expect(view.attempts).toHaveLength(1);
      await expect(
        store.createApplication({
          ownerUserId: context.ownerUserId,
          canonicalJobId: view.application.canonicalJobId,
          idempotencyKey: key("duplicate"),
        }),
      ).rejects.toMatchObject({ name: "ApplicationAlreadyExistsError" });
    });

    it("refuses an application that is being sent, and another person's", async () => {
      const context = await approved();
      await expect(
        store.recordSubmission({ ...recordOf(context), ownerUserId: uuidv7(), current: goneJob }),
      ).rejects.toMatchObject({ name: "ApplicationNotFoundError" });
      await expectUntouched(context);
      const started = await store.startAttempt({
        ownerUserId: context.ownerUserId,
        applicationId: context.applicationId,
        expectedRevision: context.approvedView.application.revision,
        idempotencyKey: key("live-run"),
        current: bindings,
        adapterId: "greenhouse",
        adapterVersion: "1.0.0",
      });
      await expect(
        store.recordSubmission({
          ...recordOf(context),
          expectedRevision: started.view.application.revision,
          current: goneJob,
        }),
      ).rejects.toMatchObject({ code: "NOT_APPROVED" });
    });
  });
});
