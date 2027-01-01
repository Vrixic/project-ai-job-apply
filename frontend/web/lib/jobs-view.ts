/** The lists on the Jobs page. The chosen one is kept in the address, so a reload or Back keeps it. */
export const JOBS_VIEWS = ["search", "saved", "applications"] as const;
export type JobsView = (typeof JOBS_VIEWS)[number];

/** Anything the address does not name is Search, which has the plain address. */
export function jobsViewFrom(value: string | null | undefined): JobsView {
  return value === "saved" || value === "applications" ? value : "search";
}

export function jobsViewAddress(view: JobsView): string {
  return view === "search" ? "/jobs" : `/jobs?view=${view}`;
}
