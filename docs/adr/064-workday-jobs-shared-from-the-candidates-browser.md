# ADR-064: Workday jobs shared from the candidate's browser, published on a person's check

Status: Accepted by the owner's direction 2026-12-03; not built
Date: 2026-12-03

## Context

The extension's **Inspect current tab** reads a public job page and lets the candidate share it.
The owner directed on 2026-12-03 that it work on every job site the product supports. It works on
Greenhouse, Lever and Ashby. It does not work on Workday, the fourth supported provider (ADR-063).

Two things stand in the way.

1. **The share route does not know Workday.** The page reader, the contribution contract, the
   capability policies, the Jobs constraints and the Terraform lists name three providers and five
   exact hosts. A Workday employer has its own host under `myworkdayjobs.com`, so an exact host
   list cannot name them.
2. **A shared job is published only on the server's own re-read.** ADR-028 decision 7 and ADR-054
   rule 1 require independent provider evidence: the ingestion worker fetches the posting from the
   provider and compares it. ADR-063's amendment added a Workday source for that. On 2026-12-02 and
   2026-12-03 a registered Workday source was run in development. Workday's host is behind
   Cloudflare and answered every request from our AWS addresses with HTTP 429; the same request from
   a home address was refused only sometimes. The rule that a throttled provider is never worked
   around (ADR-063 amendment, decision 2) stands. So for Workday the server's re-read cannot be
   relied on, for ingestion or for checking a shared job.

The candidate's own browser can read the page, because the candidate is looking at it. What is
missing is a check that does not depend on the contributor's word.

## Decisions

1. **Inspect current tab reads Workday job pages.** Provider `workday`, page variant
   `workday-job-posting-v1`, on any host matching the Workday host rule already used by ingestion
   and the Apply link (`<tenant>[.wd<n>].myworkdayjobs.com`). Only a posting page is read; an
   application page (`/apply/...`) is not a job page. Capture still needs the candidate to press the
   button and still uses `activeTab` only, so the extension asks for no new permission.
2. **One identity for a Workday posting everywhere.** The shared source URL is the posting's
   canonical address `https://<host>/<site>/job/<posting>`: the language prefix and the location
   segments are dropped, as they are not part of the posting's identity. The catalog tenant is
   `<tenant>/<site>` and the external id is the posting segment, exactly as the ingestion adapter
   and the Apply link define them, so a shared job and an ingested job for the same posting are the
   same catalog job.
3. **Workday hosts are matched by rule, not by list.** Every layer that lists exact hosts (detector
   policy, development and signed capability policy, contract, Jobs constraints, configuration,
   Terraform) gains one switch for the Workday host rule beside its list. The five exact hosts and
   their switches are unchanged. EU Lever stays as it is: present in code, off by configuration.
   Employers' own domains remain unsupported for every provider.
4. **For Workday, the independent check is a person, not a fetch.** This is the one exception to
   ADR-028 decision 7 and ADR-054 rule 1, and it applies only to providers declared as not readable
   from the server. Workday is the only one.
   - The processing worker does not call the provider for such a contribution. It records the
     verification as `origin = contributed_page`: the normalized contributed fields and their
     digest, with provenance `explicit_ugc`.
   - A human reviewer holding the initial-review role opens the shared address in their own browser,
     compares it with the contributed fields shown to them, and accepts with the reason
     `reviewer_checked_public_page`. That decision is bound to the evidence digest and expires after
     24 hours like every other acceptance.
   - The reviewer must not be the contributor. Development alone may allow it through an explicit
     switch, so the owner can test without a second person; the decision then records that it was a
     self-check.
   - The automated reviewer (ADR-054) never accepts such a contribution. Its authority stays tied to
     a server fetch, so a `contributed_page` verification always waits for a person.
   - Reject, take-down and appeal are unchanged.
5. **What is published says where it came from.** The catalog source for such a job has provenance
   `explicit_ugc`, never `permitted_api`. It cannot overwrite a `permitted_api` observation of the
   same posting; if a registered source later reads that posting, the provider's observation wins.
   Without a server fetch nothing refreshes the job, so it is not extended: it expires on the
   existing schedule unless it is shared and checked again.
6. **The stored record shows which kind of check it was.** The verification row carries its origin
   (`independent_provider_fetch` or `contributed_page`). Existing rows are provider fetches. Trust's
   acceptance, the publication join and the reviewer's evidence view read the origin, so the two
   kinds can never be confused.
7. **Still off by default.** Workday sharing is a separate switch in the extension build, the
   capability policy and the server configuration, off unless a person turns it on. Turning it on in
   any environment other than development needs the legal approval already listed for Workday
   (D4-011) and a decision that reading a Workday job page the candidate has open is acceptable for
   that release.

## What this replaces

- ADR-063 amendment, decision 6 ("Not built: contributing or privately saving a Workday job from
  its page"). Contribution is now to be built. Private save of a Workday page is still not built.
- ADR-063 amendment, decision 5 is unchanged, but its premise is now known: a registered Workday
  source does not work from our AWS addresses. The adapter stays, off, for an employer whose host
  answers.

## Consequences

- A Workday job reaches the catalog only as fast as a person reviews it. That is acceptable for the
  owner's own use and for a small number of shares; it does not scale to a public release without
  either more reviewers or an agreement under which Workday's endpoint can be read.
- A contributor can forge the fields of a page they claim to have open. The person's check of the
  live address is the control, together with the host rule, the consent binding and the existing
  abuse and take-down paths. The published job links to the employer's own page, where the
  candidate applies.
- The contract's capability policy gains a field, so a signed policy issued before this change does
  not carry the Workday switch and Workday sharing stays off under it. Signed policies in
  circulation keep working for the three existing providers.
- Jobs needs one forward-only migration (provider and variant constraints, the origin column, the
  development lease pin), with the restore manifest updated in the same change.

## Order of work

1. This record.
2. Contract and shared types: provider, variant, host rule, verification origin, acceptance reason.
3. Jobs: migration, intake, processing, publication. Trust: origin-aware acceptance and the
   automated reviewer's refusal.
4. Gateway and configuration, then Terraform lists.
5. Extension: Workday page reader and detector, with fixtures.
6. Reviewer view of the contributed fields with the address to open.

## What is left for people

- The shape of a real Workday job page as the reader sees it has to be captured and accepted as a
  sanitized fixture (ADR-021) before the detector is turned on.
- D4-011: legal approval for Workday, which now also covers reading a job page the candidate has
  open.
- A reviewer other than the contributor for every Workday share outside development.

## Amendment, 2026-12-29: an employer's own careers page in front of Workday

Many employers show their Workday postings on a careers site of their own, for example
`careers.blizzard.com`. The owner directed on 2026-12-29 that such a page can be shared. This changes
only the last sentence of decision 3, and only for Workday.

1. **The page is shared as the Workday posting behind it.** The shared address, provider and external
   id are the Workday posting's, so it is the same catalog job as one shared from Workday itself, and
   the existing duplicate check applies. The employer's own domain is never sent or stored. The
   preview shows the Workday address before the candidate shares it.
2. **The match must be exact.** The page's `JobPosting` data must name a requisition and describe the
   posting in the address or on screen, and the page must give exactly one Workday posting whose
   address ends with that requisition. Anything else is refused; nothing is guessed.
3. **Nothing new is allowed.** It needs the Workday switch, the candidate's press of the button and
   `activeTab`. The extension asks for no new permission, opens no other page, and the server, its
   contract and its checks are unchanged.
4. **What this does not prove.** The text comes from the employer page, not from Workday, and we do
   not check who owns that page. A dishonest page could put its own words beside a real Workday
   address. That is the same trust as any contributed Workday page: the AI review is told it is not
   confirmed, the job is labelled so, and Apply opens the real Workday posting.

Other providers' postings on an employer's own domain, and careers sites with no Workday posting
behind them, are covered by [ADR-069](069-jobs-shared-from-any-website.md).
