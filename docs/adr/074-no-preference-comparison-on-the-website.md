# ADR-074: The website does not compare a job with the candidate's preferences

Status: Accepted by owner direction, 2026-12-31 ("start a thread to remove this", about the "Compare
with my preferences" button and its message "The comparison is temporarily unavailable.").

Changes what the website shows of the explainable matching delivered in D1-005. Section 9 of the
product architecture (matching and recommendation) still describes the longer-term system.

## Context

An open job offered "Compare with my preferences", which listed what matched, what conflicted and
what was unknown. For the owner it only answered that the comparison was unavailable. The matching
service accepts a fixed set of preference fields. The preferences have since gained relocation,
notice period and start date, and the service refuses preferences that hold any of them. From the
code, that is the likely reason; the live failure was not traced.

## Decision

1. **The comparison is gone from the website, with nothing in its place.** The button, its messages
   and its results are removed, and so is the website's own route for it.
2. **The home page no longer promises it.** The "Honest matching" card is removed.
3. **The backend stays as it is.** The matching service, the Gateway route, the contract and saved
   preferences are unchanged, and the fault above is not fixed. The internal `/d1-conformance` check
   still calls the Gateway route.

## Consequences

- A person judges a job from its own page. Search, saving and applying never used the comparison.
- Saved preferences are still used where they were before, such as application answers.
- Bringing a comparison back needs a new decision and the fault fixed first.
- No Gateway release is needed.
