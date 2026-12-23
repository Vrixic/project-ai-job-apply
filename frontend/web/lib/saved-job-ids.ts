/**
 * The jobs the candidate is known to have saved, so a job already on their list says so wherever it
 * is shown. Held in this page's memory only; the saved list is the authority and refills it.
 */
let ids: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

function publish(next: ReadonlySet<string>): void {
  ids = next;
  for (const listener of listeners) listener();
}

export function savedJobIds(): ReadonlySet<string> {
  return ids;
}

export function subscribeSavedJobIds(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function replaceSavedJobIds(next: Iterable<string>): void {
  publish(new Set(next));
}

export function addSavedJobIds(added: Iterable<string>): void {
  publish(new Set([...ids, ...added]));
}

export function removeSavedJobId(removed: string): void {
  publish(new Set([...ids].filter((id) => id !== removed)));
}
