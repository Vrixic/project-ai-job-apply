import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const staticRoot = new URL("../static/", import.meta.url);
const entrypoint = new URL("../entrypoints/popup.ts", import.meta.url);

describe("popup and side-panel source assurance", () => {
  it("says that sharing is not available, never which setting is missing", async () => {
    const source = await readFile(entrypoint, "utf8");
    for (const reason of ["api", "policy", "retention"])
      expect(source).toContain(`${reason}_configuration_required: NO_SHARING`);
    expect(source).toContain('NO_SHARING = "Sharing jobs is not available right now."');
  });

  it("provides semantic controls, live status, disclosures, and visible focus treatment", async () => {
    const [html, css] = await Promise.all([
      readFile(new URL("popup.html", staticRoot), "utf8"),
      readFile(new URL("popup.css", staticRoot), "utf8"),
    ]);

    expect(html).toContain('href="#main-content"');
    expect(html).toContain('id="main-content"');
    expect(html.match(/aria-live="polite"/gu)).toHaveLength(9);
    expect(html).toContain('role="status"');
    expect(html).toContain('id="queue-panel" class="disclosure');
    expect(html).toContain('id="contributions-panel" class="disclosure');
    expect(html).toContain('id="selection-summary"');
    expect(html).toContain('id="delivery-readiness"');
    expect(html).toContain('name="appeal-evidence"');
    expect(html).toContain('autocomplete="off"');
    expect(html).toContain('maxlength="2000"');
    expect(html).toContain('data-extension-surface="side-panel"');
    expect(html).toContain(">Share this job</button>");
    expect(html).not.toContain('id="save-private"');
    expect(html).not.toContain('id="contribution-consent"');
    expect(html).not.toMatch(/<(?:div|span)[^>]+onclick=/iu);
    expect(html).not.toContain("user-scalable=no");
    expect(css).toContain(":focus-visible");
    expect(css).toContain('button:active:not(:disabled, [aria-disabled="true"])');
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
    expect(css).toContain("min-width: 0");
    // Docked to the right at the window's full height; the browser decides the width.
    expect(css).toContain('html[data-extension-surface="side-panel"]');
    expect(css).toContain("min-height: 100vh");
    // Until the application is ready the panel shows only that it is preparing.
    expect(css).toContain(
      'html[data-application-state="preparing"] main > :not(#application-handoff)',
    );
    // From a press until its answer the panel shows only the working view, still if asked to be.
    expect(css).toContain(
      "html[data-application-working] main > :not(#application-handoff, dialog)",
    );
    expect(css).toMatch(/\.working-ring\s*\{\s*animation: none;/u);
    expect(css).not.toContain("28rem");
    expect(css).not.toContain("37.5rem");
    expect(css).not.toContain(".field-selection");
    expect(css).not.toContain("outline: none");
    expect(css).not.toContain("transition: all");
    expect(css).not.toMatch(/font-size:\s*(?:9|10|11)px/gu);
  });

  it("keeps disclosure keyboard focus inside the clipped card", async () => {
    const css = await readFile(new URL("popup.css", staticRoot), "utf8");
    expect(css).toMatch(
      /\.disclosure\s*>\s*summary:focus-visible\s*\{[^}]*outline-offset:\s*-4px;/u,
    );
    expect(css).toMatch(
      /button,\s*input,\s*textarea,\s*summary\s*\{\s*scroll-margin-block:\s*8px;/u,
    );
  });

  it("renders complete grounded field states with reversible expansion and dynamic selection", async () => {
    const source = await readFile(entrypoint, "utf8");
    expect(source).toContain("previewHeading.textContent = capture.title");
    expect(source).toContain('sourceDetails.id = "source-details"');
    expect(source).toContain(
      'body.textContent = value ?? options.unavailableMessage ?? "Not found on this page"',
    );
    expect(source).toContain('expandButton.setAttribute("aria-controls", valueId)');
    expect(source).toContain('expandButton.setAttribute("aria-expanded", "false")');
    expect(source).toContain("function updateSelectionSummary(): void");
    expect(source).toMatch(/appendField\(\s*jobGroup,\s*"Work type"/u);
  });

  it("fails the single public-add action closed and confirms destructive clearing", async () => {
    const source = await readFile(entrypoint, "utf8");
    expect(source).toContain("currentDelivery?.contribution.ready !== true");
    expect(source).toContain("This job cannot be shared yet.");
    expect(source).toContain('approvedFields: selectedFields(), intent: "contribute"');
    expect(source).not.toContain('intent: "private_save"');
    expect(source).not.toContain("consent.checked");
    expect(source).toContain("window.confirm(");
  });

  it("says in one line what is read, with every fact one press away", async () => {
    const html = await readFile(new URL("popup.html", staticRoot), "utf8");
    const privacy = html.slice(html.indexOf('<section class="privacy"'));
    const [line = "", facts = ""] = privacy.split("<details");
    expect(line).toContain("Reading a job or a form's questions never includes what you typed.");
    for (const fact of [
      "only after you click its icon there or press Read this page",
      "No raw page, browsing history, cookies, form values, tokens, or private notes are collected.",
      "whether the employer confirms that you submitted",
      "held in the extension's memory only",
      "can be sent to ApplyDash so that AI can suggest an answer; what you typed is not",
      "saved to your Profile only when you press Save",
    ])
      expect(facts).toContain(fact);
    // What only an application does is shown in a build that has them.
    expect(facts.match(/<li data-application-fact hidden>/gu)).toHaveLength(6);
  });

  it("puts applying before sharing", async () => {
    const html = await readFile(new URL("popup.html", staticRoot), "utf8");
    expect(html.indexOf('id="apply-start"')).toBeGreaterThan(0);
    expect(html.indexOf('id="apply-start"')).toBeLessThan(html.indexOf('id="share-start"'));
  });

  it("puts the sign-in row first, in the markup and so for the keyboard and a screen reader", async () => {
    const [html, css] = await Promise.all([
      readFile(new URL("popup.html", staticRoot), "utf8"),
      readFile(new URL("popup.css", staticRoot), "utf8"),
    ]);
    const main = html.slice(html.indexOf('<main id="main-content"'));
    expect(main).toMatch(/^<main[^>]*>\s*<section class="session-card"/u);
    const ids = [...main.matchAll(/<(?:button|h1|h2|input|summary)\b[^>]*>/gu)].map(([tag]) => tag);
    expect(ids[0]).toContain('id="login"');
    // No style moves another part before it.
    expect(css).not.toMatch(/(?:^|[\s;{])order:|(?:row|column|wrap)-reverse/u);
  });

  it("hides the sharing part while an application is open", async () => {
    const css = await readFile(new URL("popup.css", staticRoot), "utf8");
    expect(css).toMatch(
      /html\[data-application-open\]\s+main\s+> :is\(header, #apply-start, #share-start, #preview, #developer-options\) \{\s*display: none;/u,
    );
  });

  it("writes no em dash in the panel", async () => {
    const html = await readFile(new URL("popup.html", staticRoot), "utf8");
    expect(html).not.toContain("\u2014");
  });
});
