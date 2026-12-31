# ADR-059: Live generation of resumes and cover letters through Amazon Bedrock

Status: Accepted by the owner's direction 2026-11-13 (development scope); real-candidate use stays gated
by D6-015 and D6-016
Date: 2026-11-13

## Context

[ADR-038](038-one-off-generated-application-materials.md) decision 7 allows a model provider for
generated resumes and cover letters only if it establishes no training and no retained prompts or
generated material beyond 30 minutes, including diagnostics and abuse logs. OpenAI direct keeps prompts
for abuse monitoring for up to 30 days ([D3-012](../security/d3-012-accountable-disposition.md)), so D3
closed with live AI off and this decision is task D3.2-001 of [D3.2](../product/delivery/phase-3-2-live-ai-generation.md).
The owner named `gpt-6-luna` for development on 2026-10-02 and again on 2026-11-13.

Checked on 2026-11-13 in the development account (us-east-2, SSO profile `ai-job-apply-development-admin`):

- Amazon Bedrock model invocation logging is not configured (`GetModelInvocationLoggingConfiguration`
  returns no configuration).
- The Converse API answered a synthetic, no-personal-data prompt for `us.anthropic.claude-sonnet-4-6`,
  `us.anthropic.claude-haiku-4-5-20251001-v1:0`, `us.meta.llama4-maverick-17b-instruct-v1:0`,
  `mistral.mistral-large-3-675b-instruct`, `us.amazon.nova-pro-v1:0` and `openai.gpt-oss-120b-1:0`.
- It refused `gpt-6-luna`, `gpt-5.6-luna`, Claude Sonnet 5.5, Claude Haiku 5.5 and Claude Fable with
  "not available for this account". The cross-region quota for GPT-6 Luna is non-zero, so the refusal is
  an account enablement matter, not a quota one. Some older models are end of life.
- AWS's [abuse detection](https://docs.aws.amazon.com/bedrock/latest/userguide/abuse-detection.html)
  page names the only models whose inputs and outputs are stored: every OpenAI model except the
  gpt-oss family (classifier-flagged traffic, up to 30 days; full zero data retention through the AWS
  account team) and Claude Fable 5, 5.1 and 5.2 (all traffic, up to 30 days). It says retained data is
  held by AWS and not shared with model providers, and that Bedrock uses a zero operator access model.
  Its CSAM exception covers image inputs and outputs; this product sends text only.
- AWS's [data retention](https://docs.aws.amazon.com/bedrock/latest/userguide/data-retention.html) page
  says there is no data retention change to Claude models released before Claude Fable 5.
- AWS's [data protection](https://docs.aws.amazon.com/bedrock/latest/userguide/data-protection.html) page
  says model providers have no access to their model deployment accounts, to Bedrock logs, or to
  customer prompts and completions.
- The [Bedrock FAQ](https://aws.amazon.com/bedrock/faqs/) says AWS and third-party model providers do not
  use Bedrock inputs or outputs to train any model.

## Decision

1. **Provider.** Amazon Bedrock in the platform's own AWS account (development now; the staging and
   production accounts later), through a `ModelProvider` implementation behind the existing model
   gateway in `@ai-job-apply/ai-sdk`, using the Converse API and `us.` inference profiles (US regions
   only). The gateway's kill switch, disclosure approval, input and output bounds, timeout, strict JSON
   output and grounding checks (ADR-030) are unchanged. This adds no model-provider subprocessor: the
   prompt goes to AWS, which already hosts the platform, not to a model company.
2. **Interim model.** Claude Sonnet 4.6, `us.anthropic.claude-sonnet-4-6`. The model id is configuration
   (a Terraform variable that reaches the generation process), and the gateway records provider, model
   id and prompt version with each result.
3. **Which models may be enabled for ADR-038 purposes.** A model may be enabled only if the AWS pages above
   do not list it as retaining inputs or outputs, or the account has zero data retention for it in
   writing. Changing the model is a configuration change plus a fresh read of those pages, recorded in the
   decisions log below. Today this excludes the OpenAI models other than gpt-oss and Claude Fable 5.x,
   and the models this account cannot call. `gpt-6-luna` becomes possible only if AWS enables it for the
   account and grants zero data retention (the owner may ask the AWS account team; this does not block
   the work). Narrative answers stay on OpenAI direct as decided in [ADR-057](057-narrative-answers-drafted-in-the-candidates-browser.md).
4. **Stays off.** Model invocation logging (in every account that runs this), prompt caching and cache
   points, conversation or session storage, Bedrock Agents, Knowledge Bases, Guardrails traces, batch
   inference, provisioned throughput and image input. Only the synchronous Converse call is allowed. An
   operator check fails the release if a logging configuration appears.
5. **Where it runs.** In the native generation process, where the generated material already lives only
   in memory for at most 30 minutes (ADR-038), reached with the task role's IAM credentials. There is no
   provider key and no provider secret. The role may invoke only the chosen inference profile and the
   foundation models behind it, and holds the permission only while the switch below is on. Private
   egress to the Bedrock runtime endpoint, and any change to the workload permissions boundary, are
   designed and reviewed in D3.2-002.
6. **Limits and kill switch.** Off by default. A Terraform variable turns live generation off without a
   code release or image rebuild, and removing the switch also removes the invoke permission. The
   development spending ceiling is $20 a month, with AWS Budgets alarms at 50% and 80% to the owner. A
   per-request token cap bounds input and output, and the existing single-dispatch admission and
   per-candidate limits bound request counts. The alarms warn; the switch and the permission are the
   hard stop.
7. **Fallback.** When live generation is off, denied, over a cap, unavailable or fails the grounding
   checks, tailoring falls back to the deterministic path and the candidate sees an honest state. The
   fallback keeps working with the switch off (D3.2 exit criterion 4).

## How this meets ADR-038 decision 7

- **No training:** the Bedrock FAQ statement above; model providers cannot see prompts or completions.
- **No retained prompts, including diagnostics and abuse logs:** invocation logging is off and verified;
  the abuse detection page names the retaining models and Sonnet 4.6 is not among them; the generated
  material is also never written by the platform (ADR-038 decisions 1 to 5).
- **Within the window:** nothing is retained at the provider, so the 30-minute bound is set by the
  platform's own expiry, which D3.2-005 proves with live traffic.

Residual risks, recorded plainly:

- Sonnet 4.6 is not named on the retention pages. The conclusion that it is not retained rests on those
  pages naming the retaining models and stating no change for Claude models released before Fable 5. It is
  an inference from AWS documentation, not a statement about Sonnet 4.6 by name, and not a contract.
  D6-015 reviews it and the owner may ask the AWS account team to confirm it in writing.
- AWS can change these terms. The pages are re-read at each model change and before any release that turns
  live generation on in a new account.
- A `us.` profile may process a request in any US region it covers. Nothing is stored there, but the Terms
  must say prompts are processed by AWS in the United States.
- CloudTrail and metrics record that a call happened (model id, counts, sizes), not its text. D3.2-005
  verifies that no prompt or completion appears in any log or trace.

## Consequences

- The model is Sonnet 4.6, not `gpt-6-luna`. Quality is checked by the owner in D3.2-006 and grounded
  validation and candidate review apply as before.
- [Subprocessors](../security/subprocessors.md) names model inference under the AWS row and limits the
  OpenAI row to narrative answers.
- Work order: this record, then Terraform (invoke permission, switch, budget, boundary), then the adapter,
  then resume tailoring and cover letters on it, then one restore sitting for the live proofs.
- Built for D3.2-002 (dark, off by default): the kill switch is the permission itself. Each native resume task role
  receives `bedrock:InvokeModel` on the one profile and its foundation models only while the development
  `live_generation.enabled` input is true, so turning generation off edits one role policy and needs no new task
  revision or release. A private `bedrock-runtime` endpoint with an exact policy (only those task roles, only that
  action and those models), a $20 a month budget alerting at 50% and 80%, an hourly invocation burst alarm, and
  `scripts/verify-bedrock-invocation-logging-off.ps1` (read only; fails if any invocation logging configuration
  exists) complete the controls in decisions 4 to 6. Cost Explorer names the budget filter after the model, so the
  service name is confirmed after the first calls.
- Anthropic models on Bedrock need the account's one-time Anthropic use case details form. On 2026-11-13 the
  account had none on file, so a Sonnet 4.6 call returned `ResourceNotFoundException` (calls earlier the same day had
  worked; Llama 4 Maverick still answered). The form carries organisation details and goes to Anthropic, so the
  owner submits it (or supplies the values and approves a submission) before the first live call. If the owner prefers
  not to, a non-Anthropic model can replace the interim one after the same retention review.
- Sonnet 4.6 on Bedrock is listed at 3 USD per million input tokens and 15 USD per million output tokens, so one
  tailoring call of about 6,000 input and 1,000 output tokens costs about 3 cents and the 20 USD ceiling is roughly
  600 generations a month.
- The development environment is dormant; live tests wait for a restore with the owner.
- The reviewed models live in one file, `infrastructure/terraform/live-generation-models.json`, read by the
  bootstrap boundary and the environment role policy, and a test refuses a model that AWS documents as retaining
  traffic. The workload permissions boundary names the exact profile (a ceiling bound to the native resume task
  roles), so changing the model is a file entry, a bootstrap apply and an environment apply, never only a
  runtime setting. To make room, the boundary's two native task statements for the Gateway and the cleanup worker
  became one statement per cluster naming each principal that retains it (same grants, 304 characters saved);
  the complete development boundary is 5,995 of 6,144 characters with the restore role and live generation on.

## Addendum 2026-11-13: live resume tailoring (D3.2-003)

8. **Selection and rewording.** *(Replaced 2026-12-01 by owner decision; the first version was "Selection only":
   the model returned bullet ids and wrote no text, which left a tailored resume barely different from the
   original. See the amendment of 2026-12-01 below.)* The model is shown the candidate's experience and project
   entries that have bullets, with their bullet ids, and the job. It answers through one forced tool with the
   bullets to keep per entry, most relevant first, three to six per entry (all when fewer than three), and may give
   new wording for a kept bullet. Contact details, education, skills and the summary are not sent. New wording is
   the only text the model writes and each one must pass the rewrite gate; every other word on the tailored resume
   is a node of the candidate's own document under the same factuality gate as the deterministic tailor
   (`verifyTailoredFactuality`). The matched job terms are computed from the kept bullets, never taken from the
   model.
9. **Fallback and honesty.** Any refusal, denial, timeout (25 seconds since 2026-12-01, 12 before, so a slow model cannot outlast the task's boot
   budget), unusable answer, oversized resume or failed gate returns to the deterministic tailor and the generation
   continues. The path that ran is recorded as the tailoring version (`tailoring.live.v2`, or `tailoring.v1` for the
   deterministic tailor; `tailoring.live.v1` was the selection-only version) and is part of the content hash the
   candidate's approval binds to.
10. **Consent.** Purpose `resume_tailoring`, categories `resume_content` and `job_posting`. As for narrative answers
    (ADR-057 decision 4), consent comes from the Terms of Service and the disclosure the gateway checks is created inside
    the task at the moment of the call; no disclosure record, prompt or answer is stored. Before any real candidate
    uses it, the Terms must say that resume text and the job are processed by AWS Bedrock, and
    [subprocessors](../security/subprocessors.md) must match (D6, launch gate).
11. **Wiring and the switch.** The task image configuration gains an optional `liveGeneration.modelId` (validated as a
    US inference profile id; absent means deterministic only), so existing releases stay valid. The kill switch remains
    the task role policy (Terraform), not a configuration flip: with the permission removed the call is denied and the
    deterministic tailor runs, at the cost of one denied call per generation. The image bundle imports only the narrow
    `ai-sdk/bedrock` and `ai-sdk/gateway` subpaths; its build gate still refuses the OpenAI provider and now requires the
    Bedrock client and the live tailor.

## Addendum 2026-11-13: live cover letters (D3.2-004)

12. **Notice and model.** The cover-letter disclosure becomes `bedrock-cover-letter.v1`; the OpenAI notice
    `openai-cover-letter.v1` is retired for new requests. The text names the model and its retention terms, so
    for cover letters the model is bound to the notice version rather than being free configuration: the
    contract names `us.anthropic.claude-sonnet-4-6`, the task image configuration `liveGeneration.modelId` must
    equal it, and a different model needs a new notice version, owner review and a fresh read of the AWS pages
    (decision 3). The wording claims only what the checked statements support: no training, not shared with the
    model provider, the model is not among those AWS lists as retaining, those terms can change, memory only,
    every copy gone within 30 minutes. It keeps the inference of the residual risk visible to the candidate. The
    owner reviews the wording when merging. Where it is shown is the owner's decision in
    [ADR-050](050-generate-then-apply-flow.md): the web step states nothing about the provider and sends the
    version with `acknowledged: true`, and consent is presented in the sign-up terms or privacy policy before
    activation (an open D6 privacy-review item). The Terms and the subprocessor list must therefore name Amazon
    Bedrock and Anthropic's Claude in the same terms as this notice.
13. **Persistence and old rows.** Applications adds migration `0016_cover_letter_bedrock_notice`: one tuple CHECK
    allows the old OpenAI tuple and the new Bedrock tuple, the column defaults become the Bedrock values (the
    Gateway insert relies on them) and existing rows stay valid and immutable. Documents needs no migration: a
    native letter never reaches `ready` (a CHECK keeps native readiness on `pending` rows), so the portable
    export's `model` only describes legacy saved letters, which stay OpenAI. The candidate-data export schema
    accepts both tuples for the preparation record.
14. **One provider path.** The native generation process is the only live cover-letter path. Its image drops the
    provider key, the secret read and the OpenAI client (the image build gate now forbids OpenAI and requires the
    Bedrock client, as the resume image does) and reaches Bedrock on the task role. The native actor accepts only
    the model the notice names. The isolated provider Lambda path (ADR-037, never deployed) is superseded for
    cover letters: it stays compiled and tested with its own OpenAI identity until a cleanup removes it, and
    nothing live accepts that identity. The image imports only the narrow `ai-sdk` subpaths (`bedrock`, `context`,
    `gateway`, `generation`, `prompts`).
15. **No deterministic cover letter.** With live generation off or refused, the candidate writes their own text (the
    disclosure says so); there is no fallback letter.
16. **Definite refusals are a positive non-dispatch.** The single-dispatch rule stays: an exception, a timeout or an
    abort is never proof that nothing was dispatched, and its claim stays unsettled. A definitive service rejection
    is different. Bedrock answers permission denied (the kill switch removes the invoke grant), a model or use case
    the account cannot call, a request it did not accept, or throttling before any model work. The Bedrock transport
    recognises exactly those (a named service error that is a client fault with a 4xx status other than 408, never a
    message) and raises a typed `ProviderRefusedError`; the gateway reports it as a `not_dispatched` receipt with code
    `PROVIDER_REFUSED` on the receipt paths only, so the claim is settled as non-dispatch and the candidate sees
    "generation unavailable" at once instead of a generation that never finishes. Model timeouts and model errors
    (work happened), server faults, aborts and transport errors stay unsettled.
17. **Infrastructure for the cover-letter task.** The native material task module takes the same switchable grant as the
    resume module: `bedrock:InvokeModel` on the one reviewed profile and its foundation models, only while the kill
    switch is on, with the original statements unchanged. Its release object drops the provider secret, the pinned
    version and the key (and the platform's secrets endpoint statement and role policy for them); only the TLS secret
    remains. The private `bedrock-runtime` endpoint policy and security group admit the registered cover-letter task
    roles and groups next to the resume ones, still one `InvokeModel` statement. The permissions boundary ceiling names
    both role families (`native-resume-r*-task` and `native-material-r*-task`) and now has 65 characters of headroom, so
    the next boundary grant needs a lossless compaction first.

## Alternatives rejected

- **OpenAI direct for resumes and cover letters.** Its 30-day abuse retention breaks ADR-038. Kept only
  for narrative answers (ADR-057).
- **`gpt-6-luna` on Bedrock.** Not enabled for this account today, and OpenAI models other than gpt-oss
  retain flagged traffic unless zero data retention is granted. A later configuration change if both are
  obtained.
- **Claude Fable 5.x.** AWS retains all traffic for up to 30 days; zero data retention needs the
  Enterprise Frontier Safeguards program.
- **gpt-oss, Llama 4 Maverick, Mistral Large 3, Nova Pro.** Callable today and possible fallbacks, each
  needing the same page check; weaker for grounded writing than the chosen model.
- **A direct Anthropic API account.** A new subprocessor with its own retention terms, not evaluated.
- **Self-hosted model.** Cost and operations out of proportion for development.

## Decisions log

| Date | Decision | Reason |
|---|---|---|
| 2026-11-13 | Bedrock in our account with Claude Sonnet 4.6, model id as configuration. | `gpt-6-luna` is not available to the account and would not meet ADR-038 without zero retention; owner agreed. |
| 2026-11-13 | $20 a month development ceiling, alarms at 50% and 80%, kill switch off by default. | Owner agreed to the recommendation. |
| 2026-11-13 | Cover letters on Bedrock under the new notice `bedrock-cover-letter.v1`, model bound to the notice (addendum 12 to 16). | The disclosure names the model; one live path; the OpenAI notice would be false. |
| 2026-12-09 | A resume task ECS reports MISSING counts as stopped after 24 hours and material expiry (amendment 19 to 21). | A missed stop otherwise blocks the application for good; a running task is always describable and stops itself at 30 minutes. Owner agreed. |
| 2026-12-09 | Vague kept bullets are flagged in code and may be made specific with what their own entry states (amendment 22 to 25). | Owner request: bullets such as "Worked on various projects" stayed vague after rewording, while the same entry already stated the details. |
| 2026-12-09 | One cover letter may join the open epoch of a bound resume, so an application can carry both (amendment 26 to 29). | The owner could not apply with a resume and a cover letter: the one-epoch rule kept them apart. |
| 2026-12-09 | A cover-letter task ECS reports stopped is recorded retired when its stop event arrives (amendment 30). | Nothing retired a cover-letter task that stopped on its own, so the application refused every later resume until withdrawal. |
| 2026-12-10 | Personal details are removed before a resume prompt is built and put back only locally; a request that still holds one is not sent (amendment 40 to 44). | Owner requirement: no personal data reaches any third party, AI models included, during resume generation. |
| 2026-12-10 | The cover-letter prompt rules out a paragraph with no citation, and facts go to the model under per-request names (amendment 47 to 48). | Found with the real model: about 1 request in 7 failed on an uncited closing paragraph or a shortened fact id. |

## Amendment 2026-12-01: the model may reword kept bullets

Owner decision: decision 8 ("Selection only") is removed. With it, a resume whose entries have six bullets or
fewer could only have its bullets reordered, so the generated resume was not catered to the job. The model may
now change wording, not only move bullets.

14. **What may change.** Only the words of an experience or project bullet that is kept. Lines (titles,
    employers, dates), headings, contact details, education, skills and the summary are not sent and not
    changed. Bullets are never merged, split or added. The bullet keeps its marker.
15. **The rewrite gate.** Each new wording is checked against the bullet it replaces and the entry that bullet
    belongs to (`tailoring/rewrite-gate.ts`), and is dropped on any failure so that bullet keeps the candidate's
    own words; one failed wording never costs the others or the generation:
    - every number in the new wording is a number of the original bullet;
    - every named thing (a word written with a capital that does not merely open a sentence, a digit, `+` or `#`:
      tools, products, employers, certifications, acronyms) is a word of the same entry, so a technology cannot
      arrive in a job the candidate did not list it under;
    - it opens with an action word of the original bullet, in any form ("Profiled" for "by profiling"), so the
      order of a bullet may change but "implemented" cannot become "optimized" or "led" (added after the first
      runs against the model on 2026-12-01 showed that swap);
    - it is one line of text the standard fonts can draw, and not materially longer than the original.

    The gate catches the facts that can be checked exactly. Ordinary wording (a verb, an adjective, the job's own
    phrase for the same thing) is governed by the prompt, which forbids adding or inflating anything the bullet
    does not state, and is read by the candidate in the review step, which shows the final wording, before they
    approve. The approval binds to the content hash, which covers the new wording. The same checks are repeated
    by `verifyTailoredFactuality`, which also refuses new wording for anything that is not a kept experience or
    project bullet.
16. **Layout: the page does not change shape.** New wording is set into the lines its bullet had, with the
    bullet's own left edges, baselines, size and color, and never takes more lines than the bullet had. A
    wording that would is taken back before anything is hashed or shown (`unfitRewrites`), so that bullet keeps
    the candidate's own words. Nothing below a bullet moves down and the page count cannot grow.
17. **Fonts on the candidate's own page** ([ADR-058](058-edit-the-candidates-own-pdf-in-place.md)). A PDF usually
    carries only the letters its text uses. The words of a reworded bullet are drawn in the font that drew the
    original words when that font's own character table (`ToUnicode`) names a glyph, with a width, for every
    character of the new wording; a font without such a table is never used for new text. Otherwise that
    bullet's words are set in the nearest standard font (Helvetica, Times or Courier in the right weight) and the
    marker still comes from the original font. The text of the reworded bullet is taken out of the page as whole
    blocks; a page that writes a bullet's text together with other lines in one block cannot take new wording for
    that bullet, which is then taken back. An underline or link over reworded text is dropped, because it
    pointed at words that are gone. The edited page must still read back as exactly the intended text; if it
    does not, every new wording is taken back rather than giving up the candidate's own page.
18. **What the candidate is told.** By owner decision the review step does not mark which lines were reworded: it
    shows the resume with its final wording. The Terms must say that resume wording may be rewritten by the model
    (D6, with decision 10).
19. **Limits known at decision time.** The gate cannot prove that ordinary rewording kept the meaning; that rests
    on the prompt and the candidate's review. The summary is unchanged (a later decision).
    White text in a bullet (invisible on a white page) never sets the look of new words, and is not carried into
    a reworded bullet, because the model does not repeat it.
    Resumes whose bullets are drawn as shapes without a marker glyph are not read as bullets by the parser and
    are therefore neither selected from nor reworded; exports that write a whole page as one block (Chrome
    print) take selection and rewording only through the redraw of ADR-051, not on the original page.
20. **Skills in the order the job cares about** (added 2026-12-01, part of the proposal the owner accepted). A
    skills line that is a flat comma list, with or without a label ("Languages: C++, C#, Python"), has the items
    the job names moved to the front; both groups keep the candidate's own order. An item is named when one of
    its words is a word of the job title or description. This is decided in code, not by the model, and only on
    the live path. `verifyTailoredFactuality` accepts a changed line only in a skills section and only when it is
    the same label and exactly the same items in another order (`tailoring/skills-order.ts`); a line with
    brackets, fewer than three items or any other shape is left alone. The line is drawn like reworded text
    (decisions 16 and 17): a bold label stays exactly as it was and the items follow it.

## Amendment 2026-12-09: a task ECS has forgotten may count as stopped

Owner decision. A resume generation is retired only on positive evidence that its exact task stopped. On
2026-12-02 a resume task stopped while its stop was not recorded (the environment was shut down soon after).
ECS keeps a stopped task describable for about an hour, so the observer could never again prove the stop, the
generation stayed `bound`, and every later resume on that application was refused (D3.2-R7).

19. **MISSING counts as stopped, within limits.** When DescribeTasks answers with no task and exactly one
    `MISSING` failure for exactly the generation's task ARN, the observer returns a `native_task_missing`
    receipt and sends no StopTask. The resume ledger accepts it only when the launch was claimed and bound
    more than 24 hours ago and the material expired more than 24 hours ago (or never completed). The limits use
    the database clock. Any other reply, or a younger launch, leaves the generation `bound` as before.
20. **What is recorded.** `stopped_at_ms` is the observation time minus one hour, an upper bound for the stop,
    not an observed stop time. The ledger logs the fixed event `native_resume_retired_missing_task`.
21. **Scope.** Resume generations only. Cover-letter allocations still require an observed stop.

## Amendment 2026-12-09: vague bullets may be made specific from their own entry

Owner request. Rewording under the amendment of 2026-12-01 keeps a bullet to what it states, so a bullet such
as "Worked on various projects" or "Helped improve performance" stayed vague even when the same entry states
the tools, numbers and outcomes of that work. A vague bullet may now draw on its own entry.

22. **Vague is decided in code** (`tailoring/vague-bullets.ts`). A kept experience or project bullet is vague
    when it names nothing concrete (no digit, and no word with a capital that does not merely open it, `+` or
    `#`) and it either opens with a weak verb ("Worked on", "Helped", "Assisted", "Supported", "Responsible
    for", "Involved in", "Participated in", "Contributed to", "Handled", "Duties included") or leans on filler
    ("various", "multiple", "several", "etc.", "as needed"). A bullet with a number or a named tool is never
    vague and is reworded as before. The prompt (`resume_tailoring` 2.1.0) marks each vague bullet with
    `vague: true`; nothing else about the request changes.
23. **What a vague bullet may draw on.** Its new wording is checked by the rewrite gate (decision 15) with
    these differences, in `tailoring/rewrite-gate.ts`, and dropped on any failure so the bullet keeps the
    candidate's own words:
    - a number may be a number of any bullet of the same entry (not a date or other figure of the entry's
      header lines, and never of another entry);
    - every other word must be a word of the same entry (its header lines and bullets, in any form:
      "caching" for "cache") or a small linking word ("and", "for", "with", "using", "by"). This is stricter
      than for other bullets, whose ordinary wording may take the job's language: a vague bullet's new
      specifics come only from the candidate's own entry, never from the job or another entry;
    - named things must be of the same entry, and the opening action word must be a word of the original
      bullet, as before ("Responsible for" stays when the bullet states no other action).
    The prompt asks for only details that plainly belong to the same work and, when the entry has none, for
    the meaning kept and the wording only tightened.
24. **The share in the work stays.** For every bullet, not only vague ones, a bullet that opens with a share
    in the work ("Helped", "Assisted", "Supported", "Contributed to", "Participated in", "Involved in") must
    still state a share after rewording, so "Helped improve" cannot become "Improved" or "Led". This is part
    of the rewrite gate and is repeated by `verifyTailoredFactuality`, which now uses the same per-entry gate
    as the live tailor (`entryRewriteGate`), so the two cannot disagree on which bullets are vague.
25. **Concise, one line.** A vague bullet's new wording may run to about one line (110 characters, the
    `max` the model is given) instead of about its original length, and the prompt asks for no filler and no
    stacked clauses. Whether it really fits is the line-fit check of decision 16: wording that needs more
    lines than the bullet had is taken back. A plain-text resume has no line fit, so there the 110 character
    limit is the bound.

Limits known at decision time: the gate checks that every word and number is the entry's, not that a detail
belongs to the same piece of work as the vague bullet; a number or outcome of another bullet of the entry can
be repeated on the vague one. That rests on the prompt and on the candidate's review before approval, as
ordinary rewording does (decision 19). The detector is a word-list heuristic in English: it can miss a vague
bullet (which is then reworded as before) or flag a terse one (which is then held to the stricter word rule).
Quality of real model output on vague bullets has not been checked against the live model.

## Amendment 2026-12-09: resume and cover letter together

Owner decision 2026-12-09, in the sd33 sitting. A candidate generated a resume, then asked for a cover letter
to apply with both. The letter never started: each application has one admission epoch, a resume keeps its
epoch open while its task serves the material, and a cover letter could start only after a sealed epoch. The
database guard `guard_cover_letter_resume_exclusion` refused any cover-letter task while a resume task lived.
So the two could never be live together, and an application could not carry both.

26. **One cover letter may join a bound resume.** A cover letter may start beside the application's resume
    when that resume's task is bound (launched) and no other cover-letter task of the application is
    unretired. It joins the resume's open epoch and does not rotate it (`readPreviousEpoch` and `admit` in
    `native-material-registry.ts`, under the shared application lock). Migration
    `0022_cover_letter_joins_bound_resume` relaxes the guard to exactly that: it still refuses a cover letter
    beside a resume that is reserved but not launched, or beside a settled generation of the same epoch. A
    launch-rejected generation now counts as terminal there, as it does everywhere else.
27. **Retirement and withdrawal are unchanged.** Withdrawal and application disposal seal the one epoch and
    wait until every task of it has positively stopped, resume and cover letter alike
    (`confirmApplicationDisposed` already checks both). A resume's normal retirement does not seal the epoch,
    so the cover letter keeps serving until its own expiry. The next resume request still needs both tasks
    settled before it seals and rotates the epoch.
28. **A settled open epoch no longer blocks a cover letter.** When every task of the open epoch has
    positively settled (for example the resume expired and its task stopped), an explicit cover-letter
    request seals it, as a resume request already did (decision 16 of the 2026-11-13 addendum), and then
    rotates. Before, a cover letter after an expired resume was refused until something else sealed the epoch.
29. **Not the other way round.** A resume still cannot start while a cover letter is live. The page asks for
    the resume first, and the cover letter's failure now shows under its own section instead of at the foot
    of the page.

Limits known at decision time: two tasks of one application can now run at once, each with its own task
identity, network group, address and expiry; isolation between candidates is unchanged. Covered by the ledger
integration tests in `native-resume-generation-store.integration.test.ts`; not yet checked end to end in the
deployed app at decision time.

## Amendment 2026-12-09: a stopped cover-letter task releases its application

30. **Stop evidence retires a cover-letter task.** When the material task-state event reaches the launcher's
    `recover` action and a fresh DescribeTasks shows the task STOPPED, the launcher records that allocation
    retired, exactly as withdrawal and disposal already do. It never calls StopTask and holds no new AWS
    permission: DescribeTasks was already part of `recover`. A task still running is left for its own later
    stop event. Before this, only withdrawal or disposal retired a cover-letter allocation, so once a cover
    letter's task stopped by itself the application refused every new resume as "cover letter still open".

Limits known at decision time: a stop event that was lost before this change is not replayed. An
allocation already stuck that way needs one operator recovery call, or withdrawal. Covered by
`native-material-launch.integration.test.ts`.

## Amendment 2026-12-10: a refused cover-letter launch, and a second attempt

31. **A launch ECS refused is settled.** When the one RunTask of a cover-letter allocation is answered by
    Amazon ECS itself with `AccessDeniedException` or `InvalidParameterException` (HTTP 400, first and only
    attempt, no retry delay, a request id), no task was started. The launcher records the allocation
    `abandoned` with that request id. A timeout, a retried send or any other error still leaves the claim
    pending, and RunTask is still never sent twice for one allocation. Before this, a refused launch stayed
    pending for ever and the application refused every later resume and cover letter.
32. **An operator may settle an old lost claim.** The launcher accepts a `refuse` action carrying the
    allocation scope and the id of the refusing ECS request as read from CloudTrail. It settles only a claim
    with no task that is older than 35 minutes, which is longer than any material task can live. It sends
    nothing to ECS. This exists for claims made before decision 31.
33. **A cover letter may be attempted again beside the same resume.** The one-allocation-per-epoch key is
    removed. A new cover letter may join the bound resume's open epoch once every earlier cover-letter
    allocation of the application is retired or abandoned. The application still holds at most one
    unsettled cover-letter allocation at a time (migration 0023).

Limits known at decision time: the operator's request id is not verified against CloudTrail by code; the
age rule is what makes the action safe. Covered by `native-material-launch.integration.test.ts`,
`native-resume-generation-store.integration.test.ts` and `native-task-launch.test.ts`.

34. **The operator refusal is addressed by application.** Decision 32's action takes the application id
    and the refusing request id, not the allocation scope: the allocation id of a refused launch never
    leaves the launcher and CloudTrail hides the request, so an operator cannot know it. The application
    holds at most one claimed launch without a task, and that one is settled under the same age rule.

## Amendment 2026-12-10: the forgotten-task wait is 2 hours

35. **Two hours, not 24.** Owner decision. Decision 19's limits become: the launch was claimed and bound more
    than 2 hours ago and the material expired more than 2 hours ago (or never completed). A resume task lives
    about 31 minutes at most and ECS forgets a stopped task after about an hour, so 2 hours still means the
    task cannot be running. Reason: on 2026-12-09 a shutdown stage switched the observer off 13 minutes before
    a resume task stopped, and the application then refused every resume for a day. The purge path of a
    deleted resume (migration 0021) keeps its one-day grace. Everything else in decisions 19 to 21 stands.

## Amendment 2026-12-10: a forgotten citation is added, and a withheld draft says why

36. **A name from a disclosed fact gets its citation added.** On 2026-12-10 three of three cover-letter drafts
    on development were withheld for `ungrounded_entity`. When a paragraph names something that is in a usable
    confirmed fact this request disclosed, but did not cite that fact, the grounding step now adds the citation
    instead of withholding the whole draft. Nothing new is allowed: a name found in no disclosed fact is still
    refused, unconfirmed and restricted facts are never borrowed, and every name remains traceable to a fact
    the paragraph cites. A name that only the job posting contains is still refused.
37. **A withheld draft reports fixed codes.** The native task's positive settlement may carry a closed list of
    content-free finding codes, which the owner function logs (`cover_letter_draft_withheld`). No text, fact
    identifier or paragraph position leaves the task. `ungrounded_entity_job_posting` marks the case where
    every offending word also appears in the posting.
38. **A repeated citation counts once, and an unstorable draft is withheld with a code.** A fact identifier the
    model lists twice in one paragraph is read as one citation. Before settlement the task checks that a
    grounded draft can become a stored document; if not it is withheld with `document_invalid`. Found live
    (D3.2-006): such a draft settled as fulfilled and then failed with no trace.
39. **One request may make a second model call (owner decision, 2026-12-10).** When the first cover-letter
    reply is cut off, fails, or is a draft that would be withheld, the task makes one second call with the
    same prompt at temperature 0.4. Never a third. A provider refusal is never retried. Both calls sit
    inside one provider step, so there is still one claim, one settlement and one completion time, and the
    30-minute window starts at the kept reply. The per-call output cap is 2,048 tokens. A reply cut off at
    the cap is a completed response with no output and is settled as rejected. This amends "one model call
    per request"; the consent notice wording is an open owner item. Found live (D3.2-006): two of three
    requests on one profile ran to the 4,096-token cap.

## Amendment 2026-12-10: no personal data in a resume prompt

Owner requirement: resume generation removes all personal data before any resume information goes to a third
party, and a model on Amazon Bedrock counts as one. Before this amendment the request carried the experience
and project entries as written (decision 8): header lines and bullets, with any name, email address, phone
number or link written inside them, the document's node ids, and the job text as posted.

40. **Removed before the prompt exists** (`tailoring/outbound-pii.ts`). Every line bound for the model is
    scrubbed first, and so is the job text. Removed are the candidate's own values, read from the contact
    section of the resume (the name and each word of it, email addresses and their local part, phone numbers,
    links and their handles, any contact part with a digit such as a street address or postal code), and
    anything shaped like an identifier wherever it appears: an email address, a link, an @handle, a phone
    number, a social security number, a number after a document word (passport, visa, licence, date of birth)
    and a person named after a title. Each value becomes a token such as `[[LINK_1]]`. Contact, summary,
    education and skills lines are still not sent at all.
41. **Put back only locally.** The real values stay in the task's memory. The model's answer is decoded in
    the task before anything else reads it: tokens become their values again, so the rewrite gate
    (decision 15), the factuality gate and the render work on the candidate's real text as before. New
    wording that holds a token this request never issued is dropped and that bullet keeps its own words.
42. **No document identifiers.** Entries and bullets go out under per-request names (`e1`, `e1b2`). The
    document's node ids, which are stable across requests, stay in the task.
43. **Fail closed, twice.** A prompt that still holds a known identifier, or anything shaped like one, is not
    handed to the gateway. At the transport, the exact Converse input (every string and key) is checked again
    and refused unless this request's scrubber is armed and finds nothing; with no scrubber armed nothing is
    sent. A resume that does not open with a name is not sent, because the name could not be recognized. In
    each case the deterministic tailor runs (decision 9).
44. **What still goes out, and what is not detected.** Employer and school names, job titles, employment
    dates and the employer's city in an entry header go out as written: the model cannot tailor without
    them and the rewrite gate checks against them. Without the values above they do not name a person,
    though a rare combination could still single one out. Not detected: another person's name written
    without a title inside a bullet. Cover letters, narrative answers and choice answers send profile facts
    by another route and are not changed here. The prompt version is `2.2.0`.

## Amendment 2026-12-10: reading a cover letter after the consent window

45. **A settled cover letter stays readable after the consent window.** Each read re-checks the evidence
    through the owner function, and that check required the 15-minute consent window to be open, so a
    letter could only be read for the first 15 of its 30 minutes. The window gates sending data to the
    model. Once the single dispatch is settled no model call can follow, so the evidence check now also
    passes for a settled dispatch. Before settlement nothing changes. Found live (D3.2-006).

## Amendment 2026-12-10: a cover letter ends with its resume

46. **Both close together (owner decision).** A cover-letter task learns at startup when the resume open for
    the same application expires, and ends itself at that moment, never later than its own 30 minutes.
    Before this, a cover letter requested late outlived the resume and blocked the next resume until it
    closed. The recorded metadata keeps its original maximum expiry; only the process ends sooner, which is
    the direction ADR-038 allows. Without an open, completed resume nothing changes. Known edges: a resume
    still being generated when the cover letter starts gives no limit, and a resume that expires while the
    letter is being written ends the task before it settles.

## Amendment 2026-12-10: every paragraph cites a fact, and facts go out under short names

Found with the real model, once the generation tests called it: about 1 cover-letter draft in 4 ended with a
thank-you paragraph that cited no fact, and about 1 in 15 cited a fact by the last 12 characters of its id.
Either withholds the whole draft, and a second call often repeated it, so about 1 request in 7 failed.

47. **A paragraph with no citation is ruled out in the prompt.** The cover-letter prompt now says that a
    paragraph whose `factIds` is empty is rejected, the opening and closing included, and that the closing
    sentence belongs at the end of the last paragraph that cites a fact. The check is unchanged.
48. **Facts go out under per-request names.** In the cover-letter and narrative-answer prompts each fact is
    named by its position (`f1`, `f2`, ...), not its stored id. The answer's names are turned back into
    stored ids before any check runs, so grounding works on stored ids as before; a name the request did
    not issue is refused as an unknown fact. A stored id still in an answer is accepted as before. The
    stored fact id no longer reaches the provider. The request text changes, so the request hash does: the
    code that issues a cover-letter dispatch and the task image that claims it must be released together.
    The prompt version stays `1.0.0`, as with the earlier rule additions.

## Amendment 2026-12-10: a stopped cover-letter task is recorded even when its stop event is lost

47. **The cleanup worker re-checks running records.** The stop-event rule and its handler follow only the
    current task definition, so a release made while a cover-letter task runs loses that task's stop
    event. The record then stays "running" and the next resume is refused as "cover letter still open"
    (seen on development at 18:43 UTC). Each minute the cleanup worker now reads up to five cover-letter
    records still marked running, asks ECS about each one that belongs to a retained deployment, and
    records those ECS positively reports STOPPED. It never stops a task; a running, missing or unknown
    task is left alone, and a failed check never fails the drain.

## Amendment 2026-12-12: a resume generation has three minutes

Owner decision, in the owner's words: "as of not it waits for 10 minutes for resume generation to try again,
cut that to 3, if any task of a resume goes above three that should be eliminated cleanly as it should not go
above that ever, if it does, it means something has messed up."

49. **Three minutes, not ten, before the candidate may ask again.** The application view reports a resume
    request as failed (`generation_timed_out`) when it has no resume and no recorded end 3 minutes after the
    request (`RESUME_GENERATION_TIMEOUT_MS`, was 10 minutes). The message says the attempt failed and can be
    tried again now. The web app stops polling at 4 minutes (was 12). Measured on development, a normal
    generation is viewable about 2.5 minutes after the click.
50. **A resume task with no ready resume 3 minutes after its launch is stopped.** Each minute the cleanup
    worker (the one function that may already stop native tasks; no new permission) lists resume
    generations that are `bound`, not ready, and whose launch was claimed more than 3 minutes ago. For each
    it seals the application's epoch under the admission lock, sends StopTask, and records the observed stop
    as the usual retirement. The generation is then `retired`, the epoch is sealed and settled, and the next
    resume or cover letter request is admitted. The durable workflow has ended by then (its wait for a
    ready task gives up after about 2 minutes) and no DNS record exists, because one is created only for a
    ready task.
51. **One outcome when ready and the limit meet.** The task publishes "ready" under the same admission lock.
    Either "ready" is recorded first, and the sweep finds it and does nothing, or the seal is recorded first,
    and the ledger and its trigger refuse "ready" for a sealed epoch, so the task is stopped without ever
    having served a resume. A ready resume is never stopped by this rule and keeps its 30 minutes
    (ADR-038, decision 46).
52. **Authority and backstops.** The task's own boot limit (50 seconds from process start to a completed
    resume, after which it exits) stays the first line; the observer and the stop event record that exit as
    before. The cleanup worker's sweep is the authority for a task that outlives 3 minutes anyway (stuck
    before its process starts, or hung). A stop that is not observed in the same run is tried again the next
    minute from the same sealed plan; a task that had already stopped is only recorded. Decisions 19 and 35
    still cover a task ECS has forgotten.

Limits known at decision time: a launch that was claimed but never returned a task (lost RunTask reply) has
no task to stop and is not settled by this rule. A resume that became ready but whose attachment to the
packet failed keeps its task until the 30-minute expiry. An application with an unsettled cover letter is
left to the existing rules. Settlement takes up to about two minutes after the limit (one sweep to stop, one
to observe). Covered by `native-material-disposal.test.ts` and
`native-resume-generation-store.integration.test.ts`.

## Amendment 2026-12-30: what real output on vague bullets showed

Eight runs of the live model (`us.anthropic.claude-sonnet-4-6`) on the owner's resume, with bullets made vague for
the test, two synthetic jobs. 15 of 46 vague bullets were made specific; the checks refused the others, mostly
because the prompt asked for the job's words and a strong verb while the vague rule forbids both. Six of the 15
carried a piece of a project link, and one ordinary bullet turned "cross-team" into "cross-platform".

50. **The prompt no longer contradicts itself** (`resume_tailoring` 2.3.0). Rewording in the job's words does not
    apply to a vague bullet. Each one is sent with `start`, the opening words it must keep, decided in code
    (`vagueOpening`). An improvement with nothing said about how or by how much ("Improved engine performance") is
    vague too.
51. **More checks in the rewrite gate, none loosened.** For every bullet: no new link. For a bullet that has
    evidence: every number and named thing stays, a measured change keeps its direction, a hyphenated word gets
    no new part, and no word that widens the scope is added ("internal", "enterprise"). This replaces the allowance to leave evidence out of a reworded bullet.
52. **Links leave whole.** A contact link such as `github.com/name` made the scrubber cut `github.com` out of a
    longer link and send the rest of its path (`/organization/project`). The whole link is now removed, and entry
    headers go out without link and contact tokens. The Gateway uses the same scrubber (ADR-061).
53. **A detail stays with its own work** (narrows decision 23). A second run of the same eight cases with decisions
    50 to 52 made 29 of 48 specific, with no link, but some joined true details of different work ("platform tools
    processing 200K+ builds daily", the volume of another bullet's system). A vague bullet may now draw only on its
    entry's header (not on the job title's role word) and on bullets about the same subject, decided in code by shared
    words and a short list of topics (`relatedBullets`) and sent to the model as `from`. It keeps its own subject and
    never borrows a number. More vague bullets therefore stay as written. A detail of a bullet on the same subject
    can still be the wrong one; that rests on the candidate's review.
    A third run added only the employer to seven vague bullets ("Worked on dashboards at" the employer); such a
    wording is now refused.
54. **A short answer is filled up, not refused.** When the model leaves out a bullet of a short entry (repeated in five
    of five runs of one case), the entry is filled up to its minimum with the candidate's own next bullets in their
    own words. Before, the whole answer was refused and the candidate got the deterministic resume without knowing.
    Too many bullets, an unknown id or a missing entry still refuse the answer.

Last run of the eight cases with all of this: eight answers used, 20 of 48 vague bullets made specific, no detail
or number of unrelated work seen. Most of the others had nothing on the same subject to draw on, or were refused.
Ordinary words of the job are still allowed in a bullet that is not vague, by the owner's direction of 2026-12-01;
the runs showed such words can claim too much ("rendering performance coverage"), which is an open owner decision.
