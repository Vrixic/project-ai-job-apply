import type postgres from "postgres";
import { v7 as uuidv7 } from "uuid";
import type { CoverLetterWorkReference } from "./cover-letter-work-store.js";
import { type NativeEvidenceBinding, nativeEvidenceBinding } from "./native-evidence-binding.js";
import {
  type NativeTaskAllocation,
  type NativeTaskRetirementReceipt,
  nativeTaskAllocationRegion,
  nativeTaskDeploymentRegion,
} from "./native-task-allocation.js";

export interface NativeMaterialIntent {
  allocationId: string;
  ownerUserId: string;
  applicationId: string;
  generationId: string;
  epochId: string;
  state: "pending" | "bound" | "retired" | "abandoned";
  allocation: NativeTaskAllocation | null;
}
export type NativeMaterialLaunchScope = Pick<
  NativeMaterialIntent,
  "allocationId" | "ownerUserId" | "applicationId" | "generationId" | "epochId"
>;
export interface NativeMaterialLaunchRecord {
  intent: NativeMaterialIntent;
  original: CoverLetterWorkReference;
  deployment: Pick<NativeTaskAllocation, "clusterArn" | "taskDefinitionArn" | "containerName">;
  configurationSha256: string | null;
  claimedAtEpochMs: number | null;
}
export type NativeRegistryAdmissionQuery = <Rows extends Record<string, unknown>[]>(
  parts: TemplateStringsArray,
  ...values: unknown[]
) => Promise<Rows>;
export type NativeRegistryApplicationAdmission = (
  owner: string,
  application: string,
  query: NativeRegistryAdmissionQuery,
) => Promise<void>;

interface Row {
  id: string;
  user_id: string;
  application_id: string;
  document_id: string;
  epoch_id: string;
  work_id: string;
  request_sha256: string;
  cluster_arn: string;
  task_definition_arn: string;
  container_name: string;
  task_arn: string | null;
  state: NativeMaterialIntent["state"];
  stopped_at_ms: string | null;
  observed_at_ms: string | null;
  launch_claimed_at: Date | null;
  launch_configuration_sha256: string | null;
  launch_refusal_request_id: string | null;
}
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const unavailable = () => Error("NativeMaterialRegistryUnavailable");
const validScope = (owner: string, app: string) => uuid.test(owner) && uuid.test(app);

function intent(row: Row): NativeMaterialIntent {
  const allocation =
    row.task_arn === null
      ? null
      : {
          allocationId: row.id,
          ownerUserId: row.user_id,
          applicationId: row.application_id,
          generationId: row.document_id,
          clusterArn: row.cluster_arn,
          taskArn: row.task_arn,
          taskDefinitionArn: row.task_definition_arn,
          containerName: row.container_name,
        };
  if (allocation) nativeTaskAllocationRegion(allocation);
  return Object.freeze({
    allocationId: row.id,
    ownerUserId: row.user_id,
    applicationId: row.application_id,
    generationId: row.document_id,
    epochId: row.epoch_id,
    state: row.state,
    allocation: allocation ? Object.freeze(allocation) : null,
  });
}

function launchRecord(row: Row): NativeMaterialLaunchRecord {
  return Object.freeze({
    intent: intent(row),
    original: Object.freeze({
      id: row.work_id,
      documentId: row.document_id,
      purpose: "provider_dispatch" as const,
      requestSha256: row.request_sha256,
    }),
    deployment: Object.freeze({
      clusterArn: row.cluster_arn,
      taskDefinitionArn: row.task_definition_arn,
      containerName: row.container_name,
    }),
    configurationSha256: row.launch_configuration_sha256,
    claimedAtEpochMs: row.launch_claimed_at?.getTime() ?? null,
  });
}

/** Documents-owned launch ledger. Pending launch intent is durable BEFORE RunTask; an unknown
 * launch ACK cannot become absence. This store has no RunTask, model, body or settlement port.
 * Private authenticated launcher/observer composition and IAM are still required before use. */
export class PostgresNativeMaterialRegistry {
  constructor(
    private readonly sql: postgres.Sql,
    private readonly enabled: () => boolean = () => false,
    private readonly applicationAdmission?: NativeRegistryApplicationAdmission,
    private readonly preparationAdmission?: (
      owner: string,
      application: string,
      generation: string,
      query: NativeRegistryAdmissionQuery,
    ) => Promise<void>,
  ) {}

  private check() {
    if (!this.enabled()) throw unavailable();
  }

  /**
   * The epoch a fresh explicit preparation names; this grants no launch. A sealed head is rotated at
   * reserve. An open head is named only when the cover letter may join it beside the application's
   * ready resume (ADR-059 amendment 2026-12-09, "resume and cover letter together"), or, when every
   * task of it has positively settled, after this explicit request seals it, as a resume request
   * already does. Any other open head is refused.
   */
  async readPreviousEpoch(owner: string, app: string): Promise<string | null> {
    return this.guarded(async () => {
      if (!validScope(owner, app)) throw unavailable();
      return this.sql.begin(async (tx) => {
        await tx`SELECT identity.require_active_candidate(${owner}::uuid)`;
        await this.lock(tx, owner, app);
        const [head] = await tx<Array<{ epoch_id: string; sealed_at: Date | null }>>`
          SELECT epoch_id, sealed_at FROM documents.native_material_admission
          WHERE user_id=${owner} AND application_id=${app} FOR UPDATE`;
        this.check();
        if (!head) return null;
        if (!uuid.test(head.epoch_id)) throw unavailable();
        if (head.sealed_at) return head.epoch_id;
        if (await this.joinable(tx, owner, app, head.epoch_id)) return head.epoch_id;
        const [settled] = await tx<Array<{ settled: boolean }>>`SELECT (EXISTS (
            SELECT 1 FROM documents.native_resume_generations WHERE user_id=${owner} AND application_id=${app}
              AND epoch_id=${head.epoch_id} AND state IN ('retired','abandoned','launch_rejected')
          ) OR EXISTS (
            SELECT 1 FROM documents.native_material_allocations WHERE user_id=${owner} AND application_id=${app}
              AND epoch_id=${head.epoch_id} AND state='retired'
          )) AND NOT EXISTS (
            SELECT 1 FROM documents.native_resume_generations WHERE user_id=${owner} AND application_id=${app}
              AND state NOT IN ('retired','abandoned','launch_rejected')
          ) AND NOT EXISTS (
            SELECT 1 FROM documents.native_material_allocations WHERE user_id=${owner} AND application_id=${app}
              AND state NOT IN ('retired','abandoned')
          ) AS settled`;
        if (!settled?.settled) throw unavailable();
        await tx`UPDATE documents.native_material_admission SET sealed_at=t.at,minimum_work_issued_at=t.at
          FROM (SELECT clock_timestamp() AS at) t
          WHERE user_id=${owner} AND application_id=${app} AND epoch_id=${head.epoch_id} AND sealed_at IS NULL`;
        this.check();
        return head.epoch_id;
      });
    });
  }

  /**
   * Whether a cover letter may join this open epoch: its resume is bound (its task launched) and no
   * other cover-letter task of the application is unretired. An earlier attempt beside the same
   * resume that is retired or abandoned does not stop a second one (decision 33). Read under the
   * application lock.
   */
  private async joinable(
    tx: postgres.TransactionSql,
    owner: string,
    app: string,
    epochId: string,
  ): Promise<boolean> {
    const [row] = await tx<Array<{ joinable: boolean }>>`SELECT EXISTS (
        SELECT 1 FROM documents.native_resume_generations WHERE user_id=${owner} AND application_id=${app}
          AND epoch_id=${epochId} AND state='bound'
      ) AND NOT EXISTS (
        SELECT 1 FROM documents.native_resume_generations WHERE user_id=${owner} AND application_id=${app}
          AND state NOT IN ('retired','abandoned','launch_rejected') AND (epoch_id<>${epochId} OR state<>'bound')
      ) AND NOT EXISTS (
        SELECT 1 FROM documents.native_material_allocations WHERE user_id=${owner} AND application_id=${app}
          AND state NOT IN ('retired','abandoned')
      ) AS joinable`;
    this.check();
    return row?.joinable === true;
  }
  private async guarded<T>(run: () => Promise<T>): Promise<T> {
    try {
      this.check();
      return await run();
    } catch {
      throw unavailable();
    }
  }
  private async lock(tx: postgres.TransactionSql, owner: string, app: string) {
    // All admission/seal/bind/receipt operations share this exact lock; never hold it over AWS.
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`native-material:${owner}:${app}`}, 0))`;
    this.check();
  }

  private launchScope(scope: NativeMaterialLaunchScope) {
    const keys = ["allocationId", "ownerUserId", "applicationId", "generationId", "epochId"];
    if (
      Object.keys(scope).length !== keys.length ||
      Object.keys(scope).some((key) => !keys.includes(key)) ||
      !keys.every((key) => uuid.test(scope[key as keyof NativeMaterialLaunchScope]))
    )
      throw unavailable();
    return Object.freeze(structuredClone(scope));
  }

  /** Consumes one durable launch attempt BEFORE AWS. Never clears/reissues authority on error,
   * process crash, expiry, missing task or lost ACK. Replay of a pending claim is NOT a launch. */
  async claimLaunch(
    scope: NativeMaterialLaunchScope,
    configurationSha256: string,
  ): Promise<{
    claimed: boolean;
    record: NativeMaterialLaunchRecord;
  }> {
    return this.guarded(async () => {
      const fixed = this.launchScope(scope);
      if (!/^[a-f0-9]{64}$/u.test(configurationSha256) || !this.applicationAdmission)
        throw unavailable();
      return this.sql.begin(async (tx) => {
        await tx`SELECT identity.require_active_candidate(${fixed.ownerUserId}::uuid)`;
        await this.applicationAdmission?.(
          fixed.ownerUserId,
          fixed.applicationId,
          async <Rows extends Record<string, unknown>[]>(
            parts: TemplateStringsArray,
            ...values: unknown[]
          ) => await tx<Rows>(parts, ...(values as postgres.ParameterOrFragment<never>[])),
        );
        await this.lock(tx, fixed.ownerUserId, fixed.applicationId);
        const [row] = await tx<Row[]>`SELECT * FROM documents.native_material_allocations
          WHERE id = ${fixed.allocationId} AND user_id = ${fixed.ownerUserId}
            AND application_id = ${fixed.applicationId} AND document_id = ${fixed.generationId}
            AND epoch_id = ${fixed.epochId} FOR UPDATE`;
        if (!row || row.state === "retired" || row.state === "abandoned") throw unavailable();
        if (row.launch_claimed_at) {
          if (row.launch_configuration_sha256 !== configurationSha256) throw unavailable();
          this.check();
          return { claimed: false, record: launchRecord(row) };
        }
        if (row.state !== "pending") throw unavailable();
        await this.preparationAdmission?.(
          fixed.ownerUserId,
          fixed.applicationId,
          fixed.generationId,
          async <Rows extends Record<string, unknown>[]>(
            parts: TemplateStringsArray,
            ...values: unknown[]
          ) => await tx<Rows>(parts, ...(values as postgres.ParameterOrFragment<never>[])),
        );
        this.check();
        const [claimed] = await tx<Row[]>`UPDATE documents.native_material_allocations
          SET launch_claimed_at = clock_timestamp(), launch_configuration_sha256 = ${configurationSha256}
          WHERE id = ${row.id} RETURNING *`;
        this.check();
        if (!claimed) throw unavailable();
        return { claimed: true, record: launchRecord(claimed) };
      });
    });
  }

  /** Positive launch recovery may read after sealing/quarantine; it grants no new work or launch. */
  /**
   * Settle a claimed launch that Amazon ECS refused, so no task exists for it (ADR-059 decision 31).
   * The row keeps the refusing request's id and becomes abandoned; the same id may be recorded again,
   * any other is refused. `minimumClaimAgeMs` is for the operator path (decision 32): the claim must
   * be older than any task could live. Never binds, stops or retires a task.
   */
  async recordLaunchRefusal(
    scope: NativeMaterialLaunchScope,
    configurationSha256: string,
    requestId: string,
    minimumClaimAgeMs = 0,
  ): Promise<void> {
    return this.guarded(async () => {
      const fixed = this.launchScope(scope);
      if (
        !/^[a-f0-9]{64}$/u.test(configurationSha256) ||
        typeof requestId !== "string" ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(requestId) ||
        !Number.isSafeInteger(minimumClaimAgeMs) ||
        minimumClaimAgeMs < 0 ||
        minimumClaimAgeMs > 86_400_000
      )
        throw unavailable();
      await this.sql.begin(async (tx) => {
        await this.lock(tx, fixed.ownerUserId, fixed.applicationId);
        const [row] = await tx<Row[]>`SELECT * FROM documents.native_material_allocations
          WHERE id = ${fixed.allocationId} AND user_id = ${fixed.ownerUserId}
            AND application_id = ${fixed.applicationId} AND document_id = ${fixed.generationId}
            AND epoch_id = ${fixed.epochId} FOR UPDATE`;
        if (
          !row ||
          !row.launch_claimed_at ||
          row.launch_configuration_sha256 !== configurationSha256 ||
          row.task_arn !== null
        )
          throw unavailable();
        if (row.state === "abandoned") {
          if (row.launch_refusal_request_id !== requestId) throw unavailable();
          return;
        }
        if (row.state !== "pending") throw unavailable();
        const settled = await tx`UPDATE documents.native_material_allocations
          SET state = 'abandoned', launch_refusal_request_id = ${requestId}, launch_refused_at = clock_timestamp()
          WHERE id = ${row.id}
            AND launch_claimed_at <= clock_timestamp() - make_interval(secs => ${minimumClaimAgeMs / 1000})
          RETURNING id`;
        this.check();
        if (settled.length !== 1) throw unavailable();
      });
    });
  }

  /**
   * Operator form of `recordLaunchRefusal` (decision 34): the application's one claimed launch that
   * has no task is found by application, because its allocation id never left the launcher.
   */
  async recordOperatorLaunchRefusal(
    applicationId: string,
    requestId: string,
    minimumClaimAgeMs: number,
  ): Promise<void> {
    const [row] = await this.guarded(async () => {
      if (typeof applicationId !== "string" || !uuid.test(applicationId)) throw unavailable();
      return this.sql<Row[]>`SELECT * FROM documents.native_material_allocations
        WHERE application_id = ${applicationId} AND state = 'pending'
          AND launch_claimed_at IS NOT NULL AND task_arn IS NULL`;
    });
    if (!row?.launch_configuration_sha256) throw unavailable();
    await this.recordLaunchRefusal(
      {
        allocationId: row.id,
        ownerUserId: row.user_id,
        applicationId: row.application_id,
        generationId: row.document_id,
        epochId: row.epoch_id,
      },
      row.launch_configuration_sha256,
      requestId,
      minimumClaimAgeMs,
    );
  }
  async readLaunch(
    scope: NativeMaterialLaunchScope,
    configurationSha256: string,
  ): Promise<NativeMaterialLaunchRecord> {
    return this.guarded(async () => {
      const fixed = this.launchScope(scope);
      if (!/^[a-f0-9]{64}$/u.test(configurationSha256)) throw unavailable();
      const [row] = await this.sql<Row[]>`SELECT * FROM documents.native_material_allocations
        WHERE id = ${fixed.allocationId} AND user_id = ${fixed.ownerUserId}
          AND application_id = ${fixed.applicationId} AND document_id = ${fixed.generationId}
          AND epoch_id = ${fixed.epochId}`;
      if (!row?.launch_claimed_at || row.launch_configuration_sha256 !== configurationSha256)
        throw unavailable();
      this.check();
      return launchRecord(row);
    });
  }

  /** Point-in-time owning evidence admission, separate from recovery after sealing. This
   * transaction ends before owner evidence reads; callers must recheck after their awaits.
   * It grants no work, liveness, credentials, retirement or generated-copy authority. */
  async checkEvidenceAdmission(input: NativeEvidenceBinding): Promise<void> {
    return this.guarded(async () => {
      const fixed = nativeEvidenceBinding(input);
      if (!this.applicationAdmission) throw unavailable();
      await this.sql.begin(async (tx) => {
        await tx`SELECT identity.require_active_candidate(${fixed.scope.ownerUserId}::uuid)`;
        await this.applicationAdmission?.(
          fixed.scope.ownerUserId,
          fixed.scope.applicationId,
          async <Rows extends Record<string, unknown>[]>(
            parts: TemplateStringsArray,
            ...values: unknown[]
          ) => await tx<Rows>(parts, ...(values as postgres.ParameterOrFragment<never>[])),
        );
        await this.lock(tx, fixed.scope.ownerUserId, fixed.scope.applicationId);
        const [row] = await tx`
          SELECT a.id FROM documents.native_material_allocations a
          JOIN documents.native_material_admission h ON h.user_id = a.user_id AND h.application_id = a.application_id
          JOIN documents.cover_letter_work_authorizations w ON w.id = a.work_id AND w.document_id = a.document_id AND w.user_id = a.user_id
          WHERE a.id = ${fixed.scope.allocationId} AND a.user_id = ${fixed.scope.ownerUserId}
            AND a.application_id = ${fixed.scope.applicationId} AND a.document_id = ${fixed.scope.generationId}
            AND a.epoch_id = ${fixed.scope.epochId} AND h.epoch_id = a.epoch_id AND h.sealed_at IS NULL
            AND a.state = 'bound' AND a.launch_claimed_at IS NOT NULL AND a.launch_configuration_sha256 IS NOT NULL
            AND a.task_arn = ${fixed.allocation.taskArn} AND a.cluster_arn = ${fixed.allocation.clusterArn}
            AND a.task_definition_arn = ${fixed.allocation.taskDefinitionArn} AND a.container_name = ${fixed.allocation.containerName}
            AND a.work_id = ${fixed.original.id} AND a.request_sha256 = ${fixed.original.requestSha256}
            AND w.purpose = 'provider_dispatch' AND w.request_sha256 = a.request_sha256
            AND w.state IN ('issued', 'running', 'settled') AND (w.state <> 'issued' OR w.expires_at > clock_timestamp())
          FOR UPDATE OF a, h`;
        this.check();
        if (!row) throw unavailable();
      });
    });
  }

  async admit(input: {
    ownerUserId: string;
    applicationId: string;
    original: CoverLetterWorkReference;
    previousEpochId: string | null;
    deployment: Pick<NativeTaskAllocation, "clusterArn" | "taskDefinitionArn" | "containerName">;
  }): Promise<NativeMaterialIntent> {
    return this.guarded(async () => {
      if (!this.applicationAdmission) throw unavailable();
      if (
        Object.keys(input).some(
          (key) =>
            !["ownerUserId", "applicationId", "original", "previousEpochId", "deployment"].includes(
              key,
            ),
        ) ||
        Object.keys(input.original).some(
          (key) => !["id", "documentId", "purpose", "requestSha256"].includes(key),
        ) ||
        Object.keys(input.deployment).some(
          (key) => !["clusterArn", "taskDefinitionArn", "containerName"].includes(key),
        )
      )
        throw unavailable();
      const fixed = structuredClone(input);
      if (
        !validScope(fixed.ownerUserId, fixed.applicationId) ||
        !uuid.test(fixed.original.documentId) ||
        !uuid.test(fixed.original.id) ||
        fixed.original.purpose !== "provider_dispatch" ||
        !/^[a-f0-9]{64}$/u.test(fixed.original.requestSha256) ||
        (fixed.previousEpochId !== null && !uuid.test(fixed.previousEpochId))
      )
        throw unavailable();
      return this.sql.begin(async (tx) => {
        await tx`SELECT identity.require_active_candidate(${fixed.ownerUserId}::uuid)`;
        await this.applicationAdmission?.(
          fixed.ownerUserId,
          fixed.applicationId,
          async <Rows extends Record<string, unknown>[]>(
            parts: TemplateStringsArray,
            ...values: unknown[]
          ) => await tx<Rows>(parts, ...(values as postgres.ParameterOrFragment<never>[])),
        );
        this.check();
        await this.lock(tx, fixed.ownerUserId, fixed.applicationId);
        const [head] = await tx<Array<{ epoch_id: string; sealed_at: Date | null }>>`
          SELECT epoch_id, sealed_at FROM documents.native_material_admission
          WHERE user_id = ${fixed.ownerUserId} AND application_id = ${fixed.applicationId} FOR UPDATE`;
        const [existing] = await tx<Row[]>`SELECT * FROM documents.native_material_allocations
          WHERE document_id = ${fixed.original.documentId} AND user_id = ${fixed.ownerUserId}`;
        if (existing) {
          if (
            !head ||
            head.sealed_at ||
            head.epoch_id !== existing.epoch_id ||
            existing.state === "retired" ||
            existing.state === "abandoned" ||
            existing.application_id !== fixed.applicationId ||
            existing.work_id !== fixed.original.id ||
            existing.request_sha256 !== fixed.original.requestSha256 ||
            existing.cluster_arn !== fixed.deployment.clusterArn ||
            existing.task_definition_arn !== fixed.deployment.taskDefinitionArn ||
            existing.container_name !== fixed.deployment.containerName
          )
            throw unavailable();
          if (existing.state === "pending") {
            const [fresh] = await tx<
              Array<{ id: string }>
            >`SELECT w.id FROM documents.cover_letter_work_authorizations w
              JOIN documents.cover_letters d ON d.id = w.document_id AND d.user_id = w.user_id
              WHERE w.id = ${existing.work_id} AND w.state = 'issued' AND w.document_id = ${existing.document_id}
                AND w.request_sha256 = ${existing.request_sha256} AND w.user_id = ${existing.user_id}
                AND d.status = 'pending' AND d.material_work_id IS NULL
                AND clock_timestamp() < w.expires_at AND clock_timestamp() < w.consent_expires_at FOR UPDATE OF d, w`;
            if (!fresh) throw unavailable();
          }
          this.check();
          return intent(existing);
        }
        await this.preparationAdmission?.(
          fixed.ownerUserId,
          fixed.applicationId,
          fixed.original.documentId,
          async <Rows extends Record<string, unknown>[]>(
            parts: TemplateStringsArray,
            ...values: unknown[]
          ) => await tx<Rows>(parts, ...(values as postgres.ParameterOrFragment<never>[])),
        );
        this.check();
        const [grant] = await tx<Array<{ fresh: boolean }>>`SELECT
          (h.minimum_work_issued_at IS NULL OR w.issued_at > h.minimum_work_issued_at) AS fresh
          FROM documents.cover_letters d JOIN documents.cover_letter_work_authorizations w ON w.document_id = d.id
          LEFT JOIN documents.native_material_admission h ON h.user_id = d.user_id AND h.application_id = d.application_id
          WHERE d.id = ${fixed.original.documentId} AND d.user_id = ${fixed.ownerUserId}
            AND d.application_id = ${fixed.applicationId} AND d.status = 'pending' AND d.material_work_id IS NULL
            AND w.id = ${fixed.original.id} AND w.user_id = d.user_id AND w.purpose = 'provider_dispatch'
            AND w.request_sha256 = ${fixed.original.requestSha256} AND w.state = 'issued'
            AND clock_timestamp() < w.expires_at AND clock_timestamp() < w.consent_expires_at
            AND NOT EXISTS (SELECT 1 FROM documents.cover_letter_work_authorizations old
              WHERE old.document_id = d.id AND old.purpose IN ('private_slots', 'final_document'))
          FOR UPDATE OF d, w`;
        if (!grant?.fresh) throw unavailable();
        let epoch = uuidv7();
        if (head && !head.sealed_at) {
          // Join the open epoch of the application's bound resume (decision 26); nothing rotates.
          if (
            fixed.previousEpochId !== head.epoch_id ||
            !(await this.joinable(tx, fixed.ownerUserId, fixed.applicationId, head.epoch_id))
          )
            throw unavailable();
          epoch = head.epoch_id;
        } else if (head) {
          if (fixed.previousEpochId !== head.epoch_id) throw unavailable();
          await tx`UPDATE documents.native_material_admission SET epoch_id = ${epoch}, sealed_at = NULL
            WHERE user_id = ${fixed.ownerUserId} AND application_id = ${fixed.applicationId}`;
        } else {
          if (fixed.previousEpochId !== null) throw unavailable();
          await tx`INSERT INTO documents.native_material_admission (user_id, application_id, epoch_id)
            VALUES (${fixed.ownerUserId}, ${fixed.applicationId}, ${epoch})`;
        }
        const id = uuidv7();
        nativeTaskDeploymentRegion(fixed.deployment);
        const [row] = await tx<Row[]>`INSERT INTO documents.native_material_allocations
          (id, user_id, application_id, epoch_id, document_id, work_id, request_sha256,
            cluster_arn, task_definition_arn, container_name)
          VALUES (${id}, ${fixed.ownerUserId}, ${fixed.applicationId}, ${epoch}, ${fixed.original.documentId},
            ${fixed.original.id}, ${fixed.original.requestSha256}, ${fixed.deployment.clusterArn},
            ${fixed.deployment.taskDefinitionArn}, ${fixed.deployment.containerName}) RETURNING *`;
        this.check();
        if (!row) throw unavailable();
        return intent(row);
      });
    });
  }

  /** Capture ONLY an actually fulfilled exact launch result. Allowed after seal, so a late
   * original ACK cannot orphan a task. A missing ACK remains pending, never retired/abandoned. */
  async bindTask(allocation: NativeTaskAllocation): Promise<NativeMaterialIntent> {
    return this.guarded(async () => {
      const fixed = structuredClone(allocation);
      nativeTaskAllocationRegion(fixed);
      return this.sql.begin(async (tx) => {
        await this.lock(tx, fixed.ownerUserId, fixed.applicationId);
        const [row] = await tx<Row[]>`SELECT * FROM documents.native_material_allocations
          WHERE id = ${fixed.allocationId} AND user_id = ${fixed.ownerUserId}
            AND application_id = ${fixed.applicationId} FOR UPDATE`;
        if (
          !row ||
          row.state === "abandoned" ||
          row.document_id !== fixed.generationId ||
          row.cluster_arn !== fixed.clusterArn ||
          row.task_definition_arn !== fixed.taskDefinitionArn ||
          row.container_name !== fixed.containerName ||
          (row.task_arn !== null && row.task_arn !== fixed.taskArn)
        )
          throw unavailable();
        if (row.state === "pending") {
          const [bound] = await tx<
            Row[]
          >`UPDATE documents.native_material_allocations SET task_arn = ${fixed.taskArn},
            state = 'bound', bound_at = clock_timestamp() WHERE id = ${row.id} RETURNING *`;
          if (!bound) throw unavailable();
          this.check();
          return intent(bound);
        }
        this.check();
        return intent(row);
      });
    });
  }

  async sealApplication(
    owner: string,
    app: string,
  ): Promise<{ epochId: string; intents: NativeMaterialIntent[] }> {
    return this.guarded(async () => {
      if (!validScope(owner, app)) throw unavailable();
      return this.sql.begin(async (tx) => {
        await this.lock(tx, owner, app);
        const [head] = await tx<
          Array<{ epoch_id: string }>
        >`WITH at AS (SELECT clock_timestamp() AS now)
          UPDATE documents.native_material_admission SET sealed_at = COALESCE(sealed_at, at.now),
            minimum_work_issued_at = COALESCE(sealed_at, at.now) FROM at
          WHERE user_id = ${owner} AND application_id = ${app} RETURNING epoch_id`;
        if (!head) throw unavailable();
        const rows = await tx<Row[]>`SELECT * FROM documents.native_material_allocations
          WHERE user_id = ${owner} AND application_id = ${app} AND state NOT IN ('retired','abandoned') ORDER BY id`;
        this.check();
        return { epochId: head.epoch_id, intents: rows.map(intent) };
      });
    });
  }

  async recordRetirement(receipt: NativeTaskRetirementReceipt): Promise<void> {
    return this.guarded(async () => {
      const keys = [
        "schemaVersion",
        "kind",
        "allocationId",
        "ownerUserId",
        "applicationId",
        "generationId",
        "clusterArn",
        "taskArn",
        "taskDefinitionArn",
        "stoppedAtEpochMs",
        "observedAtEpochMs",
      ];
      if (
        Object.keys(receipt).length !== keys.length ||
        Object.keys(receipt).some((key) => !keys.includes(key))
      )
        throw unavailable();
      const fixed = structuredClone(receipt);
      if (
        fixed.schemaVersion !== 1 ||
        fixed.kind !== "native_task_stopped" ||
        !validScope(fixed.ownerUserId, fixed.applicationId) ||
        !uuid.test(fixed.allocationId) ||
        !uuid.test(fixed.generationId) ||
        !Number.isSafeInteger(fixed.stoppedAtEpochMs) ||
        !Number.isSafeInteger(fixed.observedAtEpochMs) ||
        fixed.stoppedAtEpochMs <= 0 ||
        fixed.observedAtEpochMs < fixed.stoppedAtEpochMs
      )
        throw unavailable();
      await this.sql.begin(async (tx) => {
        await this.lock(tx, fixed.ownerUserId, fixed.applicationId);
        const [row] = await tx<Row[]>`SELECT * FROM documents.native_material_allocations
          WHERE id = ${fixed.allocationId} AND user_id = ${fixed.ownerUserId} AND application_id = ${fixed.applicationId} FOR UPDATE`;
        if (
          !row ||
          row.state === "pending" ||
          row.document_id !== fixed.generationId ||
          row.task_arn !== fixed.taskArn ||
          row.cluster_arn !== fixed.clusterArn ||
          row.task_definition_arn !== fixed.taskDefinitionArn ||
          (row.state === "retired" && Number(row.stopped_at_ms) !== fixed.stoppedAtEpochMs)
        )
          throw unavailable();
        if (row.state === "bound")
          await tx`UPDATE documents.native_material_allocations SET state = 'retired',
          stopped_at_ms = ${fixed.stoppedAtEpochMs}, observed_at_ms = ${fixed.observedAtEpochMs}
          WHERE id = ${row.id} AND ${fixed.observedAtEpochMs} <= floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint`;
        const [stored] = await tx<
          Row[]
        >`SELECT * FROM documents.native_material_allocations WHERE id = ${row.id}`;
        if (stored?.state !== "retired") throw unavailable();
        this.check();
      });
    });
  }

  async confirmApplicationDisposed(owner: string, app: string, epochId: string): Promise<boolean> {
    return this.guarded(async () => {
      if (!validScope(owner, app) || !uuid.test(epochId)) throw unavailable();
      return this.sql.begin(async (tx) => {
        await this.lock(tx, owner, app);
        const [result] = await tx<
          Array<{ complete: boolean }>
        >`SELECT (sealed_at IS NOT NULL AND epoch_id = ${epochId}
          AND NOT EXISTS (SELECT 1 FROM documents.native_material_allocations a
            WHERE a.user_id = h.user_id AND a.application_id = h.application_id AND a.state NOT IN ('retired','abandoned'))
          AND NOT EXISTS (SELECT 1 FROM documents.native_resume_generations r
            WHERE r.user_id=h.user_id AND r.application_id=h.application_id AND r.state NOT IN ('retired','abandoned','launch_rejected'))) AS complete
          FROM documents.native_material_admission h WHERE user_id = ${owner} AND application_id = ${app} FOR UPDATE`;
        this.check();
        return result?.complete === true;
      });
    });
  }
}
