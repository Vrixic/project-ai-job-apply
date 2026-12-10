-- ADR-059 amendment 2026-12-10 ("a refused cover-letter launch, and a second attempt"), decisions 31 to 33.
-- A launch that Amazon ECS itself refused started no task, so its claim is settled as abandoned with the
-- refusing request's id; before this, such a claim stayed pending for ever and blocked every later resume
-- and cover letter of the application. A cover letter may be attempted again beside the same bound resume
-- once every earlier attempt of the application is retired or abandoned, so the one-allocation-per-epoch
-- key goes; the application still holds at most one unsettled cover-letter allocation at a time.
-- Nothing here stops a task, fabricates a stop, or lets RunTask be sent twice for one allocation.
ALTER TABLE documents.native_material_allocations
  ADD COLUMN launch_refusal_request_id text
    CHECK (launch_refusal_request_id ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'),
  ADD COLUMN launch_refused_at timestamptz,
  DROP CONSTRAINT native_material_allocations_epoch_id_key,
  DROP CONSTRAINT native_material_allocations_check,
  ADD CONSTRAINT native_material_allocations_check CHECK (
    (state='pending' AND task_arn IS NULL AND bound_at IS NULL AND stopped_at_ms IS NULL AND observed_at_ms IS NULL)
    OR (state='abandoned' AND task_arn IS NULL AND bound_at IS NULL AND stopped_at_ms IS NULL AND observed_at_ms IS NULL
      AND ((launch_claimed_at IS NULL AND launch_configuration_sha256 IS NULL AND launch_refusal_request_id IS NULL)
        OR (launch_claimed_at IS NOT NULL AND launch_refusal_request_id IS NOT NULL)))
    OR (state='bound' AND task_arn IS NOT NULL AND bound_at IS NOT NULL AND stopped_at_ms IS NULL AND observed_at_ms IS NULL)
    OR (state='retired' AND task_arn IS NOT NULL AND bound_at IS NOT NULL AND stopped_at_ms IS NOT NULL
      AND observed_at_ms IS NOT NULL AND stopped_at_ms >= floor(extract(epoch FROM created_at)*1000)::bigint
      AND observed_at_ms >= stopped_at_ms)
  ),
  ADD CONSTRAINT native_material_launch_refusal_ck CHECK (
    (launch_refusal_request_id IS NULL AND launch_refused_at IS NULL)
    OR (launch_refusal_request_id IS NOT NULL AND launch_refused_at IS NOT NULL AND state='abandoned'
      AND launch_claimed_at IS NOT NULL AND launch_refused_at >= launch_claimed_at)
  );
CREATE INDEX native_material_allocations_epoch_idx ON documents.native_material_allocations(epoch_id);

CREATE OR REPLACE FUNCTION documents.protect_native_material_allocation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.state NOT IN ('retired','abandoned') OR EXISTS (SELECT 1 FROM documents.cover_letters WHERE id = OLD.document_id) THEN
      RAISE EXCEPTION 'native allocation is not retired' USING ERRCODE = '55000';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    PERFORM identity.require_active_candidate(NEW.user_id);
    PERFORM 1 FROM documents.native_material_admission
      WHERE user_id = NEW.user_id AND application_id = NEW.application_id AND epoch_id = NEW.epoch_id
        AND sealed_at IS NULL FOR UPDATE;
    IF NOT FOUND OR NEW.state <> 'pending' OR NOT EXISTS (
      SELECT 1 FROM documents.cover_letters d JOIN documents.cover_letter_work_authorizations w
        ON w.document_id = d.id AND w.user_id = d.user_id
      WHERE d.id = NEW.document_id AND d.user_id = NEW.user_id AND d.application_id = NEW.application_id
        AND d.status = 'pending' AND d.material_work_id IS NULL AND w.id = NEW.work_id
        AND w.purpose = 'provider_dispatch' AND w.state = 'issued' AND w.request_sha256 = NEW.request_sha256
        AND clock_timestamp() < w.expires_at AND clock_timestamp() < w.consent_expires_at
        AND NOT EXISTS (SELECT 1 FROM documents.native_material_admission h
          WHERE h.user_id = NEW.user_id AND h.application_id = NEW.application_id
            AND h.minimum_work_issued_at IS NOT NULL AND w.issued_at <= h.minimum_work_issued_at)
        AND NOT EXISTS (SELECT 1 FROM documents.cover_letter_work_authorizations prior_work
          WHERE prior_work.document_id = d.id AND prior_work.purpose IN ('private_slots', 'final_document'))
    ) THEN RAISE EXCEPTION 'native launch intent is unavailable' USING ERRCODE = '55000'; END IF;
    RETURN NEW;
  END IF;
  IF NEW.id <> OLD.id OR NEW.user_id <> OLD.user_id OR NEW.application_id <> OLD.application_id
    OR NEW.epoch_id <> OLD.epoch_id OR NEW.document_id <> OLD.document_id OR NEW.work_id <> OLD.work_id
    OR NEW.request_sha256 <> OLD.request_sha256 OR NEW.cluster_arn <> OLD.cluster_arn
    OR NEW.task_definition_arn <> OLD.task_definition_arn OR NEW.container_name <> OLD.container_name
    OR NEW.created_at <> OLD.created_at OR (OLD.task_arn IS NOT NULL AND NEW.task_arn IS DISTINCT FROM OLD.task_arn)
    OR (OLD.bound_at IS NOT NULL AND NEW.bound_at IS DISTINCT FROM OLD.bound_at)
    OR (OLD.state IN ('retired','abandoned') AND NEW IS DISTINCT FROM OLD)
    OR (NEW.state <> OLD.state AND NOT ((OLD.state = 'pending' AND NEW.state = 'bound') OR (OLD.state = 'bound' AND NEW.state = 'retired') OR (OLD.state = 'pending' AND NEW.state = 'abandoned'))) THEN
    RAISE EXCEPTION 'native allocation identity and terminal proof are immutable' USING ERRCODE = '55000';
  END IF;
  IF (NEW.launch_refusal_request_id, NEW.launch_refused_at) IS DISTINCT FROM (OLD.launch_refusal_request_id, OLD.launch_refused_at)
    AND NOT (OLD.state = 'pending' AND NEW.state = 'abandoned' AND OLD.launch_claimed_at IS NOT NULL
      AND OLD.task_arn IS NULL AND NEW.launch_refusal_request_id IS NOT NULL
      AND NEW.launch_refused_at IS NOT NULL AND NEW.launch_refused_at <= clock_timestamp()) THEN
    RAISE EXCEPTION 'native launch refusal metadata immutable' USING ERRCODE='55000';
  END IF;
  IF NEW.state = 'abandoned' AND NEW.launch_refusal_request_id IS NULL THEN
    PERFORM 1 FROM documents.native_material_admission
      WHERE user_id=NEW.user_id AND application_id=NEW.application_id
        AND epoch_id=NEW.epoch_id AND sealed_at IS NOT NULL FOR UPDATE;
    IF NOT FOUND OR OLD.launch_claimed_at IS NOT NULL OR NEW.launch_claimed_at IS NOT NULL THEN
      RAISE EXCEPTION 'native no-launch cancellation unavailable' USING ERRCODE='55000';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
