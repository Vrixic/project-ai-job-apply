import type {
  CanonicalJobSummary,
  JobSearchPage,
  JobSearchRequest,
} from "@ai-job-apply/api-contracts";

export type WorkMode = NonNullable<CanonicalJobSummary["workModes"]>[number];

/** In the order they are shown. A job can offer several, even all of them. */
export const WORK_MODES: readonly WorkMode[] = ["remote", "hybrid", "on_site"];

export const workModeLabels: Readonly<Record<WorkMode, string>> = {
  remote: "Remote",
  hybrid: "Hybrid",
  on_site: "In person",
};

export interface JobSearchFields {
  query: string;
  company: string;
  location: string;
  /** Jobs that offer any of these. Empty means every job, also one that does not say. */
  workModes: readonly WorkMode[];
  sort: "relevance" | "added";
}

function optionalText(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * `older` asks in the words of a platform that does not know the newer ones yet. It is only for going
 * on with a search such a platform answered: its cursor fits no other request.
 */
export function buildJobSearchRequest(
  fields: JobSearchFields,
  cursor?: string,
  older = false,
): JobSearchRequest {
  const query = optionalText(fields.query);
  const company = optionalText(fields.company);
  const location = optionalText(fields.location);
  const filters = {
    ...(company ? { company } : {}),
    ...(location ? { location } : {}),
    ...(fields.workModes.length > 0 ? { workModes: [...fields.workModes] } : {}),
  };

  return {
    ...(query ? { query } : {}),
    ...(Object.keys(filters).length > 0 ? { filters } : {}),
    ...(older
      ? { sort: fields.sort === "added" ? "freshness" : fields.sort }
      : { sort: fields.sort, include: ["workModes"] }),
    pageSize: 10,
    ...(cursor ? { cursor } : {}),
  };
}

export interface ActiveFilter {
  key: string;
  /** What the filter is, for its button's full name. */
  kind: string;
  value: string;
  /** Takes this filter, and only this one, out of a search. */
  remove: (from: JobSearchFields) => JobSearchFields;
}

/** The filters that are on, beside the words searched for, one entry each. */
export function activeFilters(fields: JobSearchFields): ActiveFilter[] {
  const typed = (["company", "location"] as const).flatMap((key): ActiveFilter[] => {
    const value = optionalText(fields[key]);
    return value ? [{ key, kind: key, value, remove: (from) => ({ ...from, [key]: "" }) }] : [];
  });
  const modes = WORK_MODES.filter((mode) => fields.workModes.includes(mode)).map(
    (mode): ActiveFilter => ({
      key: mode,
      kind: "way of working",
      value: workModeLabels[mode],
      remove: (from) => ({
        ...from,
        workModes: from.workModes.filter((other) => other !== mode),
      }),
    }),
  );
  return [...typed, ...modes];
}

/** Whether anything narrows the search. The order does not. */
export function hasJobFilters(fields: JobSearchFields): boolean {
  return Boolean(fields.query.trim()) || activeFilters(fields).length > 0;
}

/** Says back what was searched when nothing was found. */
export function noJobsMatch(fields: JobSearchFields): string {
  if (!hasJobFilters(fields)) return "There are no jobs to show right now.";
  const query = optionalText(fields.query);
  const company = optionalText(fields.company);
  const location = optionalText(fields.location);
  return [
    "No jobs",
    ...(query ? [`match “${query}”`] : []),
    ...(company ? [`at “${company}”`] : []),
    ...(location ? [`in “${location}”`] : []),
    ...(fields.workModes.length > 0
      ? [
          `that say ${WORK_MODES.filter((mode) => fields.workModes.includes(mode))
            .map((mode) => `“${workModeLabels[mode]}”`)
            .join(" or ")}`,
        ]
      : []),
  ].join(" ");
}

export function appendJobSearchPage(
  current: readonly CanonicalJobSummary[],
  page: JobSearchPage,
): CanonicalJobSummary[] {
  const known = new Set(current.map((job) => job.id));
  return [...current, ...page.items.filter((job) => !known.has(job.id))];
}

export function jobSearchFailureAction(
  status: number,
  code: string | undefined,
  continuation: boolean,
): "error" | "restart" {
  return status === 409 && code === "job_search_catalog_changed" && continuation
    ? "restart"
    : "error";
}
