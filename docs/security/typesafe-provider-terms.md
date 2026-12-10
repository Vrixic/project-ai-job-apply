# TypeSafe (Jev) provider terms: retention and data processing

- Status: Research record for D3.2-013. Not a legal conclusion and not provider approval. Retention is
  **not confirmed**; no real-candidate use of choice answers is authorized.
- Read on: 2026-12-10, from TypeSafe's public pages only. Nothing was signed in to, accepted or submitted,
  and no project or owner detail was sent to TypeSafe.
- Scope: what the platform sends to TypeSafe, what TypeSafe publishes about keeping it, how that compares
  with [ADR-061](../adr/061-choice-answers-decided-by-jev.md), and what only the owner can do next.

## 1. What the platform sends

Read from the code on 2026-12-10 (`packages/ai-sdk/src/jev.ts`, `backend/gateway/src/choice-answers.ts`).
One HTTPS request per batch of up to 10 questions to `https://api.typesafe.ai/v1/systemone`, model pinned to
`jev-1.14.0`.

| Sent | For which questions | Limit in code |
|---|---|---|
| The employer's question text and option labels | All | 2 to 12 options per question |
| Job title, company and posted locations | All | 200 characters each, 10 locations |
| Job description | Standard only | 5,000 characters (1,000 when the context is too large) |
| Confirmed Profile facts: work history, education, skills, projects, certifications, as free text | Standard only | 500 characters per fact |
| Job preferences: work modes, preferred locations, relocation, notice period, earliest start date | Standard only | Short fields |
| Country of residence as a two-letter code | Standard only | The code only, never the street address |
| Saved answers that are not on a restricted topic (question and answer) | Standard only | 30 answers, dropped first when the context is too large |
| The candidate's own saved statement on one restricted topic (work authorization, sponsorship, gender, race and ethnicity, disability, veteran status, age, attestations) | That one restricted question only, with the job title, company and locations | 500 characters |

Not sent as fields: name, email, phone, street address, the resume file, any account identifier. The fact
text is the candidate's own wording and is not scrubbed, so anything the candidate typed into a fact
travels with it. No user id is sent; all requests use the one platform API key.

What the code assumes about retention: nothing. The platform stores and logs neither the context nor the
decisions, and ADR-061 decision 9 records TypeSafe's retention as an open fact that code cannot establish.
There is no request header, parameter or account flag in the code that asks TypeSafe not to store a
request, and TypeSafe's API documentation describes none.

## 2. What TypeSafe publishes

The API is governed by the Master Customer Agreement and its Data Processing Addendum. The site Terms and
the Privacy Policy mainly cover the website.

| Document | Last updated (as shown) | Link |
|---|---|---|
| Master Customer Agreement (MCA) | 2026-09-23 | <https://typesafe.ai/legal/mca> |
| Data Processing Addendum (DPA) | 2026-04-24 | <https://typesafe.ai/legal/data-processing> |
| Privacy Policy | 2025-11-19 | <https://typesafe.ai/privacy> |
| Terms of Service (site) | 2026-09-19 | <https://typesafe.ai/terms> |
| Acceptable Use Policy | 2026-09-23 | <https://typesafe.ai/legal/acceptable-use-policy> |
| Legal page in the API documentation | No date | <https://docs.typesafe.ai/legal.md> |
| Enterprise page | No date | <https://typesafe.ai/enterprise> |
| Trust Center and subprocessor list | No date; last update entry 2026-10-02 | <https://trust.typesafe.ai/>, <https://trust.typesafe.ai/subprocessors> |

What they say, paraphrased:

1. **Retention period for API input and output: none is stated anywhere.** The DPA (Schedule I, item 8)
   says personal data is kept as long as necessary for the purpose and applicable law. The Privacy Policy
   says as long as reasonably necessary.
2. **TypeSafe may keep customer data indefinitely for three purposes.** MCA 4.1(c) grants a licence, in
   perpetuity, to process customer data (input and output together) to derive telemetry, to monitor fraud
   and abuse, and to comply with law. MCA 4.3 lets TypeSafe use telemetry (logs, hashes, statistics,
   classifications, metrics and learnings about use) without restriction. Both clauses survive
   termination (MCA 10.4).
3. **No deletion right or deadline.** MCA 10.3 says TypeSafe has no obligation to keep customer data and
   may delete it at any time at its own discretion. The DPA has no deletion-or-return clause. The Trust
   Center lists a control named "Customer data deleted upon leaving" with no period. The Privacy Policy
   says personal data is deleted on request but names no channel for API content.
4. **Zero data retention exists, for enterprise customers only, on request.** The documentation's legal
   page and the enterprise page say so; it is arranged through support or sales. No self-serve console
   setting for retention or logging is documented.
5. **Training.** The Privacy Policy says TypeSafe will not train or fine-tune on input. The MCA (the newer
   document) says customer data is not put in a training set without the customer's prior consent. The
   enterprise page says inputs and outputs are not used for training. Read together: no training unless
   the customer consents.
6. **Disclosure and subprocessors.** Input is disclosed only to service providers. The DPA gives a
   general authorization for the listed subprocessors, with notice of new ones and 15 days to object.
   Listed on 2026-12-10: Amazon Web Services (stores and processes live request data, USA), Modal,
   Nebius and CoreWeave (process prompts without storing them, USA), Cloudflare, Microsoft Azure and
   Google Cloud Platform (worldwide, no purpose given), Stripe (billing).
7. **DPA.** Incorporated into the MCA by reference (MCA 4.4), so no separate signature is described. It
   has EU standard contractual clauses, a UK addendum, breach notice within 72 hours and an audit right
   once every 12 months. Its description of processing marks sensitive data as "N/A".
8. **Acceptance.** The MCA says that using the services counts as accepting it. The API has been used
   with the owner's key since 2026-11-19, so by its own text the MCA and DPA already apply to the
   owner's account. Whether the account has other terms (an order form or plan terms) is visible only to
   the owner.
9. **Entity, law and hosting.** TypeSafe AI, Inc., San Francisco, California. The MCA is under California
   law; the site Terms under Delaware law. The Privacy Policy says the services are hosted in the
   United States. A SOC 2 Type II report for 2026 is listed in the Trust Center behind an access request.
10. **Sensitive data.** No document prohibits sending personal or sensitive data. The MCA makes the
    customer responsible for notices and consents for what it sends. The DPA's "N/A" for sensitive data
    describes the expected processing; it does not say whether special categories are covered.

## 3. Comparison with what the repository requires

| Requirement | Source | Public terms | Result |
|---|---|---|---|
| Retention confirmed before any real-candidate use | ADR-061 decision 9; D3.2-013 | No period; perpetual licence for telemetry, abuse monitoring and legal compliance; deletion at TypeSafe's discretion | **Not met.** The public terms cannot confirm a retention period, and they allow indefinite keeping |
| No training on candidate data | ADR-061 context | No training without the customer's consent | Met, as long as the owner never gives that consent |
| Input not disclosed beyond service providers | ADR-061 context | Service providers and the listed subprocessors only | Met on paper; eight subprocessors to name or reference |
| Contract/DPA, subprocessor list, breach terms, deletion/return process | [Activation gate](subprocessors.md#activation-gate) | DPA, list and 72-hour breach notice are published; no deletion or return process | Partly met; deletion is missing |
| Legal entity, service region, residency | Activation gate | TypeSafe AI, Inc.; hosted in the United States; some subprocessors worldwide | Known; no residency choice offered |
| Restricted statements (race, disability, veteran status) handled as restricted data | ADR-010, ADR-061 decision 6 | Silent; DPA marks sensitive data "N/A" | **Open.** Needs TypeSafe's written answer or counsel (D6-016) |

Conclusion: retention **cannot** be confirmed from public documents. The published default is that
TypeSafe may keep request data for an unstated time. Only two things can close the gap, and both need the
owner: TypeSafe turning on zero data retention for the account (an enterprise arrangement made through
their support or sales), or a written retention period and deletion commitment from TypeSafe.

## 4. Draft wording for the Terms of Service (for D6-016)

The Terms of Service do not exist yet; they are written and reviewed at launch under D6-016. This draft
is engineering input for counsel, not approved text. The retention sentence must be replaced by whatever
TypeSafe confirms in writing.

> **Answering multiple-choice questions.** When you fill an employer's application form with the
> extension, we may ask an AI service to pick the option that matches your information for required
> multiple-choice questions. This service is Jev, operated by TypeSafe AI, Inc. (United States). To do
> this we send TypeSafe: the employer's question and its options; the job's title, company, locations and
> description; your confirmed work history, education, skills, projects and certifications; your job
> preferences (work modes, locations, relocation, notice period, earliest start date) and your country of
> residence; and your saved answers. For a question about work authorization, sponsorship, gender, race
> or ethnicity, disability, veteran status or age, we send only the answer you saved for that one topic,
> and the answer is used only after you confirm it. We do not send your name, email address, phone number
> or street address. TypeSafe does not use this data to train its models. [Retention: to be completed
> from TypeSafe's written confirmation.] You review every answer chosen this way before anything is
> submitted.

Subprocessor list entry for the public list: "TypeSafe AI, Inc. (United States): chooses answers to
multiple-choice application questions; receives career facts, job preferences, saved answers and the job
posting; its own subprocessors are listed at trust.typesafe.ai/subprocessors."

## 5. Draft request to TypeSafe (for the owner to send)

To their support form or sales contact, from the owner's own account. Nothing here was sent.

> We use the System One API (model jev-1.14.0) and plan to send personal data of job applicants,
> including, for some requests, an applicant's own statement about work authorization, disability, race
> or veteran status. Before we do, please confirm in writing:
> 1. How long API input and output are stored for our account, including in logs, backups and abuse
>    monitoring, and whether zero data retention can be enabled for our account and on which plan.
> 2. What "Telemetry" under MCA 4.3 contains for our requests, and that it never contains input or output
>    text.
> 3. How we request deletion of our input and output, and how long deletion takes.
> 4. Whether the DPA covers special categories of personal data, given Schedule I marks sensitive data
>    "N/A".
> 5. Which subprocessors store, rather than only process, our request data.

## 6. What only the owner can do

1. Check the TypeSafe console (account, organization, data or privacy settings) for any data-retention,
   logging or zero-data-retention control and for the plan and terms shown on the account.
2. Ask TypeSafe for zero data retention, or a written retention period and deletion process (section 5).
3. Decide whether restricted statements may go to TypeSafe before that answer arrives. Development today
   uses synthetic data and the owner's own data only.
4. Never consent to training on customer data (MCA 4.1).
5. Take the draft in section 4 to counsel with the launch Terms (D6-016).
