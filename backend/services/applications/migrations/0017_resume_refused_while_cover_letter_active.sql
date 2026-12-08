-- D3.2-R6: a resume request made while the application's cover letter task is still live is refused by
-- Documents, and the dispatcher used to retry it silently until delivery failed as lease_expired, which
-- the candidate saw as "took longer than expected". That task keeps its material in memory until expiry,
-- so retrying cannot outlast it. The dispatcher now completes such a request without a task under the
-- positive result 'cover_letter_active', so the page can say why. Existing rows stay valid; the receipt
-- immutability trigger from 0011 already covers any non-null result.
ALTER TABLE applications.outbox DROP CONSTRAINT outbox_resume_execution_ck;
ALTER TABLE applications.outbox ADD CONSTRAINT outbox_resume_execution_ck CHECK ((
  (resume_execution_arn IS NULL AND resume_dispatch_result IS NULL)
  OR (event_type='application.resume-preparation.requested.v1' AND status='published'
    AND resume_workflow_arn IS NOT NULL AND (
      (resume_dispatch_result IN ('no_resume','cover_letter_active') AND resume_execution_arn IS NULL)
      OR (resume_dispatch_result='started' AND resume_execution_arn IS NOT NULL
        AND length(resume_execution_arn) <= 1024
        AND left(resume_execution_arn,length(resume_workflow_arn || '/durable-execution/resume-' || id::text || '/'))
          = resume_workflow_arn || '/durable-execution/resume-' || id::text || '/'
        AND substring(resume_execution_arn FROM length(resume_workflow_arn || '/durable-execution/resume-' || id::text || '/')+1)
          ~ '^[A-Za-z0-9_-]{1,128}$')
    ))
) IS TRUE);
