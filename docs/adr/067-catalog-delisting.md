# ADR-067: A posting can leave the catalog and still open from a candidate's records

Status: Accepted by the owner's direction 2026-12-23; released and run in AWS development 2026-12-24
Date: 2026-12-23

## Context

The owner asked to remove every posting from the job catalog without touching any candidate's saved
jobs or applications. The existing ways to hide a posting (`expired`, `withdrawn`, `blocked`, and the
synthetic retirement command) hide it everywhere. A saved job keeps its own copy of the title,
company and locations, but it stops opening. An application keeps only the posting's identifier, so
its title is lost and a started application cannot go on. Deleting the posting does the same.

## Decisions

1. **Delisting is separate from status.** `jobs.canonical_jobs.delisted_at` takes a posting out of
   search, the sitemap and the public job page. Status, description and sources do not change, so a
   signed-in candidate can still open it from a saved job or an application, and go on with a
   started one.
2. **Reading the source again does not list the posting again.** Ingestion still refreshes it, which
   keeps it open for the candidate for as long as the employer keeps it open. Delisting is undone by
   clearing the column; there is no route or screen for it.
3. **One fixed command clears a development catalog.** It deletes postings that no candidate record
   refers to and that have no append-only history, and delists all the others. It keeps blocked
   postings, because deleting one would let its source bring it back. No append-only guard is
   switched off.
4. **The command is planned first.** Inspect returns counts and a digest of the exact plan. Clear
   needs that digest, holds the tables still, and commits only if every saved job, application,
   packet and attempt is byte for byte the same, the same ones still open, and nothing is listed. It can be told to leave the postings
   that users shared since a given time; those stay listed.
5. **Deletion is permanent.** Recovery is a database snapshot taken just before, or reading the
   source again, which gives the posting a new identifier.

## Consequences

- The command does not pause ingestion or sharing. While a source is enabled, its postings return at
  its next run.
- A user who shares a posting that is delisted and still open is told we already have it and that it
  may be hidden from search.
- A delisted posting still expires. When it does, it stops opening, as any closed posting does today.
- The command reads the Matching, Applications and Documents tables to find what must stay. That is
  allowed for this operator command only.
