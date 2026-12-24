-- ADR-068: an application keeps its own copy of the job's title and company, taken when it is started,
-- so it can still name the job after the posting closes or leaves the catalog. Both are set or neither.
ALTER TABLE applications.applications
  ADD COLUMN job_title text,
  ADD COLUMN job_company text,
  ADD CONSTRAINT applications_job_copy_ck CHECK (
    (job_title IS NULL AND job_company IS NULL)
    OR (job_title IS NOT NULL AND job_company IS NOT NULL
      AND job_title = btrim(job_title) AND char_length(job_title) BETWEEN 1 AND 240
      AND job_company = btrim(job_company) AND char_length(job_company) BETWEEN 1 AND 240)
  );

-- One-time copy for the applications that already exist. This is the only place where Applications
-- reads the Jobs tables. A submitted application refuses every update, so its guard is off for this one
-- statement; the table lock taken above keeps every other writer out until the transaction ends.
-- Without the Jobs tables, as in a service-only database, there is nothing to copy.
ALTER TABLE applications.applications DISABLE TRIGGER applications_transition_guard;
DO $$
BEGIN
  IF to_regclass('jobs.canonical_jobs') IS NOT NULL AND to_regclass('jobs.companies') IS NOT NULL THEN
    EXECUTE $copy$
      UPDATE applications.applications AS application
      SET job_title = btrim(left(btrim(job.title), 240)),
        job_company = btrim(left(btrim(company.display_name), 240))
      FROM jobs.canonical_jobs AS job
      INNER JOIN jobs.companies AS company ON company.id = job.company_id
      WHERE job.id = application.canonical_job_id
        AND btrim(job.title) <> '' AND btrim(company.display_name) <> ''
    $copy$;
  END IF;
END;
$$;
ALTER TABLE applications.applications ENABLE TRIGGER applications_transition_guard;

-- From here on the copy cannot change, like the rest of the application's identity.
CREATE OR REPLACE FUNCTION applications.guard_application_transition()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id
    OR NEW.canonical_job_id IS DISTINCT FROM OLD.canonical_job_id
    OR NEW.job_title IS DISTINCT FROM OLD.job_title
    OR NEW.job_company IS DISTINCT FROM OLD.job_company
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'applications identity is immutable' USING ERRCODE = '55000';
  END IF;
  IF OLD.status IN ('applied', 'cancelled') THEN
    RAISE EXCEPTION 'applications terminal state is immutable' USING ERRCODE = '55000';
  END IF;
  IF NEW.revision <> OLD.revision + 1 THEN
    RAISE EXCEPTION 'applications revision must advance by one' USING ERRCODE = '55000';
  END IF;
  IF NEW.updated_at < OLD.updated_at THEN
    RAISE EXCEPTION 'applications chronology cannot regress' USING ERRCODE = '55000';
  END IF;
  IF NEW.status <> OLD.status AND NOT ((OLD.status, NEW.status) IN (
    ('preparing', 'review_required'), ('preparing', 'cancelled'),
    ('review_required', 'approved'), ('review_required', 'cancelled'),
    ('approved', 'review_required'), ('approved', 'submitting'), ('approved', 'cancelled'),
    ('submitting', 'approved'), ('submitting', 'review_required'), ('submitting', 'takeover'),
    ('submitting', 'applied'), ('submitting', 'reconciliation_required'),
    ('takeover', 'approved'), ('takeover', 'applied'), ('takeover', 'reconciliation_required'),
    ('reconciliation_required', 'applied'), ('reconciliation_required', 'approved')
  )) THEN
    RAISE EXCEPTION 'applications status transition % -> % is not allowed', OLD.status, NEW.status
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

-- The candidate's export names the job too. Only the two job fields are new.
CREATE OR REPLACE FUNCTION applications.export_candidate_data(candidate_user_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, applications
AS $$
  SELECT jsonb_build_object(
    'restrictedPacketReferences', jsonb_build_object('schemaVersion', 1, 'packets', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('applicationId', packet.application_id, 'packetId', packet.id,
        'packetHash', packet.packet_hash, 'fieldKeys', (
          SELECT jsonb_agg(field->>'fieldKey' ORDER BY field->>'fieldKey')
          FROM jsonb_array_elements(packet.fields) AS field WHERE field->'protectedValue' = 'true'::jsonb
        )) ORDER BY packet.application_id, packet.version)
      FROM applications.packets packet WHERE packet.owner_user_id = candidate_user_id
        AND packet.restricted_value_id IS NOT NULL
    ), '[]'::jsonb)),
    'applications', jsonb_build_object(
      'schemaVersion', 1,
      'preparations', COALESCE((
        SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
          'id', preparation.id, 'applicationId', preparation.application_id,
          'basePacketId', preparation.base_packet_id, 'state', preparation.state,
          'noticeVersion', preparation.notice_version, 'purpose', preparation.purpose,
          'provider', preparation.provider, 'model', preparation.model, 'categories', preparation.categories,
          'approvedAt', preparation.approved_at, 'expiresAt', preparation.expires_at,
          'generationClaimedAt', preparation.generation_claimed_at,
          'resultPacketId', preparation.result_packet_id, 'errorCode', preparation.error_code,
          'createdAt', preparation.created_at, 'updatedAt', preparation.updated_at
        )) ORDER BY preparation.created_at, preparation.id)
        FROM applications.packet_preparations preparation
        WHERE preparation.owner_user_id = candidate_user_id
      ), '[]'::jsonb),
      'applications', COALESCE((
        SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
          'id', application.id, 'canonicalJobId', application.canonical_job_id,
          'jobTitle', application.job_title, 'jobCompany', application.job_company,
          'status', application.status, 'revision', application.revision,
          'currentPacketId', application.current_packet_id,
          'createdAt', application.created_at, 'updatedAt', application.updated_at
        )) ORDER BY application.created_at, application.id)
        FROM applications.applications application
        WHERE application.owner_user_id = candidate_user_id
      ), '[]'::jsonb),
      'packets', COALESCE((
        SELECT jsonb_agg(
          jsonb_strip_nulls(jsonb_build_object(
            'id', packet.id, 'applicationId', packet.application_id, 'version', packet.version,
            'packetHash', packet.packet_hash, 'jobRevision', packet.job_revision,
            'formAdapterId', packet.form_adapter_id, 'formVariantId', packet.form_variant_id,
            'formHash', packet.form_hash, 'resumeHash', packet.resume_hash,
            'coverLetterHash', packet.cover_letter_hash, 'createdAt', packet.created_at
          )) || jsonb_build_object('fields', (SELECT COALESCE(jsonb_agg(field - 'protectedValue' ORDER BY position), '[]'::jsonb) FROM jsonb_array_elements(packet.fields) WITH ORDINALITY AS entry(field, position))) ||
          CASE WHEN jsonb_array_length(packet.temporary_materials) = 0 THEN '{}'::jsonb ELSE
            jsonb_build_object('temporaryMaterials', (
              SELECT jsonb_agg(reference - 'ownerUserId' - 'applicationId' ORDER BY reference->>'kind')
              FROM jsonb_array_elements(packet.temporary_materials) AS reference
            )) END
          ORDER BY packet.application_id, packet.version
        )
        FROM applications.packets packet
        WHERE packet.owner_user_id = candidate_user_id
      ), '[]'::jsonb),
      'approvals', COALESCE((
        SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
          'id', approval.id, 'packetId', approval.packet_id,
          'applicationId', approval.application_id, 'packetHash', approval.packet_hash,
          'acknowledgedFieldKeys', to_jsonb(approval.acknowledged_field_keys),
          'approvedAt', approval.approved_at, 'expiresAt', approval.expires_at,
          'invalidatedAt', approval.invalidated_at,
          'invalidationReason', approval.invalidation_reason
        )) ORDER BY approval.approved_at, approval.id)
        FROM applications.approvals approval
        WHERE approval.owner_user_id = candidate_user_id
      ), '[]'::jsonb),
      'attempts', COALESCE((
        SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
          'id', attempt.id, 'applicationId', attempt.application_id,
          'packetId', attempt.packet_id, 'sequence', attempt.sequence,
          'status', attempt.status, 'adapterId', attempt.adapter_id,
          'adapterVersion', attempt.adapter_version, 'startedAt', attempt.started_at,
          'dispatchedAt', attempt.dispatched_at, 'resolvedAt', attempt.resolved_at,
          'evidenceKind', attempt.evidence_kind,
          'evidenceObservedAt', attempt.evidence_observed_at,
          'evidenceProviderReference', attempt.evidence_provider_reference
        )) ORDER BY attempt.application_id, attempt.sequence)
        FROM applications.attempts attempt
        WHERE attempt.owner_user_id = candidate_user_id
      ), '[]'::jsonb),
      'history', COALESCE((
        SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
          'applicationId', event.application_id, 'seq', event.seq, 'kind', event.kind,
          'fromStatus', event.from_status, 'toStatus', event.to_status,
          'packetId', event.packet_id, 'attemptId', event.attempt_id,
          'reasonCode', event.reason_code, 'occurredAt', event.occurred_at
        )) ORDER BY event.application_id, event.seq)
        FROM applications.history event
        WHERE event.owner_user_id = candidate_user_id
      ), '[]'::jsonb)
    ),
    'audit', jsonb_build_object(
      'events', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'owner', 'applications', 'action', 'applications.' || event.kind,
          'resourceType', 'application', 'resourceId', event.application_id,
          'occurredAt', event.occurred_at
        ) ORDER BY event.occurred_at, event.application_id, event.seq)
        FROM applications.history event
        WHERE event.owner_user_id = candidate_user_id
      ), '[]'::jsonb)
    )
  )
$$;
REVOKE ALL ON FUNCTION applications.export_candidate_data(uuid) FROM PUBLIC;
