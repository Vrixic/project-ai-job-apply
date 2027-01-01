import { describe, expect, it } from "vitest";
import {
  activeFilters,
  appendJobSearchPage,
  buildJobSearchRequest,
  jobSearchFailureAction,
  noJobsMatch,
} from "./job-search-state";

const fields = {
  query: "  distributed systems  ",
  company: " Example Corp ",
  location: " New York, NY ",
  workModes: [],
  sort: "relevance" as const,
};

describe("job search browser state", () => {
  it("builds a bounded request from only supported fields", () => {
    expect(buildJobSearchRequest(fields)).toEqual({
      query: "distributed systems",
      filters: {
        company: "Example Corp",
        location: "New York, NY",
      },
      sort: "relevance",
      include: ["workModes"],
      pageSize: 10,
    });
  });

  it("asks for jobs that offer any of the chosen ways of working, and says it back", () => {
    const chosen = { ...fields, query: "", workModes: ["remote", "on_site"] as const };
    expect(buildJobSearchRequest(chosen).filters).toEqual({
      company: "Example Corp",
      location: "New York, NY",
      workModes: ["remote", "on_site"],
    });
    expect(noJobsMatch(chosen)).toContain("that say “Remote” or “In person”");
  });

  it("names every filter that is on and takes out only the one asked for", () => {
    const chosen = { ...fields, workModes: ["remote", "hybrid"] as const };
    const active = activeFilters(chosen);
    expect(active.map(({ value }) => value)).toEqual([
      "Example Corp",
      "New York, NY",
      "Remote",
      "Hybrid",
    ]);
    expect(active[0]?.remove(chosen)).toEqual({ ...chosen, company: "" });
    expect(active[2]?.remove(chosen)).toEqual({ ...chosen, workModes: ["hybrid"] });
  });

  it("omits blank optional values and carries only an opaque cursor for the next page", () => {
    expect(
      buildJobSearchRequest(
        {
          query: " ",
          company: "",
          location: "",
          workModes: [],
          sort: "added",
        },
        "opaque-cursor",
      ),
    ).toEqual({
      sort: "added",
      include: ["workModes"],
      pageSize: 10,
      cursor: "opaque-cursor",
    });
  });

  it("goes on with an older platform's list in the words that made its cursor", () => {
    expect(
      buildJobSearchRequest(
        { query: "", company: "", location: "", workModes: [], sort: "added" },
        "opaque-cursor",
        true,
      ),
    ).toEqual({ sort: "freshness", pageSize: 10, cursor: "opaque-cursor" });
  });

  it("appends a stable page without duplicating an existing job", () => {
    const first = {
      id: "019c0000-0000-7000-8000-000000000001",
      company: {
        id: "019c0000-0000-7000-8000-000000000010",
        name: "Example",
      },
      title: "Engineer",
      locations: ["Remote"],
      status: "active" as const,
      firstObservedAt: "2026-08-01T00:00:00.000Z",
      lastVerifiedAt: "2026-08-12T00:00:00.000Z",
      expiresAt: "2026-09-01T00:00:00.000Z",
    };
    const second = { ...first, id: "019c0000-0000-7000-8000-000000000002" };

    expect(appendJobSearchPage([first], { items: [first, second] })).toEqual([first, second]);
  });

  it("restarts only a changed-catalog continuation and treats other failures as errors", () => {
    expect(jobSearchFailureAction(409, "job_search_catalog_changed", true)).toBe("restart");
    expect(jobSearchFailureAction(409, "job_search_catalog_changed", false)).toBe("error");
    expect(jobSearchFailureAction(401, "authentication_required", true)).toBe("error");
    expect(jobSearchFailureAction(413, "payload_too_large", true)).toBe("error");
    expect(jobSearchFailureAction(400, "invalid_request", true)).toBe("error");
  });
});
