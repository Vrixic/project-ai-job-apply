/**
 * The website can be live before the platform knows the newest search words. An older platform refuses
 * the whole request, so the search is asked once more in the words it knows, and the answer says so.
 */
export const OLDER_PLATFORM_HEADER = "job-search-platform";
const OLDER_PLATFORM = "older";

/**
 * The same first page in the older words, or nothing when asking again could mislead: a way-of-working
 * filter would be dropped silently, and a cursor fits only the request that made it.
 */
export function olderJobSearchBody(body: string): string | undefined {
  const value: unknown = JSON.parse(body);
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { include, ...request } = value as Record<string, unknown>;
  const filters = request.filters;
  if (request.cursor !== undefined) return undefined;
  if (filters && typeof filters === "object" && "workModes" in filters) return undefined;
  if (include === undefined && request.sort !== "added") return undefined;
  return JSON.stringify({
    ...request,
    ...(request.sort === "added" ? { sort: "freshness" } : {}),
  });
}

/** The platform did not understand the request at all, which is not a refusal of what it asked. */
export async function notUnderstood(response: Response): Promise<boolean> {
  if (response.status !== 400) return false;
  const problem: unknown = await response
    .clone()
    .json()
    .catch(() => undefined);
  return (problem as { code?: unknown } | undefined)?.code === "invalid_request";
}

export function markOlderPlatform(response: Response): Response {
  if (response.ok) response.headers.set(OLDER_PLATFORM_HEADER, OLDER_PLATFORM);
  return response;
}

export function fromOlderPlatform(response: Response): boolean {
  return response.headers.get(OLDER_PLATFORM_HEADER) === OLDER_PLATFORM;
}
