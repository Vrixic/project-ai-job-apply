/**
 * What the apply step remembers between visits to a job. Each part is kept only as long, and only as
 * openly, as it needs: typed answers stay in this page's memory and are never written to storage;
 * everything that is stored is an identifier and a time, never content.
 */

const WANTED_LETTERS_KEY = "applydash.wanted-cover-letters";
const SEEN_COMPARISONS_KEY = "applydash.seen-comparisons";
const WITHOUT_EXTENSION_KEY = "applydash.apply-without-extension";
/** A tailored resume lives 30 minutes, so a letter meant to follow it is not wanted for longer. */
const WANTED_MS = 30 * 60_000;

function readRecord(storage: () => Storage, key: string): Record<string, number> {
  try {
    const value: unknown = JSON.parse(storage().getItem(key) ?? "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value).filter((entry): entry is [string, number] => Number.isFinite(entry[1])),
    );
  } catch {
    return {};
  }
}

function writeRecord(storage: () => Storage, key: string, value: Record<string, number>): void {
  try {
    if (Object.keys(value).length) storage().setItem(key, JSON.stringify(value));
    else storage().removeItem(key);
  } catch {
    // Without storage this is only forgotten sooner.
  }
}

const local = () => window.localStorage;
const session = () => window.sessionStorage;

/* The cover letter chosen together with a tailored resume. Remembering it never starts one. */

function wantedLetters(nowMs: number): Record<string, number> {
  return Object.fromEntries(
    Object.entries(readRecord(local, WANTED_LETTERS_KEY)).filter(
      ([, at]) => at <= nowMs && nowMs - at < WANTED_MS,
    ),
  );
}

export function wantsCoverLetter(applicationId: string): boolean {
  return Object.hasOwn(wantedLetters(Date.now()), applicationId);
}

export function rememberWantedCoverLetter(applicationId: string): void {
  const now = Date.now();
  writeRecord(local, WANTED_LETTERS_KEY, { ...wantedLetters(now), [applicationId]: now });
}

export function forgetWantedCoverLetter(applicationId: string): void {
  const { [applicationId]: _gone, ...rest } = wantedLetters(Date.now());
  writeRecord(local, WANTED_LETTERS_KEY, rest);
}

/* Which tailored resumes already opened their comparison by themselves, for this browser session. */

const seenHere = new Set<string>();

export function comparisonSeen(materialId: string): boolean {
  return (
    seenHere.has(materialId) || Object.hasOwn(readRecord(session, SEEN_COMPARISONS_KEY), materialId)
  );
}

export function rememberComparisonSeen(materialId: string): void {
  seenHere.add(materialId);
  writeRecord(session, SEEN_COMPARISONS_KEY, {
    ...readRecord(session, SEEN_COMPARISONS_KEY),
    [materialId]: Date.now(),
  });
}

/* Answers typed for an application and not yet saved. Memory only: they can be sensitive. */

const drafts = new Map<string, Readonly<Record<string, string>>>();

export function questionDrafts(applicationId: string): Readonly<Record<string, string>> {
  return drafts.get(applicationId) ?? {};
}

export function keepQuestionDrafts(
  applicationId: string,
  values: Readonly<Record<string, string>>,
): void {
  drafts.set(applicationId, values);
}

export function forgetQuestionDrafts(applicationId?: string): void {
  if (applicationId === undefined) drafts.clear();
  else drafts.delete(applicationId);
}

/* Whether the candidate already chose to apply without the extension, so it is suggested once. */

let withoutExtensionHere = false;

export function appliesWithoutExtension(): boolean {
  if (withoutExtensionHere) return true;
  try {
    return window.localStorage.getItem(WITHOUT_EXTENSION_KEY) === "true";
  } catch {
    return false;
  }
}

export function rememberApplyWithoutExtension(): void {
  withoutExtensionHere = true;
  try {
    window.localStorage.setItem(WITHOUT_EXTENSION_KEY, "true");
  } catch {
    // Without storage it is suggested again on the next visit.
  }
}

/** Forgets what is held only in this page's memory, for a test that starts afresh. */
export function resetApplyMemory(): void {
  drafts.clear();
  seenHere.clear();
  withoutExtensionHere = false;
}
