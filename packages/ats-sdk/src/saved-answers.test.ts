import { describe, expect, it } from "vitest";
import type { FormField } from "./form-model.js";
import { mapFormFields } from "./mapping.js";
import { buildFillPlan, type PacketValue } from "./plan.js";
import { listedForms } from "./saved-answers.js";

const field = (label: string, extra: Partial<FormField> = {}): FormField =>
  ({
    ref: "f0",
    name: "q",
    label,
    type: "text",
    required: true,
    options: [],
    ...extra,
  }) as FormField;
const packet = (values: Record<string, string>): PacketValue[] =>
  Object.entries(values).map(([fieldKey, value]) => ({ fieldKey, value, needsUserAction: false }));
const answer = (label: string, values: Record<string, string>) => {
  const [action] = buildFillPlan(
    { fields: [field(label)], challengePresent: false },
    packet(values),
    { resume: false, coverLetter: false },
  ).actions;
  return action?.kind === "fill" ? action.value : undefined;
};

describe("city and state", () => {
  const ASK = "If located in the US, in what city and state do you reside?";
  const home = { "contact.address.city": "Austin", "contact.address.region": "TX" };
  it("is the saved home in the United States", () => {
    expect(answer(ASK, { ...home, "contact.address.country": "US" })).toBe("Austin, Texas");
  });
  it("is left for a home elsewhere, or a part that is not saved", () => {
    expect(
      answer(ASK, {
        "contact.address.city": "Toronto",
        "contact.address.region": "Ontario",
        "contact.address.country": "CA",
      }),
    ).toBeUndefined();
    expect(answer(ASK, home)).toBeUndefined();
  });
});

describe("current or previous job", () => {
  const COMPANY = "Who is your current or previous employer?";
  const TITLE = "What is your current or previous job title?";
  const job = (n: number, company: string, title: string, end?: string) => ({
    [`history.work.${n}.company`]: company,
    [`history.work.${n}.title`]: title,
    ...(end ? { [`history.work.${n}.end_date`]: end } : {}),
  });
  it("is the current job", () => {
    const values = { ...job(1, "Old Co", "Intern", "2025-01-01"), ...job(2, "Now Co", "Engineer") };
    expect([answer(COMPANY, values), answer(TITLE, values)]).toEqual(["Now Co", "Engineer"]);
  });
  it("is the one that ended last without a current job, and none when that is a tie", () => {
    const last = {
      ...job(1, "Old Co", "Intern", "2022-01-01"),
      ...job(2, "Last Co", "Engineer", "2026-01-01"),
    };
    expect([answer(COMPANY, last), answer(TITLE, last)]).toEqual(["Last Co", "Engineer"]);
    const tie = { ...job(1, "A", "X", "2026-01-01"), ...job(2, "B", "Y", "2026-01-01") };
    expect(answer(COMPANY, tie)).toBeUndefined();
  });
  it("does not answer another question about that employer", () => {
    const values = job(1, "Now Co", "Engineer");
    expect(answer("Why did you leave your current or previous employer?", values)).toBeUndefined();
    expect(answer("Previous employer", values)).toBeUndefined();
  });
});

describe("the country of a phone number", () => {
  const list = (ref: string, label: string) => field(label, { ref, type: "unknown" });
  const RESIDENCE = "Please select the country where you currently reside.";
  const keys = (fields: FormField[]) =>
    mapFormFields({ fields, challengePresent: false }).map((mapping) => mapping.fieldKey);
  it("does not stop the question about where the candidate lives", () => {
    expect(
      keys([
        list("f0", "Country"),
        list("f1", "Search"),
        field("Phone", { ref: "f2" }),
        list("f3", RESIDENCE),
      ]),
    ).toEqual([null, null, "contact.phone", "contact.address.country"]);
  });
  it("is the only one told apart: two real country questions stay ambiguous", () => {
    expect(
      keys([list("f0", "Country"), field("Email", { ref: "f1" }), list("f2", RESIDENCE)]),
    ).toEqual([null, "contact.email", null]);
  });
});

describe("listedForms", () => {
  it("names the same country only", () => {
    expect(listedForms("contact.address.country", "GB")).toEqual(
      expect.arrayContaining(["GB", "United Kingdom", "UK"]),
    );
    expect(listedForms("contact.address.country", "GB")).not.toContain("England");
    expect(listedForms("contact.address.country", "United States")).toContain("US");
  });
  it("changes no other answer", () => {
    expect(listedForms("education.school", "US")).toEqual(["US"]);
    expect(listedForms("demographic.gender", "Another gender identity")).toEqual([
      "Another gender identity",
    ]);
  });
});
