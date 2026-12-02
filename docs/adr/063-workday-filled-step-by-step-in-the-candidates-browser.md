# ADR-063: Workday applications filled step by step in the candidate's browser

Status: Accepted by the owner's direction 2026-12-01; built up to the human gates, not enabled
Date: 2026-12-01

## Context

On 2026-12-01 the owner asked for as much of Workday (D4) as can be built until only human reviews
are left. This replaces the 2026-10-22 decision that no Workday adapter is built before authorized
tenant fixtures exist (D4-012). The fixture and approval gates themselves stay: they now gate
enabling the adapter, not writing it.

Remote browsers were removed from D4 on 2026-10-22 (D4-004 to D4-006), so Workday, like every
provider, is filled in the candidate's own Chrome by the extension.

What was read, read-only, on 2026-12-01 on one public Workday candidate site
(`workday.wd5.myworkdayjobs.com`), without signing in and without starting an application:

- The job posting page: `[data-automation-id="jobPostingPage"]`, an Apply link
  (`a[data-automation-id="adventureButton"]`) to `<posting>/apply`.
- The apply entry page (`applyAdventurePage`): links to `<posting>/apply/autofillWithResume`,
  `/apply/applyManually` and `/apply/useMyLastApplication`.
- The application shell on `/apply/applyManually`: `[data-automation-id="applyFlowPage"]` with the
  job title, a progress bar (`ol[data-automation-id="progressBar"]`, one `li` per step marked
  `progressBarActiveStep`, `progressBarCompletedStep` or `progressBarInactiveStep`, the step name
  in its second `label`), and the current step under it. Step 1 is "Create Account/Sign In"
  (`signInContent`). The site showed seven steps: sign in, My Information, My Experience,
  Application Questions (two pages), Voluntary Disclosures, Review.
- The site's public page script (`candidate-experience-apply-flow.min.js`), for the names it gives
  to elements. It names the step containers (`applyFlowMyInfoPage`, `applyFlowMyExpPage`,
  `applyFlowVoluntaryDisclosuresPage`, `applyFlowSelfIdentifyPage`, `applyFlowReviewPage`), the
  footer buttons (`pageFooterNextButton`, `pageFooterBackButton`), the wrapper of every field
  (`formField-<input id>`, where the input id joins its section and field with `--`), the upload
  control (`file-upload-input-ref`, `select-files`, `file-upload-item`) and the search-and-pick
  widget (`multiselectInputContainer`, `promptOption`).

What was not read: any step after sign-in. Those pages need a candidate account, which only a
candidate may create and use. The rendered shape of the fields (which element is the label, how a
dropdown opens) is therefore known from the script's names and from the ARIA patterns the adapter
relies on, not from an observed page. This is the reason the adapter cannot be enabled yet
(decision 8).

## Decisions

1. **One declared variant.** `workday-application-v1`, variant `workday-apply-flow-v1`: a
   Workday-hosted candidate site on a host ending in `.myworkdayjobs.com`, on a posting's
   `/apply/applyManually`, `/apply/autofillWithResume` or `/apply/useMyLastApplication` page, whose
   document has exactly one `applyFlowPage`. Anything else (an employer's own domain in front of
   Workday, an older Workday page, an internal-candidate site) is not this variant and stays
   manual. Universal Workday support is not claimed (risk D4-R1).

2. **The candidate signs in.** The extension never creates an account, signs in, or touches the
   sign-in step. While the step on screen is the sign-in step, or the page shows a password or
   one-time-code prompt, a CAPTCHA that is shown, or an identity provider button, the extension
   does nothing on that step.

3. **Fill only, and the candidate moves between steps.** The extension fills the step on screen
   and attaches the resume where the step asks for it. It never presses Workday's Next, Back,
   Save or Submit. The candidate reads each step, presses Next, and presses Submit on Review. This
   is the Lever rule (`candidateSubmits`, ADR-053 amendment) applied to every step.

4. **One run follows the steps.** A Workday run is one approved attempt with one dispatch. After
   it fills a step it waits, inside its time budget, for the page to show another step of the same
   application, and then treats that step as a new form: it reads it afresh, checks the approval,
   job, packet and materials again (the same proof every fill already needs), and only then fills.
   A step is filled at most once per run; coming back to it does not fill it again, so a
   candidate's correction is never written over. The run ends at Review, at the end of its budget,
   or when the page leaves the application, and leaves everything for the candidate. This is D4-007
   for Workday: what the candidate approved is revalidated before every step, and a step whose
   structure cannot be read is left alone.

5. **A longer budget for a stepped run.** A fill-only run has five minutes. A stepped run has
   ten, because the candidate reads and answers between steps. Ten is the lease of the candidate's
   own uploaded resume, the shortest lease a run depends on; the run also stays inside the approval
   lease and the thirty-minute expiry of generated copies (ADR-038), and it holds no value after it
   ends. It reports twenty seconds before its lease ends so the result is recorded.

6. **Which steps and fields.** My Information, My Experience and Application Questions are filled
   from the approved packet, by the page's own labels, like every other provider. Voluntary
   Disclosures and Self Identify are never filled: they ask sensitive questions that only the
   candidate answers. Review is never touched. Within a step:
   - empty text boxes and text areas, single checkboxes and radio groups are filled; a box that
     already holds text (typed by the candidate, or filled by Workday from their account) is left
     as it is;
   - a dropdown (a button that opens a list) is set only when the list holds exactly one option
     equal to the approved answer, and the choice is read back from the page;
   - date parts, search-and-pick widgets, checkbox groups and anything not recognized stay with the
     candidate;
   - repeating sections (work experience, education, languages) are not created or edited. The
     candidate's attached resume and Workday's own parser fill them, and the candidate reviews
     them. The extension never replaces an entry (D4-003).

7. **The result is the candidate's to record.** The extension does not see the submission, so a
   Workday attempt ends as "taken over" and the candidate records that they submitted, exactly as
   for Lever. Nothing is recorded as confirmed without the candidate. A second run on the same
   application is refused while one is open (existing duplicate protection, D4-008).

8. **Off until a person supplies evidence.** Workday is acted on only by a build that both names
   `workday` among its execution providers and carries the id of the owner's authorization record
   for a captured, sanitized Workday application (D4-012). Without that id the build's evidence is
   marked synthetic and the registry refuses every page action (ADR-021). The evidence is bound to
   the adapter version and implementation hash and expires after 90 days, like the other
   providers. Legal and security approval (D4-011, LR-D4-01) is a separate human gate before any
   store release.

9. **No job ingestion.** Nothing here reads Workday job lists. A Workday job reaches the candidate
   the way any uncatalogued job does today.

## Consequences

- The run model gains a stepped mode beside the single-form mode. The single-form providers are
  unchanged.
- The adapter is written against names read from a public script, not against observed form
  pages. The first owner capture (D4-012) will likely correct details of the field shapes; until
  then every test fixture for the steps is synthetic and says so.
- Workday changes its page script without notice. A step the adapter cannot read exactly is left
  to the candidate; nothing is guessed.

## What is left for people

- D4-012: the owner signs in to a Workday application they are entitled to, captures the step
  pages, and accepts the sanitized fixtures.
- D4-011: legal and independent security approval of the local Workday path.
- A fill on a real Workday application in the owner's installed extension.
