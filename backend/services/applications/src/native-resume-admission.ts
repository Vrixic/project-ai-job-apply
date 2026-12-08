import type { NativeMaterialAdmissionQuery } from "./native-material-admission.js";

/** Scalar original intent only. No packet values, provider consent or generation authority. */
export interface NativeResumePreparationScope {
  ownerUserId: string;
  applicationId: string;
  canonicalJobId: string;
  expectedRevision: number;
  packetId: string;
  packetHash: string;
  jobRevision: string;
}
const keys = [
  "ownerUserId",
  "applicationId",
  "canonicalJobId",
  "expectedRevision",
  "packetId",
  "packetHash",
  "jobRevision",
] as const;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const hash = /^[a-f0-9]{64}$/u;
/** `reason` is a fixed condition name only: never values, identifiers or content. */
const unavailable = (reason?: string) =>
  Object.assign(Error("NativeResumeAdmissionUnavailable"), reason ? { reason } : {});

/** Execute on Documents' SAME reservation/completion transaction. Locks remain with its caller.
 * Current canonical job/source proof and original task/generation binding are separate owners. */
export async function lockNativeResumePreparationAdmission(
  input: NativeResumePreparationScope,
  query: NativeMaterialAdmissionQuery,
  enabled: () => boolean = () => false,
): Promise<void> {
  try {
    if (
      !enabled() ||
      !input ||
      Object.getPrototypeOf(input) !== Object.prototype ||
      Reflect.ownKeys(input).length !== keys.length
    )
      throw unavailable();
    for (const key of keys) {
      const d = Object.getOwnPropertyDescriptor(input, key);
      if (!d?.enumerable || !("value" in d)) throw unavailable();
    }
    const fixed = Object.freeze({ ...input });
    if (
      ![fixed.ownerUserId, fixed.applicationId, fixed.canonicalJobId, fixed.packetId].every(
        (value) => typeof value === "string" && uuid.test(value),
      ) ||
      !Number.isSafeInteger(fixed.expectedRevision) ||
      fixed.expectedRevision < 1 ||
      ![fixed.packetHash, fixed.jobRevision].every(
        (value) => typeof value === "string" && hash.test(value),
      )
    )
      throw unavailable();
    await query`SELECT identity.require_active_candidate(${fixed.ownerUserId}::uuid)`;
    if (!enabled()) throw unavailable();
    await query`SELECT pg_advisory_xact_lock_shared(hashtextextended(${`native-material-withdrawal:${fixed.ownerUserId}`},0))`;
    const [row] = await query<Array<{ admitted: number }>>`
      SELECT 1 AS admitted FROM applications.applications a
      JOIN applications.packets p ON p.id=a.current_packet_id
        AND p.application_id=a.id AND p.owner_user_id=a.owner_user_id
      WHERE a.id=${fixed.applicationId} AND a.owner_user_id=${fixed.ownerUserId}
        AND a.canonical_job_id=${fixed.canonicalJobId} AND a.revision=${fixed.expectedRevision}
        AND a.status='review_required' AND p.id=${fixed.packetId}
      AND NOT EXISTS (SELECT 1 FROM applications.native_material_withdrawals w
        WHERE w.owner_user_id=${fixed.ownerUserId} AND w.requested_at >= p.created_at)
        AND p.packet_hash=${fixed.packetHash} AND p.job_revision=${fixed.jobRevision}
      FOR UPDATE OF a FOR SHARE OF p`;
    if (enabled() && row?.admitted !== 1) {
      // Read-only: name the first condition that refused, for the dispatcher's failure log.
      const [why] = await query<Array<{ reason: string }>>`
        SELECT CASE
          WHEN a.id IS NULL THEN 'application_missing'
          WHEN a.canonical_job_id<>${fixed.canonicalJobId} THEN 'application_job'
          WHEN a.revision<>${fixed.expectedRevision} THEN 'application_revision'
          WHEN a.status<>'review_required' THEN 'application_status'
          WHEN p.id IS NULL OR p.id<>${fixed.packetId} THEN 'application_packet'
          WHEN EXISTS (SELECT 1 FROM applications.native_material_withdrawals w
            WHERE w.owner_user_id=${fixed.ownerUserId} AND w.requested_at >= p.created_at) THEN 'application_withdrawn'
          WHEN p.packet_hash<>${fixed.packetHash} THEN 'application_packet_hash'
          WHEN p.job_revision<>${fixed.jobRevision} THEN 'application_job_revision'
          ELSE 'application_other' END AS reason
        FROM (SELECT 1) one
        LEFT JOIN applications.applications a ON a.id=${fixed.applicationId} AND a.owner_user_id=${fixed.ownerUserId}
        LEFT JOIN applications.packets p ON p.id=a.current_packet_id
          AND p.application_id=a.id AND p.owner_user_id=a.owner_user_id`;
      throw unavailable(why?.reason);
    }
    if (!enabled() || row?.admitted !== 1) throw unavailable();
  } catch (error) {
    const reason = (error as { reason?: unknown } | null)?.reason;
    throw unavailable(
      typeof reason === "string" && /^[a-z_]{1,40}$/u.test(reason) ? reason : "application_other",
    );
  }
}
