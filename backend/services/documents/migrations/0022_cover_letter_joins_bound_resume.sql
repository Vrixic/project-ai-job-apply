-- ADR-059 amendment 2026-12-09 ("resume and cover letter together"), decision 26. An application may
-- hold one cover-letter task beside its one resume task, so a candidate can apply with both. The cover
-- letter joins the open epoch of a resume whose task is bound; it never rotates that epoch and never
-- joins a resume still launching or already settled. Withdrawal and disposal still seal the one epoch
-- and wait for every task of it, so nothing about retirement changes. A launch-rejected generation is
-- terminal here as it is everywhere else. A resume still cannot start beside a live cover letter.
CREATE OR REPLACE FUNCTION documents.guard_cover_letter_resume_exclusion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM documents.native_material_admission WHERE user_id=NEW.user_id AND application_id=NEW.application_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM documents.native_resume_generations WHERE user_id=NEW.user_id AND application_id=NEW.application_id
    AND ((state NOT IN ('retired','abandoned','launch_rejected') AND (epoch_id<>NEW.epoch_id OR state<>'bound'))
      OR (epoch_id=NEW.epoch_id AND state<>'bound'))) THEN
    RAISE EXCEPTION 'original native resume allocation remains' USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION documents.guard_cover_letter_resume_exclusion() FROM PUBLIC;
