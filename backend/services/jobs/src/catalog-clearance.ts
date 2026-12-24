import type postgres from "postgres";

/**
 * Empties the job catalog in development (ADR-067). A posting that a candidate's record refers to, or
 * whose own history is append-only, is delisted: it leaves search and the public pages and still opens
 * from the saved job or application. Every other posting is deleted, with its sources and history.
 *
 * This operator command reads the other owners' tables only to find which postings must stay, and to
 * prove that it changed none of their rows.
 */
export type CatalogClearanceInput = (
  | Readonly<{ action: "inspect" }>
  | Readonly<{ action: "clear"; expectedPlanSha256: string }>
) &
  // Postings that a user shared at or after this time stay in the catalog.
  Readonly<{ keepSharedSince?: Date }>;

export interface CatalogClearanceResult {
  schemaVersion: 1;
  action: "inspect" | "clear";
  /** Names the exact postings to delete and to delist. Clear refuses any other plan. */
  planSha256: string;
  postings: number;
  listedPostings: number;
  /** Postings with no candidate record and no protected history. */
  toDelete: number;
  toDelist: number;
  /** Shared since the requested time, so left as they are. */
  toLeave: number;
  referencedBySavedJobs: number;
  referencedByApplications: number;
  referencedByOtherCandidateRecords: number;
  keptForHistoryOnly: number;
  savedJobs: number;
  savedJobsThatOpen: number;
  applications: number;
  applicationsApplied: number;
  applicationsThatOpen: number;
  deleted: number;
  delisted: number;
  listedAfter: number;
}

const digestPattern = /^[a-f0-9]{64}$/u;
const prefix = "CATALOG_CLEARANCE_";
const confirmation = "keep-saved-and-applied-jobs";

function refuse(): never {
  throw new Error("CatalogClearanceRejected");
}

export function parseCatalogClearanceEnvironment(
  environment: NodeJS.ProcessEnv,
): CatalogClearanceInput {
  const allowed = new Set(
    ["ENVIRONMENT", "CONFIRMATION", "ACTION", "EXPECTED_PLAN_SHA256", "KEEP_SHARED_SINCE"].map(
      (key) => prefix + key,
    ),
  );
  if (
    Object.keys(environment).some((key) => key.startsWith(prefix) && !allowed.has(key)) ||
    environment.CATALOG_CLEARANCE_ENVIRONMENT !== "development" ||
    environment.CATALOG_CLEARANCE_CONFIRMATION !== confirmation
  )
    refuse();
  const action = environment.CATALOG_CLEARANCE_ACTION;
  const expectedPlanSha256 = environment.CATALOG_CLEARANCE_EXPECTED_PLAN_SHA256;
  const since = environment.CATALOG_CLEARANCE_KEEP_SHARED_SINCE;
  const keepSharedSince = since === undefined ? undefined : new Date(since);
  // Only the exact UTC form, so a time zone or a typing mistake cannot move the limit.
  if (
    keepSharedSince &&
    (Number.isNaN(keepSharedSince.getTime()) || keepSharedSince.toISOString() !== since)
  )
    refuse();
  const keep = keepSharedSince ? { keepSharedSince } : {};
  if (action === "inspect" && expectedPlanSha256 === undefined) return { action, ...keep };
  if (action === "clear" && expectedPlanSha256 && digestPattern.test(expectedPlanSha256))
    return { action, expectedPlanSha256, ...keep };
  return refuse();
}

/** Every posting, and why it must stay. Copies merged into one posting stay or go together. */
async function plan(transaction: postgres.TransactionSql, since?: Date): Promise<void> {
  await transaction`
    CREATE TEMPORARY TABLE clearance ON COMMIT DROP AS
    WITH saved(id) AS (
      SELECT requested_job_id FROM matching.saved_jobs
      UNION SELECT resolved_canonical_job_id_at_save FROM matching.saved_jobs
    ), applied(id) AS (
      SELECT canonical_job_id FROM applications.applications
    ), other(id) AS (
      SELECT canonical_job_id FROM matching.private_saved_page_capture_resolutions
      UNION SELECT canonical_job_id FROM documents.native_resume_generations
      UNION SELECT canonical_job_id FROM jobs.job_reports
    ), history(id) AS (
      SELECT job_id FROM jobs.source_verification_evidence
      UNION SELECT job_id FROM jobs.source_revalidation_queue
      UNION SELECT job_id FROM jobs.job_contribution_independent_verifications
        WHERE job_id IS NOT NULL
      UNION SELECT job_id FROM jobs.job_contribution_reconciliations WHERE job_id IS NOT NULL
      UNION SELECT job_id FROM jobs.moderation_cases WHERE job_id IS NOT NULL
      UNION SELECT job_id FROM jobs.moderation_events WHERE job_id IS NOT NULL
      UNION SELECT job_id FROM jobs.job_moderation_blocks
      UNION SELECT canonical_job_id FROM jobs.job_report_retention_totals
      UNION SELECT job_id FROM jobs.duplicate_resolution_events
      UNION SELECT candidate_job_id FROM jobs.duplicate_resolution_events
      -- Deleting a blocked posting would let its source bring it back.
      UNION SELECT id FROM jobs.canonical_jobs WHERE status = 'blocked'
    ), shared(id) AS (
      -- The verification names the posting only when it already existed; else the publication does.
      SELECT link.job_id FROM (
        SELECT contribution_id, job_id FROM jobs.job_contribution_independent_verifications
        UNION SELECT contribution_id, job_id FROM jobs.job_contribution_reconciliations
      ) AS link
      INNER JOIN jobs.job_contributions AS contribution ON contribution.id = link.contribution_id
      WHERE link.job_id IS NOT NULL
        AND contribution.created_at >= ${since?.toISOString() ?? "infinity"}::text::timestamptz
    )
    SELECT job.id,
      job.id IN (SELECT id FROM shared) AS shared,
      job.id IN (SELECT id FROM saved) AS saved,
      job.id IN (SELECT id FROM applied) AS applied,
      job.id IN (SELECT id FROM other) AS other,
      job.id IN (SELECT id FROM history) AS history
    FROM jobs.canonical_jobs AS job
  `;
}

const listed = (transaction: postgres.TransactionSql) => transaction`
  job.status = 'active' AND job.delisted_at IS NULL AND job.expires_at > transaction_timestamp()
  AND job.description IS NOT NULL`;

/** What the candidates' records are and which of them open, as counts and one digest. */
async function candidateRecords(transaction: postgres.TransactionSql) {
  const [row] = await transaction<
    {
      savedJobs: number;
      savedJobsThatOpen: number;
      applications: number;
      applicationsApplied: number;
      applicationsThatOpen: number;
      digest: string;
    }[]
  >`
    WITH RECURSIVE resolution(requested_id, id, path) AS (
      SELECT requested.id, requested.id, ARRAY[requested.id] FROM (
        SELECT requested_job_id AS id FROM matching.saved_jobs
        UNION SELECT canonical_job_id FROM applications.applications
      ) AS requested
      UNION ALL
      SELECT resolution.requested_id, duplicate.canonical_job_id,
        resolution.path || duplicate.canonical_job_id
      FROM resolution
      INNER JOIN jobs.duplicate_candidates AS duplicate ON duplicate.resolution = 'exact'
        AND CASE WHEN duplicate.canonical_job_id = duplicate.job_id
          THEN duplicate.candidate_job_id ELSE duplicate.job_id END = resolution.id
      WHERE NOT duplicate.canonical_job_id = ANY(resolution.path)
    ), canonical AS (
      SELECT DISTINCT ON (requested_id) requested_id, id FROM resolution
      ORDER BY requested_id, cardinality(path) DESC
    ), opens(id) AS (
      SELECT canonical.requested_id FROM canonical
      INNER JOIN jobs.canonical_jobs AS job ON job.id = canonical.id
      WHERE job.status = 'active' AND job.expires_at > transaction_timestamp()
        AND job.description IS NOT NULL
        AND EXISTS (SELECT 1 FROM jobs.job_sources AS source
          WHERE source.job_id = job.id AND source.withdrawn_at IS NULL)
    ), rows(line) AS (
      SELECT 's' || md5(saved::text) || (requested_job_id IN (SELECT id FROM opens))::text
        FROM matching.saved_jobs AS saved
      UNION ALL
      SELECT 'a' || md5(application::text) || (canonical_job_id IN (SELECT id FROM opens))::text
        FROM applications.applications AS application
      UNION ALL SELECT 'p' || md5(packet::text) FROM applications.packets AS packet
      UNION ALL SELECT 't' || md5(attempt::text) FROM applications.attempts AS attempt
    )
    SELECT
      (SELECT count(*)::int FROM matching.saved_jobs) AS "savedJobs",
      (SELECT count(*)::int FROM matching.saved_jobs
        WHERE requested_job_id IN (SELECT id FROM opens)) AS "savedJobsThatOpen",
      (SELECT count(*)::int FROM applications.applications) AS applications,
      (SELECT count(*)::int FROM applications.applications
        WHERE status = 'applied') AS "applicationsApplied",
      (SELECT count(*)::int FROM applications.applications
        WHERE canonical_job_id IN (SELECT id FROM opens)) AS "applicationsThatOpen",
      (SELECT md5(coalesce(string_agg(line, '' ORDER BY line), '')) FROM rows) AS digest
  `;
  return row ?? refuse();
}

export async function executeCatalogClearance(
  client: postgres.Sql,
  input: CatalogClearanceInput,
): Promise<CatalogClearanceResult> {
  const clearing = input.action === "clear";
  if (clearing && !digestPattern.test(input.expectedPlanSha256)) refuse();
  return client.begin(async (transaction) => {
    await transaction`SET LOCAL lock_timeout = '10s'`;
    await transaction`SET LOCAL statement_timeout = '120s'`;
    await transaction`SET LOCAL timezone = 'UTC'`;
    if (clearing) {
      // No posting may arrive, and none may be saved or applied to, between the plan and the commit.
      await transaction`
        LOCK TABLE matching.saved_jobs, matching.private_saved_page_capture_resolutions,
          applications.applications, applications.packets, applications.attempts,
          documents.native_resume_generations,
          jobs.canonical_jobs, jobs.job_sources, jobs.job_reports, jobs.duplicate_candidates,
          jobs.job_contributions, jobs.job_contribution_independent_verifications,
          jobs.job_contribution_reconciliations
        IN SHARE ROW EXCLUSIVE MODE
      `;
    }
    await plan(transaction, input.keepSharedSince);
    const before = await candidateRecords(transaction);
    const [found] = await transaction<
      (Omit<
        CatalogClearanceResult,
        | "schemaVersion"
        | "action"
        | "savedJobs"
        | "savedJobsThatOpen"
        | "applications"
        | "applicationsApplied"
        | "applicationsThatOpen"
        | "deleted"
        | "delisted"
        | "listedAfter"
      > & { leftListed: number })[]
    >`
      SELECT
        encode(sha256(convert_to(coalesce(string_agg(
          item.id::text || CASE WHEN shared THEN ':leave' WHEN keep THEN ':delist'
            ELSE ':delete' END, ',' ORDER BY item.id
        ), ''), 'UTF8')), 'hex') AS "planSha256",
        count(*)::int AS postings,
        (count(*) FILTER (WHERE ${listed(transaction)}))::int AS "listedPostings",
        (count(*) FILTER (WHERE NOT keep AND NOT shared))::int AS "toDelete",
        (count(*) FILTER (WHERE keep AND NOT shared AND job.delisted_at IS NULL))::int AS "toDelist",
        (count(*) FILTER (WHERE shared))::int AS "toLeave",
        (count(*) FILTER (WHERE shared AND ${listed(transaction)}))::int AS "leftListed",
        (count(*) FILTER (WHERE saved))::int AS "referencedBySavedJobs",
        (count(*) FILTER (WHERE applied))::int AS "referencedByApplications",
        (count(*) FILTER (WHERE other))::int AS "referencedByOtherCandidateRecords",
        (count(*) FILTER (WHERE history AND NOT (saved OR applied OR other OR shared)))::int
          AS "keptForHistoryOnly"
      FROM (SELECT *, saved OR applied OR other OR history AS keep FROM clearance) AS item
      INNER JOIN jobs.canonical_jobs AS job ON job.id = item.id
    `;
    if (!found) refuse();
    const { leftListed, ...planned } = found;
    const { digest, ...records } = before;
    let deleted = 0;
    let delisted = 0;
    if (clearing) {
      if (planned.planSha256 !== input.expectedPlanSha256) refuse();
      const kept = await transaction`
        UPDATE jobs.canonical_jobs SET delisted_at = transaction_timestamp()
        WHERE delisted_at IS NULL
          AND id IN (
            SELECT id FROM clearance WHERE NOT shared AND (saved OR applied OR other OR history)
          )
      `;
      const removed = await transaction`
        DELETE FROM jobs.canonical_jobs
        WHERE id IN (
          SELECT id FROM clearance WHERE NOT (shared OR saved OR applied OR other OR history)
        )
      `;
      delisted = kept.count;
      deleted = removed.count;
      if (delisted !== planned.toDelist || deleted !== planned.toDelete) refuse();
      if ((await candidateRecords(transaction)).digest !== digest) refuse();
    }
    const [after] = await transaction<{ listed: number }[]>`
      SELECT count(*)::int AS listed FROM jobs.canonical_jobs AS job
      WHERE ${listed(transaction)}
    `;
    if (!after || (clearing && after.listed !== leftListed)) refuse();
    return {
      schemaVersion: 1,
      action: input.action,
      ...planned,
      ...records,
      deleted,
      delisted,
      listedAfter: after.listed,
    };
  });
}
