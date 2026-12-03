-- ADR-064: a contributed page (Workday) is accepted only on a person's own check of the live
-- address. The acceptance reason says so, and says honestly when development let the contributor
-- check their own page. No historical case/event is rewritten and no reviewer authority is granted.
ALTER TABLE trust.contribution_cases
  DROP CONSTRAINT contribution_cases_last_reason_code_check,
  ADD CONSTRAINT contribution_cases_last_reason_code_check CHECK (last_reason_code IN (
    'queued_for_review', 'independently_verified', 'reviewer_checked_public_page',
    'reviewer_self_checked_public_page', 'insufficient_evidence',
    'content_mismatch', 'malicious_or_deceptive', 'license_or_policy_block',
    'contributor_withdrawal', 'verified_requester_takedown', 'credible_safety_risk',
    'rights_or_policy_violation', 'development_test_removal',
    'new_or_corrected_evidence', 'decision_upheld', 'decision_reversed'
  ));
ALTER TABLE trust.case_events
  DROP CONSTRAINT case_events_reason_code_check,
  ADD CONSTRAINT case_events_reason_code_check CHECK (reason_code IN (
    'queued_for_review', 'independently_verified', 'reviewer_checked_public_page',
    'reviewer_self_checked_public_page', 'insufficient_evidence',
    'content_mismatch', 'malicious_or_deceptive', 'license_or_policy_block',
    'contributor_withdrawal', 'verified_requester_takedown', 'credible_safety_risk',
    'rights_or_policy_violation', 'development_test_removal',
    'new_or_corrected_evidence', 'decision_upheld', 'decision_reversed'
  ));

-- Preserve all existing transition, attribution and independent-review checks verbatim. The
-- ordinary reviewer-check reason never covers the contributor's own decision, and the self-check
-- reason never covers anyone else's.
DO $migration$
DECLARE
  definition text := pg_get_functiondef('trust.guard_contribution_case()'::regprocedure);
  old_fragment text := 'OR NEW.last_reason_code <> ''independently_verified''';
  new_fragment text := 'OR NEW.last_reason_code NOT IN (''independently_verified'', '
    || '''reviewer_checked_public_page'', ''reviewer_self_checked_public_page'')
      OR (NEW.last_reason_code = ''reviewer_checked_public_page''
        AND NEW.last_actor_id = NEW.contributor_user_id)
      OR (NEW.last_reason_code = ''reviewer_self_checked_public_page''
        AND NEW.last_actor_id <> NEW.contributor_user_id)';
BEGIN
  IF (length(definition) - length(replace(definition, old_fragment, ''))) / length(old_fragment) <> 1 THEN
    RAISE EXCEPTION 'Unexpected Trust acceptance guard definition';
  END IF;
  EXECUTE replace(definition, old_fragment, new_fragment);
END;
$migration$;
