import { describe, expect, it } from "vitest";
import type { FormField } from "./form-model.js";
import { buildFillPlan, mayAskAi, type PacketValue } from "./plan.js";
import { jobCountries } from "./work-country.js";

const US = "authorization.us_authorized";
const SPONSORSHIP = "authorization.sponsorship_required";

const field = (label: string, type: FormField["type"] = "radio"): FormField => ({
  ref: "f0",
  label,
  name: "question_1",
  type,
  required: true,
  options: type === "radio" || type === "select" ? ["Yes", "No"] : [],
});
const packet = (
  values: Record<string, PacketValue["value"]>,
  locations: string[] = [],
): PacketValue[] =>
  Object.entries({ ...values, ...(locations.length ? { "job.locations": locations } : {}) }).map(
    ([fieldKey, value]) => ({ fieldKey, value, needsUserAction: false }),
  );
/** What the plan does with one question: the option, the text, or why it is the candidate's. */
const plan = (asked: FormField, entries: PacketValue[]) => {
  const [action] = buildFillPlan({ fields: [asked], challengePresent: false }, entries, {
    resume: false,
    coverLetter: false,
  }).actions;
  return action?.kind === "select"
    ? action.option
    : action?.kind === "fill"
      ? action.value
      : action?.kind === "require_user"
        ? action.reason
        : undefined;
};
const SAVED = { [US]: true, [SPONSORSHIP]: false, "authorization.work_countries": "US" };
const US_JOB = ["Austin, TX"];
const LEFT = "country_not_settled";

describe("the countries a job is in", () => {
  it.each([
    "San Francisco, CA",
    "Sacramento, CA",
    "San Francisco",
    "San Francisco, California, United States",
    "New York, NY",
    "New York",
    "Washington, D.C.",
    "Cambridge, MA",
    "Cambridge, Massachusetts",
    "Vancouver, WA",
    "Dublin, CA",
    "Paris, TX",
    "Birmingham, AL",
    "Chicago, IL",
    "Indianapolis, IN",
    "Wilmington, DE",
    "Bear, DE 19701",
    "Atlanta, Georgia",
    "Albuquerque, New Mexico",
    "Remote - US",
    "Remote (USA)",
    "Remote, United States",
    "US, CA, Santa Clara",
    "US, MA, Cambridge",
    "Austin, TX or Remote",
    "New York, NY; San Francisco, CA",
  ])("reads %s as the United States", (location) => {
    expect([...(jobCountries([location]) ?? [])]).toEqual(["US"]);
  });

  it.each([
    "Remote",
    "Anywhere",
    "Toronto, CA",
    "Toronto, ON",
    "Toronto, ON, CA",
    "Berlin, DE",
    "Walldorf, DE",
    "Munich, BY, DE",
    "Bangalore, IN",
    "Mysore, IN",
    "Tel Aviv, IL",
    "Casablanca, MA",
    "Bogota, CO",
    "Remote, CA",
    "London",
    "New York, London",
    "London, New York",
    "New York, NY and London",
    "San Francisco, London",
    "Georgia",
    "Tbilisi, Georgia",
    "Remote - EMEA",
    "North America",
    "Springfield",
    "2 Locations",
  ])("does not call %s clear", (location) => {
    expect(jobCountries([location])).toBeUndefined();
  });

  it("reads other countries by name, and every place of the job", () => {
    const codes = (...locations: string[]) => [...(jobCountries(locations) ?? [])].sort();
    expect(codes("Berlin, Germany")).toEqual(["DE"]);
    expect(codes("London, UK")).toEqual(["GB"]);
    expect(codes("Vancouver, British Columbia")).toEqual(["CA"]);
    expect(codes("Remote (US or Canada)")).toEqual(["CA", "US"]);
    expect(codes("Austin, TX", "Dublin, Ireland")).toEqual(["IE", "US"]);
    expect(codes("Austin, TX", "Somewhere")).toEqual([]);
    expect(codes("Austin, TX", "Remote")).toEqual([]);
    expect(codes()).toEqual([]);
  });
});

describe("the United States answers", () => {
  it.each([
    "Are you legally authorized to work in the United States?",
    "Are you authorized to work in the U.S.?",
    "Are you authorized to work in the US for any employer?",
    "ARE YOU AUTHORIZED TO WORK IN THE USA?",
    "are you authorized to work in the us?",
    "Are you authorized to work anywhere in the United States?",
    "Are you eligible to work in New York?",
    "Are you authorized to work in New Mexico?",
  ])("answer %s wherever the job is", (label) => {
    for (const locations of [[], US_JOB, ["Berlin, Germany"]])
      expect(plan(field(label), packet(SAVED, locations))).toBe("Yes");
  });

  it.each([
    "Are you authorized to work in Germany?",
    "Are you authorized to work in the country this role is based in (Germany)?",
    "Are you eligible to work in the UK?",
    "Do you have work authorization for the EU?",
    "Do you have European work authorization?",
    "Do you have valid Canadian work authorization?",
    "Are you authorized to work in the US and Canada?",
    "Are you authorized to work in Mexico?",
    "Are you authorized to work in Georgia?",
    "Are you authorized to work in Bavaria?",
    "Are you authorized to work outside the United States?",
    "Are you authorized to work in your country of residence?",
    "Are you authorized to work in the country where you currently live?",
    "Are you legally authorized to work in London?",
  ])("never answer %s", (label) => {
    for (const us of [true, false])
      for (const type of ["radio", "text", "checkbox", "unknown"] as const)
        expect(plan(field(label, type), packet({ ...SAVED, [US]: us }, US_JOB)), type).toBe(LEFT);
  });

  it.each([
    "Will you require visa sponsorship to work in Canada?",
    "Do you need sponsorship for a Skilled Worker visa?",
    "Do you require a work authorization for Australia?",
  ])("never answer the sponsorship question %s", (label) => {
    for (const sponsorship of [true, false])
      expect(plan(field(label), packet({ ...SAVED, [SPONSORSHIP]: sponsorship }, US_JOB))).toBe(
        LEFT,
      );
  });

  it("still settle a US or Canada question for a job in the United States, with no list saved", () => {
    const asked = field("Are you eligible to work in the U.S. or Canada?");
    expect(plan(asked, packet({ [US]: true }, US_JOB))).toBe("Yes");
    expect(plan(asked, packet({ [US]: true }, ["Toronto, Canada"]))).toBe(LEFT);
    expect(plan(asked, packet({ [US]: true }))).toBe(LEFT);
    expect(plan(asked, packet({ [US]: false }, US_JOB))).toBe(LEFT);
  });

  it("reads the country from the options too", () => {
    const asked = {
      ...field("Are you authorized to work?"),
      options: ["Yes", "No", "I need a permit for Germany"],
    };
    expect(plan(asked, packet(SAVED, US_JOB))).toBe(LEFT);
  });

  it.each([
    "Are you authorized to work in the country where this job is located?",
    "Are You Legally Authorized To Work In The Country Of This Position?",
    "Are you legally authorized to work?",
    "Are you authorized to work in Pflugerville?",
  ])("answer %s only when the job is clearly there", (label) => {
    const job = label.includes("Pflugerville") ? ["Pflugerville, TX"] : US_JOB;
    expect(plan(field(label), packet(SAVED, job))).toBe("Yes");
    for (const locations of [[], ["Remote"], ["Berlin, Germany"], [...job, "Toronto, Canada"]])
      expect(plan(field(label), packet(SAVED, locations))).toBe(LEFT);
  });

  it("answer a question about a visa only the United States has, unless the job is elsewhere", () => {
    const asked = field("Do you require sponsorship (for example H-1B)?");
    expect(plan(asked, packet(SAVED))).toBe("No");
    expect(plan(asked, packet(SAVED, ["Berlin, Germany"]))).toBe(LEFT);
  });
});

describe("the saved list of countries", () => {
  const list = (countries: string, more: Record<string, PacketValue["value"]> = {}) => ({
    ...SAVED,
    [US]: false,
    [SPONSORSHIP]: true,
    "authorization.work_countries": countries,
    ...more,
  });

  it("answers for a country on it, and says nothing about one that is not", () => {
    const asked = field("Are you authorized to work in Germany?");
    expect(plan(asked, packet(list("DE, FR")))).toBe("Yes");
    expect(plan(asked, packet(list("FR")))).toBe(LEFT);
    expect(plan(field("Do you require sponsorship to work in Germany?"), packet(list("DE")))).toBe(
      "No",
    );
    const both = field("Are you authorized to work in Germany and France?");
    expect(plan(both, packet(list("DE, FR")))).toBe("Yes");
    expect(plan(both, packet(list("DE")))).toBe(LEFT);
  });

  it("does not answer what the list cannot settle", () => {
    for (const label of [
      "Will you now or in the future require sponsorship to work in Germany?",
      "Are you permanently authorized to work in Germany?",
      "Are you authorized to work in Germany for any employer?",
      "What is your work authorization status in Germany?",
    ])
      expect(plan(field(label), packet(list("DE"))), label).toBe(LEFT);
    expect(plan(field("Are you authorized to work in Germany?", "text"), packet(list("DE")))).toBe(
      LEFT,
    );
  });

  it("answers for either of two countries by the one the job is in", () => {
    const asked = field("Are you eligible to work in the U.S. or Canada?");
    const saved = list("US", { [US]: true, [SPONSORSHIP]: false });
    expect(plan(asked, packet(saved, US_JOB))).toBe("Yes");
    expect(plan(asked, packet(saved, ["Toronto, Canada"]))).toBe(LEFT);
    expect(plan(asked, packet(saved))).toBe(LEFT);
    // The candidate's own No for the United States stands over the list.
    expect(plan(asked, packet(list("US"), US_JOB))).toBe(LEFT);
  });
});

describe("asking AI about a question left open", () => {
  it("never lets the United States sponsorship answer stand for another country", () => {
    const ask = (label: string, locations: string[] = []) =>
      mayAskAi(field(label), packet(SAVED, locations));
    expect(ask("Do you require sponsorship to work in Canada?", US_JOB)).toBe(false);
    expect(ask("Do you require sponsorship?", ["Berlin, Germany"])).toBe(false);
    expect(ask("Do you require sponsorship?")).toBe(false);
    expect(ask("Do you require sponsorship?", US_JOB)).toBe(true);
    // Read from the list of countries, which names each one.
    expect(ask("Are you authorized to work in Canada?")).toBe(true);
    expect(mayAskAi(field("Are you authorized to work in Canada?"), packet({ [US]: true }))).toBe(
      false,
    );
    expect(ask("Do you have experience with React?")).toBe(true);
  });
});
