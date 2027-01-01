/** What today's server lets a person do with a stored resume, as it says itself (ADR-033 amendment). */
export const RESUME_ACTIONS_HEADER = "resume-actions";

export interface ResumeActions {
  replace: boolean;
  view: boolean;
}

export const noResumeActions: ResumeActions = { replace: false, view: false };

/** A server that says nothing offers nothing, so both buttons stay hidden. */
export function readResumeActions(header: string | null | undefined): ResumeActions {
  const offered = new Set((header ?? "").split(",").map((action) => action.trim()));
  return { replace: offered.has("replace"), view: offered.has("view") };
}

export function resumeActionsHeader(actions: ResumeActions): string {
  return [actions.replace && "replace", actions.view && "view"].filter(Boolean).join(", ");
}
