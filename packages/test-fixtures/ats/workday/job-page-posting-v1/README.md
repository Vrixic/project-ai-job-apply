# Workday job posting v1

This accepted package represents the reviewed `workday-job-posting-v1` public job page on a
`<tenant>.wd<N>.myworkdayjobs.com` candidate site, read on 2026-12-07 from one public Workday job
page the owner shared through the extension the same day.

[The HTML](workday-job-posting-v1.html) is the job area as the browser renders it. Workday draws
it in the browser, so the server's page holds none of it. Every `data-automation-id` marker on the
way to the reader's elements is kept in its observed nesting: `jobPostingHeader`, the
`jobDetailsMetadata` entries (`remoteType`, `locations`, `time`, `postedOn`, `requisitionId`) as
`dl`/`dt`/`dd`, and `jobPostingDescription` with its observed paragraph, heading and list layout.
Icons, the Apply link, the similar-jobs list, the site header and the sidebar are removed. The
page labels the role `Flex`.

[The JSON](workday-job-posting.json) is the page's JobPosting data with its observed keys, order
and shapes: a `Place` address with locality and country, a `PropertyValue` identifier holding the
requisition number, `TELECOMMUTE` as the location type, and a plain-text description without
markup.

All text and values are replaced with neutral content. Offline extension tests inject the JSON
into an ephemeral DOM to exercise the real inspector and detector, and separately read the HTML
alone. They pin that the page's own `Flex` label, which is not a known work mode, wins over the
structured `TELECOMMUTE`, and that the job search's split-view address shares the same posting.

The owner authorized the capture of this public page and on 2026-12-07 accepted the sanitized
content and the representative structure; both decisions are attributed to the same opaque
product-owner reviewer. Gitleaks `8.30.1` reported no findings. Presidio Analyzer `2.2.364` passed
after adjudication: its findings were HTML tag names, the placeholder requisition number, a
generic date and the `schema.org` context. Raw copies of the page existed only in the agent's
temporary folder and browser memory and were deleted the same day.

This acceptance does not cover custom domains, other Workday page variants, application pages,
provider activation, production or store distribution. It is not legal, privacy or security
sign-off (D4-011).
