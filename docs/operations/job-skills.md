# Releasing and using skills read from postings

Covers [ADR-075](../adr/075-skills-read-from-the-posting.md) (D7-013), development only. Status:
released and switched on in development on 2027-01-01. Existing jobs are not filled. The second version
of the question is built, not released, and not yet tried on the real model. Every step below needs the
owner's own yes at the time.

## Release order

1. **Migrate.** Publish the migration image and apply Jobs migration 0035. It adds four columns, two
   checks and one index, and changes no job. The new code must not run before it: every job read
   selects the new column.
2. **Release the functions**: the Gateway, and the scheduled and signal shared-jobs functions. They
   may go in one plan. Jobs published from now on wait in the queue. The website may be released before
   or after this step; until the Gateway is new it shows no skills and makes one extra request per
   job opened.
3. **Turn it on**: `job_skills_enabled = true` in `d2_community_runtime`. It needs `ai_review_enabled`,
   and uses its key, network path and time limit. This is the first use of the real model: compare the
   skills of the first few jobs with their postings before going on.
4. **Fill existing jobs**, below. Do this only after step 3, or the queue waits.

Undo: turn the switch off. Stored skills stay visible; to hide them, put the previous Gateway back. The
migration stays.

## Fill existing jobs

Both commands are direct invokes of the scheduled function's live alias. Use the exact schedule rule
ARN from the live input.

Look first. This changes nothing and returns `missing` and a `fingerprint`:

```json
{ "schemaVersion": 1, "action": "inspect-job-skills", "scheduleRuleArn": "<rule ARN>" }
```

Then queue exactly those jobs, at most 200 in one command:

```json
{
  "schemaVersion": 1,
  "action": "queue-job-skills",
  "scheduleRuleArn": "<rule ARN>",
  "expectedFingerprint": "<fingerprint>",
  "confirmation": "QUEUE-INSPECTED-JOB-SKILLS"
}
```

If the set of jobs changed in between, nothing is queued; inspect again. Repeating is safe: a job whose
current description was read with the current question, or that has a place in the queue, is never picked. A job whose three
attempts all failed is picked again.

The scheduled runs then take up to ten jobs each, fewer when time runs short. Inspect again at the end.

After a release that changes the question (`jobSkillsPromptVersion`), the same two commands pick every job
read with the older one. They keep their skills until the new answer is stored. The command
always takes all of them, up to 200, so first share one new posting and compare its skills with its words.

## What to watch

`JobSkillsRead`, `JobSkillsNone`, `JobSkillsDropped`, `JobSkillsRetried`, `JobSkillsGaveUp` and
`JobSkillsFailed` in the scheduled function's metrics. Many `JobSkillsDropped` means the model is not
copying the posting's words. No alarm uses them: a failure leaves a job without skills, never a missing
job.
