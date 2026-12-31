# ADR-061: Choice answers decided by Jev

Status: Accepted by the owner's direction 2026-11-18; not built, no deployment
Date: 2026-11-18

## Context

The extension plans every employer field against the approved packet. A field it cannot answer is left
to the candidate as "needs you": no packet key matches, the wording is ambiguous, the page offers no
option equal to the approved value, or the answer is restricted (authorization, sponsorship,
demographics, disability, veteran status, attestations). The AI answer icon
([ADR-057](057-narrative-answers-drafted-in-the-candidates-browser.md)) writes free text only and never
picks an option. [ADR-060](060-work-location-answers-from-job-preferences.md) answers three work-location
questions from the saved work modes. Everything else that is a choice is still the candidate's to click.

The owner decided on 2026-11-18 that these choice questions are answered by AI, specifically Jev, and
that the candidate's data is given to Jev so its answers are accurate and can be filled with confidence.
Jev is TypeSafe's System One model: it returns typed decisions, not prose. A Choice question selects one
option from a set and returns a probability for every option plus a confidence; a Noul question returns
the probability that a statement is true. It does not generate text. TypeSafe's privacy policy says it
will not train or fine-tune on Input and will not disclose Input beyond its service providers; it states
no retention period.

## Decisions

1. **Choice questions only.** Radio, select, checkbox and Yes/No fields the planner leaves to the
   candidate. Open text stays on ADR-057. A typed signature, a date of signing, a CAPTCHA or MFA step
   is never Jev's and never the extension's: those remain the candidate's.
2. **Flow.** The extension sends the Gateway only each question's page label and its option labels (no
   page values, no candidate data). The Gateway builds the context server-side for the signed-in owner,
   calls Jev, and returns per question: the option, its probability, the confidence and whether any
   option fits. The route is owner-scoped, `no-store`, and persists nothing.
3. **Questions asked.** One Choice per field, over the page's own options, plus a companion Noul
   ("does the context contain what is needed to answer, and does an option fit?"). If no option fits or
   the context does not contain the answer, the field stays with the candidate.
4. **Thresholds.** An answer is acted on only when its probability, its confidence and the companion
   Noul clear thresholds held in configuration, higher for riskier questions. The first values are set
   with the owner against live Jev before real-candidate use. Below them the field stays with the
   candidate, exactly as today.
5. **Standard questions: fill and flag.** The extension fills the chosen option, marks it "AI chose" in
   the panel list with Undo, and leaves everything below the thresholds to the candidate.
6. **Restricted questions: propose, confirm each.** Owner decision 2026-11-18. Jev may propose an answer to
   a restricted question, and the candidate must confirm each one individually in the panel before it is
   used. Nothing restricted is filled without that confirmation, and confirmations are never batched.
   This extends the mandatory review of [ADR-010](010-restricted-answer-vault-and-mandatory-review.md);
   it does not remove it. A restricted proposal is made only when the context holds an explicit statement
   by the candidate on that topic (a saved restricted answer, a confirmed profile statement or a saved
   preference). Gender, race and ethnicity, disability and veteran status are never inferred from a
   name, history or any other fact; with no explicit statement they stay with the candidate.
7. **Data given to Jev (owner direction 2026-11-18).** The context is the candidate's confirmed Profile
   facts (work history, education, skills), Job preferences, saved answers and the job posting; for a
   restricted question, also the candidate's own saved statement on that one topic. Name, email, phone and
   address are not sent: no choice depends on them. The Terms of Service are the consent, as in ADR-057,
   and must name TypeSafe as a provider with the categories above. The Gateway records a disclosure for
   the exact purpose and categories at each call. Our side stores neither the context nor the answers, and
   logs only counts.
8. **Provider path.** Direct to TypeSafe's API, not through a broker. The key lives in Secrets Manager,
   created empty by Terraform and filled by the owner, read only by the Gateway. Egress is limited to the
   TypeSafe API host. A kill switch defaults off, with per-user rate limits. Every failure, timeout or
   refusal leaves the questions with the candidate.
9. **Retention is an open fact.** TypeSafe states no retention period. The owner confirms it with
   TypeSafe before any real-candidate use; the code cannot establish it. Development use stays on
   synthetic and the owner's own data.

## Consequences

Fewer questions are left to the candidate, with every restricted answer still confirmed by them. Jev adds
a third-party data flow (provider, categories, Terms, subprocessor list) and a Gateway release plus
Terraform for the secret, egress and kill switch. Accuracy depends on the profile: with thin evidence
Jev correctly declines and the question stays with the candidate.

## Build slices

1. Contract, Jev client and Gateway route with the context builder, thresholds and kill switch (dark).
2. Extension: collect unresolved choice questions, apply and flag, Undo, and the restricted confirmation
   list; verified in real Chrome against a stubbed route.
3. Terraform and release at a restore sitting, then calibration of the thresholds against live Jev with
   the owner.

## Implementation notes (slice 2, 2026-11-18)

Building the extension side settled four points the decisions above left open:

1. **Before the fill, not after.** A fill consumes the selected page and spends the page script on
   purpose (one effect per document), so a choice step cannot follow it. The pre-fill inspection, which
   already knows which required questions the fill will leave to the candidate, reports the unanswered
   required choice questions. The extension decides them first, waits for the candidate on any
   restricted proposal, then runs the fill. AI therefore never overrides an answer the approved packet
   gives.
2. **No programmatic Undo.** Decision 5 said "with Undo". A radio group or a Yes/No pair cannot be
   cleared reliably through a page's own framework, so the panel lists every AI-chosen answer with its
   question and the candidate changes a wrong one on the page. A submit run that AI-chose answers
   becomes a fill for review: AI choices are never submitted without the candidate's check.
3. **Restricted answers are confirmed in the panel before the fill**, one at a time, with the question,
   the proposed option and its probability; "I will answer it myself" leaves it to the candidate. The
   proposal lives in the extension's memory for this page only, and the page script re-checks the form
   hash, that the question is still unanswered and that the option is on the page before it chooses.
4. **Every supported board (owner direction 2026-11-19).** Choosing an option is a provider capability
   (`chooseOption`); Ashby and Greenhouse both have it, so AI choices work on every board the extension
   supports. Greenhouse asks most Yes/No questions as its own dropdown (react-select), which lists its
   options only once opened, so the provider also reads which required single-choice questions are still
   unanswered (`unansweredChoice`): radios and native selects from the page, the dropdown's labels from
   the board's own question data (`window.__remixContext`, read from the page while present, otherwise
   from the page's HTML fetched again from the same address without cookies). Nothing is opened to read
   it. Choosing a dropdown option needs the opened list to hold exactly that label, and a dropdown the
   fill sets from the packet (a saved answer, the salary questions) is never offered. Any failure of the
   Gateway, including a route that is not released yet, leaves the questions with the candidate.
5. **Egress is a code limit, not a network allowlist (slice 3, 2026-11-18).** Decision 8 says egress is
   limited to the TypeSafe API host. That holds in code (the client calls one fixed URL and refuses
   redirects); the Gateway Lambda reaches the internet the same way it does for narrative answers, so
   Terraform adds no network rule. The Gateway environment grows by about 176 bytes (kill switch and the
   key's ARN). Measured against the live function as compact JSON, that is 4,091 of 4,096 bytes with the
   list form of the retained-deployments variable, so the variable gets a compact form that
   names the cluster once (3,669 bytes); one parser reads both forms. Order matters: the parser is released as
   Gateway code first, and only then does Terraform start writing the compact form.

## Amendment (2026-12-10): TypeSafe's public terms read; owner accepts unknown retention without linkable personal data

TypeSafe's public documents were read on 2026-12-10
([record](../security/typesafe-provider-terms.md)). They publish no retention period for API input or
output. The Master Customer Agreement, which applies by use of the API, lets TypeSafe keep customer data
indefinitely for telemetry, abuse monitoring and legal compliance, gives no deletion right, and says
customer data is not used for training without the customer's consent. Zero data retention is offered to
enterprise customers on request. Retention therefore cannot be confirmed from public documents.

Owner decision 2026-12-10, replacing decision 9: the retention period does not matter and TypeSafe is not
asked for it. The condition instead is that TypeSafe is never given personal data that lets it relate a
sensitive answer to a specific user. Restricted statements may be sent under that condition. Consent to
training on customer data is never given. As built, a restricted question is sent in its own request with
the job and the candidate's statement only, and no request carries a name, contact detail or account
identifier. What the code does not prove (requests for one form can be paired by time, and fact text is
not scrubbed) is listed in the record.

Two corrections to decision 7 as built: the context also holds the country of residence as a two-letter
code (never the street address), relocation, notice period and earliest start date
([ADR-062](062-profile-answers-for-recurring-application-questions.md)), and a restricted question is sent
with the job's title, company and locations.

## Amendment (2026-12-10): personal details scrubbed and the job removed from sensitive requests

Built for the owner's condition of the same day (unit-tested, not released):

1. **Standard request.** Before the context is built, the candidate's own name, email, phone, street
   address, postal code and links, and anything shaped like an email address, link, handle, phone number
   or document number, are replaced by tokens in the fact text, saved answers, notice period, preferred
   locations and the job's title and description. It is the resume scrubber of
   [ADR-059](059-live-generation-through-amazon-bedrock.md), built from the Profile's contact values
   instead of a resume. Jev returns an option, so nothing is put back. The finished text is checked again;
   a remaining identifier, or a candidate whose name is not known, sends nothing and the questions stay
   with the candidate.
2. **Restricted request.** It no longer carries the job's title, company or description. A
   work-authorization topic carries the job's posted locations; every other topic carries nothing about
   the job. The two kinds of request therefore share no job.
3. **Not closed.** Requests for one form still leave seconds apart on one key; another person's name
   written without a title is not detected; the employer's question text is sent as written.

## Amendment (2026-12-22): asked during a Workday run too

On an application of several pages the choice questions are also decided while the run is under way,
page by page, with the same limits, thresholds and individual confirmation of restricted answers.
See the 2026-12-22 amendment of ADR-063.

Later the same day: a question that takes several answers is asked as one yes or no per answer, each
under the same thresholds and individual confirmation. See ADR-063.

## Amendment (2026-12-22): a plain name and today's date

Decision 1 keeps a typed signature and a date of signing with the candidate. The owner decided that a
question asking only for the candidate's name or today's date is filled on Workday's question pages.
A field labelled as a signature stays the candidate's. See ADR-063.

## Amendment (2026-12-23): the question, its options and personal saved answers are covered too

A review with synthetic data found text the 2026-12-10 change did not cover. Built, unit-tested and
released to AWS development on 2026-12-23:

1. **Question and options.** They were sent as the employer wrote them and never checked, so a form that
   greets the candidate by name or offers their phone number as a choice sent it, also with a sensitive
   answer. They now pass the same scrubber and the same check. An option is matched back to the
   employer's own text here. A question that still holds an identifier is left to the candidate.
2. **Sensitive questions.** The employer's name and the job title inside the question or its options are
   replaced with "the company" and "this role". Nothing is sent when the candidate's name is not known.
3. **Saved answers.** One that is itself a personal detail (a name, contact detail, another person, a
   document or account number) is left out whole, because its shape does not give it away.
4. **Address.** The house number with the street's first word is recognized however the rest is written.
5. **Company and city names.** A candidate whose name is also the job's company or city no longer has
   every request refused.
6. **Spellings.** The scrubber shared with resumes (ADR-059) finds the candidate's name with accents added
   or dropped, split at its hyphen, in lower case, run together or in a script without spaces, and phone
   numbers in national and international formats. Resumes have this since image r8 (2026-12-23).

7. **Evidence.** Just before a request is sent, the Gateway logs one line with counts only: the kind of
   request, how many questions, how many replaced values by type and how many personal saved answers were
   left out. It holds no text, question, answer, candidate or job. A request that fails the last check is
   not sent and logs nothing.

Not closed: another person's name without a title; the home city; a street address without a house number;
a personal site that is not in the Profile, written without a path; an employer named in a sensitive
question by another name than the job's. The timing of requests is unchanged from the 2026-12-10 amendment.

## Amendment (2026-12-30): suggestions that need no AI

Owner decision 2026-12-30. On a form of one page, three kinds of Yes/No question that Jev cannot answer
get a suggestion from a fixed rule. The panel shows the reason, and nothing is chosen on the page until
the candidate presses the answer. These questions are not sent to Jev.

1. **Worked at this employer.** "No" when the approved work history does not name the employer, "Yes" when
   it does. No suggestion without a saved history, when the history may be cut off, when another
   employer's name contains this one, or when the question also asks about other people, contract work or
   a period.
2. **Sponsorship for a job in several countries.** The saved United States answer, only when the question
   names no country and at least one of the job's places is certainly in the United States (ADR-062
   amendment of the same day).
3. **WhatsApp or text messages from an employer.** The candidate picks Yes or No, is told the choice is
   also saved, and it is suggested next time. It is an ordinary saved answer in the Profile, where it can
   be changed. Marketing messages and terms are left alone.

A saved answer to the very same question is suggested before any of these. Applications of several pages
(ADR-063) do not have these suggestions yet.

### Every open choice is asked (2026-12-30)

On the owner's first run two of those questions got no suggestion and were left empty without a word. A
required choice question that no rule suggests an answer to, and that Jev did not settle or could not be
asked, is now shown in the panel with the employer's options and the reason. The candidate picks one or
leaves it. Consents, terms and signatures are not asked there: they are answered on the employer's page,
beside their text.

Up to 30 questions are asked, each with up to 300 options; more than six options are shown as one list.
Jev is still asked at most 10 questions with at most 12 options each, so a longer list or a later question
goes to the candidate directly.
