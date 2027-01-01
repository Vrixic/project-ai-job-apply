import { describe, expect, it } from "vitest";
import { buildFillPlan } from "../lib/fill-plan";

const field = (ref: string, label: string, type: "text" | "date", required = true) => ({
  ref,
  label,
  name: ref,
  type,
  required,
  options: [],
});

describe("the fill plan", () => {
  it.each(["date", "text"] as const)(
    "never writes the day of a school date the Profile made up (%s box)",
    (type) => {
      const plan = buildFillPlan(
        { fields: [field("f0", "Graduation date", type)], challengePresent: false },
        [{ fieldKey: "education.graduation_date", value: "2017-05-31", needsUserAction: false }],
        { resume: false, coverLetter: false },
      );
      expect(plan.actions).toEqual([
        {
          kind: "require_user",
          ref: "f0",
          fieldKey: "education.graduation_date",
          reason: "needs_user_action",
        },
      ]);
      expect(plan.unresolvedRequired).toEqual(["f0"]);
    },
  );

  it("still writes a date that is not from the job or school history", () => {
    const plan = buildFillPlan(
      {
        fields: [field("f0", "Available start date", "date"), field("f1", "First name", "text")],
        challengePresent: false,
      },
      [
        { fieldKey: "job.available_start_date", value: "2027-02-15", needsUserAction: false },
        { fieldKey: "identity.legal_name.first", value: "Ana", needsUserAction: false },
      ],
      { resume: false, coverLetter: false },
    );
    expect(plan.actions.map((action) => "value" in action && action.value)).toEqual([
      "2027-02-15",
      "Ana",
    ]);
    expect(plan.unresolvedRequired).toEqual([]);
  });
});
