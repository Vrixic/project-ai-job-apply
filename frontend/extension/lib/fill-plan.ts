import { buildFillPlan as planForm } from "@ai-job-apply/ats-sdk/plan";

/** Dates from the candidate's job and school history. */
const HISTORY_DATE = /^(?:education\.graduation_date|history\.[a-z]+\.\d+\.(?:start|end)_date)$/u;

/**
 * The plan for a form. The Profile keeps only the month and year of a job or school date and adds a
 * day that nobody chose, so a box that would take that day is left to the candidate.
 */
export const buildFillPlan: typeof planForm = (form, packet, artifacts) => {
  const plan = planForm(form, packet, artifacts);
  const left = new Set<string>();
  const actions = plan.actions.map((action) => {
    if (
      action.kind !== "fill" ||
      !HISTORY_DATE.test(action.fieldKey) ||
      !/^\d{4}-\d{2}-\d{2}$/u.test(String(action.value))
    )
      return action;
    left.add(action.ref);
    return {
      kind: "require_user" as const,
      ref: action.ref,
      fieldKey: action.fieldKey,
      reason: "needs_user_action" as const,
    };
  });
  const unresolved = new Set(plan.unresolvedRequired);
  return {
    ...plan,
    actions,
    unresolvedRequired: form.fields
      .filter((field) => unresolved.has(field.ref) || (field.required && left.has(field.ref)))
      .map((field) => field.ref),
  };
};
