# ADR-071: Autofill on any website

Status: Accepted by owner direction, 2026-12-30 ("we need to make the autofill agnostic so sites
like this would work out of the box"). Built, with its connection to the panel, and off unless a
build names it. Not yet tried in the installed extension.

Amends [ADR-053](053-candidate-approved-submission-greenhouse-and-ashby.md) (which adapters a build
may name) and [ADR-070](070-application-form-behind-an-employers-own-page.md) ("Forms on other
systems, such as Apple's, stay manual").

## Context

Autofill knows four systems: Greenhouse, Ashby, Lever and Workday. Any other form, such as Apple's
on jobs.apple.com, was the candidate's to fill by hand. A reader for every employer cannot be
written, so one general reader has to work from what every form has: labels, groups and ARIA.

Read on public forms on 2026-12-30, with made-up answers and every request that could send
something blocked: Workable, Teamtailor, Breezy, Recruitee (two employers), Personio and Pinpoint.
SmartRecruiters and Rippling showed a bot check, which is never worked around. Apple shows its form
only after signing in.

## Decision

1. **One general adapter, `website`, after the tailored ones.** It is used only where no tailored
   reader knows the address and no tailored form stands behind the page (ADR-070). It runs on the
   same stepped runner, plan, choice cards, saved answers and progress list as Workday.
2. **It fills for review and never submits.** It presses no submit, Apply, Next or Continue button
   and no link, because on an unknown page any of them may send. While it fills, a form that starts
   to send itself is stopped, unless the candidate has just pressed something. The candidate
   submits, and records it on the ApplyDash website; the extension never claims to have seen a confirmation.
3. **Which page is the job's.** The page must be on exactly the same host as the job's stored
   website address, and its address must be the stored one, or carry every id in it, or, for an
   address made of words only, be that address followed by nothing but words such as `apply`.
   Another host is refused, even the same employer's. The general rules on addresses hold (ADR-069):
   job boards, social networks, form and document hosts, link shorteners, plain http and addresses
   that are not public are refused.
4. **Which form is the application.** An upload together with the applicant's own details; or two of
   those details among three questions, with an apply button or an application address; or, on an
   application address, any question with such a button (later pages). A page that shows a password
   is a sign-in and is never read. Two forms that look equally right are both left.
5. **Which controls.** Text, long text, number, date, native lists, radios, checkbox groups
   ("select all that apply"), ARIA comboboxes and listboxes, and file uploads, also in open shadow
   roots. A control a person cannot see is never touched: it may be a trap for programs. Not in this
   version: frames, closed shadow roots, dates split over several lists, and dropdowns without ARIA.
6. **Nothing is guessed.** Only a control's visible label counts, never its hidden name. A plain
   fact (name, email, phone, link) needs the whole label to name it, so "Manager's email" is left.
   A stored willingness answers only a question that asks for one: "experience working remotely" is
   not "willing to work remotely". A salary is typed only where the question names dollars. A list
   takes one exact option. A box that holds something is never written over. Every value is read
   back, and one the page did not keep is left to the candidate.
7. **What stays the candidate's.** Consents, attestations, signatures, CAPTCHA, codes, passwords,
   accounts, payment and identity numbers. They are not filled and not sent to AI. Other required
   choices still open go through the existing choice cards (ADR-061); what is still open after
   that is named in the panel.
8. **Chrome permission, one site at a time** (owner decision, 2026-12-30: "Ask once per site"). The
   icon click gives access to a tab only while it stays on that site, so a sign-in on another site
   ends it. A build that names `website` therefore lists `https://*/*` under
   `optional_host_permissions`, which gives access to nothing by itself. Where the candidate would
   have to click the icon, the panel says what the permission is for and how to take it back. Only
   their press on "Allow this site" makes Chrome ask, and only for `https://<host>/*` of the approved
   job's own stored website, never for the page in front, a sign-in site or all sites. A job stored
   on several websites is not asked about.
   - **Declined,** in the panel or in Chrome: the icon click works as before, and that site is not
     asked about again until the browser is closed.
   - **Use.** The extension reads a page of an allowed site by itself only after it has proven that
     the application in progress is approved for a job on that site. The candidate's own press on
     Inspect current tab also works there. Chrome does not tell the extension which kind of access it
     used, so that press cannot be told apart from one after an icon click.
   - **Taking it back.** Right-click the ApplyDash icon, choose Manage extension, and remove the site
     under Site access. Removing the extension removes every site.
   - Every other build lists no optional site, and store packaging refuses one.
9. **Sign-in.** The candidate signs in on the site. The panel says so, and offers Autofill once the
   form is open, by itself where Chrome allows the site (decision 8). Otherwise the candidate clicks
   the icon on that page and presses Use this employer page.
10. **Several pages.** When the candidate goes to the next page and the document stays loaded, the
    run fills that page too. When the site loads a new document, the run ends and the approval is
    used up: the candidate presses Apply again for the next page.
11. **Off unless named.** A build has to name `website` in
    `EXTENSION_APPLICATION_EXECUTION_PROVIDERS_JSON`. Store builds cannot. It expires 90 days after
    the build like the others.

Page text is untrusted: it is compared, shown and, for a question, sent to the existing answer
services as text. It never decides an address, an option that is not on the page, or a press.

## Consequences

- An allowed site stays allowed after the application ends, until the candidate takes it back.
- **Attaching a file may upload it at once.** Several systems send the file to themselves as soon as
  it is chosen, before the candidate submits. The tailored adapters do the same.
- The platform has to accept the new adapter id before a run can start: one line in the
  Applications service, so a Gateway release. No migration, contract or website change.
- An unknown page can still send data by a script of its own. The extension cannot prevent that, and
  gives it only what the candidate approved for that employer.
- Nobody checks who owns a website (ADR-069). A false page that was shared as a job, approved and
  opened by the candidate would receive the approved details, as if they had typed them.
- A form that names its questions badly is filled less. That is the intended failure.

## Not done, possible later

- A form on another host than the job's page, when it is not one of the four systems (for example an
  iCIMS form in a frame on an employer's site).
- Continuing after a full page load without another Apply.
- Dates split over several lists.
