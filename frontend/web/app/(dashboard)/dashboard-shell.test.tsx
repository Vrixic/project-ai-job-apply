import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

let pathname = "/jobs";
vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useSearchParams: () => new URLSearchParams(),
}));

it.each([
  ["/jobs", "Jobs"],
  ["/inbox", "Inbox"],
  ["/resume", "Resume"],
  ["/profile", "Profile"],
  ["/settings", "Settings"],
])("gives %s one main area and one main heading to skip to", async (path, name) => {
  vi.stubGlobal("React", React);
  pathname = path;
  const { DashboardShell } = await import("./dashboard-shell");
  const html = renderToStaticMarkup(<DashboardShell brandName="ApplyDash">page</DashboardShell>);
  expect(html.match(/<main/g)).toHaveLength(1);
  expect(html.match(/<h1[^>]*>([^<]*)<\/h1>/)?.[1]).toBe(name);
  expect(html.match(/<h1/g)).toHaveLength(1);
  expect(html).toContain('href="#content"');
  expect(html).toContain('id="content"');
  expect(html.indexOf("skip-link")).toBeLessThan(html.indexOf("<nav"));
});
