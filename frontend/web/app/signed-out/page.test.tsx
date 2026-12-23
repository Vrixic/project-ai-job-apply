import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import SignedOutPage from "./page";

afterEach(() => vi.unstubAllGlobals());
it("distinguishes accepted cleanup from completed disposal", async () => {
  vi.stubGlobal("React", React);
  const html = renderToStaticMarkup(
    await SignedOutPage({ searchParams: Promise.resolve({ cleanup: "requested" }) }),
  );
  expect(html).toContain("This may still be in progress");
  expect(html).toContain("does not delete files you downloaded");
  expect(html).not.toContain("deleted successfully");
});
it("shows uncertainty for missing or unexpected status without reflecting query values", async () => {
  vi.stubGlobal("React", React);
  const html = renderToStaticMarkup(
    await SignedOutPage({ searchParams: Promise.resolve({ cleanup: "secret-query-value" }) }),
  );
  expect(html).toContain(
    "could not confirm that your temporary application documents were deleted",
  );
  expect(html).not.toContain("secret-query-value");
});
it("says the session expired, and nothing else a query could put there", async () => {
  vi.stubGlobal("React", React);
  const expired = renderToStaticMarkup(
    await SignedOutPage({
      searchParams: Promise.resolve({ cleanup: "requested", reason: "session_expired" }),
    }),
  );
  expect(expired).toContain("Your session expired, so you were signed out");
  expect(expired).toContain('href="/auth/login"');
  const other = renderToStaticMarkup(
    await SignedOutPage({ searchParams: Promise.resolve({ reason: "<b>secret-reason</b>" }) }),
  );
  expect(other).not.toContain("session expired");
  expect(other).not.toContain("secret-reason");
});
