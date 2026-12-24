# ADR-068: An application keeps its own copy of the job's title and company

Status: Accepted by the owner 2026-12-23; released to AWS development 2026-12-24
Date: 2026-12-23

## Context

An application stored only the posting's identifier. When the posting expired or left the catalog, the
Applied list could say only "Posting no longer available". With the hourly import paused after the
catalog was emptied ([ADR-067](067-catalog-delisting.md)), that would reach every application within
about 30 days.

## Decisions

1. **The copy is taken when the application is started and never changes.** Applications owns it:
   `applications.applications.job_title` and `job_company`, both set or neither. It is a label. It is
   not evidence, and the job revision and approval checks do not use it.
2. **Applications that already exist are filled once, by the migration.** That one statement reads the
   Jobs tables, with the update guard off, because a submitted application refuses every update. No
   other Applications code may read them.
3. **The copy travels beside the list, in `ApplicationPage.jobs`, not inside `Application`.** Installed
   extensions refuse an `Application` with a field they do not know.
4. **The live posting comes first.** The Applied list uses the copy only when the posting cannot be read.
5. **The candidate's data export includes the copy.** Deleting the candidate deletes it with the row.

## Consequences

- Release order: the web app and the export reader first, then Applications migration 0018, then the
  Gateway. An older reader refuses the new export fields and the new page field.
- A posting that was deleted before the migration leaves its applications without a copy.
- The description is not copied, so a closed posting still cannot be read.
