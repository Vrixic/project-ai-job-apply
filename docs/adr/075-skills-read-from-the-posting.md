# ADR-075: Skills read from the posting and shown on the job page

Status: Accepted by owner direction, 2026-12-31 ("add a new section to the jobs we have in our catalog
called Skills, these will come from the job posting and the AI"). The owner chose design A, tags, from
three mock-ups. Released to development on
2027-01-01 and switched on there; amended the same day, below.

Adds a third use of the OpenAI model that [ADR-066](066-ai-review-decides-shared-jobs.md) uses, built
like [ADR-072](072-ai-chosen-department.md). It changes nothing about how the review decides.

## Context

What a job asks for is spread through a long description. A short list lets a candidate see it at once.

## Decision

1. **Concrete skills only**: tools, software, languages, methods, trade techniques, licenses and
   certificates. No general traits, years of experience, degrees or physical demands. At most 30.
2. **Only the posting's own words.** The model points at words; code decides. A skill is stored only if
   its exact words stand by themselves in the description ("Java" is not in "JavaScript"), and it is
   checked again on every read. Nothing is repaired or translated. An answer with no grounded skill at
   all counts as a failed answer.
3. **The posting is untrusted data.** It is sent as quoted data, and the answer must match a strict
   schema. Addresses and odd characters are refused. The worst a hostile posting can do is have its
   own words listed.
4. **Two levels**, "asked" and "preferred". The second is used only when the posting calls a skill
   optional. Code checks the words, not the level: the level is the model's reading.
5. **A separate question, after the job is public**, last in the scheduled function. It can never
   block, delay or change an acceptance.
6. **Failure leaves no skills.** At most three attempts: at once, after 10 minutes and after 6 hours,
   each counted before the model is asked. Without the key, no attempt is used.
7. **Kept beside the employer's text**, with the model, the prompt version, the hash of the description
   that was read and the time. The revision that applications are bound to does not change. A
   posting published again with a changed description is read again.
8. **Returned only when asked**, with `include=suggestedDepartment,skills`. Installed extensions refuse
   a job with a field they do not know. The website falls back to the old query when a Gateway refuses
   the new one, so either may be released first.
9. **Shown on the signed-in job page only**, between the Apply card and the description, as tags. The
   headings "Asked for" and "Nice to have" appear only when some are optional. A group of more than 10
   shows 8 and a button for the rest. Without skills there is no section, whether the posting names
   none or was not read yet.
10. **Existing jobs only by command.** An operator inspects, then queues exactly what was inspected.
    [Runbook](../operations/job-skills.md).
11. **Its own switch**, `job_skills_enabled`, off by default. It needs `ai_review_enabled`.

## Amendment, 2027-01-01: better picks

The owner asked to improve the picks before existing jobs are filled. The first real reading listed
duty phrases such as "automation tools" ahead of Docker and Python.

1. **Question 2** (`job-skills-v2`): only names a person would put in the skills list of a resume, no
   duties or general words, the named tools, languages, licenses and certificates first, and at most 20.
   The limit of 30 in code stays.
2. **Tags start with a capital letter.** Code does this, and the model may change only capital letters.
   Short names that are written small, such as dbt and iOS, stay. The words must still stand in the
   posting.
3. **A job read with an older question can be read again**, by the same operator command as existing
   jobs, never by itself. It keeps its skills until the new answer is stored.

## Consequences

- One more model call for every published job, with up to 50,000 characters of the description. The
  cost is not measured.
- A skill the posting names only in its title, or that the model spells differently, is not shown.
- Skills are not used for search, for matching or in resumes and cover letters.
- The public job page does not show skills.
