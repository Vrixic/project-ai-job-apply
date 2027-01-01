# Subprocessor and External-System Register

- Status: Candidate register; procurement, DPA, security, privacy, retention, and counsel review pending
- Last updated: 2026-12-10

| System | Intended purpose | Candidate data | State |
|---|---|---|---|
| AWS | Compute, database, queue, durable execution, encrypted object storage, logs, and, from [ADR-059](../adr/059-live-generation-through-amazon-bedrock.md), model inference for generated resumes and cover letters through Amazon Bedrock in the platform's own account (decided 2026-11-13; live in development since 2026-11-15) | Confidential and internal | Isolated development and synthetic-staging foundations deployed; accountable approval pending |
| GitHub | Source control and CI | Source and synthetic tests only | Repository active |
| Vercel | Next.js presentation hosting and server-side BFF execution | Synthetic request/session metadata only until real-user approval | Selected in ADR-026; two-project source configuration implemented. Account project creation, exact-host deployment, provider/DPA/region/retention/deletion/incident review, and accountable approval remain pending. No real candidate use is authorized. |
| Temporal Cloud | Retired Phase 0 workflow provider | Historical opaque synthetic workflow metadata only | Access keys revoked; AWS runtime secrets scheduled for deletion; no active product data flow or executable dependency |
| Auth0 by Okta | Authentication and sessions | Minimum identity claims, authentication methods, and session/security metadata | Development tenant and web conformance active for synthetic engineering use; synthetic staging temporarily shares the issuer under ADR-014. Contracting entity/region, DPA, provider review, dedicated real-user tenants, and accountable approval remain pending. |
| AWS CloudWatch / OpenTelemetry libraries | Operational telemetry | Redacted identifiers and measurements | Encrypted CloudWatch logs, traces, metrics, alarms, and alert exercises are deployed; provider/legal-entity terms, access/retention review, and accountable approval remain pending for real candidate data |
| AI model provider (OpenAI) | Short free-text answers drafted in the browser ([ADR-057](../adr/057-narrative-answers-drafted-in-the-candidates-browser.md); resumes and cover letters use Amazon Bedrock instead, ADR-059) (consent through the Terms of Service, which must name the provider and categories before any real-candidate use; provider abuse monitoring may keep prompts up to 30 days). Review of user-shared job postings ([ADR-066](../adr/066-ai-review-decides-shared-jobs.md); built, off). Choosing a department for a public posting that names none ([ADR-072](../adr/072-ai-chosen-department.md); built, off). Listing the skills a public posting names ([ADR-075](../adr/075-skills-read-from-the-posting.md); on in development since 2027-01-01) | Confirmed non-restricted career facts and job text only; shared-job review, the department choice and the skills list send the public posting alone, never who shared it | Owner selected `gpt-6-luna` and accepted limited development data handling on 2026-10-02; [decision and remaining conditions](d3-012-accountable-disposition.md#openai-development-decision-2026-10-02). Default-off adapter only, no live calls or runtime composition. Exact contracting entity/region, contract/DPA/subprocessors, notice/consent wiring, credentials, evaluation and activation remain pending; no general real-candidate or public-launch approval. |
| TypeSafe (Jev) | Choice questions on employer forms answered by Jev, TypeSafe's System One model ([ADR-061](../adr/061-choice-answers-decided-by-jev.md)), called directly by the Gateway | The employer's question and options; confirmed Profile facts (work history, education, skills, projects, certifications) as the candidate's own text; job preferences (work modes, locations, relocation, notice period, start date) and the country of residence as a code; saved answers; the job posting. For a restricted question, only the candidate's own saved statement on that topic with the job title, company and locations. Never name, email, phone or street address as fields | Live in development since 2026-11-19 behind a kill switch, key in Secrets Manager, egress to the TypeSafe host only; our side stores neither the context nor the answers. Public terms read 2026-12-10 ([record](typesafe-provider-terms.md)): entity TypeSafe AI, Inc. (United States, hosted in the United States); its Master Customer Agreement and DPA apply by use of the API; no training without the customer's consent; eight subprocessors listed at trust.typesafe.ai/subprocessors. **Retention is not confirmed**: no period is published, the agreement lets TypeSafe keep request data indefinitely for telemetry, abuse monitoring and legal compliance, there is no deletion right, and zero data retention is an enterprise arrangement on request. Owner decision 2026-12-10: the retention period is accepted as unknown and TypeSafe is not asked for it, on the condition that it is never given personal data that can relate a sensitive answer to a specific user; restricted statements may be sent under that condition; training consent is never given. A restricted question is sent alone, with no identifier or career facts. Built 2026-12-10, not yet released (D3.2-020): personal details are replaced by tokens in the career-history request and a restricted request no longer names the job. What still could pair requests is listed in the record. The Terms of Service naming TypeSafe (launch, D6-016; draft wording in the record, confirmed by the owner 2026-12-10) and counsel review remain pending. |
| Email provider | Later approved delivery/outreach sending | Approved message and recipient | Not selected |
| Billing provider | Later subscription and entitlement normalization | Customer/billing identifiers | Stripe proposed, not activated |

Before activation, record provider legal entity, service/data regions, DPA, subprocessors, training
use, retention, deletion method, breach terms, security review, owner, and revalidation date.

## Activation gate

No provider may receive real candidate data, credentials, application content, or external-action
authority until its row includes:

- named service/data owner and accountable security/privacy reviewers;
- exact product, legal entity, service region, and data-residency configuration;
- data categories, purposes, transfer path, access model, and least-data justification;
- contract/DPA, subprocessor list, breach terms, deletion/return process, and audit assurances;
- AI training/retention controls when applicable;
- credentials/scopes, rotation, revocation, isolation, and failure/exit plan;
- tested deletion/export/incident behavior where applicable; and
- approval date, artifact/policy versions, residual risks, and revalidation trigger.

Repository selection or Terraform configuration is not provider approval.

## Candidate-rights executable inventory

The D1 generated-synthetic candidate-rights runtime uses the exact executable subprocessor-adapter
inventory `none`. This does not mean the platform has no external systems. Auth0 is reconciled by
the separately typed identity-provider adapter, while AWS database/object cleanup and backup aging
are first-party owner/infrastructure controls. AWS and Auth0 therefore remain in the disclosure and
activation register above, but neither may be duplicated into the generic runtime adapter CSV.
The current Lambda deliberately rejects a nonempty CSV until a concrete idempotent deletion adapter
is implemented and reviewed.
