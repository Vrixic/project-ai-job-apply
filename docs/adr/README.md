# Architecture Decision Records

Records important technical decisions, their context, alternatives, consequences, and status so future maintainers understand why the system took a particular shape.

## Accepted foundation decisions

- [ADR-001: Monorepo and module boundaries](001-monorepo-and-module-boundaries.md)
- [ADR-002: Provider-neutral OIDC authentication](002-provider-neutral-oidc.md)
- [ADR-003: PostgreSQL ownership and PII](003-postgresql-ownership-and-pii.md)
- [ADR-004: Temporal, outbox, and idempotency](004-temporal-outbox-and-idempotency.md)
- [ADR-005: UGC lifecycle](005-ugc-lifecycle.md)
- [ADR-006: Contract-first compatibility](006-contract-first-compatibility.md)
- [ADR-007: Isolated AWS environments](007-isolated-aws-environments.md)
- [ADR-008: Observability and redaction](008-observability-and-redaction.md)
- [ADR-009: Swappable presentation brand](009-swappable-presentation-brand.md)
- [ADR-010: Restricted answer vault and mandatory review](010-restricted-answer-vault-and-mandatory-review.md)
- [ADR-011: Staged preproduction data and founder pilot](011-staged-preproduction-data-and-founder-pilot.md)
- [ADR-012: Auth0 as the initial managed identity provider](012-auth0-initial-managed-identity.md)
- [ADR-013: Lean-until-demand cloud runtime](013-lean-until-demand-cloud-runtime.md)
- [ADR-014: Temporary shared development Auth0 for synthetic staging](014-shared-development-auth0-for-synthetic-staging.md)
- [ADR-015: Independent pre-launch security review](015-independent-prelaunch-security-review.md)
- [ADR-016: Scale-to-zero application runtime](016-scale-to-zero-application-runtime.md)
- [ADR-017: Zero-traffic pre-cutover ECS idle posture](017-zero-traffic-precutover-ecs-idle-posture.md)
- [ADR-018: Disposable prelaunch staging data plane](018-disposable-prelaunch-staging-data-plane.md)
- [ADR-019: Defer foundational counsel review to public launch](019-defer-foundational-counsel-review-to-public-launch.md)
- [ADR-020: Defer accountable foundation security/privacy review to launch](020-defer-accountable-foundation-security-review-to-launch.md)
- [ADR-021: Own provider fixtures with adapter deliveries](021-own-provider-fixtures-with-adapter-deliveries.md)
- [ADR-022: Quarantine and scan candidate document uploads](022-quarantine-and-scan-candidate-document-uploads.md)
- [ADR-023: Isolate untrusted document parsing from candidate data](023-isolate-untrusted-document-parsing.md)
- [ADR-024: Application history and inbox phase ownership](024-application-history-and-inbox-phase-ownership.md)
- [ADR-025: Govern public ATS feed activation without a separate counsel gate](025-public-ats-feed-activation-governance.md)
- [ADR-026: Host Next.js presentation boundaries on Vercel](026-vercel-nextjs-presentation-hosting.md)
- [ADR-028: Separate private saves, public contributions, Jobs truth, and UGC trust](028-extension-ugc-ownership-and-processing.md)
- [ADR-029: Use one explicit public-job addition command in the extension](029-one-step-public-job-addition.md)
- [ADR-030: AI gateway and grounded generation](030-ai-gateway-and-grounded-generation.md)
- [ADR-031: Deterministic resume tailoring in the Documents runtime](031-deterministic-resume-tailoring-in-documents-runtime.md)
- [ADR-038: One-off generated cover letters and improved resumes](038-one-off-generated-application-materials.md) (product retention direction accepted; enforcement pending D3-064)
- [ADR-035: Restricted answer values in candidate export](035-restricted-answer-values-in-candidate-export.md) (generated-synthetic engineering accepted; accountable review pending)

## Proposed delivery decisions

- [ADR-027: Profile-owned candidate rights workflows](027-profile-owned-candidate-rights-workflows.md)
- [ADR-032: Billing-owned plan limits, enforced atomically by the owning context](032-billing-owned-plan-limits-enforced-by-owning-contexts.md)
- [ADR-033: Resume deletion is a tombstone, with a separate byte purge](033-resume-deletion-is-a-tombstone-with-a-separate-byte-purge.md)
- [ADR-034: Resume byte purge runs in the candidate-rights maintenance runtime](034-resume-byte-purge-runs-in-the-candidate-rights-maintenance-runtime.md) (accepted 2026-09-21)
- [ADR-036: Structured Education and Work Experience entries](036-structured-education-and-work-experience-entries.md) (superseded by [ADR-052](052-structured-candidate-profile.md))

- [ADR-037: Precreated cover-letter provider slots](037-precreated-cover-letter-provider-slots.md) (proposed; conditional transport only, privacy/runtime prerequisites unfinished)

- [ADR-039: Transactional vault reference admission](039-transactional-vault-reference-admission.md) (proposed; default-off synthetic implementation)

Use `000-template.md` for future decisions.

ADRs are immutable historical records after acceptance. A new ADR supersedes an old one instead of rewriting history.

- [ADR-040: Native temporary material processes](040-native-temporary-material-processes.md) (proposed; default-off Linux process source/local evidence, transport and activation gates open)

- [ADR-041: Restricted packet values and keyed replay](041-restricted-packet-values-and-keyed-replay.md) (proposed; private source work, storage and activation gates unfinished)

- [ADR-042: Data-preserving development dormancy](042-data-preserving-development-dormancy.md) (owner-authorized prelaunch shutdown; see deployed evidence)

- [ADR-043: Protected legacy application receipts](043-protected-legacy-application-receipts.md) (proposed; local protection component, atomic transition and replay wiring pending)

- [ADR-044: Separate browser identity for native material reads](044-browser-native-material-identity.md) (superseded by ADR-050)

- [ADR-045: Manual approved application handoff](045-manual-approved-application-handoff.md) (proposed; default-off source, installed-extension and live acceptance pending)

- [ADR-046: Observed form and saved-answer selection](046-observed-form-saved-answer-selection.md) (proposed; default-off source, acceptance pending)

- [ADR-047: Withdrawn-answer application recovery](047-withdrawn-answer-application-recovery.md) (proposed; compatible release and acceptance pending)

- [ADR-048: Privacy-reconciled development recovery](048-privacy-reconciled-development-recovery.md) (proposed; transactional preservation source, promotion and managed acceptance pending)

- [ADR-049: Greenhouse approved application execution](049-greenhouse-approved-application-execution.md) (proposed; default-off adapter and connected execution work)
- [ADR-050: Generate-then-apply flow, server-side material reads and PDF-only delivery](050-generate-then-apply-flow.md) (proposed; owner-directed, locally verified, live acceptance pending)
- [ADR-051: Style-preserving generated resume](051-style-preserving-generated-resume.md) (proposed; owner-directed, locally verified, release and live acceptance pending)
- [ADR-052: Structured candidate Profile replaces profile facts](052-structured-candidate-profile.md) (accepted 2026-10-22; implementation not started)
- [ADR-053: Candidate-approved submission for Greenhouse and Ashby](053-candidate-approved-submission-greenhouse-and-ashby.md) (accepted 2026-10-22; owner-directed, implementation in progress)
- [ADR-054: Automated vetting of contributed job sources](054-automated-source-vetting.md) (accepted 2026-10-22; owner-directed, code in progress, no deployment)
- [ADR-055: Notifications-owned inbox and delivery preferences](055-notifications-inbox-and-preferences.md) (accepted 2026-10-22; owner-approved schema, service built, not deployed)
- [ADR-056: Email and push delivery for notifications](056-notification-email-and-push-delivery.md) (accepted 2026-10-23; SES email to the verified account address; browser push removed 2026-10-24)
- [ADR-057: Narrative answers drafted in the candidate's browser](057-narrative-answers-drafted-in-the-candidates-browser.md) (accepted 2026-11-07; OpenAI gpt-6-luna, consent through the Terms of Service, no persistence, kill switch default off)
- [ADR-058: Edit the candidate's own PDF in place](058-edit-the-candidates-own-pdf-in-place.md) (accepted 2026-11-07; owner-directed, released to development 2026-11-08 including reading zones for columns and sidebars, live test pending)
- [ADR-059: Live generation of resumes and cover letters through Amazon Bedrock](059-live-generation-through-amazon-bedrock.md) (accepted 2026-11-13; Bedrock in our own AWS account, interim model Claude Sonnet 4.6 as configuration, kill switch off by default, development only)
- [ADR-060: Work-location answers from the Job preferences page](060-work-location-answers-from-job-preferences.md) (accepted 2026-11-18; owner-directed, remote/hybrid/on-site Yes/No answers derived from saved work modes, shown for confirmation, built locally, not released)
- [ADR-061: Choice answers decided by Jev](061-choice-answers-decided-by-jev.md) (accepted 2026-11-18; owner-directed, TypeSafe Jev decides choice questions the planner leaves to the candidate, restricted ones proposed and confirmed individually, not built)
- [ADR-062: Profile answers for recurring application questions](062-profile-answers-for-recurring-application-questions.md) (accepted 2026-11-19; owner-directed, from 3,645 public application forms: country, work-authorization countries, website, X, pronouns, languages, derived years of experience, relocation, notice, start date, new restricted statements and self-identification options, a Sensitive answers tab, and a stricter required-before-Apply check; not built)
- [ADR-063: Workday applications filled step by step in the candidate's browser](063-workday-filled-step-by-step-in-the-candidates-browser.md) (accepted 2026-12-01; owner-directed, fill only, the candidate signs in and moves between steps, off until the owner's captured fixtures and approvals exist)
- [ADR-064: Workday jobs shared from the candidate's browser, published on a person's check](064-workday-jobs-shared-from-the-candidates-browser.md) (accepted 2026-12-03; owner-directed, Inspect current tab reads Workday job pages, a human reviewer's check replaces the server's re-read because Workday refuses our AWS addresses, off by default, not built)
- [ADR-065: Structured Lambda settings in a pinned settings file](065-structured-lambda-settings-in-a-pinned-settings-file.md) (accepted 2026-12-07; lists and policy values that no longer fit a Lambda environment ship in a checksum-pinned settings file layer, off behind one switch, built, not released)
- [ADR-066: AI review decides shared jobs, with no person in the loop](066-ai-review-decides-shared-jobs.md) (accepted 2026-12-23; owner-directed, supersedes ADR-064 decision 4 and ADR-054 decision 1, AI accepts or rejects every shared job including Workday, off by default, released and proven live in AWS development 2026-12-24)
- [ADR-067: A posting can leave the catalog and still open from a candidate's records](067-catalog-delisting.md) (accepted 2026-12-23; owner-directed, delisting separate from status and one planned command that empties a development catalog, released and run in AWS development 2026-12-24)
- [ADR-068: An application keeps its own copy of the job's title and company](068-application-job-copy.md) (accepted 2026-12-23; owner-approved, taken at start, existing applications filled by the migration, released to AWS development 2026-12-24)
- [ADR-069: Jobs can be shared from any public website](069-jobs-shared-from-any-website.md) (accepted 2026-12-29; owner-directed, a general page reader beside the tailored ones, never fetched by the server, decided by the AI review, off by default, released and proven live in AWS development 2026-12-29)
- [ADR-070: Autofill for a form behind an employer's own page](070-application-form-behind-an-employers-own-page.md) (accepted 2026-12-29; the extension finds the one Greenhouse, Ashby, Lever or Workday form on the candidate's screen, proves id, title and employer, and opens it as the top page; amended 2026-12-30 to follow the employer's Apply link and open the form by itself)
- [ADR-071: Autofill on any website](071-autofill-on-any-website.md) (accepted 2026-12-30; owner-directed, one general reader after the four tailored ones, fills for review and never submits or moves on, only on the job's own host, off unless a build names it, not yet live)
- [ADR-072: A department chosen from our own list when the employer names none](072-ai-chosen-department.md) (accepted 2026-12-30; owner-directed, AI picks from 20 fixed departments after a job is published, never touches the employer's value or the accept decision, off by default, released to AWS development 2026-12-31)
- [ADR-073: Nothing tells people that a job came from a user's share](073-no-shared-by-a-user-label.md) (accepted 2026-12-31; owner-directed, supersedes only the label in ADR-066 decision 4 and ADR-069 decision 5, the record of where a job came from stays)
- [ADR-074: The website does not compare a job with the candidate's preferences](074-no-preference-comparison-on-the-website.md) (accepted 2026-12-31; owner-directed, removes the button, its results and the home page card that promised it, the matching service and Gateway route stay)
- [ADR-075: Skills read from the posting and shown on the job page](075-skills-read-from-the-posting.md) (accepted 2026-12-31; owner-directed, AI lists concrete skills after a job is published, code keeps only words that stand in the posting, off by default, not released)
- [ADR-076: Added-first search, every way of working, and choosing a resume](076-job-search-additions-and-choosing-a-resume.md) (accepted 2027-01-01; owner-directed, ways of working are read from the posting at search time by one conservative definition, a packet stays bound to the exact resume it was reviewed with)
- [ADR-077: Recording a submission after its approval lapsed](077-record-a-submission-after-the-approval-lapsed.md) (accepted 2027-01-01; owner-directed, one atomic command logs an application that was already sent when its job is gone or its approval ran out, it can never start a submission, not released)
