# D4 — Workday and Remote Preparation

- Status: In progress
- Start: 2026-10-22
- Completion: Not completed
- Owners: Unassigned
- Last updated: 2026-12-01
- Master tracker: [Delivery tracker](DELIVERY_TRACKER.md#d4--workday-and-remote-preparation)

## Objective

Extend the application system to supported Workday variants and isolated remote browser preparation while preserving user control, safe takeover, session security, revalidation, and conservative fallback.

## Deployment posture

Create remote browsers only per approved task and terminate them immediately. Keep concurrency
capped at the smallest safe value; add browser pools or dedicated ATS capacity only from queue,
isolation, failure, or demand evidence. Do not keep idle browser fleets running.

## Task register

| ID | Task | State | Owner | Dependencies | Evidence or notes |
|---|---|---|---|---|---|
| D4-001 | Catalog and prioritize representative Workday tenant, account, widget, and application variants. | In progress | Claude; owner | D3 telemetry; D4-012 | 2026-12-01 owner direction: build Workday up to the human gates ([ADR-063](../../adr/063-workday-filled-step-by-step-in-the-candidates-browser.md)), replacing the 2026-10-22 wait. One variant is declared (`workday-apply-flow-v1`), from a public candidate site and its public page script read without signing in. Left: the form steps have not been observed, so the matrix is confirmed only with D4-012. |
| D4-002 | Implement Workday detection, session/account state, multi-step form, and custom-widget behavior pack. | In progress | Claude; owner | D3 ATS SDK | 2026-12-01: built in the extension ([ADR-063](../../adr/063-workday-filled-step-by-step-in-the-candidates-browser.md)): `lib/workday/` reads the step on screen, fills empty text boxes, checkboxes and radio groups, sets a dropdown only on one exact option, and attaches the resume; `lib/stepped-run.ts` follows the steps in one run and never presses Next or Submit. The sign-in step, Voluntary Disclosures, Self Identify and Review are never touched. Checked with synthetic pages built from the public page script, and the page reader against the real public sign-in shell. The app side is built too: a Workday posting in the catalog binds its application pages, Apply opens `/apply/applyManually`, and the service binds the packet late. Not done: any step after sign-in on a real application (needs D4-012), a release of the Gateway and web app, and a way for Workday jobs to enter the catalog (no ingestion, and job-page contribution covers Greenhouse, Lever and Ashby only). |
| D4-003 | Detect and correct resume-parser overwrites without replacing saved Profile entries (imports only create drafts, ADR-052). | Complete | Unassigned | D3 fact/document model | 2026-10-22: satisfied by design. A resume import only creates unsaved drafts and never replaces a saved Profile entry (ADR-052), so a parser overwrite cannot happen. |
| D4-004 | Implement ephemeral isolated browser runtime, lifecycle, resource limits, and domain/egress controls. | Removed | Owner decision | D0 infrastructure/security | 2026-10-22: removed by owner decision. No job filling runs remotely; every application is filled in the candidate's own Chrome by the extension, so no isolated remote browser is built. |
| D4-005 | Implement encrypted session handoff and destruction without storing plaintext credentials. | Removed | Owner decision | D0 identity/threat model | 2026-10-22: removed by owner decision. No job filling runs remotely; every application is filled in the candidate's own Chrome by the extension, so no isolated remote browser is built. |
| D4-006 | Implement secure web/mobile takeover for login, MFA, CAPTCHA, and ambiguous questions. | Removed | Owner decision | D3 workflow; D6 may enhance mobile | 2026-10-22: removed by owner decision. No job filling runs remotely; every application is filled in the candidate's own Chrome by the extension, so no isolated remote browser is built. |
| D4-007 | Implement pre-submit job/form/packet revalidation and changed-field review. | Complete | Claude | D3 approval hash | 2026-10-22: for Greenhouse and Ashby the extension executor revalidates the job, packet, approval, materials and the page structure before and after the one click (ADR-049, ADR-053). 2026-12-01, Workday: the stepped run proves the approval, job, packet and materials again before every step and before every field, and reads each step afresh; a step it cannot read or prove is left to the candidate. A changed-field review screen is not built: on Workday the candidate reviews every step on the page itself before pressing Next. 2026-12-01: closed for the code side. A Workday packet is bound to the form late, so there is no earlier approved form to compare a step against; the review is the candidate reading each filled step before pressing Next. |
| D4-008 | Implement ambiguous-submit reconciliation and confirmation evidence. | Complete | Claude | D3 application state | 2026-10-22: for Greenhouse and Ashby a result that is not positively confirmed is recorded as ambiguous and blocks another attempt until the candidate reconciles it (ADR-049, ADR-053). 2026-12-01, Workday: the extension never submits, so every Workday attempt ends as taken over and the candidate records the submission, as for Lever. No confirmation evidence is collected for Workday. 2026-12-01: closed for the code side; the existing takeover and candidate-recorded outcome apply unchanged. |
| D4-009 | Implement per-variant canaries, telemetry, kill switches, and active-tab/manual fallback. | Complete | Claude | D3 adapter release system | 2026-10-22: per-provider kill switches (the build's execution provider list) and the manual fallback exist for Greenhouse and Ashby; canaries and telemetry are not built. 2026-12-01, Workday: off unless the build names `workday` and carries the owner's authorization record id (`EXTENSION_WORKDAY_FIXTURE_AUTHORIZATION_ID`); without it the evidence is synthetic and the registry refuses every page action. One variant, so the provider switch is the variant switch. A run reports only its stage and short codes (steps filled, questions left), never a value. Canaries are not built. 2026-12-01: closed for the code side. A canary against live Workday pages would need a candidate account on each employer's site, which only a candidate may hold, so page drift is caught where it happens: a step that does not match is refused and the run reports the stage. |
| D4-010 | Complete isolation, session, redirect, cleanup and security testing of the remote browser runtime. | In progress | Claude | D4-001–D4-009 | Open. Replay, load and takeover-usability testing removed 2026-10-21 (owner decision). 2026-10-22: the remote browser part is removed with D4-004 to D4-006; only the local extension paths remain in scope. 2026-12-01, Workday local path: the security rules are tests (`tests/workday-application.test.ts`, `tests/execution-controls.test.ts`): no page action without the owner's record; the sign-in step, Voluntary Disclosures, Self Identify and Review are never read or filled; no button that moves between steps or submits is ever pressed; a form other than the one that was read is refused before any effect; a step is filled once and a file attached once; the run ends when the page leaves the application or the approval can no longer be proved; another posting, site or tenant is refused; the host permission names only Workday's candidate-site domain. Not done: the same checks on a real signed-in application, and the independent review (D4-011). |
| D4-011 | Obtain Workday/tenant-specific legal and independent security approval for remote-browser and session processing. | Ready | Legal counsel; independent security reviewer | Concrete variants, runtime, data flow, isolation and test evidence | Release gate LR-D4-01; live tenant/remote execution remains disabled until approved. 2026-10-22: remote-browser and session processing no longer exist, so this gate covers the local Workday extension path only. 2026-12-07: moved to D6 with the other legal and security reviews (owner decision of 2026-10-26, confirmed 2026-12-07); it also covers reading a Workday job page the candidate has open (ADR-064). |
| D4-012 | Acquire authorized, sanitized Workday tenant/widget/application fixtures for the declared supported matrix (no separate QA representativeness acceptance; removed 2026-10-21). | Ready | QA/automation; capability reviewers | D0-007 process; exact Workday scope and source authorization | Blocking provider-evidence gate under [ADR-021](../../adr/021-own-provider-fixtures-with-adapter-deliveries.md); synthetic fixtures do not satisfy it. 2026-12-01: the adapter is now built before the fixtures (owner direction, ADR-063) but stays unable to act until this task supplies the owner's authorization record. Needs the owner: sign in to a Workday application, capture the step pages, accept the sanitized fixtures. |
| D4-013 | Make the extension's Inspect current tab share Workday job pages, published on a human reviewer's check ([ADR-064](../../adr/064-workday-jobs-shared-from-the-candidates-browser.md)). | In progress | Claude; owner | ADR-064; D2 contribution pipeline | 2026-12-03: decision recorded. Server side built and dark: contract, Jobs intake and contributed-page record (Jobs migration 0028), Trust acceptance by a person's check with the automated reviewer excluded (Trust migration 0006), Gateway and Terraform switches. Both migrations applied and verified on local PostgreSQL only; nothing is released. Extension side built and dark: Workday detector by host rule, canonical posting address, page reader for Workday's job elements, optional Workday entries in the detector and signed policies, development provider list, reviewer-check wording, no private save. The reader was written against one public Workday job page read on 2026-12-03 and is tested with made-up content. Reviewer view built: the admin console shows a contributed page as not verified by the server and accepts it only on the reviewer's stated comparison with the live posting. Code side complete and dark; nothing is released. 2026-12-03 sitting: both migrations and the Gateway from `89dab6d4` are applied in development; the share route could not be switched on because the Gateway's settings would exceed Lambda's 4 KB environment limit (the scheduled D2 function too). 2026-12-07: fix built, not released ([ADR-065](../../adr/065-structured-lambda-settings-in-a-pinned-settings-file.md)): lists and policy values ship in a checksum-pinned settings file, off behind `lambda_settings_file_enabled`. 2026-12-07 sitting, in development: Gateway and D2 community builds from `8b53c8e0` released, the settings file switched on (Gateway inline settings 3,674 bytes with sharing on), then the share route with Workday. The owner shared one real Workday job with Inspect current tab and accepted it in the admin console as reviewer; the reviewer role on the owner's identity and the development self-check were on for the sitting only and removed at shutdown. Found and fixed in the sitting (#921): the job search's split view (`/details/`) was refused, and a split view can carry structured data from a posting opened earlier; two messages now say what to do. Not fixed: the share build sees a tab only after a click on the toolbar icon. Environment dormant again the same day. 2026-12-07: the Workday job page fixture was captured from that page, sanitized and accepted by the owner (`packages/test-fixtures/ats/workday/job-page-posting-v1`). D4-011 moved to D6 with the other legal and security reviews (owner, 2026-12-07). Nothing left in D4 for this task. |

## Exit criteria

- [ ] Supported Workday variants are explicitly declared, fixture-tested, and independently disableable.
- [ ] Every enabled Workday variant has current authorization, sanitization and scan evidence, and raw-capture disposition.
- [ ] Browser sessions are isolated, resource-bounded, egress-restricted, and destroyed after use.
- [ ] Plaintext credentials, unrestricted cookies, and sensitive field values do not enter logs/events/analytics.
- [ ] Login, MFA, CAPTCHA, and ambiguous legal/sensitive fields always support safe user takeover.
- [ ] Resume-import overwrites and material form changes are detected and re-reviewed.
- [ ] Timeout/ambiguous submission handling prevents duplicate attempts.
- [ ] Active-tab and manual fallback preserve the application packet when remote work fails.
- [ ] Security and isolation evidence is complete. Reliability, load, adapter and product acceptance were removed 2026-10-21.

## Work log

| Date | Update | Tasks | Evidence |
|---|---|---|---|
| 2026-07-28 | Assigned Workday and remote-browser delta approval to D4 without starting implementation. | D4-011 | [Legal review register](../foundation/legal-review-register.md), [security/privacy plan](../../security/security-privacy-approval-plan.md) |
| 2026-08-12 | Accepted ownership of authorized representative Workday fixtures from D0; this assignment does not start D4 or approve a tenant or remote-browser action. | D4-001, D4-012 | [ADR-021](../../adr/021-own-provider-fixtures-with-adapter-deliveries.md), [fixture policy](../foundation/ats-fixture-policy.md) |
| 2026-12-01 | Owner direction: build Workday until only human reviews are left. ADR-063 accepted; `workday-application-v1` declared in the adapter registry. | D4-001, D4-002, D4-012 | [ADR-063](../../adr/063-workday-filled-step-by-step-in-the-candidates-browser.md) |
| 2026-12-01 | Workday provider and the stepped run built in the extension, off by default. Extension 1,068 tests and ats-sdk 117 tests pass locally (GitHub Actions is locked by a billing issue, so no CI ran). | D4-002, D4-007, D4-008, D4-009 | `frontend/extension/lib/workday/`, `lib/stepped-run.ts`, `tests/workday-application.test.ts` |
| 2026-12-01 | App-side handoff (#900), restore manifest carrier (#903) and a Workday ingestion source adapter, off by default and with no source registered. Ingestion 600+ tests, Terraform module tests 66, workflows configuration tests pass locally. | D4-001, D4-002 | `backend/workers/ingestion/src/workday.ts`, ADR-063 amendment |
| 2026-12-03 | Development sitting: a registered Workday ingestion source (Workday's own Early Career site, 2 postings) never read a job. Workday's host is behind Cloudflare and answered every request from our AWS addresses with HTTP 429; the same adapter read both postings from a home address on 2026-12-02 and was refused there once on 2026-12-03. The source was switched off; nothing was done to get past the refusal. The owner directed that Inspect current tab cover every supported site, so Workday jobs are to enter the catalog from the candidate's browser (ADR-064). | D4-002, D4-013 | [ADR-064](../../adr/064-workday-jobs-shared-from-the-candidates-browser.md) |

## What is left for people (2026-12-01)

Everything in D4 that does not need a person is built and merged (#898, #899, #900). What remains:

1. **D4-012, the owner:** sign in to a Workday application you are entitled to use and let the step pages be read (structure only, no entered values), one step at a time. This confirms or corrects the field shapes, which were written from Workday's public page script and never observed. Then accept the sanitized fixtures and name the authorization record; its id is the build setting that lets the adapter act.
2. **D4-011, counsel and the independent security reviewer:** approve the local Workday path (release gate LR-D4-01) before any store release.
3. **The owner and counsel, a decision per employer:** whether Workday's public job endpoint is a permitted source. The code is built and off (ADR-063 amendment, 2026-12-01): a Workday ingestion adapter that reads one employer's candidate site, at most 100 postings, registered only as a reviewed Terraform entry and disabled by default. A registered and enabled source puts that employer's jobs in the catalog, and the rest of the Workday path then works for them. Contributing or privately saving a Workday job from its page is not built: it would still need a registered source for the same employer.
6. **Done 2026-12-01 (#903):** the restore tooling no longer carries the schema manifest in the 8,192-byte task override; an older manifest is named by its hash and read from the migration package. Migrations are unblocked.
4. **A release sitting:** the Gateway and the web app must be released for the app-side handoff to be live (the development environment is dormant), and the extension must be rebuilt with `workday` named and the authorization id set, then reloaded in the owner's Chrome.
5. **The owner:** one fill on a real Workday application in the installed extension.

## Decisions and scope changes

| Date | Decision or change | Reason | Evidence |
|---|---|---|---|
| 2026-08-12 | Workday fixture evidence is acquired and accepted with the declared tenant/behavior matrix. | Workday variability cannot be represented responsibly before the supported matrix exists. | [ADR-021](../../adr/021-own-provider-fixtures-with-adapter-deliveries.md) |
| 2026-12-01 | The Workday adapter is built before its fixtures and stays disabled until they exist. Replaces the 2026-10-22 decision to wait. | Owner direction: finish everything that does not need a person. | [ADR-063](../../adr/063-workday-filled-step-by-step-in-the-candidates-browser.md) |

## Risks and blockers

| ID | State | Risk or blocker | Owner | Next action |
|---|---|---|---|---|
| D4-R1 | Open | Workday behavior varies by tenant and can require candidate accounts or changing widgets. | Unassigned | Define a supported-variant matrix rather than claiming universal support. |
| D4-R2 | Open | Remote sessions concentrate sensitive data and account access. | Unassigned | Complete a dedicated threat model and isolation review before implementation. |
| D4-R3 | Open | Third-party anti-automation changes can block remote execution. | Unassigned | Preserve active-tab/manual fallback and do not bypass site security controls. |

## Completion record

- Completion date: Not completed
- Exit review: Not performed
- Release/evidence summary: Not available
- Accepted residual risks: None recorded
