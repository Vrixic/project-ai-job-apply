# ADR-070: Autofill for a form behind an employer's own page

Status: Accepted by the owner, 2026-12-29. The owner filled a real Stripe form with it on 2026-12-30.
Amended 2026-12-30: the panel goes to the form by itself (see "Amendment" below).

Amends [ADR-045](045-manual-approved-application-handoff.md) (which page belongs to an application),
[ADR-053](053-candidate-approved-submission-greenhouse-and-ashby.md) (confirmation of an embedded
Greenhouse form) and [ADR-069](069-jobs-shared-from-any-website.md).

## Context

A job shared from an employer's own website is stored under that website's address. Autofill is
offered only when the tab is on Greenhouse, Ashby, Lever or Workday and that address is the job's
own, so such a job gets no Autofill even when its form is on one of those four systems.

Read on public pages on 2026-12-29, nothing submitted:

| Page | What it holds |
|---|---|
| `stripe.com/careers/listing/ai-engineer/8144196` | No form and no Greenhouse address, only a link to Stripe's own apply page |
| `stripe.com/careers/apply/ai-engineer/8144196` | One iframe: `job-boards.greenhouse.io/embed/job_app?for=stripe&token=8144196` |
| That Greenhouse address, opened as the top page | The form, without a redirect. Tab title "Job Application for AI Engineer at Stripe" |
| `job-boards.greenhouse.io/stripe/jobs/8144196` | Redirects back to stripe.com |
| `sentry.io/careers/<id>/` | Links to one Ashby form, `jobs.ashbyhq.com/sentry/<id>/application`, with the same id |
| That Ashby address | Names the title and "Sentry" |

## Decision

1. **The extension finds the form on the candidate's screen when they apply.** It is not collected
   when the job is shared. A shared form address would be one user's word deciding where every other
   candidate's application goes, would go stale, and would miss jobs already shared and pages like
   Stripe's listing, which do not hold it.
2. **The employer page is read only with the candidate's icon click.** No new permission. The click
   gives access to that tab for as long as it stays on that site, so moving from Stripe's listing to
   its apply page needs no second click. The page read is the job's stored address, or a page on
   exactly the same host whose address carries the same posting id.
3. **Exactly one form, or none.** The extension looks at the addresses of the page's iframes and
   links, and keeps those an existing adapter recognizes. The same posting named several times is
   one. No posting, or two different ones, is refused. It never chooses between two. A link to a
   Lever or Workday posting counts as that posting's form, since the form is always under it.
4. **Three proofs that it is the same job. All must hold, or Autofill is not offered.**
   - Id: the form's posting id stands as a whole word in the job's stored address (for Workday, its
     requisition id). An id shorter than five characters proves nothing and is refused.
   - Title: the form page's title equals the stored job's title, ignoring case, spacing and
     punctuation (but "C", "C++" and "C#" differ). It is read from the tab title in the shape each
     system writes it, and for Workday from a heading. A page in another shape or language is refused.
   - Employer: the employer the form page names, or its account name in the address, equals the
     stored job's employer, ignoring case, punctuation and endings such as "Inc".

   The id is checked on the employer page. Title and employer are checked on the form page itself,
   before anything is filled.
5. **The form opens as the top page, on the candidate's press.** The panel names the system,
   employer and title and offers "Open the application form". The extension builds the address from
   the parts the adapter recognized, never from the page's own text, and opens it in the same tab.
   The iframe is never filled. The candidate then uses Fill as today.
6. **The approved attempt is bound to that one form.** The extension keeps a short record:
   application, job, signed-in account, stored job address, system, employer account and posting id.
   It is held for the browser session only, for at most as long as the pending Apply (10 minutes to
   open the form), and is dropped at sign-out, Clear or another Apply. Once the form page is
   selected, the record becomes part of the selection. Every check that today asks "is this the
   job's page?" (selection, resume transfer, before dispatch, before each field and before submit)
   accepts the form page only if that record still matches the job read again from the platform and
   the proofs of decision 4 still hold. A job stored on one of the four systems keeps today's rule.
7. **Nothing is stored on the platform.** No contract, migration, Gateway or AWS change, and no
   change to the website. Only a new extension build is needed.
8. **Duplicate submission.** Unchanged: one live application per job, one open attempt, one press of
   submit. The confirmation page of an embedded Greenhouse form
   (`/embed/job_app/confirmation` with the same employer and posting) is added, so a submission
   there is recorded like any other.

## Amendment, 2026-12-30: the panel goes to the form by itself

The owner tried it on a real Stripe job and asked that pressing the employer's Apply button and
opening the form should not be the candidate's work. This replaces "on the candidate's press" in
decision 5. After the icon click on the employer's page the extension now does both:

1. **From the job's page to the employer's apply page.** If the job's stored page holds no form, the
   extension follows its "Apply" link in the same tab. It must be a link whose words start with
   "Apply", on exactly the same host, whose address carries every id of the job's stored address, and
   the only such page. The approval is checked first. Anything else is left to the candidate.
2. **To the form.** The one form found under decisions 3 and 4 opens by itself.

- **A button that is not a link is never pressed.** On some sites it sends an application at once.
  The panel asks the candidate to press it.
- **Each step happens once for one pending Apply.** A candidate who goes back stays there, and "Open
  the application form" is offered as before.
- The proofs, the approval checks and the choice between filling for review and submitting are
  unchanged. Nothing is filled until the candidate presses Fill.
- **Fill can be pressed early.** The Fill buttons stay on screen before the form is in front. Pressed
  then, "Fill for my review" is kept for up to five minutes and starts once the form is open and
  proven. "Fill and submit" is not: the panel goes to the form and asks for the press again, so a
  submission never starts by itself.

**2026-12-31:** a link that says "Submit Resume" or "Submit your CV" (Apple) is followed as an "Apply"
link is, under the same checks (owner decision). Such words can also send a stored resume, so its
address must have `apply` or `application` as one of its path parts. "Submit application" is not
followed.

## What this does not do

- A site whose address does not carry the form's posting id is refused, even if the title matches.
  The candidate applies by hand, as today.
- The platform does not know which form was filled. If the same posting is in the catalog as two
  jobs and the existing duplicate check on sharing missed it, a candidate could apply twice. Closing
  that needs the form's identity stored with the attempt, which is a contract and a migration.
- We still do not check who owns a website (ADR-069). A fake page can only lead to a real form that
  carries the same id, title and employer as the job the candidate approved.
- Forms on other systems, such as Apple's, stay manual. Superseded by
  [ADR-071](071-autofill-on-any-website.md).

## Alternative considered

**Collect the form address when the job is shared.** Apply could then open the form directly, which
saves the icon click and one press. It needs a contract change, a Jobs migration, a Gateway and an
AWS release, and a review of an address one user supplies for everyone. It can be added later on top
of the same proofs.

## Order of work

1. The rules on their own: finding the one form, the three proofs, building the address. Tests: wrong
   job, two forms, lookalike hosts, no id.
2. The binding through selection, transfer and executor, and the embedded confirmation page. Tests:
   another job's form, a changed job, a second run on an open attempt, one submit.
3. The panel: read the page, show what was found, open the form, say why it was refused. Tests on
   synthetic Stripe and Sentry style pages.

All tests use synthetic pages. A fill on a real Stripe or Sentry form is the owner's to try.
