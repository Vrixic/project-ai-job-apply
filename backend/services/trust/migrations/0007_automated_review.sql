-- ADR-066: AI review decides shared jobs. Its record (answer, concern codes, confidence, model and
-- prompt version) is stored on the decision itself, so a decision and its record commit together.
-- No historical case or event is rewritten.
ALTER TABLE trust.contribution_cases
  ADD COLUMN automated_review jsonb,
  DROP CONSTRAINT contribution_cases_last_reason_code_check,
  ADD CONSTRAINT contribution_cases_last_reason_code_check CHECK (last_reason_code IN (
    'queued_for_review', 'independently_verified', 'reviewer_checked_public_page',
    'reviewer_self_checked_public_page', 'ai_checked_contributed_page', 'insufficient_evidence',
    'content_mismatch', 'malicious_or_deceptive', 'license_or_policy_block',
    'review_window_expired', 'contributor_withdrawal', 'verified_requester_takedown',
    'credible_safety_risk', 'rights_or_policy_violation', 'development_test_removal',
    'new_or_corrected_evidence', 'decision_upheld', 'decision_reversed'
  ));
ALTER TABLE trust.case_events
  ADD COLUMN automated_review jsonb,
  DROP CONSTRAINT case_events_reason_code_check,
  ADD CONSTRAINT case_events_reason_code_check CHECK (reason_code IN (
    'queued_for_review', 'independently_verified', 'reviewer_checked_public_page',
    'reviewer_self_checked_public_page', 'ai_checked_contributed_page', 'insufficient_evidence',
    'content_mismatch', 'malicious_or_deceptive', 'license_or_policy_block',
    'review_window_expired', 'contributor_withdrawal', 'verified_requester_takedown',
    'credible_safety_risk', 'rights_or_policy_violation', 'development_test_removal',
    'new_or_corrected_evidence', 'decision_upheld', 'decision_reversed'
  ));

CREATE FUNCTION trust.valid_automated_review(review jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE WHEN jsonb_typeof(review) IS DISTINCT FROM 'object' THEN false ELSE COALESCE(
    review ?& ARRAY['decision', 'concerns', 'confidence', 'provider', 'model', 'modelVersion',
      'promptId', 'promptVersion']
    AND (review - ARRAY['decision', 'concerns', 'confidence', 'provider', 'model', 'modelVersion',
      'promptId', 'promptVersion']) = '{}'::jsonb
    AND review->>'decision' IN ('accept', 'reject')
    AND jsonb_typeof(review->'concerns') = 'array'
    AND NOT jsonb_path_exists(review, 'strict $.concerns[*] ? (@.type() != "string"
      || !(@ like_regex "^[a-z][a-z_]{2,63}$"))')
    AND jsonb_typeof(review->'confidence') = 'number'
    AND NOT jsonb_path_exists(review, 'strict $.confidence ? (@ < 0 || @ > 1)')
    AND NOT jsonb_path_exists(review, 'strict $.keyvalue() ? (@.key != "decision"
      && @.key != "concerns" && @.key != "confidence").value ? (@.type() != "string"
      || !(@ like_regex "^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$"))')
  , false) END
$$;

-- Runs after the original case guard. The AI can accept only with a clean, confident answer on
-- record, and only the AI's own reasons may omit or require that record.
CREATE FUNCTION trust.guard_automated_review()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.automated_review IS NOT NULL AND (
    NEW.last_action NOT IN ('review_accepted', 'review_rejected')
    OR NEW.last_reason_code IN ('reviewer_checked_public_page',
      'reviewer_self_checked_public_page', 'review_window_expired')
    OR NEW.last_actor_id = NEW.contributor_user_id
    OR NOT trust.valid_automated_review(NEW.automated_review)
  ) THEN
    RAISE EXCEPTION 'trust automated review record is invalid';
  END IF;
  IF NEW.last_action = 'review_accepted' AND NEW.automated_review IS NOT NULL AND (
    NEW.automated_review->>'decision' <> 'accept'
    OR jsonb_array_length(NEW.automated_review->'concerns') <> 0
    OR jsonb_path_exists(NEW.automated_review, 'strict $.confidence ? (@ < 0.9)')
  ) THEN
    RAISE EXCEPTION 'trust automated acceptance requires a clean and confident review';
  END IF;
  IF NEW.last_reason_code = 'ai_checked_contributed_page' AND NEW.automated_review IS NULL THEN
    RAISE EXCEPTION 'trust automated acceptance requires its review record';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER contribution_cases_automated_review_guard
BEFORE INSERT OR UPDATE ON trust.contribution_cases
FOR EACH ROW EXECUTE FUNCTION trust.guard_automated_review();

-- Preserve every existing check and copy verbatim; each fragment must occur exactly once.
DO $migration$
DECLARE
  patch record;
  definition text;
BEGIN
  FOR patch IN SELECT * FROM (VALUES
    ('trust.guard_contribution_case()',
      'NOT IN (''independently_verified'', ''reviewer_checked_public_page'', ''reviewer_self_checked_public_page'')',
      'NOT IN (''independently_verified'', ''reviewer_checked_public_page'', ''reviewer_self_checked_public_page'', ''ai_checked_contributed_page'')'),
    ('trust.guard_contribution_case()',
      '''malicious_or_deceptive'', ''license_or_policy_block'')',
      '''malicious_or_deceptive'', ''license_or_policy_block'', ''review_window_expired'')'),
    ('trust.append_case_event()',
      'independent_evidence_digest_sha256, occurred_at',
      'independent_evidence_digest_sha256, automated_review, occurred_at'),
    ('trust.append_case_event()',
      'NEW.independent_evidence_digest_sha256, NEW.updated_at',
      'NEW.independent_evidence_digest_sha256, NEW.automated_review, NEW.updated_at'),
    ('trust.guard_case_event_independent_evidence()',
      'AND trust_case.updated_at = NEW.occurred_at',
      'AND trust_case.automated_review IS NOT DISTINCT FROM NEW.automated_review
      AND trust_case.updated_at = NEW.occurred_at'),
    ('trust.export_candidate_data(uuid)',
      '''independentEvidenceDigestSha256'', event.independent_evidence_digest_sha256,',
      '''independentEvidenceDigestSha256'', event.independent_evidence_digest_sha256,
          ''automatedReview'', event.automated_review,')
  ) AS patches(function_name, old_fragment, new_fragment)
  LOOP
    definition := pg_get_functiondef(patch.function_name::regprocedure);
    IF (length(definition) - length(replace(definition, patch.old_fragment, '')))
      / length(patch.old_fragment) <> 1 THEN
      RAISE EXCEPTION 'Unexpected Trust definition of %', patch.function_name;
    END IF;
    EXECUTE replace(definition, patch.old_fragment, patch.new_fragment);
  END LOOP;
END;
$migration$;

REVOKE ALL ON FUNCTION trust.valid_automated_review(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION trust.guard_automated_review() FROM PUBLIC;
