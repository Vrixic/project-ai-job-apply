# ADR-072: A department chosen from our own list when the employer names none

Status: Accepted by owner direction, 2026-12-30 ("lets not leave the department empty if none is
found, lets give the AI a few options based on the job title and description ... the AI can only use
a selection of choice not come up with anything it wants"). Off by default.
Released to AWS development and turned on there on 2026-12-31.

Adds a second use of the OpenAI model that [ADR-066](066-ai-review-decides-shared-jobs.md) uses. It
changes nothing about how that review decides.

## Context

Many postings name no department, so the Department column of the job list is often empty.

## Decision

1. **One fixed list**, `job-departments-v1`, in `backend/services/jobs/src/job-departments.ts`:
   Engineering, Data & Analytics, IT, Product, Design & Creative, Marketing & Communications, Sales,
   Customer Support, Operations & Administration, Finance & Accounting, Legal & Compliance, Human
   Resources, Science & Research, Healthcare, Education, Retail & Hospitality, Manufacturing &
   Trades, Transport & Logistics, Security & Safety, Other. A change to the list is a new version.
2. **The employer always wins.** A department the employer named is kept exactly. The AI is asked
   only when it is missing or blank, and a department the employer adds later is shown instead.
3. **Held to the list three times.** The provider's strict output schema allows only the list; the
   gateway refuses any other answer and repairs nothing; the store refuses it again before writing.
   A read shows a stored value only while it is on the list. The posting is sent as quoted data, so
   the worst a hostile posting can do is get the wrong entry from the list.
4. **A separate question, after the job is public.** It is not part of the accept or reject question.
   That prompt was proven live and has no evaluation set, so a second job in it could move safety
   decisions without anyone noticing. Jobs already in the catalog need a separate question anyway.
   It runs last in the scheduled function, normally in the run that publishes the job, so it can
   never block, delay or change an acceptance.
5. **Failure ends in "Other".** At most three attempts: at once, after 10 minutes and after 6 hours.
   The attempt is counted before the model is asked. Until then the column stays empty. When the key
   cannot be read, nothing is asked and no attempt is used.
6. **Kept apart from the employer's value.** It lives in its own columns with a record of who chose
   it (the AI with model, prompt and list version, or the catch-all) and when. `department` is never
   written, because the revision that approved applications are bound to includes it.
7. **Shown, and marked where there is room.** The list shows the department alone. The job page adds
   "(suggested)". The API returns it in a separate field, `suggestedDepartment`, and only when asked:
   installed extensions refuse a job with a field they do not know, and hash `department`.
8. **Existing jobs only by command.** An operator inspects, then queues exactly what was inspected.
   [Runbook](../operations/job-department-choice.md).
9. **Its own switch**, `department_choice_enabled`, off by default.

## Consequences

- One more short model call for a job without a department: the title and at most 8,000 characters of
  the description. About $0.0003 a job by estimate; not measured.
- The public job page keeps showing only the employer's department.
- Search text does not match a chosen department.

## Amendment 2026-12-31

The owner asked to remove "(suggested)" from the job page as unnecessary. A chosen department is now
shown there like an employer's own. This replaces that part of decision 7; the record of who chose it
and the separate API field stay.
