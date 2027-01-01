import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import ExtensionSupportPage, { metadata } from "./page.js";

beforeAll(() => vi.stubGlobal("React", React));
afterAll(() => vi.unstubAllGlobals());

describe("extension support page", () => {
  it("explains how to add a job with the buttons the extension has", () => {
    const markup = renderToStaticMarkup(<ExtensionSupportPage />);
    expect(markup).toContain("Read this page");
    expect(markup).toContain("Share this job");
    expect(markup).not.toMatch(/inspect|shared database/iu);
    expect(markup).not.toMatch(/development|diagnostic|acknowledgement|provider/iu);
  });

  it("explains how to fill in a form, where it works and that nothing happens without a press", () => {
    const markup = renderToStaticMarkup(<ExtensionSupportPage />);
    expect(markup).toContain("Fill only, I will submit");
    expect(markup).toContain("Fill and submit my application");
    expect(markup).toContain("Filling works in Chrome on a computer, not on a phone.");
    expect(markup).toContain(
      "Nothing is filled in or sent until you press one of those two buttons.",
    );
  });

  it("never solicits secrets or misstates the page as monitored support", () => {
    const markup = renderToStaticMarkup(<ExtensionSupportPage />);
    expect(markup).toContain(
      "Never send anyone your passwords, access tokens or private documents",
    );
    expect(markup).not.toMatch(/mailto:|tel:|https?:\/\//u);
    expect(markup).not.toContain("Contact support");
    expect(markup).not.toMatch(/[—–]/u);
  });

  it("never directs end users to development diagnostics or invents a support channel", () => {
    const markup = renderToStaticMarkup(<ExtensionSupportPage />);
    for (const diagnostic of [
      "Your shared jobs",
      "Delivery queue",
      "Retry stopped",
      "Refresh processing",
      "Refresh Trust",
    ]) {
      expect(markup).not.toContain(diagnostic);
    }
    expect(markup).not.toContain("Recent contributions");
    expect(markup).not.toContain("Choose Refresh to");
  });

  it("has route-specific metadata", () => {
    expect(metadata.title).toContain("Extension help");
    expect(metadata.description).toContain("fill in an application form");
  });
});
