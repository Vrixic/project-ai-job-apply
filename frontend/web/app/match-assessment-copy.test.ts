import { describe, expect, it } from "vitest";
import { matchAssessmentNonclaim, matchEvidenceCopy, matchGateCopy } from "./match-assessment-copy";

describe("match-assessment fixed copy", () => {
  it("maps every reason code to exact static candidate-facing text", () => {
    expect(matchEvidenceCopy).toEqual({
      work_mode_selected: "The work mode is one you chose.",
      work_mode_conflict: "The work mode is not one you chose.",
      work_mode_unavailable: "The job does not say its work mode.",
      employment_type_selected: "The employment type is one you chose.",
      employment_type_conflict: "The employment type is not one you chose.",
      employment_type_unavailable: "The job does not say its employment type.",
      target_role_exact_overlap: "The job title matches one of your target roles.",
      target_role_not_established: "The job title does not exactly match a target role.",
      location_exact_overlap: "The location matches one of yours.",
      location_not_established: "The location does not exactly match one of yours.",
      compensation_semantics_unavailable:
        "Pay is not compared, because the job does not say exactly what its figure covers.",
      authorization_sponsorship_unavailable:
        "Work authorization and sponsorship are not checked here.",
      seniority_semantics_unavailable: "Seniority is not checked yet.",
      blocked_company_preferences_unavailable: "Companies you want to avoid are not checked yet.",
      qualification_evidence_unavailable: "Your qualifications are not checked here.",
    });
    expect(Object.keys(matchEvidenceCopy)).toHaveLength(15);
  });

  it("keeps both gate summaries conservative and the nonclaim explicit", () => {
    expect(matchGateCopy).toEqual({
      excluded: {
        heading: "Does not fit your preferences",
        summary: "At least one thing the job states goes against your saved preferences.",
      },
      review_required: {
        heading: "No conflict found",
        summary: "Nothing the job states goes against your saved preferences.",
      },
    });
    expect(matchAssessmentNonclaim).toBe(
      "This only compares the job with your saved preferences. It is not a score, and it does not say whether you qualify. Unknown never counts against a job.",
    );
    expect(
      JSON.stringify({ matchEvidenceCopy, matchGateCopy, matchAssessmentNonclaim }),
    ).not.toMatch(/\b\d+%|strong match|hiring probability|qualified for|will receive\b/i);
  });
});
