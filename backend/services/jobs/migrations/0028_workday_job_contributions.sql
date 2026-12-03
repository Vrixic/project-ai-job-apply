-- ADR-064: a Workday job page shared from the candidate's browser can be stored and normalized.
-- Every Workday employer has its own host under myworkdayjobs.com, so the host is a rule, and the
-- address is the posting's canonical one: https://<host>/<site>/job/<posting>.
-- Verification, review evidence and publication are unchanged here: a Workday contribution waits
-- until the later change that records a reviewer's check.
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
      AND source_url ~ '^https://[a-z0-9][a-z0-9-]{0,62}(\.wd[0-9]{1,3})?\.myworkdayjobs\.com/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}/job/[A-Za-z0-9][A-Za-z0-9_.~-]{0,299}$'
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
