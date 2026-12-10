# D3.2 - Live AI Generation

- Status: In progress
- Start: 2026-11-13
- Completion: Not completed
- Owners: Unassigned
- Last updated: 2026-12-07
- Master tracker: [Delivery tracker](DELIVERY_TRACKER.md)

## Objective

Turn on live AI generation, which is the product's main feature: grounded resume tailoring and
cover letters written by a model from the candidate's own saved Profile and the exact job, shown for
review, and used only after the candidate approves and applies. D3 built and locally tested every
layer around the model (gated adapter, grounded output validation, factuality checks, disclosure,
single-dispatch admission, provider response lifecycle, disposal) and closes with live AI off,
using deterministic tailoring. This phase supplies the one thing that was missing: a model provider
and account that meets the retention rule, and the live journey on top of it.

## Why this is a separate phase

[ADR-038](../../adr/038-one-off-generated-application-materials.md) requires that no generated content is persisted
and that every copy, including the provider's, expires within 30 minutes. The owner confirmed on
2026-10-26 that no provider or account policy available today meets that limit, so live AI could
not be part of closing D3. Owner decision 2026-10-26: D3 closes with live AI off, and everything AI
related is tracked here so it is handled next and is not lost.

## Task register

| ID | Task | Status | Owner | Depends on | Notes |
|---|---|---|---|---|---|
| D3.2-001 | Choose the model provider and account arrangement that meets ADR-038 (no training, no persistence, every copy gone within 30 minutes) and record it as an ADR. | Complete | Product owner; Claude | None | [ADR-059](../../adr/059-live-generation-through-amazon-bedrock.md), 2026-11-13: Amazon Bedrock in our own account, Converse API, `us.` inference profiles, interim model Claude Sonnet 4.6 as configuration, invocation logging kept off. The ADR records the residual risk that Sonnet 4.6 is not named on the AWS retention pages (an inference from AWS documentation). `gpt-6-luna` is not available to the account and needs AWS enablement plus zero data retention. |
| D3.2-002 | Wire the chosen provider behind the existing model gateway: model access, least-privilege role, private egress or endpoint, kill switch default off, cost ceiling. | Complete | Claude | D3.2-001 | Reuses the gated adapter (D3-004, D3-037, D3-038). Infrastructure changes follow the guarded release path. Plan (ADR-059): Terraform for the invoke permission scoped to the profile and its foundation models and attached only while the switch is on, the switch (default off), a $20 a month Budgets ceiling with alarms at 50% and 80%, the boundary statement and private egress; then the Bedrock `ModelProvider` adapter. Progress 2026-11-13: the reviewed model list (`infrastructure/terraform/live-generation-models.json`, with a guard test) and the bootstrap boundary ceiling (one `bedrock:InvokeModel` statement bound to the native resume task roles and the one profile, off unless `live_generation_model` is set; Gateway and cleanup stop statements merged per cluster to make room) are built and tested. Also built and tested (dark, off by default): the task role grant that exists only while the `live_generation.enabled` kill switch is on, the `bedrock-runtime` endpoint with an exact policy, the $20 a month budget (alerts at 50% and 80%), the hourly burst alarm and `scripts/verify-bedrock-invocation-logging-off.ps1` (run against development 2026-11-13: logging off). The Bedrock `ModelProvider` is built and tested (`packages/ai-sdk/src/bedrock.ts`: Converse with the output forced through one tool so the reply is schema-shaped JSON, no cache points, guardrails, trace, images or reasoning, a per-request token cap, strict reply reading, provider text never surfaced) with its native transport (`backend/services/documents/src/native-bedrock-converse.ts`: one attempt, fixed regional endpoint, task credentials, silent logger; `@aws-sdk/client-bedrock-runtime` 3.1133.0). It is not yet composed into any task image. Found 2026-11-13: Anthropic models in this account now answer "Model use case details have not been submitted" (the Anthropic first-time use case form is not on file; Llama still answers), so the owner must submit it before any live Sonnet 4.6 call. Still to do at the live sitting: apply bootstrap and the environment, confirm the Cost Explorer service name for the budget, drill the switch. Done 2026-11-15: applied in development, invocation logging verified off, kill switch drilled OFF and ON. Left as a follow-up: the budget's Cost Explorer service name once billing posts. [Evidence](evidence/d3-2-live-ai-and-profile-answers-2026-11-15-to-23.md). |
| D3.2-003 | Live grounded resume tailoring: generation from saved Profile records and the exact job, factuality checks, honest failure and retry states. | Complete | Claude | D3.2-002 | Deterministic tailoring stays as the fallback. Built and tested 2026-11-13 (dark, not released): selection-only tailoring ([ADR-059](../../adr/059-live-generation-through-amazon-bedrock.md) addendum): the model returns bullet ids per entry through a forced tool, never text; the same factuality gate and a 12 second timeout; deterministic fallback on any failure; the path is part of the content hash; image configuration `liveGeneration.modelId`; the resume image bundle gate keeps OpenAI out. Still to do: release a new native resume image and task revision, apply the environment and bootstrap, the live quality check with the owner (D3.2-006). Done 2026-11-15: live tailoring proven through the deployed web app (one Bedrock call, factuality gate passed). The quality check with the owner is part of D3.2-006. [Evidence](evidence/d3-2-live-ai-and-profile-answers-2026-11-15-to-23.md). |
| D3.2-004 | Live cover letters: composition, single dispatch, positive settlement, temporary-copy cleanup and candidate preview. | Complete | Claude | D3.2-002 | Carries D3-017, D3-042 to D3-050, D3-057 to D3-067. Built and tested 2026-11-13 (dark, not released): the cover-letter path moves to Bedrock ([ADR-059](../../adr/059-live-generation-through-amazon-bedrock.md) addendum 12 to 16): new notice `bedrock-cover-letter.v1` and the model bound to it, Applications migration `0016`, OpenAPI, export schema and generated clients, the native image composes the Bedrock provider on the task role with no provider key, and the build gate forbids OpenAI. Also built 2026-11-13 (addendum 16): a definite Bedrock refusal (the kill switch, a missing use case form, throttling) is a typed `ProviderRefusedError`, reported as a `not_dispatched` receipt so the claim settles and the candidate sees a failed state; unknown outcomes stay unsettled. Terraform built and tested 2026-11-13 (addendum 17, dark): the cover-letter task roles get the same switchable `bedrock:InvokeModel` grant, the endpoint and its security group admit them, the boundary ceiling names both role families (65 characters free) and the provider secret is gone from the release, platform access and role policy. The release and live-sitting plan is [the D3.2 sitting runbook](../../../infrastructure/runbooks/deployments/development-d3-2-live-generation-sitting.md). Still to do: a governed release of the native-material task and its Lambdas (none exists in development); the owner's wording review of the notice; the live run. Done 2026-11-15: live cover letter proven end to end after fixes #859 to #861. [Evidence](evidence/d3-2-live-ai-and-profile-answers-2026-11-15-to-23.md). |
| D3.2-005 | Prove the 30-minute all-copy expiry across provider, browser, ATS and every temporary copy with live traffic, and that no generated content persists. | In progress | Claude | D3.2-003 | Carries D3-064 and D3-072. Security criterion; it stays. Task, DNS record and page expiry proven at exactly 30 minutes on 2026-11-15, and no generated content kept. Left: the browser and ATS copies of an applied application, checked in D3.2-006. [Evidence](evidence/d3-2-live-ai-and-profile-answers-2026-11-15-to-23.md). 2026-12-07 sitting: not checked, because no resume was generated (see D3.2-006 and D3.2-R6). 2026-12-08 sitting sd31: not checked; the resume generated but the page could not load it (see D3.2-006). Sitting sd35 (2026-12-09): with live traffic, the resume task and the cover-letter task each stopped on their own 31 minutes after start (exit 137 by design, no StopTask). Not yet proven: that the browser, the ATS side and every temporary copy are gone, and that the application accepts a new request afterwards. 2026-12-10 (sitting sd37): expiry observed live on AWS development. A resume task started 15:23:19 UTC and ended itself at 15:54:06 UTC (30 min 47 s), its read port closed, the workflow closed at 15:54:25, and the owner confirmed the old resume no longer loaded and a new request was accepted. Not yet covered in this sitting: the extension and ATS copies. |
| D3.2-006 | Connected journey with live AI on: generate, review, approve, Apply, confirmed-submission history, through the deployed web app and installed extension. | In progress | Claude; owner | D3.2-003, D3.2-004 | Carries the live candidate-output quality check the owner chooses to do. 2026-12-07 sitting (Lever job, ingestion source `lever-supermove`): the cover letter hid the resume panel, fixed in #927. Generate resume then created the packet and its resume request (22:20 EST), but no resume workflow started; the page showed "took longer than expected". No resume generation has run since 2026-12-02 (D3.2-R6). Redo at the next sitting after the fix. 2026-12-08 sitting sd31 (fixes released from `072f7ed8`, web from `4ad98b69`): Generate resume first, with no cover letter, now starts and finishes a resume (after D3.2-R7). The page then said "Your resume could not be loaded right now": the web server reads the material straight from the task on port 8443, and the task security group admits only the owner's IP and two AWS addresses, not Vercel. Next sitting: with owner approval for that sitting, add `0.0.0.0/0` to both `native_material_read_networks` lists (as sd11 to sd15 did for the resume), then redo. 2026-12-09 sitting sd33 (port 8443 opened to `0.0.0.0/0` for that sitting with owner approval): the generated resume now loads. Generate cover letter then built a new packet without the resume, so the page fell back to the resume step with a timer from the earlier request; fixed so the cover letter's base packet keeps the live generated resume (#938). The cover letter then still never started: one admission epoch per application kept a cover letter out while the resume task lived. Owner decision: a cover letter may join a bound resume (ADR-059 amendment 26 to 29, migration `0022`), and a failed cover letter now shows its reason under its section. Released from `5a9f6402`; then three more blockers, each fixed and released: the preparation claim compared the kept resume with a context that never reports one, so every claim failed (#940, from `1939c052`); the preparation still invoked launcher version `:3` (2026-11-16 code), so `launcher_function_arn` was re-pinned in bootstrap and platform (bootstrap needed macOS lock checksums, #941); and a cover-letter task that stopped by itself was never retired, so the application refused every later resume (ADR-059 decision 30, #942, from `3cd696cf`, launcher `:21`). With those, a cover-letter task launched beside the resume for the first time, but only 10 seconds before the resume's 30-minute expiry, and both stopped together. Not yet seen end to end: redo next sitting with a fresh resume, then the cover letter at once. The one stuck cover-letter allocation was passed once through the new launcher's `recover`; whether it cleared is checked by the next resume request on that application. Shut down as sd34. Sitting sd35 (2026-12-09): the first cover letter generated end to end on AWS beside its resume, confirmed by the owner in the deployed web app. Needed first: cover-letter image r4, because image r3 called owner version `:3` whose profile-fact hashes no longer matched the released preparation code (every task exited 137 before any model call); the bootstrap boundary's material task revision raised to 4 (the first r4 launch was refused by ECS); and #944 with #945 (migration 0023, ADR-059 decisions 31 to 34), because that refused launch left the application blocked for every later resume and cover letter. The stuck record was settled with the new operator action. Not yet done: Apply and confirmed-submission history with live AI on, and the release of #937. 2026-12-10 (sitting sd37): a cover letter was generated and viewed through the deployed web app (ready 18:12:46 UTC, one model call). Fixes released on the way: #947 (a task ECS has forgotten counts as stopped after 2 hours), #949 and #953 (content-free step and reason logs), #950 and #952 (withheld-draft reason codes; a forgotten citation is added), #954 (a repeated citation counts once), #955 (one second model call per request, owner decision, ADR-059 decision 39). Open: the retry has not yet fired on a live request; two live requests ran to the output token cap for a cause not reproduced on synthetic profiles; the web page once stopped checking status before the letter was ready and showed it only after reopening; the consent notice still says one model call; Apply and submission history with live AI on are not yet run. |
| D3.2-007 | Ashby live submission proof: fill, attach and submit once on a posting the owner picks, after the candidate's approval. | Complete | Claude; owner | None | Closed by the owner on 2026-11-19 without a submission: on the live Mintlify posting the fill, the AI answer icon, the work-mode answers (ADR-060) and Jev's choice answers worked with the owner's real profile and resume, and the owner chose not to submit. Carried from D3 (owner decision 2026-10-26: Greenhouse is the D3 proof). |
| D3.2-008 | Security review of the provider data path, folded into the independent assessment D6-015. | Moved to D6 | Independent assessor | D3.2-005 | Not a gate for building; a gate for public launch. 2026-12-07: moved to D6 with the other legal and security reviews; it is part of the independent assessment D6-015. |
| D3.2-009 | Narrative answers in the browser ([ADR-057](../../adr/057-narrative-answers-drafted-in-the-candidates-browser.md)): Gateway route and model call (built, dark), extension icon on free-text questions, key secret and kill switch in Terraform, live test on the owner's account. | Complete | Claude; owner | None | Owner chose OpenAI `gpt-6-luna`, the Terms of Service as consent, and the icon even when the employer asks for no AI (2026-11-07). The owner puts the OpenAI key in the secret and sets a spending cap on the OpenAI project. A durable plan-driven quota is a launch prerequisite. 2026-12-01: the route, the icon (owner-confirmed on Lever 2026-11-24), the key secret and the kill switch are built and live. The durable quota is now built too ([ADR-032](../../adr/032-billing-owned-plan-limits-enforced-by-owning-contexts.md) amendment): a per-day count in Billing, 60 a day per candidate for narrative answers and for choice answers on both plans, atomic and fail closed, with the in-memory burst limit in front. It needed the restore tooling fix first (#903). Code side complete. Left: apply Billing migration `0003` and release the Gateway at a sitting. 2026-12-02 sitting: Billing migration `0003` executed and the Gateway released with the quota (migration and Gateway from `5cf2e114`, both verified, zero-change plans). The 61st-request refusal is proven by the local tests; the live 61-call test was not run, to avoid about 60 model calls. |
| D3.2-010 | Choice answers decided by Jev ([ADR-061](../../adr/061-choice-answers-decided-by-jev.md)), slice 1: contract, Jev client, Gateway route with the server-side context builder, thresholds and kill switch (dark). | Complete | Claude | D3.2-009 | Released 2026-11-19 (Gateway from main 564bfd65) and enabled (`choice_answers_enabled`, main fd7ae5a4); the owner put the TypeSafe key in the secret and confirmed live decisions on the Mintlify posting. |
| D3.2-011 | Jev choice answers, slice 2: the extension collects unresolved choice questions, fills above the thresholds with an "AI chose" list and Undo, and lists restricted proposals for the candidate to confirm one by one. | Complete | Claude | D3.2-010 | Live on Ashby 2026-11-19 (owner-confirmed on Mintlify). Greenhouse added the same day on the owner's direction that Jev works on every board: radios, native selects and the board's own dropdowns, whose labels come from the board's page data; verified in real Chrome on a live Greenhouse posting with every employer write blocked and the route stubbed (standard answers chosen, the restricted one chosen only after confirmation, an unavailable route left everything to the candidate). No programmatic Undo; the step runs before the fill. See ADR-061 implementation notes. |
| D3.2-012 | Jev choice answers, slice 3: Terraform (empty key secret, Gateway read, egress to the TypeSafe host, kill switch default off), Gateway release and live calibration of the thresholds at a restore sitting. | Complete | Claude; owner | D3.2-011 | Applied 2026-11-19: the Gateway writes the retained deployments in the compact form, `choice_answers_enabled` is on, the key secret, Gateway read grant and endpoint-policy statement exist; Gateway environment about 3,670 of 4,096 bytes. Left: live calibration of the thresholds on real postings. Applied 2026-11-19 and live. Threshold calibration on real postings is deferred by the owner (2026-11-19). 2026-12-07: closed with the threshold calibration deferred by the owner (2026-11-19); calibration returns with real-candidate use. |
| D3.2-013 | Owner actions for Jev: create the TypeSafe API key in their console and put it in the secret, confirm TypeSafe's retention terms, and name TypeSafe in the Terms and subprocessor list. | Complete | Owner | None | Key created and put in the secret by the owner (2026-11-19). Left: TypeSafe's retention terms and naming TypeSafe in the Terms and subprocessor list; no real-candidate use before retention is confirmed. 2026-12-07: TypeSafe added to the [subprocessor register](../../security/subprocessors.md) with the data categories of ADR-061. The Terms of Service do not exist yet; naming TypeSafe there is part of the launch Terms (D6-016). 2026-12-10: TypeSafe's public terms read ([record](../../security/typesafe-provider-terms.md)). They state no retention period, allow keeping request data indefinitely for telemetry, abuse monitoring and legal compliance, and give no deletion right; zero data retention is an enterprise arrangement on request. Retention cannot be confirmed from public documents. Register entry corrected to what the code sends; draft Terms wording and a draft request to TypeSafe are in the record. Owner decisions 2026-12-10: no console retention setting; the retention period does not matter and TypeSafe is not asked, on the condition that it never receives personal data that can relate a sensitive answer to a specific user; restricted statements may be sent under that condition; training consent never. Draft Terms wording reworded to match and confirmed by the owner on 2026-12-10 (it makes no promise about TypeSafe's retention or training). Complete 2026-12-10: every owner action is done; putting the confirmed wording into the launch Terms and counsel's review of it are D6-016. |
| D3.2-014 | Profile answers for recurring application questions ([ADR-062](../../adr/062-profile-answers-for-recurring-application-questions.md)), slice 1: Profile migration and contracts (pronouns, X link, languages section, relocation, notice, start date), derived years of experience, taxonomy fields, packet rows, planner patterns, Jev context. | Complete | Claude | D3.2-011 | Owner direction 2026-11-19 from the Application Question Index (3,645 forms, 194 companies). Released 2026-11-19 (#878). [Evidence](evidence/d3-2-live-ai-and-profile-answers-2026-11-15-to-23.md). |
| D3.2-015 | ADR-062 slice 2: new restricted statements (work-authorization countries, citizenship, clearance, age 18+, Hispanic/Latino, sexual orientation, transgender), fixed self-identification options, and the Sensitive answers profile tab. | Complete | Claude | D3.2-014 | Self-identification stays voluntary and is never inferred. Released 2026-11-19 (#879), then reworked 2026-11-23 by the ADR-062 amendment (#882): the Sensitive answers tab is gone and its questions are choices on the Screening and Equal employment tabs. [Evidence](evidence/d3-2-live-ai-and-profile-answers-2026-11-15-to-23.md). |
| D3.2-017 | Resume rewording ([ADR-059](../../adr/059-live-generation-through-amazon-bedrock.md), amendment 2026-12-01): the model may reword kept bullets, with the rewrite gate, line-fit check, and new words drawn on the original page in its own font where that font has the letters. | Complete | Claude; owner | D3.2-003 | Owner direction 2026-12-01: the generated resume was not catered to the job because the model could only reorder bullets. Code and tests merged with this row. Released as resume r6 on 2026-12-01 (image from `f6ff8682`, smoke test passed, every stage ended on a plan with 0 changes); the owner accepted the level of rewording for now. Checked against the real model on the owner's resume locally. Left: a generation through the deployed app on r6, at the next sitting. 2026-12-02 sitting: a resume generated through the deployed app on r6 passed (reworded bullets, skills order, original page kept). |
| D3.2-019 | Vague resume bullets made specific ([ADR-059](../../adr/059-live-generation-through-amazon-bedrock.md), amendment 2026-12-09 "vague bullets", decisions 22 to 25): a vague kept bullet is flagged in code and the model may make it specific with what its own entry states. | In progress | Claude | D3.2-017 | Owner request 2026-12-09. Code and unit tests built (detector, prompt `resume_tailoring` 2.1.0, gate grounding rule, share rule); not released. Left: release with the next resume image and a look at real model output with the owner. |
| D3.2-016 | ADR-062 slice 3: profile UI for the new fields and the stricter required-before-Apply check, then one release (Profile migration, Gateway, web, extension). | Complete | Claude; owner | D3.2-015 | The owner turns on the Sensitive answers tab in Vercel. Released 2026-11-19 (#880). Follow-ups released 2026-11-23: required answers always checked (#882) and every field that can be a choice is one (#883). [Evidence](evidence/d3-2-live-ai-and-profile-answers-2026-11-15-to-23.md). |
| D3.2-018 | Live fill progress in the extension panel: while the fill runs, a header with Autofilling, the percent filled and Cancel, a progress bar, and Required and Optional lists of the employer's field labels, each filled, being filled, waiting, or left to the candidate. Cancel stops the page run: no further field is written and nothing is submitted. | In progress | Claude | None | Owner request 2026-12-09. Built and unit-tested (extension tests, typecheck, Biome); Greenhouse, Lever and Ashby only, Workday's stepped run shows no list yet. Left: release the extension and try it on a live board. |
| D3.2-020 | Jev requests carry nothing that names the candidate or ties a sensitive answer to the job ([ADR-061](../../adr/061-choice-answers-decided-by-jev.md), amendment 2026-12-10): personal details are replaced by tokens in the career-history request, and a sensitive request carries no job title, company or description. | In progress | Claude | D3.2-013 | Owner request 2026-12-10. Built and unit-tested (Gateway, `packages/ai-sdk`, the shared scrubber in Documents); `pnpm test:generation` passed in one run. Not released: needs a Gateway release at a sitting. |

## Exit criteria

- [x] An accountable decision record names the provider and account arrangement and states how it meets ADR-038. Evidence: [ADR-059](../../adr/059-live-generation-through-amazon-bedrock.md), accepted by the owner 2026-11-13, with the checked AWS statements, the residual risks and the rejected alternatives. Real-candidate use stays gated by D6-015 and D6-016.
- [ ] A candidate can generate a tailored resume and a cover letter with live AI, review them, approve and apply, and see the confirmed submission in history.
- [ ] No generated resume or cover letter persists, and every copy including the provider's expires within 30 minutes ([ADR-038](../../adr/038-one-off-generated-application-materials.md)), with evidence from live traffic. Narrative answers (ADR-057) and choice answers (ADR-061) are outside this rule, as those decisions record.
- [ ] The kill switch turns live AI off without a release, and the deterministic fallback keeps working.
- [ ] The Ashby live submission proof is done.

## Decisions and scope changes

2026-10-26: Created from the owner's decision to close D3 with live AI off and to carry all AI
related work to a later phase. The owner stressed that live AI generation is the main feature of the
product, so this phase is the next one to schedule. AI-evaluation and accessibility acceptance stay
removed (owner decision 2026-10-21); security criteria remain.

2026-11-07: The owner asked for an icon on free-text employer questions that drafts an answer from the
candidate's Profile, chose OpenAI GPT for it, set up for scalability and price, and chose the Terms of
Service as consent ([ADR-057](../../adr/057-narrative-answers-drafted-in-the-candidates-browser.md)). This
is D3.2-009. It uses the development-scope OpenAI decision of 2026-10-02 and does not settle D3.2-001 for
cover letters and resumes, which keep the ADR-038 30-minute rule.

2026-11-13: The owner chose to complete D3.2 and to keep `gpt-6-luna`. Checking the development account showed `gpt-6-luna` is not available to it, and that OpenAI models on Bedrock retain classifier-flagged traffic for up to 30 days unless AWS grants zero data retention, which ADR-038 does not allow. The owner agreed to Amazon Bedrock in our own account with Claude Sonnet 4.6 as the interim model, the model id as configuration, a $20 a month development ceiling with alarms at 50% and 80%, a per-request token cap and a kill switch that is off by default ([ADR-059](../../adr/059-live-generation-through-amazon-bedrock.md)). A later model, `gpt-6-luna` included, is a configuration change plus a fresh check, and only if access and zero retention are obtained. The Ashby live proof (D3.2-007) needs no AI and runs in the live session on a posting the owner picks. Narrative answers (D3.2-009) stay on OpenAI direct.

2026-11-15: First live cover-letter run in development (D3.2-004, sitting day). The first release of the
native-material pipeline is in place (control, task and preparation releases; Gateway cover-letter flags;
the web build flag) and the candidate's Generate cover letter started the real chain: Gateway accepted the
packet, the reconcile nudge reached the queue, the workflow started a Fargate task, and Bedrock recorded one
invocation (2,350 input and 621 output tokens, no errors). The run exposed defects that no test could, fixed
in the change that carries this note: (1) the preparation reconcile Lambda rejected every real EventBridge
scheduled event because EventBridge sends whole-second times and the check required the millisecond form, so
nothing was ever dispatched; (2) the web status poll called `/preparations/` while the contract and Gateway
serve `/packet-preparations/`, so every poll returned 404 (a new test now requires every web upstream path to
exist in the OpenAPI contract); (3) a stale image-proof expectation. Also found: the Gateway function
environment reached Lambda's 4 KB limit when a fifth task revision joined the disposal list, so the retired
`resume:2` was dropped from the Gateway list (the cleanup worker keeps all revisions); each new revision costs
about 230 bytes, so the list must stop living in one environment variable before the next release. Open until
the fixes are released: the task exited about 39 seconds after start (exit 137) while the workflow stayed
running, which needs the status route working to interpret.

2026-11-15 (later): With dispatch and the status route working, the task's silent death was traced. The Fargate
container exited about 15 seconds after it started, right after the model call: the real Sonnet reply was
rejected by the grounding check (`ungrounded_entity`: a paragraph named an earlier employer while citing only a
later job's facts), the generation actor returned `failed`, and the runtime fails closed by killing itself for
any outcome but `ready`, with no logs by design. Reproduced locally with the production provider, gateway and
actor against real Bedrock and synthetic facts: 3 of 4 runs rejected. Telling the model that each paragraph is
judged only against the facts it cites (a restatement of how the check works, not a weaker check) passed 6 of 6.
That rule is in this change; it is baked into the native-material image, so it needs a new image and task
revision. Also seen: a failed attempt leaves an unretired task allocation on the application, and the next
attempt waits for the cleanup worker to retire it.

2026-11-15 (evening): The citation rule alone was not enough on a real candidate. The real task still died
after the model call because the grounding check is mechanical: every capitalized word that does not start
a sentence must appear in the facts that paragraph cites (or in the job title or company), so "Prior to
Meta, ..." in a paragraph citing only another employer, or a technology copied from the posting, rejects the
whole draft. Reproduced with the production provider, gateway and actor on the real candidate's history and
a real posting: 0 of 3 passed with the first rule. A second rule that states this mechanism plainly passed 18
of 18 (and 3 of 3 on a second persona). The check is unchanged. Release lesson: the preparation activity
computes the request hash the task must reproduce, so a prompt change needs the task image AND the
NativePreparation Lambdas built from the same commit. Task logging is off by design, so these failures were
found by CloudTrail (the task role's STS, secret and model calls appear a few minutes late) and by local
reproduction, not from the task.

2026-11-16: Ashby dry run for D3.2-007 in real Chrome (the real unpacked extension on a real public Ashby posting,
every write blocked, a faked platform API, nothing sent to the employer). The adapter, built only against
synthetic pages, failed twice on the real page, both fixed in the change that carries this note: (1) Ashby moves
between Overview and Application without a new document, so Chrome's `sender.url` stayed on the overview and
the background refused the page's proof request; every fill started from the posting's own address aborted at
"revalidate" after recording a dispatched attempt (`sameDocumentPosting`); (2) a multiple-choice question is a
fieldset with its own class and its stable id on the parent, not an entry, so the adapter never saw it, never
counted it as a required question and would have pressed Submit with it empty; the live markup differs from the
2026-10-22 inspection. After the fixes the real page fills name, email, links and the resume attach, leaves the
employer's own questions to the candidate and counts them correctly, and Fill and submit refuses before any
attempt is dispatched while they are unanswered. The post-submit confirmation message is still unobserved: the
live submission by the owner (D3.2-007) is its evidence.

2026-11-18: the owner's first live fill on the Mintlify posting failed with `AshbyFillUnavailable` at "fill" (nothing
submitted, the attempt reconciled and reopened). Reproduced in real Chrome with a saved "no sponsorship needed"
answer in the packet, which the planner maps to the page's multiple-choice question: (1) Ashby draws each radio's
circle itself and lays the real input over it at opacity 0, which the adapter's hidden-control guard refused, so any
saved answer that maps to a choice aborted the whole fill; (2) the page run's written-field check read a choice as a
single `<select>`, which Ashby's buttons and radio groups are not (found while tracing the first). Fixed in the
change that carries this note: a shared guard (`lib/actionable.ts`) accepts a transparent radio or checkbox only when
it has a box, every ancestor is visible and, before a click, the click lands on the input itself; providers can say
how a choice is read (`selectionWritten`); and the Ashby fill now reports the field it is on, so a refusal names it.
Verified in real Chrome against the live page with every write blocked: the fill completes and exactly the approved
option is checked. The live submission itself is still open.

2026-11-18 (later, D3.2-009): on the same posting the AI answer icon did not appear on "Why are you interested in
Mintlify?". The icon only offered itself for a question no packet key matches, and the mapper recognises "why this
company" as `questions.why_company`, a key the Profile never holds an answer for (`explicit_each_time`), so the most
common narrative question was skipped. Reproduced in real Chrome (the click spot hit the textarea, not the icon) and
fixed in the change that carries this note: that key is now drafted like any other open question. Verified in real
Chrome on the live page: the icon is drawn on the box. The live draft itself (the real model) is the owner's test.
The owner confirmed the icon works.

2026-11-18 (owner direction): the "needs you" cases (no match, ambiguous wording, option not on the page, restricted)
for choice questions are to be decided by Jev (TypeSafe), with the candidate's data given to it for accuracy, filled with
confidence, and restricted answers proposed but confirmed one by one by the candidate. Recorded as
[ADR-061](../../adr/061-choice-answers-decided-by-jev.md) with tasks D3.2-010 to D3.2-013; nothing built yet.

2026-11-18: D3.2-010 built locally and dark: the choice-answers route and contract, the Jev client (pinned `jev-1.14.0`,
fixed host, strict response validation, thresholds in code), the context builder (work history, education, skills,
preferences, saved answers and the job; no name, email, phone or address) and the Gateway composition, which classifies
each question itself, gives a restricted question only the candidate's own saved statement and sends nothing without one.
Unit tests cover the thresholds, context bounds and restricted handling; nothing has called the real provider yet.

2026-11-18: D3.2-011 built locally: the pre-fill inspection reports the required choice questions the fill would leave to the
candidate, the background asks the Gateway and chooses the standard answers on the page, restricted answers are proposed in
the panel and chosen only when the candidate confirms each one, and the fill then runs as a fill for review. Ashby only.

2026-11-18: D3.2-012 Terraform for choice answers built and validated locally (`terraform fmt`, `validate`, the infrastructure validation chain; its one failure, the D2 runtime migration-inventory check, also fails on main). Not applied.

2026-11-18 (owner request): the in-person question ("willing to work in our San Francisco or NYC office?") was
left unanswered, and the Job preferences page already holds the candidate's work modes. [ADR-060](../../adr/060-work-location-answers-from-job-preferences.md)
derives Remote, Hybrid and On-site Yes/No answers for the packet from the saved work modes, shown for the candidate's
confirmation (`explicit_each_time`); locations and relocation are not read. Built locally, not released: the packet
builder, taxonomy (both copies), Gateway wiring and planner patterns; verified in real Chrome on the live page (Remote
only presses No, Hybrid and On-site press Yes). Needs a Gateway release at the next restore.

2026-11-18 (release sitting): the Gateway release plan from main 9c360e4c was refused by the release guard
("unrelated data observation"). The live environment now retains the one-off preparation and material-control
modules (release `r1`), and, like the retained resume modules, they depend on the whole platform, so Terraform defers
their no-input caller-identity and region reads when the Gateway changes. The guard named only the two resume modules.
It now also accepts those two modules with the identical exact checks (address, provider, no inputs, unknown-only
values, both reads per module, a retained release for the key); a substituted read or an unretained key is still
refused. The release is repeated from the main that carries the fix.

2026-11-19: Gateway released from main 564bfd65 (work-mode answers live, Jev code dark, compact-deployments parser
live); the first apply was cut off by an expired SSO token after the function update, so the stale lock was removed
with the owner's approval and the same reviewed plan reapplied (applied-and-verified, zero drift). The owner confirmed
the in-person question on Mintlify is answered from Job preferences. Next, the Gateway's retained-deployments variable
is written in the compact form (one cluster named once; the cleanup worker keeps its own list form), which makes room
for the choice-answers variables; then a platform stage enables `choice_answers_enabled`, which creates the TypeSafe
key secret for the owner to fill.

2026-11-19: D3.2-014 built locally (ADR-062 slice 1). Profile migration 0015 adds pronouns and
languages to the Personal record. The `x` link kind is new. Job preferences gain relocation, notice
period and earliest start date. New taxonomy fields: country, website, X, pronouns and years of
experience (derived from work history). Packet rows and preference answers, planner patterns and
Jev's context are updated, as are the restore manifest, migration inventory and deletion-replay pins.
Not released.

2026-11-19: D3.2-015 built locally (ADR-062 slice 2). Seven restricted statements are new:
work-authorization countries, citizenship, clearance, 18 or older, Hispanic/Latino, sexual orientation
and transgender. They are added to the taxonomy, the export key list and schema, and the planner
patterns. Self-identification and clearance answers become fixed option lists. A work-authorization
question reads the countries statement, with the job's locations in Jev's restricted context. The vault
form is mounted as a Sensitive answers profile tab behind the existing vault switch. No migration.
Not released.

2026-11-19: D3.2-016 built locally (ADR-062 slice 3). The Personal tab gains pronouns, an X link and a
languages list. Job preferences gain relocation, earliest start date and notice period. The
required-before-Apply check asks for the country, a work-history entry, relocation, a start date or
notice period, and (with the Sensitive answers tab on) the work-authorization countries and sponsorship.
Release pending: migration image and run (profile 0015), Gateway, web (Vercel, with the vault switch)
and extension.

2026-12-10 (D3.2-013): TypeSafe's public terms read; no retention period is published. Owner decision the same day: retention is accepted as unknown as long as nothing sent can relate a sensitive answer to a specific user. Record, corrected register entry and draft Terms wording: [TypeSafe provider terms](../../security/typesafe-provider-terms.md). The owner confirmed the Terms wording the same day: D3.2-013 Complete, with the Terms themselves carried by D6-016.

2026-12-10 (D3.2-020, owner request): Jev's career-history request is scrubbed of the candidate's contact values and identifier-shaped text, and a sensitive request no longer names the job. Built and unit-tested, not released. The 30-minute exit criterion now names resumes and cover letters (ADR-038), which is all that decision covers. The record's claim that a sensitive answer could hold identifying text was wrong and is corrected.

## Risks and blockers

| ID | Risk | Status |
|---|---|---|
| D3.2-R1 | No provider or account the owner has meets the ADR-038 retention limit; the arrangement may need a commercial agreement or a different cloud provider path. | Mitigated 2026-11-13: ADR-059 chose Bedrock in our own account, which does not retain prompts for the chosen model per AWS documentation (an inference for Sonnet 4.6, recorded in the ADR); closes when D3.2-005 shows it with live traffic. |
| D3.2-R2 | Model output may state something the candidate did not claim; grounded validation and review reduce this and the candidate approves every packet. | Open |
| D3.2-R3 | Per-request cost can exceed the Free-tier economics. | Open. Ceiling decided 2026-11-13: $20 a month in development with alarms at 50% and 80% and a per-request token cap (ADR-059); the production quota is a launch prerequisite (ADR-032). |
| D3.2-R4 | The native resume control Lambda bundles the application field list. After a release that adds field keys every application carries (ADR-062 and its 2026-11-23 amendment), a control Lambda from an older commit cannot attach a finished resume: the task runs, the attach step ends `unresolved`, and the page shows "took longer than expected". Seen 2026-11-23 with Lambdas from `188ae98d`. | Open. Rule: a release that changes the field taxonomy or the packet shape also republishes and releases the NativeResume Lambda family from the same commit. |
| D3.2-R5 | A Lambda artifact publish that is interrupted after its first upload (for example by an expired sign-in) cannot be finished for that commit: the objects are write-once and the publisher refuses existing keys. | Open. Rule: confirm the sign-in is fresh before a publish; after an interruption, publish from a newer main commit. |
| D3.2-R6 | The resume request dispatcher (`resume-dispatch-r6`) catches every per-request error without logging it and logs only at ERROR level. On 2026-12-07 a resume request was claimed at 22:20 and 22:22 EST, failed silently both times and was dropped; the durable resume workflow was never started (none since 2026-12-02). Ruled out: dispatcher invoke permission, the job (active), database errors (none logged). Left: the job-revision check, the generation reservation or the workflow invoke. | Fixed and released 2026-12-08 from `4ad98b69` (#930, #931): a positively retired cover-letter task settles the epoch, a live one ends the request as `cover_letter_active`, and the dispatcher logs the failing step; #932 and #933 add a fixed refusal reason. The same day showed a second cause on the same path, D3.2-R7. |
| D3.2-R7 | A resume generation whose task stop was never recorded stays `bound` for good once ECS forgets the task, and every later resume on that application is refused. Seen 2026-12-08: the application last used on 2026-12-02 (r5 release) refused every resume at `reserveRequest` with reason `epoch:generation_bound` (#932 and #933 added the reason to the dispatcher log). | Fixed and released 2026-12-09 from `072f7ed8` (#934) to the r5 and r6 resume Lambdas: ADR-059 amendment 2026-12-09 lets the observer count an exact-task `MISSING` reply as stopped after 24 hours and material expiry. The r5 sweep retired the 2026-12-02 generation and the r6 sweep one other forgotten generation, and the next resume on that application started and finished. |
