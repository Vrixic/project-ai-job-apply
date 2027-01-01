-- ADR-075. Skills the AI read from a published posting, each one checked against the posting's own
-- words in code. They are kept beside the employer's text, which is never written, so the job
-- revision that applications are bound to does not change.
-- Nothing is queued for existing jobs; an operator command does that.
ALTER TABLE jobs.canonical_jobs
  -- NULL: not read yet. An empty list: read, and the posting names none.
  ADD COLUMN skills jsonb,
  -- The model, the prompt version, the hash of the description that was read, and when.
  ADD COLUMN skills_record jsonb,
  -- Set while a posting waits to be read; the time it may next be tried.
  ADD COLUMN skills_due_at timestamptz,
  ADD COLUMN skills_attempts smallint NOT NULL DEFAULT 0,
  ADD CONSTRAINT canonical_jobs_skills_ck CHECK (
    (skills IS NULL AND skills_record IS NULL) OR COALESCE(
      CASE WHEN jsonb_typeof(skills) = 'array' THEN jsonb_array_length(skills) <= 30 ELSE false END
      AND skills_record ?& ARRAY['model', 'promptVersion', 'descriptionHash', 'readAt'], false)
  ),
  ADD CONSTRAINT canonical_jobs_skills_attempts_ck CHECK (skills_attempts BETWEEN 0 AND 4);

CREATE INDEX canonical_jobs_skills_due_idx
  ON jobs.canonical_jobs (skills_due_at, id)
  WHERE skills_due_at IS NOT NULL;
