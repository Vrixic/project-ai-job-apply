import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import ExtensionSupportPage, { metadata } from "./page.js";

beforeAll(() => vi.stubGlobal("React", React));
afterAll(() => vi.unstubAllGlobals());

describe("extension support page", () => {
  it("explains how to add a job with the buttons the extension has", () => {
    const markup = renderToStaticMarkup(<ExtensionSupportPage />);
    expect(markup).toContain("Inspect current tab");
    expect(markup).toContain("Add job to shared database");
    expect(markup).not.toMatch(/development|diagnostic|acknowledgement|provider/iu);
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
    expect(metadata.description).toContain("How to add a job");
  });
});
