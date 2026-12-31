# Releasing and using the department choice

Covers [ADR-072](../adr/072-ai-chosen-department.md) (D7-013), development only. Status: not released.
Every step below needs the owner's own yes at the time.

## Release order

1. **Migrate.** Publish the migration image and apply Jobs migration 0034. It adds four columns, two
   checks and one index, and changes no job. The new code must not run before it: every job read
   selects the new column.
2. **Release the functions**: the Gateway, and the scheduled and signal shared-jobs functions. They
   may go in one plan. The Gateway released on 2026-12-31 (`4b3ab473`) refuses the
   `include=suggestedDepartment` query, so another Gateway release is needed.
   Only after it is live may the website ask for the suggested department, in
   `frontend/web/app/api/platform/jobs/[jobId]/route.ts`. Asking sooner stops every job from opening.
3. **Turn it on**: `department_choice_enabled = true` in `d2_community_runtime`. It needs
   `ai_review_enabled`, and uses its key, network path and time limit. New jobs without a department
   get one from now on.
4. **Fill existing jobs**, below. Do this only after step 3, or the queue waits.

Undo: turn the switch off, or put the previous packages back. The migration stays.

## Fill existing jobs

Both commands are direct invokes of the scheduled function's live alias. Use the exact schedule rule
ARN from the live input.

Look first. This changes nothing and returns `missing` and a `fingerprint`:

```json
{ "schemaVersion": 1, "action": "inspect-job-departments", "scheduleRuleArn": "<rule ARN>" }
```

Then queue exactly those jobs, at most 200 in one command:

```json
{
  "schemaVersion": 1,
  "action": "queue-job-departments",
  "scheduleRuleArn": "<rule ARN>",
  "expectedFingerprint": "<fingerprint>",
  "confirmation": "QUEUE-INSPECTED-JOB-DEPARTMENTS"
}
```

If the set of jobs changed in between, nothing is queued; inspect again. Repeating is safe: jobs with an
employer's department, one the AI chose, or a place in the queue are never picked. A job that got
"Other" because every attempt failed is picked again.

The scheduled runs then take up to ten jobs each, so 35 jobs need about four runs. Inspect again at
the end: `missing` counts only jobs that would still be queued.

## What to watch

`DepartmentsChosen`, `DepartmentsCaughtAll`, `DepartmentsRetried` and `DepartmentChoiceFailed` in the
scheduled function's metrics. No alarm uses them: a failure leaves an empty department, never a missing job.
