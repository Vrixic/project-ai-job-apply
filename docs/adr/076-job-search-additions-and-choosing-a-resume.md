# ADR-076: Added-first search, every way of working, and choosing a resume

Status: Accepted by owner direction, 2027-01-01 (items 5, 9 and 21 of the second UI simplification).
ADR-075 belongs to other work.

## Context

Job search could not show the newest additions first or filter by way of working, and the catalog
keeps only one work mode per job although a posting can offer several, even all three. An
application made with the candidate's own resume always took the newest upload.

## Decision

1. **The `added` sort orders by `first_observed_at`, newest first.** That time is written once, when
   the job is created. Checking, updating, delisting, withdrawing or merging never changes it. The
   existing sorts and their cursors are unchanged.
2. **Ways of working are read from the posting at search time, not stored.** One SQL definition
   (`offered-work-modes.ts`) serves both the filter and `include: ["workModes"]`. It adds the
   employer's stored mode, the locations, the title where a mode stands apart, and explicit phrases
   about the job in the description.
3. **A missing way of working is better than an invented one.** Denials, questions, conditions, part
   of the week, and other things called remote, hybrid or on-site add nothing. "This role is not
   remote" also removes remote found elsewhere, except the employer's stored mode. A job that does
   not say returns no `workModes` and matches no filter.
4. **New search inputs are signed into the cursor only when present**, so older cursors still
   verify. Without `include` the response has no new field.
5. **`resumeDocumentId` names one of the candidate's own uploads**, only with `resume: "uploaded"`.
   Without it the newest is used. An unknown, deleted, held or foreign identifier gives one answer,
   409 `application_resume_unavailable`, and never falls back to another resume.
6. **A packet stays bound to its own document.** Whether its resume is still current is checked by
   the document identifier the packet already carries, not against the newest upload. Another upload
   no longer invalidates an approval of the exact file the candidate reviewed. Deleting or replacing
   that document still does.

## Consequences

- No migration, worker or Documents release is needed. The Documents runtime already describes one
  named resume.
- The way-of-working filter reads descriptions: about half a millisecond a job locally for a 7,000
  character posting. If the catalog grows to many thousands of jobs, store the result instead.
- The server never rebuilds an uploaded-resume packet by itself. A client that saves answers must
  send the packet's resume again (`sourceFactIds` of `documents.resume`), or the newest is used.
