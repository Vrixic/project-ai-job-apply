-- ADR-072. When the employer names no department, the AI picks one from a fixed list after the job is
-- published. It is kept beside the employer's `department`, which is never written, so the job
-- revision that applications are bound to does not change. The list itself is enforced in code.
-- Nothing is queued for existing jobs; an operator command does that.
ALTER TABLE jobs.canonical_jobs
  ADD COLUMN suggested_department text,
  -- Who chose it: the AI with its model, prompt and list version, or the catch-all.
  ADD COLUMN suggested_department_record jsonb,
  -- Set while a choice is waiting; the time it may next be tried.
  ADD COLUMN department_choice_due_at timestamptz,
  ADD COLUMN department_choice_attempts smallint NOT NULL DEFAULT 0,
  ADD CONSTRAINT canonical_jobs_suggested_department_ck CHECK (
    (suggested_department IS NULL AND suggested_department_record IS NULL) OR COALESCE(
      suggested_department = btrim(suggested_department)
      AND char_length(suggested_department) BETWEEN 1 AND 60
      AND suggested_department_record ->> 'source' IN ('ai', 'catch_all')
      AND suggested_department_record ->> 'listVersion' ~ '^job-departments-v[0-9]{1,4}$'
      AND ((suggested_department_record ->> 'source' = 'ai')
        = (suggested_department_record ?& ARRAY['model', 'promptVersion'])), false)
  ),
  ADD CONSTRAINT canonical_jobs_department_choice_attempts_ck CHECK (
    department_choice_attempts BETWEEN 0 AND 4
  );

CREATE INDEX canonical_jobs_department_choice_due_idx
  ON jobs.canonical_jobs (department_choice_due_at, id)
  WHERE department_choice_due_at IS NOT NULL;
