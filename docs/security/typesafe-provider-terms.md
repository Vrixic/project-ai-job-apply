# TypeSafe (Jev) provider terms: retention and data processing

- Status: Research record for D3.2-013 with the owner's decisions of 2026-12-10 (section 4). Not a legal
  conclusion. TypeSafe's retention stays unknown; the owner accepted that on the condition that nothing
  sent can link a sensitive answer to a specific person.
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
| The candidate's own saved statement on one restricted topic (work authorization, sponsorship, gender, race and ethnicity, disability, veteran status, age, attestations) | That one restricted question only. As built on 2026-12-10 (not released): with the job's posted locations for a work-authorization topic and nothing about the job otherwise. Released code still adds the job title, company and locations | A Yes or No, one of the Profile's fixed options, or two-letter country codes; anything else is not sent |

Not sent as fields: name, email, phone, street address, the resume file, any account identifier. No user
id is sent; all requests use the one platform API key. The fact text is the candidate's own wording. In
released code it is not scrubbed. As built on 2026-12-10 (not released), the candidate's own name, email,
phone, street address, postal code and links, and anything shaped like an email address, link, handle,
phone number or document number, are replaced by tokens in the fact text, saved answers, notice period,
preferred locations and the job's title and description; the request is refused when an identifier
remains or the candidate's name is not known.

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
TypeSafe may keep request data for an unstated time. The owner decided on 2026-12-10 not to pursue a
retention commitment and to rely instead on what is sent (section 4).

## 4. Owner decisions (2026-12-10)

The owner answered the five open questions on 2026-12-10:

1. Console retention or logging setting: no.
2. TypeSafe's retention period does not matter and TypeSafe will not be asked for it. The condition that
   replaces "retention confirmed" is: **TypeSafe is never given personal data that lets it relate a
   sensitive answer to a specific user.**
3. Restricted statements (work authorization, sponsorship, gender, race and ethnicity, disability,
   veteran status, age, attestations) may be sent to TypeSafe under that same condition.
4. Consent to training on customer data: never.
5. The Terms wording is reworded to these answers (section 5). It must not promise anything about
   TypeSafe's training or retention. Confirmed by the owner on 2026-12-10.

How the code meets the condition, after the change built on 2026-12-10 (unit-tested, not released; the
released Gateway does not have it yet):

- A restricted question travels in its own request holding only the question, its options, the
  candidate's saved statement on that topic and, for a work-authorization topic, the job's posted
  locations. No job title, company or description, no name, contact detail, account identifier, work
  history, education or other saved answer is in that request.
- No request carries a user or account identifier; every call uses the one platform key.
- The statement itself cannot hold identifying text: it is a Yes or No, one of the Profile's fixed
  options, or two-letter country codes. (An earlier version of this record listed it as a gap; that was
  wrong.)
- In the career-history request the candidate's own contact values and anything shaped like an
  identifier are replaced by tokens before the text is built, with the resume scrubber of ADR-059, and
  the finished text is checked again before it is sent.

What it still does not prove:

- Residual 1 (timing): the career-history request and the restricted requests for one form leave
  seconds apart on the same key. With few users, timing alone can pair them, and career history can
  identify a person without a name. This only blurs as traffic grows.
- Residual 2 (other people's names): the name of another person written inside a fact without a title
  (Dr, Mr, Ms) is not detected, the same limit ADR-059 records for resumes.
- Residual 3 (employer wording): in released code the employer's question and options are sent as
  written, in both kinds of request, and saved answers such as a preferred name or a mailing address go
  with the career history. Closed in code on 2026-12-23, not released
  ([ADR-061](../adr/061-choice-answers-decided-by-jev.md), amendment 2026-12-23).
- Residual 4 (spellings): in released code the candidate's own name with an accent added or dropped, split
  at its hyphen, in lower case or run together, and phone numbers in some national formats, are not
  recognized. Closed in code on 2026-12-23, not released. The home city, a street address without a house
  number and a personal site that is not in the Profile are still not recognized.

## 5. Draft wording for the Terms of Service (for D6-016), reworded 2026-12-10

The Terms of Service do not exist yet; they are written and reviewed at launch under D6-016. This draft
is engineering input for counsel. The owner confirmed this wording on 2026-12-10; it is not legal approval.
One clause changed after that confirmation to match the code built the same day: a sensitive question is
sent with the job's location where needed, no longer "together with the job".

> **Answering multiple-choice questions.** When you fill an employer's application form with the
> extension, we may ask an AI service to pick the option that matches your information for required
> multiple-choice questions. This service is Jev, operated by TypeSafe AI, Inc. (United States). To do
> this we send TypeSafe: the employer's question and its options; the job's title, company, locations and
> description; your confirmed work history, education, skills, projects and certifications; your job
> preferences (work modes, locations, relocation, notice period, earliest start date) and your country of
> residence; and your saved answers. We do not send your name, email address, phone number, street
> address or any account identifier.
>
> Questions about work authorization, sponsorship, gender, race or ethnicity, disability, veteran status
> or age are handled separately. For such a question we send only the answer you saved for that one
> topic and, where the question depends on it, the job's location, without your work history or any
> other information about you, and the answer is used only after you confirm it.
>
> TypeSafe is a separate company. We do not control how long it keeps what it receives or how it uses
> it, and we cannot guarantee either, which is why we send it nothing that names you. We have not given
> TypeSafe permission to train its models on this data.

Owner direction 2026-12-10: the Terms must not promise that TypeSafe does not train on the data, because
the platform cannot guarantee it. The draft states only what the platform itself does.

Subprocessor list entry for the public list: "TypeSafe AI, Inc. (United States): chooses answers to
multiple-choice application questions; receives career facts, job preferences, saved answers and the job
posting, without name, contact details or account identifier; its own subprocessors are listed at
trust.typesafe.ai/subprocessors."

## 6. What is left

1. Counsel reviews the wording in section 5 with the launch Terms (D6-016).
2. Never consent to training on customer data (MCA 4.1); standing rule, no action.
3. Done 2026-12-10: the Gateway with the scrubbing and job-removal change (D3.2-020) is released on
   AWS development (source `54081750`). Four choice-answers requests succeeded there on 2026-12-23;
   nothing logged shows what was removed from them.
4. The residuals in section 4 are open engineering facts, not owner actions.
