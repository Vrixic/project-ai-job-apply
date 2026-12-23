import type { MatchAssessment } from "@ai-job-apply/api-contracts";

type MatchReasonCode = MatchAssessment["evidence"][number]["reasonCode"];
type MatchGate = MatchAssessment["gate"];

export const matchEvidenceCopy: Readonly<Record<MatchReasonCode, string>> = Object.freeze({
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
  authorization_sponsorship_unavailable: "Work authorization and sponsorship are not checked here.",
  seniority_semantics_unavailable: "Seniority is not checked yet.",
  blocked_company_preferences_unavailable: "Companies you want to avoid are not checked yet.",
  qualification_evidence_unavailable: "Your qualifications are not checked here.",
});

export const matchGateCopy: Readonly<
  Record<MatchGate, Readonly<{ heading: string; summary: string }>>
> = Object.freeze({
  excluded: Object.freeze({
    heading: "Does not fit your preferences",
    summary: "At least one thing the job states goes against your saved preferences.",
  }),
  review_required: Object.freeze({
    heading: "No conflict found",
    summary: "Nothing the job states goes against your saved preferences.",
  }),
});

export const matchAssessmentNonclaim =
  "This only compares the job with your saved preferences. It is not a score, and it does not say whether you qualify. Unknown never counts against a job.";
