-- ADR-066 decision 1: code rejects a shared job that is already in the catalog, was removed from it,
-- or lacks a required detail, before Trust or a model is asked. Each has its own recorded reason.
ALTER TABLE jobs.job_contribution_state_events
  DROP CONSTRAINT job_contribution_state_events_reason_ck,
  ADD CONSTRAINT job_contribution_state_events_reason_ck CHECK (
    reason_code IN (
      'normalization_complete', 'consent_not_current',
      'provider_temporarily_unavailable', 'provider_observation_mismatch',
      'provider_posting_closed', 'provider_probable_duplicate',
      'already_in_catalog', 'removed_from_catalog', 'required_details_missing',
      'independent_verification_complete', 'trust_review_required',
      'trust_policy_rejected', 'trust_withdrawal', 'trust_takedown',
      'publication_gates_complete', 'publication_complete', 'appeal_reversal',
      'terminal_reconciliation_complete'
    )
  );
