# ADR-069: Jobs can be shared from any public website

Status: accepted, 2026-12-29 (owner-directed). Released to AWS development 2026-12-29 and proven live; off by default.

## Context

The extension could share a job only from Greenhouse, Lever, Ashby and Workday, or from a careers page
in front of Workday (ADR-064 amendment). Many employers use other systems or their own pages. The
owner directed on 2026-12-29: keep the tailored readers for the well-known sites, and add one general
reader for every other website.

## Decision

1. **One general reader, after the tailored ones.** A page on a tailored provider's host still uses
   that provider's reader. A careers page that names exactly one Workday posting is still shared as
   that posting. Everything else goes to the general reader.
2. **What it reads.** The page's schema.org `JobPosting` data first, then the visible page. Page data
   is used only when it describes the posting in the address or on screen. A page with several
   postings, a page that is not a posting, and a posting the page says is closed or expired are
   refused. Hidden text, forms, menus and scripts are left out.
3. **Nothing is guessed.** The employer's name comes from the page data, or from the page when it
   agrees with the site's address. A job without an employer, a location or a description cannot be
   shared, and the panel says which one is missing.
4. **Recorded as provider `other`.** Page variant `job-posting-page-v1`, policy switch `any-website`.
   The address is the posting's identity: https, a public host name, no tracking. Only query names
   that identify a posting are kept. The extension and the server use the same rule
   (`@ai-job-apply/api-contracts/website-job-url`), and any other form is refused.
5. **The server never opens the address.** Fetching addresses users supply would let them point our
   servers anywhere. The job is recorded as the contributed page, exactly as for Workday: code checks
   first, the AI review decides (ADR-066), a failed review never accepts, and a published job is
   labelled as shared by a user and not confirmed with the employer. The AI is given the site's host
   name and told to reject a site that does not fit the employer it names.
6. **Some sites are refused.** Job boards that republish postings (LinkedIn, Indeed, Glassdoor and
   similar), social networks, link shorteners, and form or document hosts. The page is not the
   employer's, or the address does not say who is behind it. The owner may change this list.
7. **Off unless named.** The server, the signed policy and the extension build must each name it.
   Older policies and builds stay valid and leave it off. The extension asks for no new permission: it
   reads a page only when the candidate presses the button on it.

## Consequences

- The same job shared from two addresses is caught by the existing duplicate check on employer, title,
  place and text, not by its address.
- We do not check who owns a website. A convincing fake careers page is stopped only by the AI review
  and by three scam reports (ADR-066).
- A site that shows a posting only inside a frame from another site, or without an employer or a
  location, cannot be shared from that page.
- Jobs migration 0033 is needed before the Gateway and D2 releases that name `other`.

## Amendment (2026-12-30): a place under the title without a label

Some sites show the place only as a short line under the title. It is now read when it is one of the first
six short lines after the title and every part of it is a known country, a place in a state of the United
States or in a known country, or says remote or hybrid. Any other line is ignored and the location stays
missing, as before.

## Amendment (2026-12-31): several places

A posting can name many places, and a list of them is longer than one place may be. The reader now
returns each place on its own, and a share sends them one by one, up to the 20 a job can have. Beyond
that, neighbors share an entry, so none is left out.

- Under the title, a line of any length counts, and several lines one after another, as long as every
  part is a known place. States, Canadian provinces and "Remote - Texas" count as well. A country
  before its city ("Spain, Barcelona") counts only where the page's own markup calls it an office or
  location. A city with no state, province or country stays missing, as do job titles and team names.
- "Austin, TX, Denver, CO" is divided only when it can be done one way; otherwise it stays as written.
- Page data that names several places gives all of them, not the first. When the line under the title
  names only other countries than the data does, the line wins: some sites put their head office in the
  data of every posting.
- A missing value is described as one we could not read, because the page may well show it.
