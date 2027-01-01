/**
 * The jobs the candidate is known to have saved, so a job already on their list says so, and can be
 * taken off it, wherever it is shown. Held in this page's memory only; the saved list is the
 * authority and refills it.
 */
export interface KnownSavedJob {
  /** The saved-list entry, which is what removing one names. */
  id: string;
  requestedJobId: string;
}

/** From a job to its entry on the saved list. */
let entries: ReadonlyMap<string, string> = new Map();
const listeners = new Set<() => void>();

function publish(next: ReadonlyMap<string, string>): void {
  entries = next;
  for (const listener of listeners) listener();
}

const pairs = (saved: readonly KnownSavedJob[]) =>
  saved.map((item) => [item.requestedJobId, item.id] as const);

export function knownSavedJobs(): ReadonlyMap<string, string> {
  return entries;
}

export function subscribeSavedJobs(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function replaceSavedJobs(next: readonly KnownSavedJob[]): void {
  publish(new Map(pairs(next)));
}

export function addSavedJobs(added: readonly KnownSavedJob[]): void {
  publish(new Map([...entries, ...pairs(added)]));
}

export function forgetSavedJob(jobId: string): void {
  publish(new Map([...entries].filter(([known]) => known !== jobId)));
}
