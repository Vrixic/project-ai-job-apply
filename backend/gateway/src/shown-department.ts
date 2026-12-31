import type { ActiveJobSummaryRecord } from "@ai-job-apply/jobs-service";

/**
 * The department people see: the employer's own, or the one chosen from our list when the employer
 * named none (ADR-072). Never use it for a job revision: applications are bound to the employer's
 * value alone, so filling in a department must not look like a changed posting.
 */
export function shownDepartment(
  job: Pick<ActiveJobSummaryRecord, "department" | "suggestedDepartment">,
): { department?: string } {
  const department = job.suggestedDepartment ?? job.department;
  return department ? { department } : {};
}
