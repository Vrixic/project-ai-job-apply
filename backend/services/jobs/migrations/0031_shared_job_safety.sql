-- ADR-066 decisions 4, 8 and 10: a shared job can be hidden and brought back, and a job known only
-- from users' shares says so.

-- Hiding keeps the job's text, so it can be restored. A job that is already closed is left alone.
CREATE FUNCTION jobs.hide_shared_job(target_job_id uuid, hidden_reason text, hidden_at timestamptz)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = pg_catalog, jobs
AS $$
DECLARE
  previous_status text;
  identifier text := replace(gen_random_uuid()::text, '-', '');
BEGIN
  IF hidden_reason IS NULL
    OR hidden_reason NOT IN ('scam_reports_hidden', 'shared_job_taken_down')
  THEN
    RAISE EXCEPTION 'shared job hide reason is invalid' USING ERRCODE = '22023';
  END IF;
  SELECT status INTO previous_status FROM jobs.canonical_jobs WHERE id = target_job_id FOR UPDATE;
  -- The publication record goes when its contributor deletes their account; provenance does not.
  IF NOT jobs.job_is_unconfirmed_share(target_job_id) AND NOT EXISTS (
    SELECT 1 FROM jobs.job_contribution_reconciliations
    WHERE job_id = target_job_id AND kind = 'publication' AND state = 'applied'
  ) THEN
    RETURN false;
  END IF;
  IF previous_status = 'blocked' AND hidden_reason = 'shared_job_taken_down' THEN
    -- A takedown outranks scam reports: closing the report case must not bring the job back.
    UPDATE jobs.canonical_jobs SET status_reason = hidden_reason, updated_at = hidden_at
    WHERE id = target_job_id AND status_reason = 'scam_reports_hidden';
    RETURN FOUND;
  END IF;
  IF previous_status IS NULL OR previous_status NOT IN ('pending', 'active', 'suspect_stale') THEN
    RETURN false;
  END IF;
  UPDATE jobs.canonical_jobs
  SET status = 'blocked', status_reason = hidden_reason, updated_at = hidden_at
  WHERE id = target_job_id;
  INSERT INTO jobs.status_events (id, job_id, from_status, to_status, reason, occurred_at)
  VALUES (
    (lpad(to_hex((extract(epoch FROM hidden_at) * 1000)::bigint), 12, '0') || '7'
      || substr(identifier, 14))::uuid,
    target_job_id, previous_status, 'blocked', hidden_reason, hidden_at
  );
  RETURN true;
END;
$$;

-- Undoes only the named kind of hide. A job whose text or time has run out comes back as expired,
-- which lets it be shared again.
CREATE FUNCTION jobs.restore_shared_job(target_job_id uuid, hidden_reason text, restored_at timestamptz)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = pg_catalog, jobs
AS $$
DECLARE
  hidden record;
  next_status text;
  identifier text := replace(gen_random_uuid()::text, '-', '');
BEGIN
  SELECT status, status_reason, description, expires_at INTO hidden
  FROM jobs.canonical_jobs WHERE id = target_job_id FOR UPDATE;
  IF NOT FOUND OR hidden.status <> 'blocked' OR hidden.status_reason IS DISTINCT FROM hidden_reason
  THEN
    RETURN false;
  END IF;
  IF hidden_reason = 'shared_job_taken_down' AND EXISTS (
    SELECT 1 FROM jobs.moderation_cases
    WHERE job_id = target_job_id AND status = 'open' AND opened_by = 'system:scam-reports'
  ) THEN
    -- The scam reports have not been looked at yet, so the job stays hidden for them.
    UPDATE jobs.canonical_jobs SET status_reason = 'scam_reports_hidden', updated_at = restored_at
    WHERE id = target_job_id;
    RETURN false;
  END IF;
  SELECT from_status INTO next_status FROM jobs.status_events
  WHERE job_id = target_job_id AND to_status = 'blocked'
    AND reason IN ('scam_reports_hidden', 'shared_job_taken_down')
  ORDER BY occurred_at DESC, id DESC LIMIT 1;
  IF next_status IS NULL OR hidden.description IS NULL OR hidden.expires_at <= restored_at THEN
    next_status := 'expired';
  END IF;
  UPDATE jobs.canonical_jobs
  SET status = next_status, status_reason = 'shared_job_restored', updated_at = restored_at
  WHERE id = target_job_id;
  INSERT INTO jobs.status_events (id, job_id, from_status, to_status, reason, occurred_at)
  VALUES (
    (lpad(to_hex((extract(epoch FROM restored_at) * 1000)::bigint), 12, '0') || '7'
      || substr(identifier, 14))::uuid,
    target_job_id, 'blocked', next_status, 'shared_job_restored', restored_at
  );
  RETURN true;
END;
$$;

-- Three different accounts reporting a shared job as a suspected scam hide it at once and open a
-- moderation case. One account can report a job only once, so three reports are three accounts.
-- After an operator closes a case with no action, three new reports are needed.
CREATE FUNCTION jobs.hide_scam_reported_job()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, jobs
AS $$
DECLARE
  identifier text := replace(gen_random_uuid()::text, '-', '');
  hidden_at timestamptz;
BEGIN
  IF (
    SELECT count(*) FROM jobs.job_reports AS report
    WHERE report.canonical_job_id = NEW.canonical_job_id AND report.reason = 'suspected_scam'
      AND report.created_at > COALESCE((
        SELECT max(resolved_at) FROM jobs.moderation_cases
        WHERE job_id = NEW.canonical_job_id AND status = 'resolved' AND resolution = 'no_action'
      ), '-infinity'::timestamptz)
  ) < 3 THEN
    RETURN NULL;
  END IF;
  hidden_at := clock_timestamp();
  IF jobs.hide_shared_job(NEW.canonical_job_id, 'scam_reports_hidden', hidden_at) THEN
    INSERT INTO jobs.moderation_cases (
      id, target_kind, job_id, status, version, opened_by, open_reason_code, opened_at
    )
    SELECT (lpad(to_hex((extract(epoch FROM hidden_at) * 1000)::bigint), 12, '0') || '7'
        || substr(identifier, 14))::uuid,
      'job', NEW.canonical_job_id, 'open', 0, 'system:scam-reports', 'candidate_reports', hidden_at
    WHERE NOT EXISTS (
      SELECT 1 FROM jobs.moderation_cases WHERE job_id = NEW.canonical_job_id AND status = 'open'
    );
  END IF;
  RETURN NULL;
END;
$$;

-- Named to run after the report has been linked to any open case.
CREATE TRIGGER job_reports_scam_hide
AFTER INSERT ON jobs.job_reports
FOR EACH ROW WHEN (NEW.reason = 'suspected_scam')
EXECUTE FUNCTION jobs.hide_scam_reported_job();

-- Closing a case on a hidden job: "no action" restores it, "block job" makes the hide permanent.
-- Everything else in this guard is unchanged from 0008.
CREATE OR REPLACE FUNCTION jobs.guard_moderation_case()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  previous_job_status text;
  previous_job_reason text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'jobs.moderation_cases is immutable after creation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'open' OR NEW.version <> 0 OR NEW.opened_at > clock_timestamp() THEN
      RAISE EXCEPTION 'moderation case initial state is invalid';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'open' OR OLD.version <> 0
    OR NEW.status <> 'resolved' OR NEW.version <> 1
    OR NEW.id IS DISTINCT FROM OLD.id
    OR NEW.target_kind IS DISTINCT FROM OLD.target_kind
    OR NEW.job_id IS DISTINCT FROM OLD.job_id
    OR NEW.source_id IS DISTINCT FROM OLD.source_id
    OR NEW.adapter_version IS DISTINCT FROM OLD.adapter_version
    OR NEW.adapter_config_sha256 IS DISTINCT FROM OLD.adapter_config_sha256
    OR NEW.opened_by IS DISTINCT FROM OLD.opened_by
    OR NEW.open_reason_code IS DISTINCT FROM OLD.open_reason_code
    OR NEW.opened_at IS DISTINCT FROM OLD.opened_at
    OR NEW.resolved_at > clock_timestamp()
  THEN
    RAISE EXCEPTION 'moderation case transition is invalid';
  END IF;

  IF NEW.resolution = 'no_action' AND NEW.target_kind = 'job' THEN
    PERFORM jobs.restore_shared_job(NEW.job_id, 'scam_reports_hidden', NEW.resolved_at);
  ELSIF NEW.resolution = 'block_job' THEN
    SELECT status, status_reason INTO previous_job_status, previous_job_reason
    FROM jobs.canonical_jobs
    WHERE id = NEW.job_id
    FOR UPDATE;
    IF previous_job_status = 'blocked'
      AND previous_job_reason IN ('scam_reports_hidden', 'shared_job_taken_down')
    THEN
      UPDATE jobs.canonical_jobs
      SET status_reason = 'moderation_blocked', updated_at = NEW.resolved_at
      WHERE id = NEW.job_id;
      RETURN NEW;
    END IF;
    IF previous_job_status IS NULL
      OR previous_job_status NOT IN ('pending', 'active', 'suspect_stale')
    THEN
      RAISE EXCEPTION 'moderation block target is unavailable';
    END IF;
    UPDATE jobs.canonical_jobs
    SET status = 'blocked', status_reason = 'moderation_blocked', updated_at = NEW.resolved_at
    WHERE id = NEW.job_id;
    INSERT INTO jobs.status_events (id, job_id, from_status, to_status, reason, occurred_at)
    VALUES (NEW.id, NEW.job_id, previous_job_status, 'blocked', 'moderation_blocked', NEW.resolved_at);
  END IF;
  RETURN NEW;
END;
$$;

-- True when every live source of a job, or of a copy merged into it, is a user's share that no
-- employer system confirmed.
CREATE FUNCTION jobs.job_is_unconfirmed_share(target_job_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  WITH RECURSIVE members(id) AS (
    SELECT target_job_id
    UNION
    SELECT CASE
      WHEN duplicate.canonical_job_id = duplicate.job_id THEN duplicate.candidate_job_id
      ELSE duplicate.job_id
    END
    FROM jobs.duplicate_candidates AS duplicate
    INNER JOIN members AS member ON duplicate.canonical_job_id = member.id
    WHERE duplicate.resolution = 'exact'
  )
  SELECT COALESCE(bool_and(source.provenance = 'explicit_ugc'), false)
  FROM jobs.job_sources AS source
  WHERE source.job_id IN (SELECT id FROM members) AND source.withdrawn_at IS NULL
$$;

-- The public reader from 0010 with one more column. Code already deployed names its columns, so it
-- keeps working.
DROP FUNCTION jobs_public.read_public_job_detail(uuid);

CREATE FUNCTION jobs_public.read_public_job_detail(requested_job_id uuid)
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

REVOKE ALL PRIVILEGES ON FUNCTION jobs_public.read_public_job_detail(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION jobs_public.read_public_job_detail(uuid)
  TO ai_job_apply_public_job_reader;

REVOKE ALL ON FUNCTION jobs.hide_shared_job(uuid, text, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION jobs.restore_shared_job(uuid, text, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION jobs.hide_scam_reported_job() FROM PUBLIC;
REVOKE ALL ON FUNCTION jobs.job_is_unconfirmed_share(uuid) FROM PUBLIC;
