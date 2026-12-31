import { describe, expect, it } from "vitest";
import type { FormField } from "./form-model.js";
import { mapFormFields } from "./mapping.js";
import { buildFillPlan } from "./plan.js";
import { ADAPTER_DECLARATIONS, AdapterRegistry } from "./registry.js";

const field = (label: string, type: FormField["type"] = "text", name = ""): FormField => ({
  ref: "f0",
  label,
  name,
  type,
  required: true,
  options: type === "radio" ? ["Yes", "No"] : [],
});
const key = (label: string, type?: FormField["type"], name?: string) =>
  mapFormFields({
    fields: [field(label, type, name)],
    challengePresent: false,
    labelsOnly: true,
  })[0]?.fieldKey;

describe("certain labels on an unknown website (ADR-071)", () => {
  it.each([
    ["First name", "identity.legal_name.first"],
    ["Your email address", "contact.email"],
    ["Please enter your phone number", "contact.phone"],
    ["LinkedIn profile URL", "links.linkedin"],
    ["LinkedIn URL Please provide a link to your profile", "links.linkedin"],
  ])("%s is %s", (label, expected) => expect(key(label)).toBe(expected));

  it.each([
    "Referrer's email",
    "Emergency contact phone",
    "Your manager's name",
    "Email us at jobs@example.invalid",
    "Email Please use your work email",
    "What did you like about our LinkedIn page?",
    "",
  ])("%j is left open", (label) => expect(key(label)).toBeNull());

  it("never goes by a field's name", () => {
    expect(key("", "text", "email")).toBeNull();
    expect(key("Favourite colour", "text", "first_name")).toBeNull();
  });

  it("a question that only names a subject does not get the stored answer about it", () => {
    expect(key("Are you willing to relocate?", "radio")).toBe("job.relocation");
    expect(key("Do you need relocation assistance?", "radio")).toBeNull();
    expect(key("Are you comfortable working remotely?", "radio")).toBe("job.remote_willingness");
    expect(key("Do you have experience working remotely?", "radio")).toBeNull();
    expect(key("What country do you live in?")).toBe("contact.address.country");
    expect(
      key("Do you have the legal right to work in the country where this job is located?", "radio"),
    ).toBeNull();
    expect(key("Do you need an accommodation for a disability?", "radio")).toBeNull();
  });

  it("types a salary only where the question names dollars", () => {
    const planned = (label: string) =>
      buildFillPlan(
        { fields: [field(label)], challengePresent: false, labelsOnly: true },
        [{ fieldKey: "job.salary_expectation", value: 120000, needsUserAction: false }],
        { resume: false, coverLetter: false },
      ).actions[0]?.kind;
    expect(planned("Salary expectation (USD)")).toBe("fill");
    expect(planned("Salary expectation")).toBe("require_user");
  });
});

it("an adapter without confirmation may act only where the candidate always submits", () => {
  const at = new Date("2026-12-30T12:00:00Z");
  const sha = "a".repeat(64);
  const mode = (candidateSubmits?: true) => {
    const website = ADAPTER_DECLARATIONS.find((entry) => entry.provider === "website");
    if (!website) throw new Error("website");
    const { candidateSubmits: _always, ...capabilities } = website.capabilities;
    return new AdapterRegistry(
      [
        {
          ...website,
          capabilities: { ...capabilities, ...(candidateSubmits ? { candidateSubmits } : {}) },
        },
      ],
      {
        enabled: { [website.id]: true },
        liveEffectsApproved: true,
        fixtureEvidence: {
          [website.id]: {
            kind: "provider_derived",
            authorizationRecordId: "adr-071-owner-direction-2026-12-30",
            sanitizationScanPassedAt: "2026-12-30T00:00:00.000Z",
            expiresAt: "2027-03-01T00:00:00.000Z",
            variantIds: website.variants,
            adapterVersion: website.version,
            implementationSha256: sha,
          },
        },
      },
    ).executionStatus(website.id, "website-form-v1", website.version, sha, at).mode;
  };
  expect(mode(true)).toBe("autofill");
  expect(mode()).toBe("suggest_only");
});
