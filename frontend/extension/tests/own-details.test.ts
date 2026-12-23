import { describe, expect, it } from "vitest";
import { asksOwnName, asksToday, localToday } from "../lib/own-details";

describe("the candidate's own name and today's date", () => {
  it.each([
    "Please enter your name:",
    "Name",
    "Full Legal Name (required)",
    "Type your full name here",
    "Applicant's name",
  ])("a name: %s", (label) => expect(asksOwnName(label)).toBe(true));
  it.each([
    "Signature",
    "Please sign your name",
    "Type your name to sign electronically",
    "Name of your manager",
    "Company name",
    "First name",
    "If yes, please enter the name of your relative",
  ])("not a name: %s", (label) => expect(asksOwnName(label)).toBe(false));
  it.each(["Please enter today's date:", "Today\u2019s Date (MM/DD/YYYY)", "Current date"])(
    "today: %s",
    (label) => expect(asksToday(label)).toBe(true),
  );
  it.each(["Date", "Start date", "Date signed", "Date of birth", "Earliest available date"])(
    "not today: %s",
    (label) => expect(asksToday(label)).toBe(false),
  );
  it("is the date where the candidate is, not in UTC", () => {
    expect(localToday(new Date(2026, 0, 5, 23, 59))).toBe("2026-01-05");
  });
});
