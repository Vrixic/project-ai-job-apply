-- ADR-067. A delisted posting is out of search, the sitemap and the public job page. Its status does
-- not change, so a saved job or an application that refers to it still opens. Reading the posting
-- again from its source does not list it again.
ALTER TABLE jobs.canonical_jobs ADD COLUMN delisted_at timestamptz;

-- The public reader from 0031, which now leaves out delisted postings.
CREATE OR REPLACE FUNCTION jobs_public.read_public_job_detail(requested_job_id uuid)
RETURNS TABLE (
  id uuid,
  company_name text,
  title text,
  locations jsonb,
  department text,
  description text,
  status text,
  first_observed_at timestamptz,
  last_verified_at timestamptz,
  expires_at timestamptz,
  valid_through timestamptz,
  work_mode text,
  employment_type text,
  date_posted timestamptz,
  application_url text,
  structured_locations jsonb,
  unconfirmed_share boolean
)
LANGUAGE sql
STABLE
PARALLEL SAFE
SECURITY DEFINER
RETURNS NULL ON NULL INPUT
SET search_path = pg_catalog
AS $function$
  WITH RECURSIVE resolution(resolved_id, path) AS (
    SELECT requested_job_id, ARRAY[requested_job_id]
    UNION ALL
    SELECT duplicate.canonical_job_id, resolution.path || duplicate.canonical_job_id
    FROM resolution
    INNER JOIN jobs.duplicate_candidates AS duplicate
      ON duplicate.resolution = 'exact'
      AND CASE
        WHEN duplicate.canonical_job_id = duplicate.job_id THEN duplicate.candidate_job_id
        ELSE duplicate.job_id
      END = resolution.resolved_id
    WHERE NOT duplicate.canonical_job_id = ANY(resolution.path)
  ), canonical AS (
    SELECT resolved_id
    FROM resolution
    ORDER BY pg_catalog.cardinality(path) DESC
    LIMIT 1
  )
  SELECT job.id, company.display_name, job.title, job.locations, job.department,
    job.description, job.status, job.first_observed_at, job.last_verified_at,
    job.expires_at, job.valid_through, job.work_mode, job.employment_type,
    job.date_posted, job.application_url, job.structured_locations,
    jobs.job_is_unconfirmed_share(job.id)
  FROM canonical
  INNER JOIN jobs.canonical_jobs AS job ON job.id = canonical.resolved_id
  INNER JOIN jobs.companies AS company ON company.id = job.company_id
  WHERE job.status = 'active'
    AND job.delisted_at IS NULL
    AND job.description IS NOT NULL
    AND pg_catalog.btrim(job.description) <> ''
    AND job.first_observed_at <= job.last_verified_at
    AND job.last_verified_at <= pg_catalog.statement_timestamp()
    AND job.expires_at >= job.last_verified_at
    AND job.expires_at > pg_catalog.statement_timestamp()
    AND (
      job.valid_through IS NULL OR (
        job.valid_through >= job.first_observed_at
        AND job.valid_through <= job.expires_at
        AND job.valid_through > pg_catalog.statement_timestamp()
      )
    )
$function$;

-- The sitemap reader from 0013, which now leaves out delisted postings.
CREATE OR REPLACE FUNCTION jobs_public.read_public_job_sitemap(
  after_last_modified_at timestamptz,
  after_job_id uuid,
  requested_limit integer
)
RETURNS TABLE (
  job_id uuid,
  last_modified_at timestamptz
)
LANGUAGE plpgsql
STABLE
PARALLEL SAFE
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
BEGIN
  IF requested_limit IS NULL OR requested_limit < 1 OR requested_limit > 101 THEN
    RAISE EXCEPTION 'The public sitemap page limit is invalid';
  END IF;
  IF (after_last_modified_at IS NULL) <> (after_job_id IS NULL) THEN
    RAISE EXCEPTION 'The public sitemap cursor is incomplete';
  END IF;
  IF after_last_modified_at IS NOT NULL
    AND after_last_modified_at > pg_catalog.statement_timestamp() THEN
    RAISE EXCEPTION 'The public sitemap cursor is in the future';
  END IF;

  RETURN QUERY
  SELECT job.id, job.last_verified_at
  FROM jobs.canonical_jobs AS job
  WHERE job.status = 'active'
    AND job.delisted_at IS NULL
    AND job.description IS NOT NULL
    AND pg_catalog.btrim(job.description) <> ''
    AND job.first_observed_at <= job.last_verified_at
    AND job.last_verified_at <= pg_catalog.statement_timestamp()
    AND job.expires_at >= job.last_verified_at
    AND job.expires_at > pg_catalog.statement_timestamp()
    AND (
      job.valid_through IS NULL OR (
        job.valid_through >= job.first_observed_at
        AND job.valid_through <= job.expires_at
        AND job.valid_through > pg_catalog.statement_timestamp()
      )
    )
    AND NOT EXISTS (
      SELECT 1
      FROM jobs.duplicate_candidates AS duplicate
      WHERE duplicate.resolution = 'exact'
        AND (
          CASE
            WHEN duplicate.canonical_job_id = duplicate.job_id
              THEN duplicate.candidate_job_id
            ELSE duplicate.job_id
          END
        ) = job.id
    )
    AND (
      after_last_modified_at IS NULL
      OR job.last_verified_at < after_last_modified_at
      OR (job.last_verified_at = after_last_modified_at AND job.id > after_job_id)
    )
  ORDER BY job.last_verified_at DESC, job.id ASC
  LIMIT requested_limit;
END
$function$;
