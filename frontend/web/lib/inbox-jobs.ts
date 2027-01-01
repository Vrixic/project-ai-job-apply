import type { ApplicationJobCopy, ApplicationPage } from "@ai-job-apply/api-contracts";

export interface InboxJob {
  title: string;
  company: string;
}

const pageSize = 50;
const maximumPages = 10;

/**
 * The job behind each of these applications, from the copy every application keeps. Reading stops
 * as soon as all are found. One that cannot be read is simply missing from the answer.
 */
export async function readInboxJobs(
  applicationIds: readonly string[],
  signal: AbortSignal,
): Promise<Map<string, InboxJob>> {
  const wanted = new Set(applicationIds);
  const found = new Map<string, InboxJob>();
  let cursor: string | undefined;
  try {
    for (let page = 0; page < maximumPages && wanted.size > 0; page += 1) {
      const response = await fetch("/api/platform/applications/search", {
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
        signal,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ limit: pageSize, ...(cursor ? { cursor } : {}) }),
      });
      if (!response.ok) break;
      const value = (await response.json()) as Partial<ApplicationPage> | null;
      for (const copy of (value?.jobs ?? []) as ApplicationJobCopy[]) {
        if (!wanted.has(copy.applicationId) || !copy.title || !copy.company) continue;
        found.set(copy.applicationId, { title: copy.title, company: copy.company });
      }
      for (const item of value?.items ?? []) wanted.delete(item.id);
      if (!value?.nextCursor || value.nextCursor === cursor) break;
      cursor = value.nextCursor;
    }
  } catch {
    // Messages without a job keep their general wording.
  }
  return found;
}
