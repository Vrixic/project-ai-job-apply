# ADR-077: Recording a submission after its approval lapsed

Status: Accepted by owner direction, 2027-01-01. Extends the manual submission path (D3-018) and the
candidate attestation in ADR-053. Nothing in either is removed.

## Context

An approved application waits for the candidate to answer "Did you submit it?". Recording "I
submitted it" first started a manual attempt, and an attempt may only start from an approval that
still holds. Once the job left the catalog or the approval ran out, the platform ended the approval
instead. The website therefore refused to ask, and an application that had been sent stayed in the
list and was never counted as submitted.

Starting a submission and recording one that already happened are different. Only the first can send
anything to an employer.

## Decision

1. **One command records it: `POST /v1/applications/{id}/recorded-submissions`.** It opens a manual
   attempt and confirms it with the candidate's attestation in one transaction, so the application
   goes from approved to applied. No open attempt is ever visible, and nothing can submit from it.
2. **It applies only when the approval can no longer start a submission**: the job is gone or
   changed, the approval ran out, or a resume, cover letter or saved answer it was bound to is gone
   or changed. While the approval holds, or when only the employer form was not checked, it is
   refused and nothing changes. The ordinary manual path, with its form check, then applies.
3. **The record is bound to what was approved.** The request names the application revision, and the
   attempt carries the approved packet, its hash and its approval. A packet that does not match its
   approval is refused.
4. **Starting is unchanged.** A lapsed approval still cannot start, dispatch or hand over anything.
5. **Duplicate protection is unchanged.** An attempt that holds the packet refuses the command, and
   an application that is not approved is refused. The applied application keeps blocking another
   application for the same job.
6. **It is idempotent.** The same key and body replay the first result, even if the job or the
   documents changed in between. A different body under that key, or an old revision, is a conflict.
7. **The reason is kept.** The `attempt_started` history entry carries why the approval had lapsed.
   The evidence kind stays `user_attested`; it is never shown as the employer's confirmation.

The website asks this command first for every "I submitted it" on an approved application, because
the job may have gone since the page was read. If it is refused as still good, the page continues
with the ordinary path.

## Consequences

- No migration. The command shares the `start_manual_attempt` receipt operation, with its own
  request hash.
- The website works with an older Gateway: where the ordinary path applies it still does, and
  otherwise the page says the answer was not recorded and changes nothing.
- An approval that the platform already ended before this change cannot be recorded this way.
- Duplicate protection compares job identifiers. Two identifiers later merged into one job can still
  hold one application each, as before.
