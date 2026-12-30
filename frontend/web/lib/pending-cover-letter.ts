/**
 * Remembers, in this browser, which cover letter an application is waiting for, so the page can pick
 * it up again after a reload. Identifiers and a time only: never content. The server stays the
 * authority: a remembered letter is always read from it before anything is said about the result.
 */

const STORAGE_KEY = "applydash.pending-cover-letters";
/** A finished letter lives 30 minutes, so nothing older can still be worth picking up. */
const REMEMBERED_MS = 30 * 60_000;

export interface PendingCoverLetter {
  preparationId: string;
  requestedAtMs: number;
}

function readAll(nowMs: number): Record<string, PendingCoverLetter> {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}");
    if (!value || typeof value !== "object") return {};
    return Object.fromEntries(
      Object.entries(value as Record<string, Partial<PendingCoverLetter> | null>).filter(
        (entry): entry is [string, PendingCoverLetter] =>
          typeof entry[1]?.preparationId === "string" &&
          typeof entry[1].requestedAtMs === "number" &&
          entry[1].requestedAtMs <= nowMs &&
          nowMs - entry[1].requestedAtMs < REMEMBERED_MS,
      ),
    );
  } catch {
    return {};
  }
}

function writeAll(value: Record<string, PendingCoverLetter>): void {
  try {
    if (Object.keys(value).length) window.localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Without storage the page still follows the letter until it is reloaded.
  }
}

export function pendingCoverLetter(applicationId: string): PendingCoverLetter | undefined {
  return readAll(Date.now())[applicationId];
}

export function rememberPendingCoverLetter(applicationId: string, preparationId: string): void {
  const now = Date.now();
  writeAll({ ...readAll(now), [applicationId]: { preparationId, requestedAtMs: now } });
}

export function forgetPendingCoverLetter(applicationId: string): void {
  const { [applicationId]: _finished, ...rest } = readAll(Date.now());
  writeAll(rest);
}
