/**
 * The only departments the AI may give a posting whose employer named none (ADR-072). An employer's
 * own department is free text and never passes through this list. To change the list, change the
 * version with it: choices made from an older list that are no longer on it stop showing and can be
 * queued again.
 */
export const jobDepartmentListVersion = "job-departments-v1";

/** Used when the model finds no fit, and when it gave no usable answer after every attempt. */
export const catchAllJobDepartment = "Other";

export const jobDepartments = [
  "Engineering",
  "Data & Analytics",
  "IT",
  "Product",
  "Design & Creative",
  "Marketing & Communications",
  "Sales",
  "Customer Support",
  "Operations & Administration",
  "Finance & Accounting",
  "Legal & Compliance",
  "Human Resources",
  "Science & Research",
  "Healthcare",
  "Education",
  "Retail & Hospitality",
  "Manufacturing & Trades",
  "Transport & Logistics",
  "Security & Safety",
  catchAllJobDepartment,
] as const;
export type JobDepartment = (typeof jobDepartments)[number];

export function isJobDepartment(value: unknown): value is JobDepartment {
  return (jobDepartments as readonly unknown[]).includes(value);
}
