# ADR-073: Nothing tells people that a job came from a user's share

Status: Accepted by owner direction, 2026-12-31 ("lets remove this: 'Shared by a user, not confirmed
with the employer' that should not be stated at all").

Supersedes only the label in [ADR-066](066-ai-review-decides-shared-jobs.md) (the last sentence of
decision 4, and the label as a control under Consequences) and in
[ADR-069](069-jobs-shared-from-any-website.md) (decision 5). Everything else in both stands.

## Context

A job known only from a user's share carried the line "Shared by a user, not confirmed with the
employer" in the job list, on the job page and on the public job page. Most jobs in the catalog are
shared, so most jobs carried it.

## Decision

1. **The label is gone, with nothing in its place.** No other wording, icon or tooltip says it. A
   shared job looks like any other.
2. **The extension no longer promises it.** Before a Workday or other-website job is shared, the panel
   says only that we review the job before adding it to search.
3. **The record stays.** Where a job came from is still stored as before. Review, takedown, scam
   reports, duplicate checks and the admin console use it. The API still sends `unconfirmedShare`
   and each source's `provenance`; candidate screens must not show them.

## Consequences

- A person can no longer tell from our screens that a posting was not checked with the employer. The
  controls left against a convincing fake are the code checks, the AI review, three scam reports and
  takedown.
- A contributor is still told why their own share was rejected, including that a posting could not be
  confirmed. That is about their share, not a label on a job.
- The website change needs no Gateway release. The extension's new words need a new extension build.
