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

9. **Job ingestion per registered employer, off by default** (replaced 2026-12-01, see the
   amendment below). The first version of this decision said nothing reads Workday job lists.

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

## Amendment: a Workday job source, registered per employer and off by default (2026-12-01)

Decision 9 left no way for a Workday job to be in the catalog, so nothing above could be used. The
owner directed that open blockers be decided by recommendation. Mapping the options showed that a
job contributed from its page is published only after an independent check by a registered
`permitted_api` ingestion source for that exact employer, so page contribution cannot work without
an ingestion source, and an ingestion source alone already puts the employer's jobs in the catalog.

1. **One adapter, `workday-candidate-site-v1`.** A source is one employer's candidate site: its
   Workday host (`<tenant>.wd<n>.myworkdayjobs.com`) and site name. The adapter reads what the
   public site itself reads: `POST /wday/cxs/<tenant>/<site>/jobs` in pages of 20 and
   `GET /wday/cxs/<tenant>/<site>/job/<posting>` for each posting. Shapes were read on one public
   site on 2026-12-01, without signing in.
2. **Bounded like the other adapters.** At most 100 postings per source; a larger site is refused
   before any posting is read. Five-second requests, one-megabyte responses, four postings at a
   time, no redirects. A throttled or failing provider is retried later by the existing schedule,
   never worked around.
3. **Identity.** The catalog tenant is `<tenant>/<site>` and the external id is the posting's own
   path segment (its title and requisition id), the same identity the extension and the Apply link
   use. The source URL is the provider's own `externalUrl`, accepted only on the registered host and
   site and for that posting. The requisition id is kept as the employer requisition id.
4. **What is read.** Title, locations, description, the two dates and the employer's own labels for
   work mode and time type, mapped only when they are the plain words (an employer's custom label
   is left unset). A posting the employer no longer takes applications for is left out. Nothing
   about candidates exists on these endpoints.
5. **Off until a person turns it on.** A source exists only as a reviewed Terraform entry
   (`provider = "workday"`, `workday_host`, `tenant` as the site), is disabled by default, and can be
   enabled only with the existing provider activation switch. **Whether Workday's public job
   endpoint is a permitted source is a decision for the owner and counsel, per employer; this
   adapter does not make it.** No source is registered by this change.
6. **Not built: contributing or privately saving a Workday job from its page.** Both would still
   need a registered source for the same employer to be published, so they add nothing until
   sources exist. The map of what they would touch is in the D4 phase document.

## Amendment: the run moves between steps and stops on Review (2026-12-11)

The owner's direction on 2026-12-11: "workaday job fill has many pages the autofill needs to
progress, all the way up to the review page and then stop there". This replaces the part of
decisions 3 and 4 that left every Next press to the candidate. Submit stays the candidate's.

1. **The run presses Next, never Submit.** After it has filled a step, the run presses the step's
   own button to go to the next step, and repeats until the page shows Review. It reads nothing on
   Review, presses nothing there, and ends. Workday uses one footer button for both moving on and
   submitting, so the adapter names the button only when all of this holds, and each condition
   fails closed: the step on screen is one step, and is neither sign-in nor Review; no password,
   one-time code or shown CAPTCHA is on the page; the progress bar marks exactly one step and it is
   not the last one; there is exactly one such button, enabled, and it reads "Save and Continue",
   "Continue" or "Next". Any other wording, including "Submit" and other languages, is left to the
   candidate.
2. **Proof before the press.** The approval, job, packet and materials are proved again before the
   press, and the step, the button and the open questions are read again after that proof. A step
   is moved on from at most once per run.
3. **Where the run stops and hands over.** The run does not press, and waits on the step, when: a
   required question it can read has no answer; an approved file was not attached or the page did
   not show it; the step could not be read; or the button cannot be proved (item 1). When it does
   press and the page shows an error, marks a control invalid, or does not move within fifteen
   seconds, it also waits there. It never presses a second time. The panel names the page and what
   is open. When the candidate moves to the next step themselves, the run carries on from there.
   A required widget the adapter cannot read (a search box, date parts, a repeating section) is not
   counted as open: Workday's own validation decides when the button is pressed.
4. **Sensitive steps are still never filled** (decision 6 stands). Voluntary Disclosures, Self
   Identify, My Availability and any step the adapter was not written for are not read into a plan
   and nothing on them is written. The run moves on from such a step only when no required
   question it can read is open, and then tells the candidate that the page was not filled so they
   go back to it from Review.
5. **Sign-in is untouched** (decision 2 stands). The run never moves on from the sign-in step and
   never starts on it.
6. **Progress.** The panel shows the page name, its number, and whether the run is filling, moving
   on, waiting for the candidate, or has stopped on Review, with that page's field list.
7. **A switched-off provider is refused at selection.** A build whose registry does not allow page
   actions for the site on screen (decision 8: Workday without the owner's authorization record)
   now refuses the selection with the stage `provider-off` and says so. Before, the page was
   selected, the resume transfer was then refused, and a fill ended twenty seconds later at
   `selection-or-resume:selected` with no reason. Decision 8 itself is unchanged: this build
   setting is still the owner's to supply.

Not observed: the button names, the error markers and the Review step come from Workday's public
page script and from general knowledge of the product, not from a signed-in application. The
regression tests use synthetic pages. A real Workday run is the owner's to do.

## Amendment: the owner turns Workday on for their own development build before fixtures exist (2026-12-11)

Authorization record id: `d4-012-owner-dev-test-2026-12-11`.

On 2026-12-11 the owner, told that no Workday application has been captured and that every Workday
fixture is synthetic, directed that the record be created so their installed development build can
fill Workday. This changes decision 8 for that one build only.

1. **What the record authorizes.** The owner's own unpacked development build
   (handoff plus execution, built on the owner's machine) may act on Workday candidate sites, on the
   owner's own Workday accounts, for testing. The build carries this record id as
   `EXTENSION_WORKDAY_FIXTURE_AUTHORIZATION_ID`.
2. **What it is not.** It is not provider fixture evidence: no Workday application page has been
   captured or sanitized, and D4-012 stays open. It does not cover a store release, a build given to
   anyone else, or any other candidate. Legal and security approval (D4-011, LR-D4-01) is unchanged.
3. **Why it is acceptable for this build.** The run never submits and never presses the button on
   the last step (amendment above); it stops and hands over when a page does not match what it
   expects; the candidate signs in themselves; and the person at the keyboard is the owner, watching
   the page. The owner's test is also the first observation of the real pages.
4. **It ends by itself.** The build's evidence expires 90 days after it is built (decision 8).
   Rebuilding without the id turns Workday off again.
5. **Next.** What the owner's test shows about the real pages is used to correct the adapter and to
   make the sanitized fixtures D4-012 asks for. A later record for those fixtures replaces this one.

## Amendment: a step is read and filled again when the page changes under the fill (2026-12-11)

The owner's first real run stopped on My Information after one field. Decision 4 says a step is
filled at most once per run. That still holds for a step the candidate comes back to. Within the one
time a step is handled, the run now goes on to the next field when one field cannot be filled, and
reads the step again when the page changed under the fill (an answer showed more questions, or the
page drew a section anew), for as long as each pass fills a question it had not filled before. A box
that already holds text is never written over. A step whose fill stopped part-way is not moved on
from, and the panel names the field where it stopped by its key, never a value.

## Amendment: the owner's standing answers for three Workday questions (2026-12-11)

The owner's third real run filled My Information and then waited on three questions no saved answer
covers. The owner's direction, for the owner-authorized development build that is the only build
that fills Workday: answer "previously worked for this employer" No; answer "How Did You Hear About
Us?" Other, and write applydash.ai in the box the page then shows; set the phone country code from
the address country. Each is set only where the page holds no answer, each is named to the candidate
in the panel for checking, and the candidate still reads every page on Review and submits. The
phone code needs a saved address country; without one it is left.

These are the owner's answers about themself, not facts the product may assume for other
candidates. Before Workday is opened to anyone else, the first two must come from the candidate's
own saved answers (a profile change under ADR-062), or be left to the candidate.

The run now also operates Workday's search-and-pick widget for these questions: it picks a row only
when exactly one row is the wanted answer. The widget's element names were read from Workday's
public page script, not from an observed application.

Addition (2026-12-14, owner's direction): where the "How Did You Hear About Us?" list has no
Other, the run picks the one row that names Workday (its own site first), with no box to fill.
It is named in the panel like the others.

Addition (2026-12-14, owner's direction after seeing the live list): "How Did You Hear About Us?"
is answered by opening the Workday group and picking Job Alert inside it. Other (with
applydash.ai) and a single Workday row stay as later choices for a list without that group. The
"previously worked here" No is answered before the search-and-pick questions.

## Amendment: `/apply` alone is an application address (2026-12-14)

The owner's run showed that once an application is under way Workday shows its pages at
`/job/<posting>/apply` with no way of applying after it. The extension took that for a page that is
not the form, so it dropped the selected page mid-run and could not find it again. That address is
now an application page of the posting. The page that offers the ways to apply has the same address;
it has no form step, so nothing is read or filled there.

## Amendment: work history and education are filled from the approved packet (2026-12-14)

The owner asked for Workday's My Experience page to be filled from their profile. This replaces
"repeating sections are not created or edited" for Work Experience and Education only; languages,
certifications, websites and skills stay the candidate's.

- When an application is prepared, the candidate's saved Work Experience entries (company, title,
  location, start and end dates) and Education entries (school, degree, field of study, start and
  end dates) are copied into its packet as `history.work.<n>.<detail>` and
  `history.education.<n>.<detail>`, numbered from 1 in the candidate's own order, at most 10 jobs
  and 5 schools. Each cites the saved entry it came from. Nothing is read from the resume file, a
  detail the candidate left empty stays empty, and job bullet points are not carried. The review
  screen lists them and the approval covers them; a later profile edit does not change a prepared
  application.
- On a step with a Work Experience or Education section, after the step's own questions and
  uploads, the run gives each entry its own panel: an empty panel Workday already shows, else one
  the section's Add button makes. It writes text and dates only into empty boxes, ticks "I currently
  work here" for a job with no end date, and chooses a list answer (a degree, a field of study, a
  school) only when exactly one option is the saved text. Anything else is left empty and named in
  the panel. A section that already holds anything is left whole. Nothing is deleted or written
  over, and the run still stops on Review without submitting.
- Questions inside a numbered panel are never read by the step's ordinary fill, so a profile
  answer such as the current company is never written into a panel.

The section, panel, Add button and date box names were read from Workday's public apply-flow
script, not from an observed application.

## Amendment 2026-12-16: My Experience as observed

The owner's structure-only dump of a real My Experience step (no values) showed the section groups
labelled "<name>-section" as assumed, and the Resume/CV upload inside a question whose property
name is empty (`formField-`). That empty name made the whole step unreadable, so the run left the
step and skipped work history and education.

- A question with an empty property name is named by its control's own id, name or
  `data-automation-id`. An upload is labelled with its section's heading ("Resume/CV: Upload a
  file"), so it is matched to the resume.
- Past the run's first step, a step whose questions cannot be read is still left to the
  candidate, but its work history and education are still filled; that pass reads the page itself.
- A Work Experience or Education section the run does not find is named in the panel.
- Date parts are Workday spin boxes that take typed keys and keep their own count
  (`aria-valuenow`); a value written directly was dropped (the year). Each part is typed key by
  key, month and day as two digits, and a date counts as filled only when every box holds its part
  once the page has settled. Otherwise it is named for the candidate.
- A LinkedIn address is written as `https://www.linkedin.com/<same path>`, the form Workday's
  LinkedIn box accepts; anything else is written as saved.
- A job's saved bullet points travel as `history.work.<n>.description` (one "- " line each,
  whole bullets up to 4,000 characters) and are written into the panel's empty Role Description.
- A degree with no option equal to its saved text takes the one option that names only its level
  ("Bachelor of Science" is "Bachelor's Degree", never "Bachelor of Arts"). A school with none
  takes the one option equal to it without punctuation, "the" or "&". Anything else stays empty.

## Amendment 2026-12-22: unfinished entries are completed

- A section that already held anything was left whole, so a second run never filled what the first
  one missed. Now a panel that is exactly one saved entry (a job by title and company; a school by
  name, or by degree or field while the name is empty, with nothing that differs) gets its empty
  details. Nothing held is written over, and no entry is added to such a section. What a panel
  holds is compared on the page and goes nowhere else.
- A list left empty is named with why (no results, no single match, not kept), as a fixed word.
- The Profile offers specific degrees and no longer levels, because some employers list only
  specific degrees. A level saved before stays, and is still never turned into a specific degree.
- A job without saved achievements is named: its Role Description has nothing to carry.
- The search-and-pick box is driven as Workday's public page script works (read 2026-12-22): its
  first load ends before a search is typed; it is closed by a press outside, since Escape does
  nothing; a school with no result is searched again by its own words ("Full Example"). When the
  page picks a search's only result by itself and it is not the saved answer, that pick is removed.
- A long list draws only the rows near the part in view, so a search's results are scrolled
  through before the saved answer is said to be missing.
- A search may list the saved answer twice under exactly the same name (observed for a school on
  2026-12-22). Nothing shown tells such rows apart, so the first is picked. Rows that differ in any
  way still need exactly one match.
- An upload ends with one file. The page keeps the draft, so a second run found the first run's
  resume and added another. Files listed under the exact name ApplyDash gives the approved file are
  deleted with the page's own delete button and the current file is attached once. Where the list
  holds a file of any other name, nothing is deleted or added: one such file is kept and named to
  the candidate, and several stop the run on that page.
- A job without a saved location is named, as one without achievements is.

## Amendment 2026-12-22: the employer's own questions are answered by AI on the way

- Application Questions differ for every employer and come pages after the run starts, while choice
  answers (ADR-061) were asked for only before a fill and only for the page then on screen. The run
  now asks once the ordinary fill has left a page of employer questions, for the required radio and
  dropdown questions that are still open. An empty dropdown is opened, read and closed to learn its
  options. No other page is asked about: Voluntary Disclosures and Self Identify stay the
  candidate's.
- The rules of ADR-061 are unchanged. A standard answer is chosen on the page and listed in the
  panel to check. A restricted answer is a proposal: the page is told only that one waits, and gets
  the option when the candidate confirms that one. The run waits for each answer or skip.
- The requests go through the extension's worker, bound to the tab, document and application of the
  run in progress, at most ten questions a request and eight requests a run. A question that holds
  an answer is never changed, and each is asked about once.
- Questions an answer reveals are filled from the packet first, then asked about. When nothing
  required is left open the run moves on; otherwise it waits on the page as before.
- Open text questions are not choices. They keep the answer icon of ADR-057.
- A question longer than 300 characters no longer makes its page unreadable. It is never filled from
  a saved answer matched to words inside it; it is asked about, or left to the candidate.

## Amendment (2026-12-22): everything AI can answer, then the candidate's rest by name

Owner decision: AI answers every question it can; one it cannot does not stop the others, and the
candidate is told which are theirs.

- The question page is read as Workday's public page script draws it: the required star is an `abbr`
  inside the question's rich text, not hidden text. Before this every dropdown there read as optional,
  so nothing was asked and the page refused to be left.
- A question with several answers is asked as one yes or no per answer (2 to 12 answers). A box that
  stands alone is a statement to sign and stays the candidate's. A number asked in years is a choice
  of 0 to 10; "more than 10" is never written.
- Required, empty open text questions are drafted by the engine of ADR-057 into their boxes, unless
  the employer asks for no AI. The panel says how many to read before submitting.
- Workday does not let anyone leave a page with a required question open. The run therefore answers
  the rest of the page, names the open questions in the panel, and moves on by itself once they are
  answered and nobody is typing. It does this on Application Questions only.
- Dates, uploads, lists of more than 12 options and other numbers stay the candidate's.
- The panel lists the open questions as buttons. Pressing one scrolls the employer page to it,
  outlines it and puts the cursor on it; nothing is answered. The worker reaches only the exact
  document of the latest run, and the page finds the question again by its words. Answered ones are
  ticked off while the run waits.

## Amendment (2026-12-22): the candidate's own answers can be kept for the next application

Owner decision. When a page the run waited on is behind, the panel offers to save the answers the
candidate gave to its dropdown and radio questions.

- Nothing is saved before the candidate presses Save, and each answer can be left out. They are
  ordinary Application answers of the Profile (ADR-052), through its existing routes.
- Not offered, and kept on the page: sensitive questions (the ADR-052 guard), statements to sign,
  questions about this employer only ("our company", "a current employee" with no name), questions
  over 300 characters, and free text.
- On the next run a stored answer to the same question is chosen first and listed as the candidate's
  own; AI is asked about the rest. Two stored answers that disagree are not used.
- One question is stored once; see the duplicate rule in the ADR-052 amendment of this date.

## Amendment (2026-12-22): the candidate's name and today's date

Owner decision, after a live run stopped on "Please enter your name" and "Please enter today's date".
On Application Questions the run fills both, where a required question asks for exactly that:

- The name is the approved legal name. The date is today's in the candidate's own time zone.
- A box that holds anything is left alone. A label that speaks of a signature, signing or initials,
  of another person or of another date is not filled, and no AI is asked for a name or a date.
- The panel says it was filled, to be checked. The run still never submits.
- An empty required date is now counted and named like any other open question.

## Amendment (2026-12-22): Voluntary Disclosures is proposed, not filled

A live run stopped on Voluntary Disclosures: nothing was suggested, and it did not carry on after the
candidate had answered. This changes decision 6 and item 4 of the 2026-12-11 amendment for that page.

- Its required dropdowns, radio groups and groups of boxes are asked about through the route of
  ADR-061. Only an answer grounded in the candidate's saved Profile answer on that topic (ADR-062) is
  kept, and only as a proposal. Each is confirmed on its own; nothing is chosen before. An answer AI
  worked out from anything else is dropped twice: in the extension's worker and on the page.
- A group of boxes is asked as one choice there, because the saved answer is one choice.
- A box that stands alone (the terms) is never ticked, suggested or asked about. Optional questions
  are not asked about. The approved packet is still not used on this page.
- What the candidate answers there is not read and not offered for saving.
- The open questions are listed as buttons, and the run moves on by itself once they are answered. It
  does the same on Self Identify, where nothing is read into a plan, proposed or filled: the
  candidate signs that form.
- A run waiting for confirmations also goes on when the candidate answers on the page instead.

## Amendment (2026-12-23): Autofill starts from the page on screen

Owner decision. A candidate moves between Workday's pages, and Autofill then starts where they are.

- While a run waits, the panel offers "Autofill from this page". The run starts again from the page on
  screen and goes on from there, filling later pages again too. This changes "a step is filled at most
  once per run" (decision 4): the candidate's press is what allows it. Going back to a page without
  pressing still fills nothing, and a question that holds an answer is never written over.
- A run can also start on a page nothing is filled on (Voluntary Disclosures, Self Identify, or one the
  adapter does not know). Only the step's name is bound then. It never starts on sign-in or Review.
- Leaving the first page while it is being filled no longer ends the run.
- Another run may follow on the same page load, because a stepped run never submits. Each still needs
  its own approved attempt: after a run has ended, the candidate says on the website whether they
  submitted and presses Apply again, as before (decision 7), and the panel now says so.
- A run of several pages is no longer held back to offer drafts first: it drafts on the way.
