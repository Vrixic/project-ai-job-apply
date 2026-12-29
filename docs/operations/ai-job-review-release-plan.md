# Release plan: AI review of user-shared jobs

Status: all three approvals were given and carried out on 2026-12-23 and 2026-12-24 UTC. "Today" below
means before the release. **The live test passed on 2026-12-24** for an
employer-checked job and a Workday job, and a live AI rejection was confirmed on 2026-12-28. AWS was shut down after the release, which turns sharing, the review and any-employer reading off. A later test must switch them on
again, from the newest live input and not from the file names below, and needs the owner's yes.
The hourly job import was removed in the same period, so new jobs now come only from shares.
Covers [ADR-066](../adr/066-ai-review-decides-shared-jobs.md) (D7-013), development only.

Based on the repository at `ca89a899`. The running code, settings and network below were read from AWS at
2026-12-23 22:29 UTC and match the 19:18 UTC release record. The database's migration list comes from
that record; the migration step reads the real one before it changes anything.

## What is live today

| Part | Today | Needed |
|---|---|---|
| Database | Trust to 0006, Jobs to 0028 | Trust 0007, Jobs 0029, 0030, 0031 |
| Gateway | built from `951a5ba9` | current main |
| Shared-jobs functions (scheduled and signal) | deployed, sharing off, built from `8b53c8e0` | current main |
| Export and account-deletion function (`profile-readiness-activity`) | built from `aff8d0c8` (2026-11-12) | current main |
| Web app | already on Vercel | nothing |
| Public job functions | public job address is closed in development | released 2026-12-28; the first call still failed on 2026-12-29 with the five-second limit; before opening it, release the one-sign-in fix and run the [first-call check](public-job-first-call-check.md) |

## Approval 1: release the code, sharing still off

0. **Confirm.** Pin the Terraform helper to current main, and get a plan with 0
   changes from the last live input (`resume-r8-c`). Wait until no resume or cover-letter task runs;
   repeat that check before every apply. Only one session may use Terraform.
1. **Publish** the migration image and three packages: the export function, the Gateway and the
   shared-jobs functions. This uploads files and changes nothing that runs. No branch switch or build
   may happen while the migration image builds.
2. **Release the export function.** It must know the new rejection reasons before any are stored, or a
   user's data export fails.
3. **Back up, then migrate.** Take a database snapshot, point the one-off migration task at the new
   image, run it, and check its seven log lines. Reports start to hide shared jobs from this moment.
4. **Release the Gateway and the shared-jobs functions** in one plan. Sharing stays off.
5. **Verify.** A second plan shows 0 changes, health answers 200, and no new alarm sounds. Two were already on:
   ingestion dead letters (6 old messages) and failed preparation work (1).

What changes for users: scam reports hide a shared job, a takedown hides its job, and search labels
unconfirmed jobs.

**Risk to review.** The export function also runs account deletion and resume purge, and it is six weeks
behind, so its release carries every fix merged since. Its plan must change only its code and version.

**Undo.** Put the previous packages back. The migrations stay: each only adds to the schema, and the
Gateway live today keeps working on it. The snapshot is for a damaged database only.

## Approval 2: turn sharing and the AI review on

One settings plan, separate from the release. The first three rows repeat the 2026-12-11 sharing
session, which was 33 changes. The rest are new.

| Setting | Today | Proposed | Why |
|---|---|---|---|
| Sharing (`enabled`, `policy_endpoint_enabled`) | off | on | opens the share, status and admin routes |
| Provider reads (`provider_activation_allowed`, `provider_private_egress`) | off | on | our server checks the official posting |
| Workday in the provider and host lists | absent | added | Workday shares |
| `ai_review_enabled` | off | on | the AI decides |
| `lambda_timeout_seconds` | 30 | 120 | the review refuses to start with less |
| `queue_visibility_timeout_seconds` | 60 | 180 | must exceed the time limit |
| `lambda_duration_alarm_threshold_milliseconds` | 25000 | 110000 | a normal review would trip the old alarm |

Also needed: the extension must be the sharing build made from current main. The one now installed is
the Autofill build, so back it up first and restore it afterwards.

What it opens: the shared-job, private-capture and Trust admin routes, 20 in all, each requiring
sign-in. The review runs every 5 minutes and decides up to ten shares a run.

**Expect:** shares already waiting more than 24 hours are rejected. The record names one, a Workday
share from 2026-12-07.

**Check with real pages:** one good Workday job is accepted, labelled and searchable; the same page
again is rejected as a duplicate; a closed posting is rejected; the batch undo finds the accepted job,
takes it down, and search no longer shows it.

**Undo.** Set `ai_review_enabled` to off: undecided shares wait for a person again. Set `enabled` to off
to close sharing completely.

## Approval 3: read postings from any employer

`any_employer_enabled` on, with `processing_retry_delay_milliseconds` changed from 1 and 2 seconds to
5 minutes and 1 hour. The setting requires at least one hour in total.

Without it, only Workday jobs and the four registered Greenhouse, Lever and Ashby sources can pass.
Every other share on those three sites stays held with no answer, which defeats "no person in the loop".
With it, our server may read one posting from an unregistered employer, only from those three sites'
public addresses. It can go in the same apply as approval 2.

## Costs

| Item | Cost |
|---|---|
| AI review | about $0.0005 for an ordinary posting; at most about $0.005 for the longest allowed. 1,000 ordinary shares is about $0.50 |
| Two extra alarms | about $0.20 a month |
| Scheduled function | cents a day while sharing is on; at most about $0.30 if every run used its full 2 minutes |
| Publishing, migration task, snapshot | cents |
| Development environment while it is up | roughly $5 to $6 a day, the same with or without this release |

`gpt-6-luna` is $0.10 per million input tokens and $0.50 per million output tokens
([OpenAI pricing](https://developers.openai.com/api/docs/pricing), read 2026-12-23). A review that fails
is tried again every 5 minutes for up to 24 hours, and a failed attempt can be billed. Our code sets no
cap (ADR-066 decision 12), so the spending limit on the OpenAI account is the only ceiling.

The daily figure is an estimate from list prices for what is running now: two NAT gateways with their
addresses (about $2.40), eleven private endpoints (about $2.65) and a `db.t4g.micro` database (about
$0.50). Usage charges come on top. No extra NAT gateway is needed.

## Afterwards

Shut development down in the same session, starting only after resume tasks have ended. That also turns
sharing and the review off. Port 8443 is recorded as open to every address and must be closed then.
