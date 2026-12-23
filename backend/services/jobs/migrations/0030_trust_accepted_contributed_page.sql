-- ADR-066: an AI review can now accept a contributed page, and Jobs is told only that Trust accepted
-- it. New evidence says exactly that; Trust's own case event records whether a person or a model
-- decided. Existing rows keep the kind they were written with, because a person did check those.
ALTER TABLE jobs.source_verification_evidence
  DROP CONSTRAINT source_verification_evidence_kind_ck,
  DROP CONSTRAINT source_verification_evidence_boundary_ck;

ALTER TABLE jobs.source_verification_evidence
  ADD CONSTRAINT source_verification_evidence_kind_ck CHECK (
    evidence_kind IN (
      'independent_positive_verification',
      'independent_closed_verification',
      'authorized_administrative_block',
      'reviewer_checked_contributed_page',
      'trust_accepted_contributed_page'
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
      evidence_kind IN ('reviewer_checked_contributed_page', 'trust_accepted_contributed_page')
      AND source_id IS NOT NULL
      AND provider = 'workday' AND page_variant = 'workday-job-posting-v1'
    ) OR (
      evidence_kind = 'authorized_administrative_block'
      AND source_id IS NULL AND provider IS NULL AND page_variant IS NULL
    )
  );
