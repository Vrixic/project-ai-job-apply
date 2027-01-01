# Delivery Tracker

Last updated: 2026-12-23. Program status: In progress. Started: 2026-07-27. Completion: Not completed.

## Summary

| Delivery | Scope | Status | Start | Completion | Details |
|---|---|---|---|---|---|
| D0 | Product, data, and legal foundation | Complete | 2026-07-27 | 2026-08-12 | [Phase 0 tasks](phase-0-foundation.md) |
| D1 | Useful web product and canonical job catalog | Complete | 2026-08-11 | 2026-10-22 | [Phase 1 tasks](phase-1-web-and-job-catalog.md) |
| D2 | Extension and community loop | Complete | 2026-09-01 | 2026-09-18 | [Phase 2 tasks](phase-2-extension-and-community.md) |
| D3 | High-quality application preparation | Complete | 2026-09-18 | 2026-11-13 | [Phase 3 tasks](phase-3-application-preparation.md) |
| D3.1 | Structured candidate profile | Complete | 2026-10-22 | 2026-11-13 | [Phase 3.1 tasks](phase-3-1-structured-profile.md) |
| D3.2 | Live AI generation | In progress | 2026-11-13 | Not completed | [Phase 3.2 tasks](phase-3-2-live-ai-generation.md) |
| D4 | Workday and remote preparation | In progress | 2026-10-22 | Not completed | [Phase 4 tasks](phase-4-workday-and-remote.md) |
| D5 | Personalized outreach and application notifications | In progress | 2026-10-22 | Not completed | [Phase 5 tasks](phase-5-outreach-and-notifications.md) |
| D6 | Mobile and paid launch | In progress | 2026-09-28 | Not completed | [Phase 6 tasks](phase-6-mobile-and-paid.md) |
| D7 | Quality optimization, expansion, and optional employer product | In progress | 2026-10-22 | Not completed | [Phase 7 tasks](phase-7-quality-and-expansion.md) |
| D8 | Job source discovery (last phase; starts on the owner's request) | Not started | Not started | Not completed | [Phase 8 tasks](phase-8-job-source-discovery.md) |

## D1 — Useful web product and canonical job catalog

Authentication, canonical jobs, onboarding, search/saved jobs, moderation, entitlements and public-page source are implemented.
Completed 2026-10-22 by owner direction, in development only. D1-011 was removed (sources are user-contributed and vetted by an automated AI system, D7-012). Items needing AWS or production resources are carried to D6: maintenance-Lambda deployment and the ADR-023 DNS residual (D6-021), production and moderator identity (D6-014), public publication (D6-012).
[Implemented and remaining capabilities](phase-1-web-and-job-catalog.md).

## Owner decisions (2026-10-22)

The owner answered the open questions in chat. Recorded decisions:

- **Approved:** deploy D3.1 through the guarded operators (migrations 0012 to 0014, Gateway, web) and update the release tooling with it; the Stripe webhook route without the JWT authorizer plus the Stripe keys as secrets; the Notifications inbox, preferences and delivery state as a new schema (D5-001, D5-002); AI vetting of contributed sources (D7-012) with the model allowed to read contributed content and zero provider retention.
- **Product:** Pro costs $25 a month and allows 2 stored resumes (Free 1). The price is created in the owner's Stripe account.
- **Declined or removed:** saved answers for free-text questions (D3.1-013), the remote browser (D4-004 to D4-006; all filling runs in the candidate's own Chrome through the extension), and the mobile client (D6-001 to D6-004, D6-006, D6-009).
- **Greenhouse and Ashby:** both are to work fully, including the application submit step after the candidate's explicit approval.
- **Deferred:** Workday waits for authorized sanitized fixtures (superseded: Workday autofill works in the owner's build since 2026-12-23, see D4). ApplyDash stays the provisional product name.

2026-10-23 owner answers: D3.1 works in the hosted app; the development runtime was shut down again (final snapshot `shutdown-20261023032139`); Stripe waits until it is needed for testing; email and push notifications (D5-002) are to be built now, ahead of search and matching work ([ADR-056](../../adr/056-notification-email-and-push-delivery.md)).

2026-10-26 owner answers on closing D3: legal and security review is carried to D6-015 and D6-016; live AI generation (the main product feature) moves to the new [D3.2](phase-3-2-live-ai-generation.md) because no provider or account meets ADR-038's 30-minute retention yet, and D3 closes with live AI off; Greenhouse is the live submission proof and Ashby's moves to D3.2; one working session will run the live Greenhouse submission and the canonical export and deletion run. Email notifications (D5-002) were verified live the same day; the development runtime is dormant (final snapshot `shutdown-20261026144736`).

2026-11-07 owner direction: free-text employer questions get an AI-draft icon in the extension, using OpenAI `gpt-6-luna` with the Terms of Service as consent ([ADR-057](../../adr/057-narrative-answers-drafted-in-the-candidates-browser.md), D3.2-009). The Gateway route, grounding checks and kill switch are built and dark; the extension icon and the live test follow.

2026-11-07 owner direction: the generated resume PDF must never change the look of the candidate's own PDF; only the values change ([ADR-058](../../adr/058-edit-the-candidates-own-pdf-in-place.md), D3-154). The editor, the original-source reader and the session wiring are merged dark and the source-read IAM entry is approved and flagged off (#810, #811); columns and sidebars are recorded as parser reading zones, so all four of the owner's resumes edit in place locally. Released to development 2026-11-08: native resume r3 live (r1 retired, r2 stopped), parser v11 and processor v17 from one receipt, Gateway v148, zero drift. Follow-up releases to development 2026-11-08 to 2026-11-10: native resume r4 (Google Docs exports edit in place; r2 retired), Documents migration 0019 (a replaced resume no longer blocks regeneration for an application), and the processor's parser pin moved from version 8 to 11 so new uploads are stored with layout. The native image smoke now exercises the in-place path. The owner's live generation test remains.

2026-11-13 owner direction on D3.2 (live AI generation): resumes and cover letters use Amazon Bedrock in our own AWS account with Claude Sonnet 4.6 as the interim model and the model id as configuration, because `gpt-6-luna` is not available to the account and would not meet ADR-038 without zero data retention; $20 a month development ceiling with alarms at 50% and 80%; kill switch off by default ([ADR-059](../../adr/059-live-generation-through-amazon-bedrock.md), D3.2-001 complete). Terraform and the adapter follow, then one restore sitting for the live proofs including the Ashby submission (D3.2-007).

2026-11-19 owner decisions on D3.2: Jev (TypeSafe) decides choice questions live in development ([ADR-061](../../adr/061-choice-answers-decided-by-jev.md)) and works on every board the extension supports (Ashby and Greenhouse); the Ashby live proof (D3.2-007) is closed without a submission; the development environment stays up for now.

2026-11-19 owner direction: from the Application Question Index (3,645 public application forms, 194 companies), the recurring facts about the candidate become profile data the fill and Jev use, with a stricter required-before-Apply check; per-job questions and consents never become profile data; people-management years excluded ([ADR-062](../../adr/062-profile-answers-for-recurring-application-questions.md), D3.2-014 to D3.2-016).

2026-11-23 owner direction: the Sensitive answers tab is removed because typed answers are too much work; its questions are choices on the Screening and a new Equal employment tab, and every Profile field that can be a choice is one (ADR-062 amendment, #882, #883, released). Live resume tailoring, live cover letters, the 30-minute task expiry and the kill switch were proven on 2026-11-15 (D3.2-002 to D3.2-004 complete). D3.2 still needs the connected journey with the owner (D3.2-005 browser and ATS copies, D3.2-006), the narrative-answer icon (D3.2-009), threshold calibration (deferred) and the owner's TypeSafe terms (D3.2-013). [Evidence](evidence/d3-2-live-ai-and-profile-answers-2026-11-15-to-23.md).

2026-12-09 owner request: the extension panel shows live fill progress (Autofilling, percent, Required and Optional fields, Cancel) while it fills a Greenhouse, Lever or Ashby form (D3.2-018). Built and unit-tested; not released and not yet tried on a live board.

2026-12-10 (D3.2-013): TypeSafe's public terms were read. They publish no retention period, and the owner accepted that the same day on the condition that TypeSafe never receives personal data that can relate a sensitive answer to a specific user. The owner confirmed the draft Terms wording: D3.2-013 Complete; the Terms themselves are D6-016. [Record](../../security/typesafe-provider-terms.md).

2026-12-10 owner request (D3.2-020): Jev requests are scrubbed of personal details and a sensitive request no longer names the job (ADR-061 amendment). Built and unit-tested; not released.

2026-12-10 evening: released on AWS development and seen live: cover-letter image r12 (#961, with the preparation step), resume image r7 (D3.2-019, #951) and the Gateway (D3.2-020). Resume and cover letter closed together at the resume's expiry (D3.2-005). Development stays up by owner instruction.

2026-12-10 (owner confirmation, D3.2-005 and D3.2-006): resume and cover-letter generation work and are tested end to end on AWS development, in two full runs through the web app.

2026-12-10 (D3.2-006): the extension fill no longer refuses when the employer page has no single upload place for an approved file (seen 23:05 UTC with a resume and a cover letter); that file is left to the candidate and nothing is submitted for them. Not yet tried on the live page.

2026-12-11 (owner confirmation, D3.2-006 and D3.2-018): the extension fill works on the live page after #971 and shows its live progress; D3.2-018 is complete. Still open in D3.2-006: the submit and the confirmed-submission history.

2026-12-11 (D3.2-006): the job page no longer waits about 15 minutes when a fill has not reported back; it asks at once whether the candidate submitted, and the answer settles the open attempt and shuts the page run out (ADR-053 amendment). Seen in the logs for the owner's run: dispatched 18:05:45 UTC, freshness checks until 18:06:11, then no result call and no error, so the run stopped on the extension side; that cause is not fixed here. Unit and PostgreSQL tests pass; not yet tried on the deployed app.

2026-12-11 (D3.2-006, extension): a dispatched fill now reports its end even when the selection it ran on was cleared (the website withdrew the resume or its tab changed, the page was selected again, Clear), and the background worker is kept awake while a run is in progress (ADR-053 amendment). Before, each of these ended the run with no result, which is what the owner's 18:05 UTC run showed. Which cause it was is not known. Extension tests pass; not yet seen on a real page.

2026-12-23 (owner confirmation, D3.2-005): the 30-minute expiry is verified as working, including the extension and ATS copies that were still open; D3.2-005 is complete. Reported by the owner in chat, in development, with no captured logs or measurements. D3.2 stays in progress with 16 of 19 tasks complete (D3.2-008 moved to D6 and is not counted) and 1 of 5 exit criteria ticked. Open: D3.2-006 (the submit and the confirmed-submission history), D3.2-019 and D3.2-020.

2026-12-23 (D3.2-020): a synthetic review found that Jev requests carried the employer's question and options unscrubbed, saved answers that are personal details, and some spellings of the candidate's name and phone number. Fixed and unit-tested, not released.

2026-12-23 (D3.2-006): when the candidate presses submit themselves after a fill, the extension records the submission once the provider shows its own confirmation, and the job page shows Submitted without asking (ADR-053 amendment). Without that confirmation the job page asks as before. Unit tests pass for Greenhouse, Lever, Ashby and Workday; not released (needs a Gateway release) and not yet seen on a real submission.

2026-12-23 (owner confirmation, D3.2-006): the owner's live run was recorded as submitted without asking and is listed once under Applied jobs; D3.2-006 is complete. D3.2 stays in progress with 17 of 19 tasks complete and 2 of 5 exit criteria ticked. Open: D3.2-019, D3.2-020 and three exit criteria. The job site was not named, so the Ashby criterion stays open. The recorded report was answered 503 after it was saved; not fixed.

2026-12-30 (D3.2-020): complete, accepted by the owner. Released 2026-12-23; seven live requests passed the final check, by counts only. A person's check of the text sent to AI is added for launch as D6-026. D3.2 stays in progress with 18 of 19 tasks complete. Open: D3.2-019 and three exit criteria.

Still needing the owner: an AWS sign-in for the deployment, the Stripe account values (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRETS`, `STRIPE_PRO_PRICE_ID`, `BILLING_APP_BASE_URL`), counsel, the independent assessor, and staging and production accounts and Auth0 tenants (D6-013, D6-014, D6-021).

## D3 — High-quality application preparation

Completed 2026-11-13 by owner direction, in development only, on the engineering criteria decided 2026-10-26. The two live proofs it waited for: the owner's real Greenhouse application (2026-11-11/12) and the D4 rights run (2026-11-13, recovery marker `completed`, no clean operator receipt because the operator's cleanup check had a bug, fixed in #844; the owner accepted this). Carried, not done: a clean rights receipt; live deletion of an account with a resume (D3-028, D3-R9); recording the Prompt.io submission; Ashby live proof (D3.2-007); live AI (D3.2); legal and security review (D6-015, D6-016). See the [completion record](phase-3-application-preparation.md).

2026-10-22 owner direction (ADR-053, PRs #727 to #736): Greenhouse and Ashby fill, attach and submit once after the candidate's approval, in the candidate's own Chrome. Built and tested against synthetic pages (extension 781 tests and real-Chromium fixtures for both providers) and modeled on read-only inspection of public pages; nothing was run against a live employer, and the post-submit confirmation text of both providers was not observed, so the owner's first real application is the first live evidence. Sensitive questions stay with the candidate, a visible challenge stops the run, and the build enables providers only through `EXTENSION_APPLICATION_EXECUTION_PROVIDERS_JSON`.

2026-10-22 also: D5-001 Notifications inbox built (ADR-055; not deployed, rights wiring open), D7-012 automated source vetting built (ADR-054; not deployed, kill switch off), Pro plan set to $25 a month and two stored resumes, release tooling pins updated for the D3.1 migrations.

2026-10-21 owner decision: all non-security testing, acceptance, evidence and friction work is
removed from every incomplete phase (D1, D3, D3.1, D4, D5, D6, D7). Hosted admin, accessibility,
load, restore-rehearsal, AI-evaluation, QA-representativeness and product acceptance no longer
gate any phase; D3.1-012 and D6-019 are Removed and D3.1 no longer waits for D3. Security,
privacy, legal and the ADR-015 independent assessment remain, as do AWS shutdown before handoff
and the product-scope rules. See each phase document's exit criteria and decision log.

2026-10-22 owner decision: privacy reviews and approvals are removed from all phases (D3.1-002 is
Removed; privacy dropped from the D1, D3, D4, D5, D6 and D7 review gates). Security review, legal
review, counsel and the ADR-015 independent assessment remain; privacy controls already built in
code (deletion, export, expiry) stay as engineering. D0 and D2 records are unchanged.

2026-10-21: D3-152 and D3-153 ([ADR-051](../../adr/051-style-preserving-generated-resume.md)): the web preview is the
rendered PDF with a User_Job_Name_ID file name (merged, #705), and generated PDFs are redrawn in the
style of the candidate's own resume with whole wrapped bullets reordered or trimmed (local source and
tests only; needs a parser and a governed native image release, then live acceptance). D3 stays In
progress. [Evidence](evidence/d3-style-preserving-resume-2026-10-21.md).

2026-10-20: D3-147 to D3-151 ([ADR-050](../../adr/050-generate-then-apply-flow.md)) implement and
locally test the Generate-or-Apply flow: BFF material reads without a popup sign-in, server-derived
generation states with retry, Apply as the approval act, PDF-only generated resumes, and an
uploaded-resume fallback with extension arming. Nothing is deployed or accepted; release order,
a governed native image, live acceptance and security review remain. D3 stays In progress.
[Evidence](evidence/d3-generate-then-apply-flow-2026-10-20.md).

2026-10-17: D3-139 to D3-146 (PRs #687-#694)
fix eight defects found in installed Chrome and hosted testing (boundary size, empty KMS context,
Ashby/Lever form pages, challenge pages, job no-store, radio labels, native digest handoff, clock skew).
Installed Chrome passed capture, saved-answer selection, approved handoff, correction, withdrawal, reuse
and a truthful not-submitted outcome on a synthetic account; Edge, expiry, Greenhouse and live AI were not
run. The document-inclusive rights run still has no success receipt: the confirmed deletion completed
(marker, buckets, queues) but the operator failed at an unidentified step and Auth0 deletion is
unverified. Development is shut down and verified. D3 stays In progress. [Evidence](evidence/d3-installed-extension-and-rights-2026-10-17.md).

D3-133/134's focused harness and resume no-store fixes pass; Gateway 117/source `a45c456c` is
released and verified. D3-135 ([PR #682](https://github.com/Vrixic/project-ai-job-apply/pull/682))
preserves the original identity/MFA lease across access refresh. D3-136
([PR #684](https://github.com/Vrixic/project-ai-job-apply/pull/684)) repairs the scoped export-version
inventory and document bulk-delete grants. Targeted checks, consequential review, both reviewed
IAM applies and actual policy readback pass. Hosted CI executed zero steps because of billing.

One continuation of the already-confirmed deletion completed all eight owners through unchanged
Profile activity 25. SQL, document/export version absence, the original completed marker and
unchanged retention are verified. Three original failure notices were archived and individually
acknowledged; all thirteen queues and temporary authority are clear. The original canonical
17-step run remains FAILED without a success receipt; full rights and expiry acceptance remain open.
Development shutdown, credential rotation, the fresh zero-change plan and encrypted recovery-input
archive pass. D3 remains In progress behind clean rights, installed-extension, AI retention,
authorized Greenhouse QA and accountable acceptance gates. Live AI and employer submission stay
off; independent D1/admin acceptance stays deferred.
[Evidence](evidence/d3-rights-readiness-2026-10-14.md).

D3-137 refreshes the [engineering approval packet](../../security/d3-application-approval-packet.md)
against the dated native and rights evidence. Remaining tests/fixes are agent work after their
access/authority prerequisites; accountable approvals remain human decisions. This documentation
refresh changes no disposition, activation gate or exit criterion; D3 stays In progress.
D3-138 repairs the known document-intake mock's stale scope expectation; the isolated actual
run fails before and passes after, with scoped formatting passing and no production-policy change.
Production generation-quiescence proof remains unfinished engineering and continues to fail closed.

Historical 2026-10-13 checkpoint:

D3-126–132 are merged. Hosted synthetic vault deletion/reload and the current native preparation,
separate sign-in, review, approval, PDF/DOCX and truthful not-submitted/cancellation journey pass.
The old resume's source/normalized copies are absent. Profile activity 25/source `cc464385` release
and ordinary UI export download/schema/latest-vault comparison pass. Three failed export notices
are archived and individually acknowledged; all thirteen queues were empty on readback. Capacity
checks, sixteen published native artifacts and paused version 15 binding readback pass. Legacy
claim settlement and managed migration 0018 now pass exact live readback: the migration task stopped
with exit 0/all seven owners verified, and one original claim is `launch_rejected` with its missing
request digest preserved and original head sealed. Temporary owner functions are absent. Normal
source-purge maintenance, both scanner stages, pre-test zero-change plan and read-only D3 ResumeFixture
Status pass. The rights session expired before identity confirmation, Plan, Execute or fixture
creation; account deletion has not started. The earlier UI export was already absent before the
planned deletion test. Live account cleanup remains untested. Development shutdown and encrypted
144-field input archival pass; the fresh final plan has zero managed-resource/output changes and
required no apply. Hosted Actions could not start
because of account billing. Live AI stays off; authorized ATS QA/fixtures, installed-extension
and accountable acceptance remain open. Independent D1/admin acceptance is
deferred. [Evidence](evidence/d3-vault-native-rights-verification-2026-10-13.md).

D3-124 started 2026-10-12: the in-memory rights session now supports explicit fixed D3 policy
selection and exact Applications coverage while preserving D2 defaults, token memory boundaries
and OAuth scopes. All 67 focused session tests, formatting checks and consequential source
review pass. Dark restore/replay and managed configuration checks pass; the authenticated rights
fixture remains pending. The managed checkpoint records the latest shutdown and remaining tests.

D3-122/123 implement guarded saved-answer reuse release wiring and exact D3 Applications rights
test coverage. Targeted local checks and source review pass; agent-owned managed verification
is continuing before human acceptance. [Evidence](evidence/d3-independent-release-guards-2026-10-12.md).

D3-115–120 are merged. Managed development testing on Gateway 108/native preparation 9 passed
synthetic search, preparation, separate in-memory sign-in, exact preview/review, approval and
PDF/DOCX downloads. The manual Apply UI and truthful not-submitted reconciliation passed;
refreshed Applied history showed no confirmed applications. Employer submission was not performed.
D3-121 adds bounded read-only observation after ambiguous cancellation; 61 workspace tests,
web typecheck, focused checks/review and the simulated connected journey pass. Live retest remains.
Live AI stays off without the required 30-minute all-copy provider policy. Authorized ATS QA/fixtures,
installed-extension and accountable acceptance remain open. Independent D1/admin acceptance is deferred.
Development shutdown was freshly verified at 2026-10-12T19:02:04Z; encrypted backups and recovery inputs are retained.
[Current evidence](evidence/d3-native-connected-journey-2026-10-12.md).

D3-106 handles standard S3 URL encoding and authenticates retired deletion markers without skipping
their deletion authority. 257 focused tests, managed primary replay and consequential review pass.
Both subjects were already reconciled; no new deletion occurred. Live native/provider acceptance
remains. [Evidence](evidence/d3-retired-deletion-markers-2026-10-10.md).

D3-105 fixes backup-status/endpoint-tag observations found during managed primary recovery and adds
explicit primary replay permission cleanup. Restoration and its encrypted safety backup are complete;
primary basic safety/live writer checks and completed-deletion replay pass without the isolated
drift-proof sweep. Live acceptance remains. [Evidence](evidence/d3-primary-recovery-operational-guards-2026-10-10.md).

D3-104 adds explicit writer-off primary deletion replay, preserving isolated defaults and basic backup/deletion safeguards. 466 focused tests, 816 operator assertions, 17 PostgreSQL cases, component typecheck/build, packaged refusal and simulated connected journey pass. Managed primary restore/replay passes under D3-106; compatible release and live acceptance remain. [Evidence](evidence/d3-primary-deletion-recovery-2026-10-10.md).

D3-103 removes formal recovery-proof gates, preserving backups and deletion safeguards. 337 focused tests, 34 lifecycle assertions, component typecheck, 16 PostgreSQL cases and the simulated connected journey pass; consequential review passes. [Evidence](evidence/d3-recovery-safeguards-simplification-2026-10-10.md).

Owner revision (2026-10-10): formal database recovery-proof gates are removed. Retain encrypted
backups, exact-target and completed-deletion safeguards. Use targeted changed-component tests,
typechecks and connected-journey verification; no full-repository check requirement. Review only
consequential changes. Independent D1/admin acceptance remains deferred. Historical verification
records below describe checks already executed, not current delivery gates.

D3-102 completes repository runtime implementation with fresh admission and document continuity.
207 focused tests, packaged default-off refusal, all 43 repository stages and the simulated browser
journey pass. Managed restoration with completed-deletion reconciliation and live acceptance
remain internal work; independent D1/admin acceptance stays deferred.
[Evidence](evidence/d3-reconciled-copy-runtime-2026-10-10.md).

D3-099 transactional replay preservation passes 348 focused tests, 790 operator assertions,
11 real PostgreSQL regressions, independent review and all 43 repository stages. The simulated
connected browser journey passes; development, Docker and WSL are off with recovery data retained.
Dedicated primary promotion, managed replay and live connected acceptance remain internal work.
[Evidence](evidence/d3-replay-data-preservation-2026-10-10.md).

D3-100 complete independent recovery roots, cover-letter namespace absence and separate read-only
reconciled-copy verification pass 500 focused tests, 17 real PostgreSQL regressions and all 43
repository stages and independent final review; PR #633 is merged. Greenhouse execution, private runtime/promotion
wiring and managed/live acceptance remain unfinished. No cloud activation occurred in this batch;
the subsequent D3-101 readback verifies development off after successful SSO renewal.
[Evidence](evidence/d3-reconciled-copy-verification-2026-10-10.md).

D3-101 connects bounded Greenhouse inspection, approved native transfer, attachment, one-shot
write-ahead dispatch and strict attempt-bound confirmation/result/history. All 43 repository
stages pass, including 680 extension and 912 web tests; 23 synthetic execution browser cases and
the simulated manual candidate journey pass. Production profiles remain empty/default-off.
Installed/native/provider acceptance and managed recovery/publication remain incomplete.
Fresh independently reviewed development readback and the 143-input baseline verify off/no drift.
[Evidence](evidence/d3-greenhouse-bridge-implementation-2026-10-10.md).

Grounded preparation, packets/review, safe manual Apply, submission-safety controls and native runtime/test tooling are implemented.
The 2026-10-09 browser safety batch passes a simulated connected search-to-confirmed-history journey;
cover-letter opt-in/status/cancellation UI is locally tested behind a separate default-off flag.
Provider-neutral form plans reject conflicting claims/duplicate options and leave restricted answers and challenges to candidate action.
The owner-selected separate in-memory Auth0 PKCE path now supplies default-off native resume/cover-letter previews and approved PDF/DOCX downloads with local regression and synthetic Chromium evidence.
The owner-approved separate SPA registration is configured and its saved grant/origin settings are inspected; live sign-in/native acceptance remains unverified. D3-086 adds default-off manual extension handoff with passing local regression/CSP/browser and full repository verification; focused installed acceptance remains open. D3-087 adds locally verified observed-form saved-answer selection and fresh form-confirmed manual Apply; repository checks, 95 PostgreSQL cases and synthetic Chromium journeys pass. Withdrawn-answer recovery (D3-088) is implemented and locally verified: full repository checks, 72 real PostgreSQL cases and three synthetic Chromium journeys pass. Compatible live release and provider adapter source remain. [Recovery evidence](evidence/d3-withdrawn-answer-recovery-2026-10-09.md). [Selection evidence](evidence/d3-observed-form-saved-answer-selection-2026-10-09.md). [Handoff evidence](evidence/d3-manual-extension-handoff-2026-10-09.md).
Connected native/provider acceptance, ATS adapters/fixtures, all-copy expiry, rights/restore and accountable reviews remain.
An owner-requested independent reviewer verified the current publications, restore bindings and baseline.
The managed Gateway plan was refused before deployment; D3-089 repairs boolean comparison and
deferred native identity-read handling. All 41 repository verification stages, focused regressions
and three fresh synthetic Chromium journeys pass, with independent source review.
[Release review evidence](evidence/d3-release-guard-recovery-2026-10-09.md).
D3-091 adds verified restore-selection guards after an earlier pre-transition backup restore.
D3-092 fixes the stale restore-verifier boundary; all 43 repository stages and independent review
pass. The isolated historical backup passes live read-only schema/checksum verification.
Durable-data/privacy reconciliation and compatible live release remain internal work.
D3-093 implements bounded whole-row comparison with 93 unit tests, all 96 restored relation
digests and 21 real PostgreSQL probes passing. Its current immutable image is published, scanned
and independently verified. Both isolated managed inventories and their original tasks pass independent
review: 84 of 88 shared relations match exactly, including all 80 relations of the other six owners.
All twelve Applications differences now pass managed read-only transition reconciliation, including
seven original-request hashes through actual KMS. Privacy replay and primary recovery remain; no promotion or privacy acceptance is claimed.
D3-094 adds explicit read-only transition reconciliation: all 43 repository stages, independent review, 65 focused tests and
seven real PostgreSQL reconciliation probes pass with simulated KMS. Its new immutable image is published, scanned and independently verified;
separate timed decrypt-only authority passes 24 Terraform cases and all 43 repository stages. The original managed task passes independent result review; its authority and both restores are removed. Privacy replay, primary recovery and the live journey remain open.
[Reconciliation evidence](evidence/d3-native-application-disposal-2026-10-07.md#restore-transition-reconciliation--2026-10-10).
[Comparison evidence](evidence/d3-native-application-disposal-2026-10-07.md#restore-data-comparison--2026-10-10).
[Recovery evidence](evidence/d3-native-application-disposal-2026-10-07.md#restore-verifier-boundary-recovery--2026-10-09).
The D3-012 engineering review packet now links current evidence; existing development dispositions remain unchanged.
D3-090 repairs missing candidate hosting build inputs; all 42 repository checks, independent review,
three synthetic Chromium journeys and the actual Vercel preview build pass. Live acceptance remains
open. [Hosting evidence](evidence/d3-candidate-hosting-build-recovery-2026-10-09.md).
[Implemented and remaining capabilities](phase-3-application-preparation.md).

## D0 — Product, data, and legal foundation

[Phase 0 tasks](phase-0-foundation.md).

## D2 — Extension and community loop

[Phase 2 tasks](phase-2-extension-and-community.md).

## D3.1 - Structured candidate profile

Completed 2026-11-13 by owner direction, in development only: the fact model is retired and the structured Profile is deployed (2026-10-22) and in use. Retained on purpose and accepted: the optional `facts` field in the portable export schema (older exports still validate), the `profile_facts` AI-disclosure category label, `FactGraph`/`GraphFact` as the internal evidence structure, and a `profileFactCount` name in the document-processing acceptance operator. See the [completion record](phase-3-1-structured-profile.md#completion-record).

2026-10-22: D3.1 started. D3.1-001 is complete: [ADR-052](../../adr/052-structured-candidate-profile.md)
is accepted (structured Profile sections, draft-then-save resume import, entry references for
grounding, existing development facts discarded, restricted answers kept out) with a consumer map.
D3.1-003 is complete: the Profile section, answer and import-draft contracts are added (additive, version 1) with generated clients and tests. D3.1-004 slice 1 is implemented: migration 0012 and the Profile section store are tested on real PostgreSQL. D3.1-004 is complete: persistence, Gateway routes and export and deletion coverage are tested locally. D3.1-005 (exact-key answer matching) and D3.1-006 (resume import as drafts) are done in source. D3.1-007 to D3.1-010 are done in source: the web Profile area, grounding and packets on saved entries, and the retirement of the fact model (migrations 0012 to 0014). Open: D3.1-011 deployment, which needs the owner's AWS authorization, and the newly found D3.1-013 (free-text answer reuse). Nothing is deployed.
2026-10-22: D3.1-011 deployment through the guarded operators is complete (final candidate-rights activity release from 079eefc6; notes below were written mid-deployment from 58e7d488): migration image published and verified (zero High/Critical), document Lambdas published, Profile migrations 0012 to 0014 executed and verified, and the Gateway, document parser and document processor released (Gateway 126, parser 10, processor 16; code hashes match the receipts, hosted readiness 200). The post-apply boundary verifier expected reserved concurrency 2 while the reviewed ceiling is 5; it now expects 5, and the gateway verification-only allowlist includes it.
2026-10-22: D3.1-011: the retained isolated-recovery reconciled-copy runtime imported the advancing live restore manifest while pinned to the 2026-10-08 one, which failed the workflow test gate; it now uses the retained, hash-checked copy (same as the Applications transition diagnostic).
[Phase 3.1 tasks](phase-3-1-structured-profile.md).

## D4 — Workday and remote preparation

2026-12-01 owner direction: build Workday until only human reviews are left (ADR-063: fill only, step by step, off until the owner's captured fixtures and approvals exist). [Phase 4 tasks](phase-4-workday-and-remote.md).

2026-12-07: the Workday share route (D4-013) works in development: the settings file (ADR-065) removed the 4 KB limit, and the owner shared a real Workday job from the extension and accepted it as reviewer. Its Workday job page fixture was accepted the same day, and D4-011 moved to D6.

2026-12-11 (D4-002): by owner direction the Workday run now moves page to page and stops on Review without submitting (ADR-063 amendment); proven on synthetic pages only. The owner's Workday fill stopped at `selection-or-resume:selected` because the installed build has no Workday authorization record (D4-012), so Workday is off in it; that case now says so at selection.

2026-12-11 (D4-012): the owner authorized their own development build to fill Workday for testing before fixtures exist (record `d4-012-owner-dev-test-2026-12-11`, ADR-063 amendment). Not provider evidence; D4-012 stays open.

2026-12-11 (D4-002): first real Workday run by the owner (Workday's own careers site): the run started, read My Information and filled the first name, then stopped with the rest unfilled. Fixed without having seen the page's markup: one field that cannot be filled no longer stops the page; a page that changes under the fill is read and filled again; the phone number is no longer made ambiguous by "Country / Territory Phone Code"; the panel names the field where a fill stopped. Which of these was the cause on the live page is not known.

2026-12-11 (D4-013): accepting a shared Workday job was refused with HTTP 400. The API contract listed the two reviewer-check reasons (ADR-064) but still required `independently_verified` on every acceptance, so the admin console and the Gateway both refused them. The contract now allows all three acceptance reasons; who may use which stays enforced by the Trust service. Needs a Gateway release.

2026-12-11 (D4-013): development sitting: the share route was switched on with Workday, the owner shared three Workday postings and accepted them in the admin console after the contract fix (#977) was released to the Gateway, and the route, the extra reviewer role and the self-check were switched off again. Found: a contributed page can only be accepted within 24 hours of the share, and the Gateway does not log why a Trust decision is refused. Not checked: that the three jobs show in job search.

2026-12-11 (D4-002): second real Workday run by the owner: text boxes the account had already filled were shown as left, and the State dropdown was not set. Now an answer the page already holds is shown as done; a dropdown that is left says at which point (open, options, match, take); a United States state is matched by its code or its name; a list the button does not name is found when it is the only one open. Why State was left on the live page is not known yet.

2026-12-11 (D4-002): third real Workday run filled My Information and waited on three questions. By the owner's direction (ADR-063 amendment) the owner-authorized build now answers "previously worked here" No, "How did you hear" Other with applydash.ai, and sets the phone country code from the address country, each only where the page holds nothing and each named in the panel. Not yet tried on the live page. Before Workday opens to other candidates these must come from saved answers.

2026-12-11 (D4-002): fourth real Workday run: "previously worked here" was answered No; the two search-and-pick questions were still left. They are now recognized by the question's id with or without its section, or by its usual wording, and the list is opened by the box, its frame or its list icon. Still not seen working on the live page.

2026-12-11 (D4-002): Workday refused the phone number with its country code in it (owner's fifth run). The Workday fill now writes the number without a plainly marked code (+N and a separator, or +1 before ten digits); anything else is written as saved.

2026-12-14 (D4-002): by the owner's direction, "How Did You Hear About Us?" falls back to the one row that names Workday when the list has no Other. Not yet tried on the live page.

2026-12-14 (D4-002): the owner's live screenshot showed "How did you hear" is a nested list (Workday, then rows such as Job Alert). By the owner's direction it now picks Workday, then Job Alert; "previously worked here" No is answered first; a search the run typed is cleared when it leaves the question. Not yet tried on the live page.

2026-12-14 (D4-002): the owner's run moved past My Information for the first time. The panel kept showing page one's questions (phone code spinning) on My Experience. Now each page's questions leave the panel when the page changes, and a standing question the page already answered shows as done. Why My Experience waited for the candidate is not known yet.

2026-12-14 (D4-002): the owner's next press ended at reconnect>employer-tab: the extension had lost the selected page and the tab in front was not the employer page. The panel's automatic reselect now takes the one employer application tab of the window and brings it to the front (still checked against the approval; two or none are refused), and says plainly what to do when there is none.

2026-12-14 (D4-002): the next press still ended at selection-or-resume:none. Most likely the reselect found more than one employer tab (an empty stage hid it). The reselect now tries each employer application tab of the window against the approval and fronts the one that matches; the stage names the tab count when none does, and a run that loses the page again after a reselect is labelled reconnected>. Cause not confirmed.

2026-12-14 (D4-002): root cause of the lost Workday page: after its first page Workday shows the application at `/apply` alone, which the extension did not accept, so it dropped the selection mid-run and could not find the tab again. `/apply` alone is now an application address (ADR-063 amendment).

2026-12-14 (D4-002): Workday My Experience is filled from the approved packet: prepared applications carry the saved work history and education (`history.*` fields), the review screen lists them, and the run adds a Work Experience or Education panel per entry, leaving any section that already holds something (ADR-063 amendment). Needs a release to AWS development before it works live.

2026-12-14 (D4-002): the Apply card lists each open question by its words with an answer box, a button that moves focus to the first one, and one save for all; Apply turns on without a reload once none is left. Web only.

2026-12-16 (D4-002): open questions that take a number or a date now have a number or date box and are saved with that type; before, the server refused the text and the question never cleared. Web only. Found: saving answers on a generated resume starts a new resume and drops the cover letter; needs a server change.

2026-12-16 (D4-002): saving answers on a generated resume keeps the live resume and cover letter: no new resume is generated, the preview the candidate saw still counts for Apply, and the letter stays. Applies to the Apply card, saved answers and the review panel. Needs a Gateway release.

2026-12-16 (D4-002): the saved-answers fix (#997) is released to AWS development (Gateway, alias 226, verify plan 0 changes, health 200/200), after #998 cleared a new semver advisory that stopped the publish. Not yet tried live.

2026-12-16 (D4-002): saved work history and education showed as 16 blank open questions: the resume and cover-letter Lambdas rewrite packets with their own copy of the field list, which predated #993. Released NativePreparation and NativeResume r7 from 2f6ba5e7 (verify plan 0 changes); a taxonomy change now needs those too. Not yet tried live.

2026-12-16 (D4-002): the Apply card no longer asks saved work history or education (they come from the Profile); a packet still holding them blank is prepared again by itself, and the server leaves an unusable one out instead of asking. Not yet tried live.

2026-12-16 (D4-002): #1001 released to the development Gateway from 723feef8 (verify plan 0 changes, health 200/200); the web part is live on Vercel. Not yet tried live.

2026-12-16 (D4-002): a resume is generated only when the candidate clicks Generate; saving answers or the #1001 refill on a packet whose generated resume has expired uses the uploaded resume instead of starting a new generation. Not yet tried live.

2026-12-16 (D4-002): Workday My Experience is read again: the Resume/CV upload's empty question name made the whole step unreadable and skipped work history (owner's structure dump). Synthetic tests only; not yet tried live.

2026-12-16 (D4-002): Workday dates are typed key by key into its spin boxes and checked after the page settles (the year was dropped); LinkedIn is written as https://www.linkedin.com/... Synthetic tests only; not yet tried live.

2026-12-16 (D4-002): packets carry each saved job's bullet points as history.work.<n>.description and Workday writes them into Role Description; degree picks the one plain level option, school matches without punctuation. Needs a Gateway, NativePreparation and NativeResume release; not yet tried live.

2026-12-16 (D4-002): #1006 released to AWS development from 8508d357 (Gateway, NativePreparation, NativeResume; verify plan 0 changes, health 200/200). Not yet tried live.
2026-12-16 (D4-002): Workday Degree matches its full name from an abbreviation ("B.S." is Bachelor of Science) before its level; a level alone is left to the candidate. School search waits up to 8 s. The run says which details it left for each job and school. Extension only; checked locally.
2026-12-22 (D4-002): a later Workday run completes the empty details of entries an earlier run left; Profile offers specific degrees; the review card and run notes say when a job has no role description. Extension and web only; checked locally, not tried live.
2026-12-22 (D4-002): Workday's School search waits for its list, closes it afterwards, retries by the school's own words and removes a wrong automatic pick. Role Description confirmed filled live. Extension only; School and Degree not yet confirmed live.
2026-12-22 (D4-002): Workday search results are scrolled through, because a long list draws only the rows in view. Extension only; not yet confirmed live.
2026-12-22 (D4-002): Profile Degree no longer offers the general levels (Associate's, Bachelor's, Master's Degree); a saved one stays until changed. Web only.
2026-12-22 (D4-002): Workday School filled when the list holds the saved school twice under the same name (cause seen on the live page). Degree confirmed filled live. Extension only; School not yet confirmed live.
2026-12-22 (D4-002): A Workday run leaves one resume: copies an earlier run attached are replaced, and nothing is added beside a file of another name. A job without a saved Location is named. School confirmed filled live. Extension only; not yet confirmed live.
2026-12-22 (D4-002): Resume import reads each job's location (city with state, province or country, or Remote), including a right-aligned one in a PDF. Released to AWS development 2026-12-23 01:50 UTC (document processor version 20); not yet tried with a real import. A resume must be imported again to use it.
2026-12-22: Dependency audit passes again: image-size is no longer installed (its local patch is retired), plist and parse5 raised. Ingestion Lambdas get the parse5 fix at their next release.
2026-12-22 (D4-002): Workday's Application Questions are answered by Jev during the run: standard choices are chosen and listed, restricted ones wait for the candidate's confirmation, open text keeps the answer icon. Extension only; checked on synthetic pages, not yet on a live application.
2026-12-22 (D4-002): the Application Questions page is now read as Workday draws it (its required star was missed, so Jev was never asked). Several-answer and years questions go to Jev, required text is drafted, the rest is named and the run goes on once it is answered. Extension only; checked on synthetic pages built from Workday's script, not yet on a live application.
2026-12-22 (D4-002): questions AI leaves to the candidate are a list of buttons in the panel; pressing one scrolls the Workday page to it. First live run answered one question and left eight the profile says nothing about.
2026-12-22 (D4-002): the panel offers to save the candidate's own answers from Workday's question pages to their Profile, once per question, and the next run uses them before asking AI. Extension only; tested on synthetic data, not yet live.
2026-12-22 (D4-002): Workday question pages: the candidate's name and today's date are filled where asked for plainly, never a signature; an empty required date is named. Extension only; tested on synthetic pages, not yet live.
2026-12-22 (D4-002): the run no longer stops on Workday's Voluntary Disclosures: the candidate's saved equal-employment answers are proposed and confirmed one by one, the terms stay theirs, and it carries on by itself. Extension only; confirmed live by the owner.

2026-12-23 (D4-002): Autofill on Workday starts from the page on screen: a waiting run can be started again from there, and a run can start on any page but sign-in and Review. Extension only; confirmed live by the owner.

2026-12-23 (D4-002): complete. The owner verified Workday autofill live, from the first page to Review, in their own development build. D4 stays in progress: accepted fixtures (D4-012), the tenant matrix (D4-001) and the legal and security approval before any store release (D4-011, in D6) are still open.

## D5 — Personalized outreach and application notifications

[Phase 5 tasks](phase-5-outreach-and-notifications.md).

## D6 — Mobile and paid launch

[Phase 6 tasks](phase-6-mobile-and-paid.md).

## D7 — Quality optimization, expansion, and optional employer product

[Phase 7 tasks](phase-7-quality-and-expansion.md).

## D8 - Job source discovery

2026-11-18 owner request: add a last phase to evaluate a third-party job-search service as a company-discovery lead list only; catalog jobs keep coming from company boards through our own adapters. Not started; nothing was integrated. [Phase 8 tasks](phase-8-job-source-discovery.md).

## Current operating state

2026-12-09 (UTC): development is dormant again after the D3.2 sitting sd31. Released this sitting: D3.2-R6 (resume Lambdas, Applications migration 0017, Gateway and web from `4ad98b69`), refusal reasons in the dispatcher log (#932, #933) and D3.2-R7, a task ECS has forgotten counts as stopped after 24 hours (#934, ADR-059 amendment 2026-12-09). The resume now generates; the page could not load it because the task's port 8443 admits only listed addresses, not Vercel (D3.2-006). Shutdown sd32 verified: RDS, NAT, EIP, interface endpoints, ECS tasks, API routes and scheduled rules all zero, queues empty (owner purged 34 ingestion dead-letter and 2 prep-failed messages), dormant verify plan 0 changes. Final snapshot `ai-job-apply-development-shutdown-20261209023533` and its `-safety` copy are available and encrypted; the dormant input is archived under `recovery/development-dormancy/20261209023533/`.

2026-12-07 (EST): development is dormant again after the D3.2 sitting sd29. The connected journey (D3.2-006) did not finish: no resume workflow started (D3.2-R6), so the D3.2-005 browser and ATS check was not run. Shutdown sd30 verified on 2026-12-08 UTC: RDS, NAT, EIP, interface endpoints, ECS tasks, API routes and scheduled rules all zero, queues empty, dormant verify plan 0 changes. Final snapshot `ai-job-apply-development-shutdown-20261208031443` and its `-safety` copy are available and encrypted; the dormant input is archived under `recovery/development-dormancy/20261208031443/`. The sitting tooling now runs on macOS (#928 adds macOS provider checksums).

2026-12-23 (D7-013): the owner directed that AI review replaces the human reviewer for user-shared jobs (ADR-066). First part built and off: the AI accepts or rejects, and Trust stores its answer with the decision (Trust migration 0007). Not released.

2026-12-23 (D7-013): duplicate, closed, mismatched and incomplete shares are rejected by code before any review (Jobs migration 0029). Not released.

2026-12-23 (D7-013): a shared job from an employer nobody registered can be checked on Greenhouse, Lever or Ashby. Built, off, not released.

2026-12-23 (D7-013): the scheduled community function can run the AI review of waiting shares (Jobs migration 0030). Built, off, not released.

2026-12-23 (D7-013): the extension can say why a shared job was not accepted, and the signed-in job page labels a Workday share as not confirmed with the employer. Not released.

2026-12-23 (D7-013): Terraform settings for the AI review and any-employer switches, both off, with the key access the review needs. Not applied.

2026-12-23 (D7-013): three scam reports hide a shared job, an operator can undo a bad batch of AI acceptances, and unconfirmed shares are labelled on the public page and in search (Jobs migration 0031). Not released.

2026-12-23 (ADR-067): a posting can be taken out of search and the public pages and still open from saved jobs and applications, and one planned command empties a development catalog (Jobs migration 0032). Released 2026-12-24 from `f8b7ceb8` (Gateway 238); the catalog was emptied (54 deleted, 24 delisted), saved jobs and applications unchanged, hourly import paused.

2026-12-23 (ADR-068): an application keeps its own copy of the job title and company, so the Applied list still names the job after its posting closes (Applications migration 0018). Released 2026-12-24 from `68c0dff8` (export reader, migration, Gateway 239), 0-change plans after each step.

2026-12-24: the hourly job import was removed from AWS development at the owner's request (`deploy_ingestion_runtime=false`): its schedule, functions, queues, roles and alarms are deleted, including 6 dead-letter messages. The code and the reviewed sources stay, so a release can bring it back. The provider subnets and NAT stay because job sharing uses them.

2026-12-24 (D7-013): the AI review was released to AWS development on 2026-12-23 and switched on with sharing and any-employer reading (Trust 0007, Jobs 0029 to 0031). The live test is NOT done: the only real share, an Ashby job, could not be read while any-employer reading was still off, so no real job has reached the AI review. AWS development was then shut down, so all three are off.

2026-12-24 (D7-013): a share refused as a duplicate now says we already have the job and that it may be hidden from search, instead of always saying it is in search.

2026-12-24 (D7-013): the first live share was refused as not matching the employer's posting, before any AI review. Likely cause, reproduced on public boards: Ashby switches jobs without loading a page, so its hidden data still described the job opened before. The extension now reads the posting on screen, and Ashby's own location type instead of a hidden "telecommute" that is also set for hybrid roles.

2026-12-24 (D7-013): the first real share to reach the AI review was accepted and published 13 minutes after it was sent, with no person involved. A Workday job opened from the job list was refused because the page then has no company name; the extension now asks for a refresh before sharing, does not take "5 Locations" as a place, and drops Workday's internal number before a company name. A live Workday review and a live AI rejection are still NOT done.

2026-12-24 (D7-013): the live test in AWS development passed for both kinds of share. A Workday job was accepted by the AI review and is in search labelled as not confirmed with the employer; an employer-checked job was accepted and is in search without that label. Each took under 15 minutes with no person involved. A live AI rejection is still NOT tested. Known gaps: Lever jobs and some Ashby boards are refused before the review, and an unconfirmed job still shows a date under "Verified".

2026-12-24: the development database shutdown and restore script no longer fails when the job import is deliberately removed; it still stops when the import is expected but missing. Tested locally only, not yet against live AWS (next restore).
2026-12-28: Dependency audit passes again: node-forge raised to 1.5.0 past a new low advisory (mobile Expo tooling only). No deployed code changes.
2026-12-28 (D7-013): live testing found that no Lever job could be shared: the check against the employer's posting did not know Lever's page layout, and on-site jobs were refused outright. Several Ashby employers (Linear, Harvey) failed for a similar reason. The server now compares the words and numbers and ignores only the layout, and still refuses a posting whose text differs. Checked against real public postings. Needs an AWS release; not released. Lever postings whose own two versions disagree stay refused. The same live test confirmed an AI rejection (a talent pool), a duplicate refusal and a second Workday acceptance.
2026-12-28 (D7-013): each job in the extension's shared-job list now shows its title, company and one status with one Refresh status button, instead of separate Processing and Trust lines. Titles are kept only on the device that shared the job, until sign-out. Extension tests pass; not yet tried in the installed extension.

2026-12-28 (D7-013): the Lever and Ashby fix was released to AWS development (`ed1cec65`, D2 functions only) and works live: a Match Group (Lever) job refused earlier the same day was accepted and is in search, and a Linear (Ashby) job was accepted and finished processing. The AI also rejected a live talent-pool posting with its reason shown. The public job functions were released from `42e4e8a4`; their address stays closed, and their first call after a release failed twice (cause and fix in the next entry). NOT tested live: an on-site Lever job, a job open worldwide, and the refusal of a Lever job whose two versions disagree.

2026-12-28 (D7-013): the last three live cases passed in AWS development: an on-site Lever job (Palantir) and an Ashby job with no address (Supabase) were accepted by the AI review and finished processing, and a Lever job whose own two versions disagree (Aledade) was refused as a mismatch without using the AI. The owner confirmed the new one-status card in the installed extension, and both accepted jobs in search.

2026-12-28: the first call for the public job list in a new Lambda environment failed, most likely because the two-second database connection limit also had to cover TLS and RDS IAM sign-in (the live logs did not record the error code). The limit is now five seconds, inside the eight-second function timeout, and the error log carries the failure code. Reproduced locally with a slow sign-in. Needs an AWS release of the public job functions; not released.

2026-12-28 (D3.2, extension): the saved United States work authorization and sponsorship answers now fill only questions about the United States. Before, a question about another country, such as Germany, got the United States answer on Greenhouse, Lever, Ashby and Workday; other countries now use the saved work countries or are left to the candidate ([ADR-062](../../adr/062-profile-answers-for-recurring-application-questions.md) amendment). Extension tests pass on synthetic pages; not yet in the installed extension, which must be rebuilt. No AWS release needed.

2026-12-29: the five-second limit was released and the first public job list call still failed. Reproduced locally with a stalled password check: PostgreSQL held the password and finished the sign-in long after the function gave up, and the abandoned sign-ins then took the role's only connection. That RDS IAM is what stalls is likely, not proven. A call now ends after five seconds but keeps its sign-in for the next call, and the log shows how long each sign-in step took. A stall longer than five seconds still fails that call. Not released; run the [first-call check](../../operations/public-job-first-call-check.md) after the release.

2026-12-29 (D7-013, extension): a job on an employer's own careers page can be shared when that page is a front for Workday, as `careers.blizzard.com` is. It is shared as the matching Workday posting, by requisition number (ADR-064 amendment). The page reader works on the real Blizzard page; shared live the same day: the AI review accepted the Blizzard job. No AWS release needed.

2026-12-29 (D7-013): a job can be shared from any public website, not only the four known job systems (ADR-069). A general page reader is used when no tailored one fits; the AI review decides. Job boards such as LinkedIn and Indeed are refused. The reader was tried on real postings from 16 sites. Released to AWS development the same day from `2394b5c7` with Jobs migration 0033, off by default. Proven live: a Stripe and an Apple job shared from their own sites were accepted by the AI review and are in search. NOT tested live: a website job the AI rejects, the extension refusing a list page, and a small company's page.

2026-12-29 (D7-013): the general page reader no longer takes a note beside a "Location" label for the place, and refuses a careers page that lists openings and shows one in full. Tried on real pages without sharing, not used live yet. It is only in a sharing build of the extension.

2026-12-29 (D7-013): the owner accepted Autofill for a form behind an employer's own page (ADR-070). The matching rules are built with tests on synthetic pages; nothing uses them yet and no build has them.

2026-12-29 (D7-013): Autofill now finds, proves and opens the form behind an employer's own page, and ties the approved application to it (ADR-070). Tested on synthetic pages; not in the installed extension and not tried on a real form.

2026-12-30 (D7-013): pressing Fill, Fill and submit, Use this employer page or Open the application form now changes the panel to a loading view until the answer is back, then shows the result or a marked error. Tested with a simulated worker; not in the installed extension and not tried on a real form.

2026-12-30 (D7-013): the owner filled a real Stripe form this way. The panel now also follows the employer's own Apply link and opens the form by itself, each once per Apply (ADR-070 amendment). Tested on synthetic pages and the Apply step on Stripe's public pages; the whole path is not yet tried in the installed extension.

2026-12-30 (D7-013): the Fill buttons no longer disappear on an employer's own page. Pressed before the form is open, Fill for my review starts by itself once it is; Fill and submit asks for the press again. Tested with a simulated worker, not live.

2026-12-30 (D7-013): live on a real Stripe job, an early Fill reached the form by itself and filled it up to the voluntary questions, where it stopped: Greenhouse adds a race question after "No" to Hispanic or Latino, and the form check refused any change. That one optional question is now expected, and filled from the approved answer. Tried on Stripe's public form with made-up answers and nothing sent; not yet in the installed extension.

2026-12-30 (D7-013): the owner's Stripe run finished but left questions the saved answers cover, and ticked empty dropdowns. Now filled: Location (City), country of residence, city and state, current or previous employer and title, and a gender or "prefer not to say" listed under another name (fixed lists, never a nearest match). A dropdown is ticked only when it shows an answer. Sponsorship for a job in more than one country, past employment at the company and message opt-ins stay with the candidate. Tried on Stripe's public form with made-up answers and nothing sent; then confirmed by the owner in the installed extension.

2026-12-30 (D7-013): sharing reads a place shown under the title without a label (Databricks, Airbnb), and the panel asks up to 30 open choice questions, with a list for long ones (a 35-option question on a real Datadog form). Tried on the public pages, not in the installed extension. A Greenhouse form with a "select all that apply" question (Coinbase) is still refused whole.

2026-12-30 (D7-013): live on Stripe the WhatsApp card worked, but the sponsorship and ever-employed questions were left empty and unasked. Every required choice still open on a one-page form, except consents and signatures, is now asked in the panel with the reason (ADR-061 amendment). Confirmed live by the owner.

2026-12-30 (D7-013): questions Jev cannot answer on a one-page form get a suggestion the candidate presses: worked at this employer (from the work history), sponsorship for a job in several countries (the saved United States answer), and WhatsApp or text messages (picked once, then saved to the Profile). Fixed rules, no AI (ADR-061 and ADR-062 amendments). Not yet in the installed extension.

2026-12-30 (D7-013): a general filler for any website is built (ADR-071): it fills for review, never submits, and is off unless a build names it. Tried on public Workable, Teamtailor, Breezy, Recruitee, Personio and Pinpoint forms with made-up answers and nothing sent. The panel does not offer it yet, the Gateway release for its adapter id is not done, and Apple's signed-in form is untested.

2026-12-30 (D3.2-006): on the job page, a cover letter requested while the resume was still loading no longer breaks the resume, and a letter still being written is picked up after a reload with its status shown, without a second request. While a resume is being generated the cover letter waits, and the page says so. Website only; tested against a simulated server, not live.

2026-12-30 (D7-013): the extension panel hides the whole application card while it has no application link, so a page opened only to share a job shows only sharing. It stays while a fill, a result or approved files still need the candidate (ADR-045 amendment). Not yet in the installed extension.

2026-12-30 (D7-013): the panel has no way to paste an application link any more: it takes the application over by itself when Apply is pressed, also for a second job while the panel is open and when the first notice was missed (ADR-045 amendment). The question capture before Apply (ADR-046, off by default) has no way in now. Not yet in the installed extension.

2026-12-30 (D7-013): the panel now offers the general filler (ADR-071) on the approved job's own page, in a build that names it; it says when a page wants a sign-in first, and a hidden resume upload behind a button (Breezy) is recognised. Tested with a simulated browser, and the filler alone on the same public forms with nothing sent. Not in the installed extension; the Gateway release and Apple's signed-in form are still open.

2026-12-30 (D7-013): in a build that names the general filler, the panel can have Chrome allow the approved job's own site once, so no second icon click is needed after a sign-in (owner decision, ADR-071). Declined, the icon click works as before. Tested with a simulated Chrome; Chrome's own question has not been seen.

2026-12-30: Dependency audit passes again after new advisories: ws, js-yaml, glob and minimatch (mobile Expo tooling only) and grpc-js (telemetry) raised to fixed upstream releases.

2026-12-30: Dependency audit passes again after two more `ws` advisories: ws and glob (mobile Expo tooling only) raised to fixed upstream releases.

2026-12-30: the job page shows the description in the employer's own sections, folded, with the work and the first requirements open (owner's choice of design). Rules find the sections, without AI: tried on 138 public postings no words were lost, but about half of the headings were found at employers not used to write the rules, and a missed one stays in the section before it. Released to the website the same day and seen on the live signed-in page (#1097). Afterwards, at the owner's request, the copy of the original text and "Where this job was found" leave the page, and a "View posting" button beside "Save job" opens the employer's posting; this is live too (#1098).

2026-12-30 (D7-013): a job whose employer names no department gets one the AI picks from a fixed list of 20 (ADR-072). Built and tested with made-up AI answers; off, not released, and never run on the real model.

2026-12-31: a live check found that no job opened on the website. Since #1100 it asked for the suggested department, and the Gateway's entry point refused that query. The website no longer asks, and the Gateway's code now accepts the query. That needs a Gateway release before the website can ask again; until then suggested departments do not show on the job page or in Applied. The same check fixed long job titles squeezed beside the three buttons on narrow desktop windows, and the D3 browser script, which no longer built, runs and passes again.

2026-12-31 (D7-013): suggested departments are released and on in AWS development. The real model chose one for each of the 9 existing jobs that had none. The Gateway was released from `7c4ebc41`, so the website asks for the suggested department again, for the job page and Applied. This replaces the "not released" lines above.

2027-01-01 (D1-005, D4-012): the website and the extension are simpler to use, from a numbered list the owner approved (all but Log out). One Apply card, a Get ready to apply page, applications in progress in the list, questions answered in the card, shorter Profile, Resume, Inbox and Settings pages, and one button to share a job. The extension no longer offers to submit again when it cannot tell whether an application went out. Replace and View for a stored resume need the Gateway and document processor of #1113. Checked with made-up data only.

2026-12-31 (D7-013): the AI review refused a real Databricks opening because its general description did not match its specific title (one concern, 0.82 confidence). Prompt version 4 raises that concern only for clearly different work. On the live review's model that posting went from 0 of 20 accepted to 19 of 20, and all 14 bad postings tried were still refused every time. Not released.

2026-12-31 (D7-013): the extension reads every place of a posting on any website and shares them one by one (ADR-069 amendment). Before, a list over 160 characters under the title was reported as missing, and page data gave only its first place. The website shows the first two of a long list in a row and all of them on the job page. No server release is needed. Not installed.

2026-12-31 (D7-013): the job page no longer writes "(suggested)" after a department we chose (owner request, ADR-072 amendment). Website only.

2026-12-31 (D7-013): from the job's page, Autofill now also follows a "Submit Resume" link to the employer's application page (Apple; ADR-070 amendment), under the same checks as an "Apply" link. Its address is read correctly on Apple's public job page; the form behind the sign-in is not tested. Not installed.

2026-12-31: the extension keeps a shared job's line breaks and list bullets in its description, and the server's check of a shared Greenhouse, Lever or Ashby job compares the words whatever the lines. Release the server first: until then it refuses such jobs shared from the new extension. Not released and not in the installed extension.

2026-12-31: a Greenhouse or Lever job read by the server (and a Workday one, where that source is on) keeps its list bullets in the saved description. A saved job changes only when it is next read. Not released.

2026-12-31 (D3.2-019): resume image `native-resume:9` and the Gateway are released on AWS development with the vague-bullet and project-link fixes. No resume has been made on it yet; the owner's look at one is left.

2026-12-31 (D7-013): by the owner's direction, no candidate screen says that a job was shared by a user or not confirmed with the employer (ADR-073). Removed from the job list, the job page and the public job page; the extension no longer promises the label, which needs a new extension build. The website part goes live when it is merged.

2026-12-31 (D1-005): by the owner's direction, the website no longer compares a job with the candidate's preferences (ADR-074). The button, its results and the home page card that promised it are removed; the matching service and Gateway route stay. Goes live when it is merged.

2026-12-31 (D1-005): the website clean-up the owner approved from a numbered list. Repeated text, controls nothing uses, the Profile Resume tab and internal wording are removed or shortened on every screen; opening an inbox item now marks it as seen. The API accepts preferences without target roles or employment types, and the website no longer asks for them; saved ones are kept. Goes live when it is merged.

2027-01-01 (D7-013): the job page can show a Skills section with the skills a posting names, as the owner asked (ADR-075, design A). The AI reads them after a job is published, and code keeps only words that stand in the posting. Built and tested with made-up AI answers; off, not released, and never run on the real model. Release order in the [runbook](../../operations/job-skills.md): Jobs migration 0035 first.

2027-01-01 (D1-005, D4-012): second round of simpler screens, from a numbered list the owner approved (ADR-076). People can choose which resume goes with an application, sort by date added, filter by way of working and remove applications, and the extension panel shows one thing to do at a time. Recording "I submitted it" after a job is gone or an approval has run out still needs a server change. The resume choice, the new sort and the new filter need a Gateway release. Checked with made-up data only; not released.

2027-01-01 (D1-005): "I submitted it" can be recorded after a job is gone or an approval has run out (ADR-077), which the line above left open. It needs a Gateway release; until then the page says it was not recorded and changes nothing. Checked with made-up data only; not released.

2026-10-17: development shutdown is verified (database, NAT, EIP, interface endpoints, routes, rules,
mappings, tasks and queues all zero; Docker/WSL off; PC on). Final snapshot
`ai-job-apply-development-shutdown-20261017204046` and its safety snapshot are available/encrypted with
retained automated backups; the 144 dormant inputs are archived encrypted and the final plan has zero
changes. For a future restore, create NEW inputs selecting that snapshot for BOTH final and restore
selectors. Staging was not accessed. [Evidence](evidence/d3-installed-extension-and-rights-2026-10-17.md).

2026-10-14: development shutdown is verified at `23:37:37Z`. Database, NAT, EIP and paid Interface
endpoint counts are zero; API routes, enabled triggers/consumers, ECS/durable work and all thirteen
queues are drained. All temporary functions/versions/roles and restore-role uses are absent.
Docker/WSL and owned PostgreSQL/rights listeners are off; the preserved fixture and unrelated
system PostgreSQL service are untouched, and the PC remains on.

New final snapshot `ai-job-apply-development-shutdown-20261014224151` and its `-safety` snapshot
are available/encrypted from the exact database. Automated backups are retained; their 35-day
configuration was verified before deletion. All 144 dormant inputs have encrypted exact-version,
checksum and length archival. The exposed development database credential was rotated after
database removal; current-secret metadata matches Terraform state. Historical encrypted snapshots
and state versions were preserved. The post-rotation plan has zero resource/data/output changes
and all 177 checks pass; no apply was needed.

For a future restore, create NEW inputs selecting `ai-job-apply-development-shutdown-20261014224151`
for BOTH final and restore snapshot selectors. Preserve archived bytes; the dormant archive keeps
the historical `20261013213003` restore selector used while the database was live.
Staging was untouched; its last verified-off observation remains October 11. Retained backups,
S3/ECR, KMS, secrets, DNS, logs and security/monitoring resources incur charges.
[Current evidence](evidence/d3-rights-readiness-2026-10-14.md).

The entries below are historical checkpoints.

2026-10-13 owner-local checkpoint (2026-10-14 UTC): development shutdown is verified at 02:05:48Z.
Project databases, NATs, paid Interface endpoints and EIPs are absent; writers/queues are drained.
Temporary replay, legacy and inspection functions and restore roles are absent. The exact
database's final and safety snapshots are available/encrypted. All 144 current dormant inputs are
archived with encrypted exact-version/checksum readback. The fresh final dormant plan has zero
managed-resource/output changes; no apply was performed. Docker/WSL and the owned PostgreSQL
fixture are off; the PC remains on. Optional
recursive fixture deletion was blocked by automatic approval and the fixture files are preserved.
The rights session expired unstarted; account deletion still requires a fresh live run. Staging was
unchanged; its last verified-off observation remains 2026-10-11. Retained backups, S3/ECR, KMS,
secrets and security/monitoring resources incur charges.
[Current evidence](evidence/d3-vault-native-rights-verification-2026-10-13.md).

The entries below are historical checkpoints.

2026-10-12: [Current native journey and cancellation evidence](evidence/d3-native-connected-journey-2026-10-12.md)
records managed synthetic review/approval/download success and targeted cancellation verification.
Development shutdown was freshly verified at 2026-10-12T19:02:04Z; encrypted backups and recovery inputs are retained.
Docker/WSL are off and the PC stays on. Staging was last verified off on 2026-10-11 and was unchanged.
Independent D1/admin acceptance stays deferred.

The entries below are historical checkpoints.

2026-10-11: [D3-112](evidence/d3-primary-manifest-fingerprint-2026-10-11.md) corrects the primary
deletion check's stale manifest fingerprint with targeted regressions. Migration 0017 and paused
Gateway/cleanup deployment pass; candidate traffic stays off pending basic replay and native testing.
Development shutdown remains required before handoff. Docker/WSL are off; independent D1/admin
acceptance stays deferred.

2026-10-11: [D3-111](evidence/d3-retained-native-deployment-policy-2026-10-11.md) fixes the retained-r2
deployment policy size limit with unchanged authorization and 25 bootstrap test runs. Enabled worker
and migration images/scans and compatible Gateway/cleanup publication pass. Development is temporarily
restored with writers off for testing; shutdown remains required before handoff. Docker/WSL are off;
the PC stays on. D3 live acceptance remains open; independent D1/admin acceptance stays deferred.
The entries below are historical checkpoints.

2026-10-11: See [D3-108 live-test and shutdown evidence](evidence/d3-native-live-admission-fixes-2026-10-11.md).
Candidate sign-in is complete; full live generation/submission acceptance remains open.
[D3-109](evidence/d3-native-launch-rejection-2026-10-11.md) adds locally verified definitive launch-rejection settlement. Corrected local worker/migration smoke and six immutable native Lambda publications pass; revision-2 RPCs are staged disabled. Historical claims and live acceptance remain unresolved. Docker is repaired again; remaining image publication resumes.
Development shutdown is freshly verified at 2026-10-11T18:49:53Z; staging was verified dormant at 2026-10-11T18:01:49Z and was not changed. Docker/WSL were verified off after that batch. The owner repaired Docker again; it is active for the next publication batch. The PC remains on.
[D3-110](evidence/d3-native-download-approval-expiry-2026-10-11.md) closes stale approved-download expiry with 52 focused tests, web typecheck, the simulated connected Chromium journey and consequential review. Hosted/live acceptance remains.
The records below describe earlier sessions.

Work continues for D3 on 2026-10-10; D1/D3 are not complete. Independent D1 acceptance remains deferred.
AWS access is sequential per the owner. Staging retains its 2026-10-09 dormant verification, with
no subsequent mutation. Development shutdown was verified at 2026-10-10T15:48:59Z, state 506:
the primary and both previous diagnostic restores were absent; paid network runtimes, application routes,
triggers, ECS/durable work and queued messages are off. Both retained backups pass isolated
read-only data inventory. Strict comparison finds 84 identical shared relations and 12 Applications
differences; transition-aware row/default/ledger accounting and seven encrypted original-request
proofs remain internal work before privacy replay and corrective primary recovery. All four encrypted
source snapshots and the exact-version state-506 recovery archive remain retained. The follow-up
plan has no resource/output actions and one task-tags refresh difference; strict zero drift is not
claimed. No Gateway release or live native acceptance occurred. Retained storage/security/artifact
resources incur charges.
Docker/WSL are off; the PC remains on.
[Current recovery and shutdown evidence](evidence/d3-native-application-disposal-2026-10-07.md#managed-snapshot-data-comparison--2026-10-10).

Current batch: managed reconciliation passes for all seven original receipts. The task stopped;
its temporary task/role/policy and both disposable restores are removed. Fresh development
shutdown at `2026-10-10T18:47:12Z` verifies test runtimes off; all four encrypted source snapshots
are preserved. Recovery state 508 and its manifest have exact-version KMS/hash readback, with
zero baseline resource/output changes or drift and unchanged 142 inputs. Docker/WSL are off;
the PC stays on. Retained storage/security resources incur charges; staging was not accessed.
Privacy replay coverage now includes all fifteen Applications tables, with eight real PostgreSQL
cases, 234 focused tests, the maintained 96-relation recovery harness and all 43 repository stages
passing. Managed privacy replay remains pending before recovery/live release.
[Privacy replay inventory evidence](evidence/d3-privacy-replay-inventory-2026-10-10.md).
Independent D1/admin acceptance remains deferred.
[Managed reconciliation evidence](evidence/d3-native-application-disposal-2026-10-07.md#managed-transition-reconciliation-and-cleanup--2026-10-10).

D3-096 adds a default-off development-only quiescent PITR path; 98 focused synthetic safety
cases and all 43 repository stages pass. Managed source/privacy recovery remains pending.
[Quiescent recovery evidence](evidence/d3-dark-privacy-recovery-2026-10-10.md).

D3-097 adds matching default-off writer-off replay preflight, exact mode/context and recovery-file
bindings. All 778 synthetic replay checks, 908 restore-role assertions and all 43 repository stages pass; managed replay
remains pending. [Replay evidence](evidence/d3-dark-deletion-replay-2026-10-10.md).

D3-098 repository implementation is verified: bounded bootstrap observations and typed recovery
inputs pass focused checks, independent review and all 43 repository stages. Managed replay remains pending.
[Recovery input evidence](evidence/d3-bootstrap-recovery-inputs-2026-10-10.md).

## Cross-delivery decisions and changes

2026-10-21: Non-security testing and acceptance work removed from all incomplete phases; D3.1 may
start before D3 completes. The `AGENTS.md` testing section and the `govern-delivery` skill now
reflect this.

Applications history belongs to D3, the generic inbox to D5, and structured Profile replacement to D3.1. D1 was completed 2026-10-22 with its deployment items carried to D6.
CI/CD work is deferred until production launch; independent launch security review remains required by ADR-015.
Real-candidate data and capability activation require their recorded authority; local tests do not establish production approval.

Historical work logs and decisions remain in Git history, phase documents, ADRs and linked evidence.
