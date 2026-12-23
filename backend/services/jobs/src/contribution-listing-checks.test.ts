import { describe, expect, it } from "vitest";
import { findListingRejection } from "./contribution-listing-checks.js";

const now = new Date("2026-12-23T12:00:00.000Z");
const listing = {
  companyName: "Synthetic Company",
  title: "Software Engineer",
  locations: ["Remote - US"],
  description: "A generated synthetic description.",
};

describe("findListingRejection (ADR-066 decision 1)", () => {
  it("passes a complete, open listing", () => {
    expect(findListingRejection(listing, now)).toBeNull();
    expect(
      findListingRejection({ ...listing, companyName: "Stealth Monitoring Inc." }, now),
    ).toBeNull();
    expect(
      findListingRejection({ ...listing, validThrough: new Date("2026-12-24T00:00:00Z") }, now),
    ).toBeNull();
  });

  it("rejects a listing that hides its employer or lacks a required detail", () => {
    for (const change of [
      { companyName: "Confidential" },
      { companyName: " **CONFIDENTIAL  Company** " },
      { companyName: "N/A" },
      { companyName: "-" },
      { title: " " },
      { description: "..." },
      { locations: [] },
      { locations: [" "] },
    ])
      expect(findListingRejection({ ...listing, ...change }, now)).toBe("required_details_missing");
  });

  it("rejects a listing past its own closing date", () => {
    expect(findListingRejection({ ...listing, validThrough: now }, now)).toBe(
      "provider_posting_closed",
    );
  });
});
