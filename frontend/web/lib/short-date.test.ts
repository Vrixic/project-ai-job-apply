import { describe, expect, it } from "vitest";
import { fullDate, shortDate } from "./short-date";

const now = new Date(2027, 0, 1, 12);

describe("shortDate", () => {
  it("leaves the year out when the date is recent, across New Year too", () => {
    expect(shortDate(new Date(2026, 11, 30, 12).toISOString(), now)).toBe("Dec 30");
    expect(shortDate(new Date(2027, 0, 1, 9).toISOString(), now)).toBe("Jan 1");
  });
  it("names the year of an older date, and always in full", () => {
    const old = new Date(2026, 1, 3, 12).toISOString();
    expect(shortDate(old, now)).toBe("Feb 3, 2026");
    expect(fullDate(old)).toBe("February 3, 2026");
  });
});
