# D7 — Quality Optimization, Expansion, and Optional Employer Product

- Status: In progress
- Start: 2026-10-22
- Completion: Not completed
- Owners: Unassigned
- Last updated: 2026-07-31
- Master tracker: [Delivery tracker](DELIVERY_TRACKER.md#d7--quality-optimization-expansion-and-optional-employer-product)

## Objective

Use trustworthy in-product preference and workflow-quality evidence to improve rapid application preparation and expand ATS, geographic, and product coverage without weakening isolation, fairness, privacy, maintainability, or candidate trust.

## Deployment posture

Post-launch scaling remains evidence driven. Increase replicas, caches, search, browser pools,
Multi-AZ/cross-region capacity, or service separation only for measured demand, recovery, security,
or ownership boundaries; remove or scale down capacity whose value is not demonstrated.

## Task register

| ID | Task | State | Owner | Dependencies | Evidence or notes |
|---|---|---|---|---|---|
| D7-001 | Validate saves, hides, preparation choices, field/document corrections, freshness, technical failures, and confirmed-submission signals. | Ready | Unassigned | D1–D6 production signals | Open |
| D7-002 | Implement governed preference/workflow-quality ranking with offline evaluation, bias analysis, canary, rollback, and explanation continuity. | Ready | Unassigned | D7-001 | Open |
| D7-003 | Prioritize and add ATS adapters from measured demand using the standard adapter contract and release gates. | Ready | Unassigned | D3/D4 adapter system | Open |
| D7-004 | Add regions only after localization, taxonomy, work authorization, salary, legal, support, and source readiness. | Ready | Unassigned | Region-specific review | Open |
| D7-005 | Add permitted company/job context for tailored applications with cited provenance. | Ready | Unassigned | D1/D5 data policies | Open |
| D7-006 | Advance SOC 2/security readiness, restore evidence, operational controls, and warm-region disaster recovery when justified. | Ready | Unassigned | Stable production operation | Open |
| D7-007 | Define an explicit go/no-go decision and separate architecture for any employer product. | Ready | Unassigned | Candidate product evidence | Open |
| D7-008 | If approved, implement verified organizations, employer RBAC, jobs, application receipt, applicant consent/visibility, ATS handoff, and separate billing without candidate outcome tracking. | Ready | Unassigned | D7-007 | Optional; not assumed. |
| D7-009 | Verify that expansion has no regression in security. Application-quality, reliability, cost and support-quality verification removed 2026-10-21. | Ready | Unassigned | Each expansion task | Open |
| D7-010 | Obtain a legal and security delta approval for every new country, source, ATS, data use, or employer-side capability. | Ready | Legal counsel; security reviewers | Concrete expansion readiness record | Release gate LR-D7-01; each expansion remains independently disabled until approved. |
| D7-011 | Operate vulnerability intake/remediation and repeat independent security assessment at least annually and after every material trust-boundary change or serious control failure. | Ready | Security owner; independent security reviewer | D6-015 launch assessment; public operation | Follow [ADR-015](../../adr/015-independent-prelaunch-security-review.md) and retain scoped assessment, remediation, retest, risk-expiry, and exact-release evidence. |
| D7-012 | (Rules replaced 2026-12-23, see D7-013.) Automated AI vetting of user-contributed job sources: users submit sources, an AI checks each against policy (authenticity, license, safety, content match) and adds accepted ones to the collection, with rejected and uncertain cases going to the existing trust review queue, with a kill switch and an audit trail. | In progress | Claude | D2 contribution loop; trust service; ai-sdk | 2026-10-22 owner approved ([ADR-054](../../adr/054-automated-source-vetting.md)). Built in code, tested offline, not deployed: `SourceVettingGateway` and an OpenAI provider with zero-retention requests (`packages/ai-sdk`, kill switch default off, enumerated JSON only, no candidate data); `AutomatedSourceVetting` in the Trust service (accepts only through the ordinary initial-review path with Trust's own independent-evidence check; never rejects; audit before every decision); `createAutomatedSourceVetting` composition (`SOURCE_VETTING_ENABLED` must be exactly `true`). Open: a scheduled host that calls `vetPending` (AWS addition), the automated reviewer identity in the runtime authority port, enabling the switch, account-level zero data retention with the provider (owner action), and a durable audit and already-assessed table (needs the owner's schema approval; log lines until then). |
| D7-013 | AI review decides every user-shared job, with no person in the loop ([ADR-066](../../adr/066-ai-review-decides-shared-jobs.md)): duplicates rejected without AI, unclear jobs rejected, Workday included with a label, three scam reports hide a job. | In progress | Claude; owner | D7-012; D4-013; D2 contribution pipeline | 2026-12-23: decision recorded. Built and off: the AI answers accept or reject on the whole description, Workday included (prompt version 2), and Trust applies the bar and stores the answer with the decision (Trust migration 0007). Nothing runs it yet and nothing is released. 2026-12-23: Jobs rejects duplicate, closed, mismatched and incomplete shares by code before Trust or a model is asked, and asks an unresponsive provider again (Jobs migration 0029); not released. Found: a Trust takedown removes the share but leaves the job in search, so taking down a bad batch and hiding a reported job must block the job itself. 2026-12-23: built and off, a share from an employer nobody registered is checked against that one posting on Greenhouse, Lever or Ashby (`D2_COMMUNITY_ANY_EMPLOYER_ENABLED`), and one whose provider never answers is then rejected instead of held; not released, needs the owner's yes to turn on. 2026-12-23: built and off, the scheduled D2 function runs the AI review (`SOURCE_VETTING_ENABLED` plus a key reference), and published Workday evidence says Trust accepted it (Jobs migration 0030); not released. 2026-12-23: the extension shows one of seven plain reasons for a rejected share, sent only to one that asks, and the signed-in job page shows the Workday label; not released. 2026-12-23: Terraform settings for both switches (`ai_review_enabled`, `any_employer_enabled`), off and not applied. 2026-12-23: three scam reports hide a shared job, a takedown now hides its job too, an operator can take down a bad batch from the admin console, and the not-confirmed label shows on the public job page and in search (Jobs migration 0031). The D2 runtime release script accepts the current migration set again. Not released; not viewed in a browser. 2026-12-24: the AI review was released to AWS development on 2026-12-23 and switched on with sharing and any-employer reading (Trust 0007, Jobs 0029 to 0031). The live test is NOT done: the only real share, an Ashby job, could not be read while any-employer reading was still off, so no real job has reached the AI review. AWS development was then shut down, so all three are off. 2026-12-24: a share refused as a duplicate now says we already have the job and that it may be hidden from search, instead of always saying it is in search. 2026-12-24: the first live share was refused as not matching the employer's posting, before any AI review. Likely cause, reproduced on public boards: Ashby switches jobs without loading a page, so its hidden data still described the job opened before. The extension now reads the posting on screen, and Ashby's own location type instead of a hidden "telecommute" that is also set for hybrid roles. 2026-12-24: the first real share to reach the AI review was accepted and published 13 minutes after it was sent, with no person involved. A Workday job opened from the job list was refused because the page then has no company name; the extension now asks for a refresh before sharing, does not take "5 Locations" as a place, and drops Workday's internal number before a company name. A live Workday review and a live AI rejection are still NOT done. 2026-12-24: the live test in AWS development passed for both kinds of share. A Workday job was accepted by the AI review and is in search labelled as not confirmed with the employer; an employer-checked job was accepted and is in search without that label. Each took under 15 minutes with no person involved. A live AI rejection is still NOT tested. Known gaps: Lever jobs and some Ashby boards are refused before the review, and an unconfirmed job still shows a date under "Verified". 2026-12-28: live testing found that no Lever job could be shared: the check against the employer's posting did not know Lever's page layout, and on-site jobs were refused outright. Several Ashby employers (Linear, Harvey) failed for a similar reason. The server now compares the words and numbers and ignores only the layout, and still refuses a posting whose text differs. Checked against real public postings. Needs an AWS release; not released. Lever postings whose own two versions disagree stay refused. The same live test confirmed an AI rejection (a talent pool), a duplicate refusal and a second Workday acceptance. 2026-12-28: the Lever and Ashby fix was released to AWS development (`ed1cec65`, D2 functions only) and works live: a Match Group (Lever) job refused earlier the same day was accepted and is in search, and a Linear (Ashby) job was accepted and finished processing. The AI also rejected a live talent-pool posting with its reason shown. The public job functions were released from `42e4e8a4`; their address stays closed, and their first call after a release failed twice, most likely because the database connection limit was too short; it is now five seconds, not released. NOT tested live: an on-site Lever job, a job open worldwide, and the refusal of a Lever job whose two versions disagree. 2026-12-28: the extension's shared-job list shows each job's title, company and one status; not yet tried in the installed extension. 2026-12-28: the last three live cases passed: an on-site Lever job and an Ashby job with no address were accepted, and a Lever job whose two versions disagree was refused without using the AI. The owner confirmed the new card in the installed extension, and both accepted jobs in search. 2026-12-29: the extension can share a job from an employer's own careers page that fronts Workday, as the Workday posting behind it; not yet shared live. 2026-12-29: sharing from any public website built with a general page reader ([ADR-069](../../adr/069-jobs-shared-from-any-website.md)). Released to AWS development the same day (`2394b5c7`, Jobs migration 0033), off by default; a Stripe and an Apple job were accepted live and are in search. NOT tested live: an AI rejection of a website job and the refusal of a list page. 2026-12-30: a job whose employer names no department gets one the AI picks from a fixed list ([ADR-072](../../adr/072-ai-chosen-department.md)); built and tested with made-up AI answers. 2026-12-31: released to AWS development and turned on; the real model chose a department for all 9 existing jobs without one. The Gateway was released again (`7c4ebc41`) so the job page and Applied can show them. 2026-12-31: no candidate screen says a job was shared by a user or not confirmed with the employer ([ADR-073](../../adr/073-no-shared-by-a-user-label.md)); the extension's new words need a new build. 2027-01-01: the job page can show the skills a posting names ([ADR-075](../../adr/075-skills-read-from-the-posting.md)); built and tested with made-up AI answers, off, not released, never run on the real model. |

## Exit criteria

- [ ] Learning signals distinguish explicit preferences and workflow quality from technical failures and stale jobs.
- [ ] No recruiter response, interview, offer, rejection, or other post-submission outcome is collected or used.
- [ ] Ranking changes are calibrated, explainable, fairness-reviewed, canaried, observable, and reversible.
- [ ] Every new ATS passes fixtures, conformance, canary, kill-switch, fallback, and quality gates.
- [ ] Every new geography passes explicit data, legal, language, salary, authorization, taxonomy, source, and support gates.
- [ ] Company/job context is permitted, cited, fresh enough for application tailoring, and resistant to unsupported claims.
- [ ] Security/operational maturity changes have tested evidence rather than compliance-only documentation.
- [ ] Any employer product has an approved go/no-go record, separate bounded context, explicit candidate visibility/consent, and no hidden candidate-data subsidy.
- [ ] Expansion does not weaken security. Quality and reliability guardrails were removed 2026-10-21.
- [ ] Vulnerability intake is staffed, accepted security risks have not expired, and annual plus
      material-change independent reassessments and retests are current for the deployed surface.

## Work log

| Date | Update | Tasks | Evidence |
|---|---|---|---|
| 2026-10-22 | Owner removed privacy reviews and approvals from all phases; D7-009 and D7-010 drop privacy. | D7-009, D7-010 | Owner direction 2026-10-22 |
| 2026-10-21 | Owner removed non-security testing and acceptance work; D7-009 is reduced to privacy and security regression checks. | D7-009 | Owner direction 2026-10-21 |
| 2026-07-28 | Assigned per-expansion delta approval to D7 without starting implementation. | D7-010 | [Legal review register](../foundation/legal-review-register.md), [security/privacy plan](../../security/security-privacy-approval-plan.md) |
| 2026-07-31 | Assigned ongoing vulnerability operations and annual/material-change independent reassessment to D7 without starting implementation. | D7-011 | [API security and final-review baseline](../../security/api-security-and-final-review.md), [ADR-015](../../adr/015-independent-prelaunch-security-review.md) |

## Decisions and scope changes

| Date | Decision or change | Reason | Evidence |
|---|---|---|---|
| 2026-07-28 | Employer product is optional and requires a separate go/no-go decision. | Candidate trust and the candidate-first data boundary must not be implicitly changed. | Architecture scope and privacy principles |
| 2026-07-28 | Ranking optimization uses only in-product preferences and workflow-quality signals. | The Platform does not track post-submission hiring outcomes. | Updated product architecture |
| 2026-07-31 | Treat independent security assessment as a recurring control after the D6 launch gate. | New providers, permissions, APIs, incidents, and trust boundaries can invalidate a point-in-time assessment. | [ADR-015](../../adr/015-independent-prelaunch-security-review.md) |

## Risks and blockers

| ID | State | Risk or blocker | Owner | Next action |
|---|---|---|---|---|
| D7-R1 | Open | In-product interaction data contains selection and technical-failure bias. | Unassigned | Keep signal definitions explicit, exclude stale/technical failures from fit labels, and use controlled rollout. |
| D7-R2 | Open | Expansion breadth can outpace adapter, legal, taxonomy, support, or operational quality. | Unassigned | Require a readiness record and exit gate per ATS/region rather than bundling expansion. |
| D7-R3 | Open | Employer monetization can conflict with candidate privacy and trust. | Unassigned | Keep a separate bounded context and require explicit, reversible candidate visibility. |
| D7-R4 | Open | A launch assessment can become stale as APIs, clients, providers, cloud boundaries, and attacker techniques change. | Security owner | Track revalidation triggers and assessment age; block material releases when required reassessment, remediation, or retest is incomplete. |

## Completion record

- Completion date: Not completed
- Exit review: Not performed
- Release/evidence summary: Not available
- Accepted residual risks: None recorded
