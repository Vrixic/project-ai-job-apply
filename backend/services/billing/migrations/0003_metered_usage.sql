-- Durable per-day counters for metered AI features (ADR-032 amendment 2026-12-01). One row per
-- candidate, feature and UTC day. It holds a count only: no question, answer or job is stored.
CREATE TABLE billing.metered_usage (
  user_id uuid NOT NULL,
  feature text NOT NULL CHECK (feature IN ('narrative_answer', 'choice_answer')),
  usage_day date NOT NULL,
  used integer NOT NULL CHECK (used BETWEEN 1 AND 1000000),
  PRIMARY KEY (user_id, feature, usage_day)
);

-- A candidate's counters go with the rest of their Billing data.
CREATE OR REPLACE FUNCTION billing.delete_candidate_data(
  candidate_user_id uuid,
  candidate_request_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, billing, privacy
AS $$
DECLARE
  accounts_deleted integer;
  changes_deleted integer;
BEGIN
  IF NOT privacy.candidate_deletion_authorized(candidate_request_id, candidate_user_id) THEN
    RAISE EXCEPTION 'candidate deletion is not authorized' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('app.candidate_deletion_request_id', candidate_request_id::text, true);
  DELETE FROM billing.metered_usage WHERE user_id = candidate_user_id;
  DELETE FROM billing.entitlement_command_receipts WHERE user_id = candidate_user_id;
  DELETE FROM billing.entitlement_outbox WHERE user_id = candidate_user_id;
  DELETE FROM billing.entitlement_changes WHERE user_id = candidate_user_id;
  GET DIAGNOSTICS changes_deleted = ROW_COUNT;
  DELETE FROM billing.entitlement_accounts WHERE user_id = candidate_user_id;
  GET DIAGNOSTICS accounts_deleted = ROW_COUNT;
  RETURN jsonb_build_object(
    'owner', 'billing', 'accountsDeleted', accounts_deleted, 'changesDeleted', changes_deleted
  );
END;
$$;

REVOKE ALL ON FUNCTION billing.delete_candidate_data(uuid, uuid) FROM PUBLIC;
