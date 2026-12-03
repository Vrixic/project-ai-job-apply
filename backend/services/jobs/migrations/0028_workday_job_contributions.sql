-- ADR-064: a Workday job page shared from the candidate's browser can be stored and normalized.
-- Every Workday employer has its own host under myworkdayjobs.com, so the host is a rule, and the
-- address is the posting's canonical one: https://<host>/<site>/job/<posting>.
-- Workday refuses the server's own read, so its verification is recorded from the contributed
-- page (`origin = contributed_page`) and published only after a person's check. Existing rows are
-- the server's own fetches.
ALTER TABLE jobs.job_contributions
  DROP CONSTRAINT job_contributions_provider_ck,
  DROP CONSTRAINT job_contributions_page_variant_ck,
  DROP CONSTRAINT job_contributions_provider_boundary_ck;

ALTER TABLE jobs.job_contributions
  ADD CONSTRAINT job_contributions_provider_ck CHECK (
    provider IN ('greenhouse', 'lever', 'ashby', 'workday')
  ),
  ADD CONSTRAINT job_contributions_page_variant_ck CHECK (
    page_variant IN (
      'greenhouse-board-v1', 'lever-posting-v1', 'ashby-job-board-v1', 'workday-job-posting-v1'
    )
  ),
  ADD CONSTRAINT job_contributions_provider_boundary_ck CHECK (
    (
      provider = 'greenhouse'
      AND page_variant = 'greenhouse-board-v1'
      AND adapter_version = 'd2-job-page-v1'
      AND source_url ~ '^https://(boards\.greenhouse\.io|job-boards\.greenhouse\.io)/[A-Za-z0-9._~-]+/jobs/[A-Za-z0-9._~-]+/?$'
    ) OR (
      provider = 'lever'
      AND page_variant = 'lever-posting-v1'
      AND adapter_version = 'd2-job-page-v1'
      AND source_url ~ '^https://(jobs\.lever\.co|jobs\.eu\.lever\.co)/[A-Za-z0-9._~-]+/[A-Za-z0-9._~-]+/?$'
    ) OR (
      provider = 'ashby'
      AND page_variant = 'ashby-job-board-v1'
      AND adapter_version = 'd2-job-page-v1'
      AND source_url ~ '^https://jobs\.ashbyhq\.com/[A-Za-z0-9._~-]+/[A-Za-z0-9._~-]+/?$'
    ) OR (
      provider = 'workday'
      AND page_variant = 'workday-job-posting-v1'
      AND adapter_version = 'd2-job-page-v1'
      AND char_length(source_url) <= 2048
      AND source_url ~ '^https://[a-z0-9][a-z0-9-]{0,62}(\.wd[0-9]{1,3})?\.myworkdayjobs\.com/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}/job/[A-Za-z0-9][A-Za-z0-9_.~-]{0,255}[A-Za-z0-9_.~-]{0,44}$'
    )
  );

ALTER TABLE jobs.job_contribution_normalizations
  DROP CONSTRAINT job_contribution_normalizations_provider_ck;

ALTER TABLE jobs.job_contribution_normalizations
  ADD CONSTRAINT job_contribution_normalizations_provider_ck CHECK (
    (provider = 'greenhouse' AND page_variant = 'greenhouse-board-v1') OR
    (provider = 'lever' AND page_variant = 'lever-posting-v1') OR
    (provider = 'ashby' AND page_variant = 'ashby-job-board-v1') OR
    (provider = 'workday' AND page_variant = 'workday-job-posting-v1')
  );

ALTER TABLE jobs.job_contribution_independent_verifications
  DROP CONSTRAINT job_contribution_independent_verifications_provider_ck;

ALTER TABLE jobs.job_contribution_independent_verifications
  ADD COLUMN origin text NOT NULL DEFAULT 'independent_provider_fetch',
  ADD CONSTRAINT job_contribution_independent_verifications_provider_ck CHECK (
    (provider = 'greenhouse' AND page_variant = 'greenhouse-board-v1') OR
    (provider = 'lever' AND page_variant = 'lever-posting-v1') OR
    (provider = 'ashby' AND page_variant = 'ashby-job-board-v1') OR
    (provider = 'workday' AND page_variant = 'workday-job-posting-v1')
  ),
  -- Only a provider the server cannot read is recorded from the contributed page, and that record
  -- is contributed content, never provider evidence.
  ADD CONSTRAINT job_contribution_independent_verifications_origin_ck CHECK (
    (
      origin = 'independent_provider_fetch'
      AND provider_observation ->> 'provenance' IS DISTINCT FROM 'explicit_ugc'
    ) OR (
      origin = 'contributed_page'
      AND provider = 'workday'
      AND provider_observation ->> 'provenance' = 'explicit_ugc'
    )
  );

ALTER TABLE jobs.job_contribution_independent_verifications
  ALTER COLUMN origin DROP DEFAULT;

-- The kind of check a verification was can never change afterwards.
CREATE OR REPLACE FUNCTION jobs.guard_job_contribution_verification_linkage()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  candidate_user_id uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT owner_user_id INTO candidate_user_id
    FROM jobs.job_contributions WHERE id = OLD.contribution_id;
    IF candidate_user_id IS NULL
      OR NOT privacy.current_candidate_deletion_authorized(candidate_user_id) THEN
      RAISE EXCEPTION 'job contribution processing evidence is append-only' USING ERRCODE = '55000';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.job_id IS NOT NULL OR OLD.source_id IS NOT NULL
    OR NEW.job_id IS NULL OR NEW.source_id IS NULL
    OR NEW.id <> OLD.id OR NEW.contribution_id <> OLD.contribution_id
    OR NEW.normalization_id <> OLD.normalization_id OR NEW.provider <> OLD.provider
    OR NEW.page_variant <> OLD.page_variant
    OR NEW.canonical_source_url_sha256 <> OLD.canonical_source_url_sha256
    OR NEW.evidence_digest_sha256 <> OLD.evidence_digest_sha256
    OR NEW.verified_content_sha256 <> OLD.verified_content_sha256
    OR NEW.source_policy_version <> OLD.source_policy_version
    OR NEW.verified_at <> OLD.verified_at
    OR NEW.provider_observation <> OLD.provider_observation
    OR NEW.origin <> OLD.origin
    OR NEW.processing_policy_version <> OLD.processing_policy_version
    OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'job contribution verification linkage is immutable' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

-- A person's check of a contributed page is its own kind of evidence. It is not a provider
-- verification, so nothing that reads provider verifications treats the source as re-verified.
ALTER TABLE jobs.source_verification_evidence
  DROP CONSTRAINT source_verification_evidence_kind_ck,
  DROP CONSTRAINT source_verification_evidence_boundary_ck;

ALTER TABLE jobs.source_verification_evidence
  ADD CONSTRAINT source_verification_evidence_kind_ck CHECK (
    evidence_kind IN (
      'independent_positive_verification',
      'independent_closed_verification',
      'authorized_administrative_block',
      'reviewer_checked_contributed_page'
    )
  ),
  ADD CONSTRAINT source_verification_evidence_boundary_ck CHECK (
    (
      evidence_kind IN ('independent_positive_verification', 'independent_closed_verification')
      AND source_id IS NOT NULL
      AND (
        (provider = 'greenhouse' AND page_variant = 'greenhouse-board-v1') OR
        (provider = 'lever' AND page_variant = 'lever-posting-v1') OR
        (provider = 'ashby' AND page_variant = 'ashby-job-board-v1')
      )
    ) OR (
      evidence_kind = 'reviewer_checked_contributed_page'
      AND source_id IS NOT NULL
      AND provider = 'workday' AND page_variant = 'workday-job-posting-v1'
    ) OR (
      evidence_kind = 'authorized_administrative_block'
      AND source_id IS NULL AND provider IS NULL AND page_variant IS NULL
    )
  );

-- The development lease allowlist gains the Workday descriptor; existing identities are unchanged.
ALTER TABLE jobs.job_contribution_reconciliations
  DROP CONSTRAINT job_contribution_reconciliations_chronology_ck,
  ADD CONSTRAINT job_contribution_reconciliations_chronology_ck CHECK (
    updated_at >= created_at
    AND capability_expires_at > capability_evaluated_at
    AND (
      capability_evaluated_at <= created_at
      OR (
        kind = 'publication'
        AND (
          (capability_policy_version = 'd2-development-greenhouse-v1'
            AND capability_configuration_digest_sha256 =
              '8405c7ba82d4d5d127b9bfb0f2f753533d6709d0b89e148a02a1db89c03f1f3b')
          OR (capability_policy_version = 'd2-development-lever-v1'
            AND capability_configuration_digest_sha256 =
              '73a8de43f172d1af75c19e355774ccbb63c10d08485b5cabeb8df524571c3d5c')
          OR (capability_policy_version = 'd2-development-ashby-v1'
            AND capability_configuration_digest_sha256 =
              '5b03a431328af9850b9c08bd8f1508089e4de2d2c31f91b490ebb63a573ae8f5')
          OR (capability_policy_version = 'd2-development-workday-v1'
            AND capability_configuration_digest_sha256 =
              '7235db9253b13fb3800a5daf67850dc9841fa0605f162fed9cdfa185b71d3256')
        )
        AND capability_evaluated_at <= updated_at
        AND capability_expires_at = capability_evaluated_at + interval '60 seconds'
      )
    )
  );

CREATE OR REPLACE FUNCTION jobs.guard_job_contribution_reconciliation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  candidate_user_id uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT owner_user_id INTO candidate_user_id
    FROM jobs.job_contributions WHERE id = OLD.contribution_id;
    IF candidate_user_id IS NULL
      OR NOT privacy.current_candidate_deletion_authorized(candidate_user_id) THEN
      RAISE EXCEPTION 'job contribution reconciliation is immutable' USING ERRCODE = '55000';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.state = 'prepared' AND NEW.state = 'prepared'
    AND OLD.kind = 'publication'
    AND EXISTS (
      SELECT 1 FROM jobs.job_contributions AS contribution
      WHERE contribution.id = OLD.contribution_id
        AND contribution.client_surface = 'browser_extension'
        AND contribution.client_version = '0.2.0'
        AND (
          (contribution.provider = 'greenhouse' AND contribution.page_variant = 'greenhouse-board-v1'
            AND OLD.capability_policy_version = 'd2-development-greenhouse-v1'
            AND OLD.capability_configuration_digest_sha256 =
              '8405c7ba82d4d5d127b9bfb0f2f753533d6709d0b89e148a02a1db89c03f1f3b')
          OR (contribution.provider = 'lever' AND contribution.page_variant = 'lever-posting-v1'
            AND OLD.capability_policy_version = 'd2-development-lever-v1'
            AND OLD.capability_configuration_digest_sha256 =
              '73a8de43f172d1af75c19e355774ccbb63c10d08485b5cabeb8df524571c3d5c')
          OR (contribution.provider = 'ashby' AND contribution.page_variant = 'ashby-job-board-v1'
            AND OLD.capability_policy_version = 'd2-development-ashby-v1'
            AND OLD.capability_configuration_digest_sha256 =
              '5b03a431328af9850b9c08bd8f1508089e4de2d2c31f91b490ebb63a573ae8f5')
          OR (contribution.provider = 'workday' AND contribution.page_variant = 'workday-job-posting-v1'
            AND OLD.capability_policy_version = 'd2-development-workday-v1'
            AND OLD.capability_configuration_digest_sha256 =
              '7235db9253b13fb3800a5daf67850dc9841fa0605f162fed9cdfa185b71d3256')
        )
    )
    AND current_setting('ai_job_apply.development_contribution_lease', true) = 'renew'
    AND (to_jsonb(NEW) - ARRAY['capability_evaluated_at', 'capability_expires_at', 'updated_at'])
      = (to_jsonb(OLD) - ARRAY['capability_evaluated_at', 'capability_expires_at', 'updated_at'])
    AND NEW.capability_evaluated_at >= OLD.capability_expires_at
    AND NEW.capability_evaluated_at <= NEW.updated_at
    AND NEW.capability_expires_at = NEW.capability_evaluated_at + interval '60 seconds'
    AND NEW.updated_at >= OLD.updated_at THEN
    RETURN NEW;
  END IF;
  IF OLD.state <> 'prepared' OR NEW.state <> 'applied'
    OR NEW.id <> OLD.id OR NEW.contribution_id <> OLD.contribution_id
    OR NEW.kind <> OLD.kind OR NEW.normalization_id <> OLD.normalization_id
    OR NEW.independent_verification_id <> OLD.independent_verification_id
    OR NEW.trust_decision_id <> OLD.trust_decision_id
    OR (OLD.job_id IS NOT NULL AND NEW.job_id <> OLD.job_id)
    OR (OLD.source_id IS NOT NULL AND NEW.source_id <> OLD.source_id)
    OR NEW.job_id IS NULL OR NEW.source_id IS NULL
    OR NEW.terminal_reason IS DISTINCT FROM OLD.terminal_reason
    OR NEW.processing_policy_version <> OLD.processing_policy_version
    OR NEW.capability_policy_version <> OLD.capability_policy_version
    OR NEW.capability_configuration_digest_sha256 <>
      OLD.capability_configuration_digest_sha256
    OR NEW.capability_evaluated_at <> OLD.capability_evaluated_at
    OR NEW.capability_expires_at <> OLD.capability_expires_at
    OR NEW.created_at <> OLD.created_at OR NEW.updated_at < OLD.updated_at THEN
    RAISE EXCEPTION 'invalid job contribution reconciliation transition' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
