# ADR-066: AI review decides shared jobs, with no person in the loop

Status: Accepted by the owner's direction 2026-12-23; released to AWS development 2026-12-24 and proven live; off by default
Date: 2026-12-23

## Context

A user shares a job page with the extension's **Inspect current tab**. Today every share ends in a
person's queue: a human reviewer makes the Trust decision, opens a Workday posting to compare it
(ADR-064 decision 4), and an operator has to register each employer before its posting can be
checked. The owner directed on 2026-12-23 that this human review be removed: AI reviews the share
and, if it passes, the job is fully ingested and searchable.

The owner's answers to the design questions, 2026-12-23:

- a duplicate is rejected automatically and never sent to the AI;
- AI alone may publish a Workday job, labelled as not confirmed with the employer;
- an unclear job is rejected;
- a shared job is hidden automatically after three different accounts report it as a scam;
- the model provider is OpenAI;
- shares are unlimited, with no cap per user;
- there is no evaluation set or pass mark before going live. A job must have enough information, not
  be expired, and name a company that can be found.

## Decisions

1. **Code checks run first and the AI cannot overrule them.** Allowed site, required fields,
   duplicate, closed or expired, and, where our server can read the provider, a match with the
   official posting. A share that fails one is rejected with a reason and makes no model call.
   A copy that has expired is not a duplicate: its job may come back. A job that was blocked or
   closed for good may not. A provider that does not answer is asked again, then the share is held;
   with decision 13 on it is rejected instead, because no registration is awaited.
2. **The AI accepts or rejects.** There is no third outcome that waits for a person. An acceptance
   needs an `accept` answer, no concern, confidence of at least 0.9, and evidence less than 24 hours
   old. Any other valid answer is a rejection. Trust applies this rule, not the model.
3. **A failure is never an acceptance.** If the model is off, slow, unreachable or answers outside
   its schema, nothing is decided and the share is tried again. After 24 hours it is rejected as
   `review_window_expired` and the user may share the job again.
4. **Workday is decided by AI on the contributed page.** Its acceptance reason is
   `ai_checked_contributed_page`, so it is never confused with a server check or a person's check.
   The model is told the posting could not be confirmed and is stricter about payment, contact
   details and fields that disagree. Provenance stays `explicit_ugc` and the job is labelled as
   shared by a user and not confirmed with the employer.
   Amended 2026-12-31 (prompt version 4): a title and description that differ are a concern only when
   they are clearly for different kinds of work. A real Databricks opening was refused because it
   reused a general description under a specific title.
5. **"Company can be found" means what we can check without a web search.** The company name is
   present and is not a placeholder such as "Confidential", the posting exists on the provider's
   board where our server can read it, and the AI rejects a company it cannot identify from the
   posting. The model has no web access.
6. **The model sees only the public posting.** Never the contributor, their account or their profile.
   It has no tools, its answer is a closed list of codes, and the page is passed as quoted data. The
   whole description is sent; an oversized one is refused, never cut and then approved.
7. **OpenAI `gpt-6-luna`.** Requests set `store: false`. OpenAI may keep abuse-monitoring logs for up
   to 30 days. That is accepted here because the content is a public job posting; it does not change
   ADR-038 or ADR-059 for candidate content.
8. **Every AI decision is saved with the decision itself.** The Trust case event holds the answer,
   the concern codes, the confidence, the model and the prompt version, written in the same
   transaction. The database refuses an AI acceptance without that record. An operator with the
   takedown role finds a bad batch by time, and optionally by model and prompt version, sees the
   count first, and must confirm that exact count. Each job then goes through the existing takedown
   path, at most 25 per request, with its own audit record and appeal. The range may not reach into
   the future.
9. **An AI rejection is not evidence against the user.** It records no adverse contributor signal,
   because sharing a public page is not abuse.
10. **Three scam reports hide the job.** When three different accounts report a shared job as a
    suspected scam it is hidden at once and a moderation case opens. An operator restores it by closing
    that case with no action, and only reports made after that count again. This covers only jobs
    that a user's share put in the catalog; reports alone never hide a job we found ourselves.
11. **Off switch.** Everything stays off unless its switch is exactly `true`. Turning it off stops
    model calls and decisions at once; undecided shares stay in the existing review queue.
12. **No cap on AI calls in our code.** The spending limit on the owner's OpenAI account is the only
    ceiling on cost.
13. **Any employer's posting can be read, behind its own switch.** With
    `D2_COMMUNITY_ANY_EMPLOYER_ENABLED` exactly `true`, a share from an employer nobody registered is
    checked against that one posting on Greenhouse, Lever or Ashby. The server only ever calls those
    three providers' public API hosts, built from an address that matched the provider's exact
    pattern; it follows no redirect and never opens the shared address. Greenhouse names the employer
    itself. Lever and Ashby do not, so the name on the shared page must agree with the board address
    or with the official text speaking as that employer; otherwise the share is rejected. No company
    domain is recorded, because none was checked. The switch refuses to start unless provider reads
    are allowed and retries span at least an hour.
14. **The scheduled D2 function runs the review.** With `SOURCE_VETTING_ENABLED` exactly `true` and a
    reference to the OpenAI key, each run puts up to ten waiting shares to the model after its
    ordinary batch; the rest wait for the next run. It starts none with less than 40 seconds left,
    and passes over shares it cannot decide yet. The AI acts under an identity no sign-in can
    produce, which may read cases and record AI decisions and nothing else. Logs hold counts only.
    In Terraform the switches are `ai_review_enabled` and `any_employer_enabled`; an alarm sounds when
    the review cannot run, because its shares would otherwise be rejected after 24 hours unnoticed.
15. **Published evidence for a contributed page says Trust accepted it**
    (`trust_accepted_contributed_page`), not that a reviewer checked it. The Trust case event says
    whether a person or the AI decided.
16. **A contributor is told why in one of seven plain reasons.** Duplicate, previously removed, not
    enough information, posting closed, posting did not match, posting could not be confirmed, or did
    not pass review. The last covers an AI rejection and one that ran out of time, and never says what
    the review objected to, because that would teach a bad actor what to change. Extensions already
    installed refuse unknown fields, so the reason is sent only to one that asks with
    `X-Include-Rejection-Reason: true`.

17. **A takedown hides the job.** Before, a Trust takedown removed the share and left its job in
    search. Now every takedown, by a person or in a batch, also hides a job that a share put in the
    catalog, and a successful appeal brings it back if its text is still current. A contributor withdrawing
    their own share still leaves the job, as before.

## What this replaces

- ADR-064 decision 4, where only a person could accept a contributed page. Its origin record,
  24-hour limit and self-check rules remain for a person's decision.
- ADR-054 decision 1 (the AI never rejects) and the log-only record of decision 4. Its separate
  vetting path, injected authority and default-off switch remain.
- ADR-028, only where it requires a person for the first decision. Its consent, normalization,
  publication and takedown rules remain, as does its bar on trusting a contributor's word for a
  provider our server can read.

Admin takedown and appeal tools stay.

## Consequences

- A convincing fake on a Workday address could be published. The controls are the host rule, the
  stricter check, the label, the scam reports and takedown.
- Without an evaluation set we do not know the model's error rate before release. The saved record
  makes it measurable afterwards.
- Turning the review on also settles the existing queue: a share already waiting more than 24 hours is
  rejected as `review_window_expired`.
- Decision 13's switch needs the owner's explicit yes before it is turned on.
- A real Lever or Ashby job is rejected when its board address looks nothing like the employer's name
  and its text never introduces the employer.
- The "not confirmed with the employer" label shows on the signed-in job page, the public job page and
  in search results. The saved-jobs list does not show it.
- The web app must be released before the Gateway and public job code: it refuses unknown fields, and
  they send the new label field. Jobs migration 0031 also comes before those two.
- An appeal against a Workday takedown can rarely bring the job back, because its evidence is only
  good for 24 hours.
- An employer that lists Greenhouse jobs only on its own website is not covered: the share must come
  from a Greenhouse, Lever, Ashby or Workday page.
