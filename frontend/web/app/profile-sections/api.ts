import {
  compileComponentValidator,
  type ProfileEntryReference,
  type ProfileImportDraft,
  type ProfilePersonal,
} from "@ai-job-apply/api-contracts";
import { candidateSafeProblemMessage } from "../../lib/candidate-safe-problem";
import { inDateOrder } from "../../lib/profile-order";
import type { ProfileEntryRecord, ProfileSectionConfig } from "./sections";

const REQUEST_TIMEOUT_MILLISECONDS = 20_000;
const BASE = "/api/platform/profile";

export class ProfileSectionRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ProfileSectionRequestError";
  }
}

const validators = {
  personal: compileComponentValidator("ProfilePersonal"),
  drafts: compileComponentValidator("ProfileImportDraftCollection"),
  reference: compileComponentValidator("ProfileEntryReference"),
  education: compileComponentValidator("ProfileEducationEntryCollection"),
  workExperience: compileComponentValidator("ProfileWorkExperienceEntryCollection"),
  skill: compileComponentValidator("ProfileSkillEntryCollection"),
  applicationAnswer: compileComponentValidator("ProfileApplicationAnswerCollection"),
} as const;

const recordValidators = {
  education: compileComponentValidator("ProfileEducationEntry"),
  workExperience: compileComponentValidator("ProfileWorkExperienceEntry"),
  skill: compileComponentValidator("ProfileSkillEntry"),
  applicationAnswer: compileComponentValidator("ProfileApplicationAnswer"),
} as const;

/** Sent after any change to the Profile, so what an application still needs is checked again. */
export const PROFILE_CHANGED_EVENT = "ai-job-apply:profile-changed";

const unavailable = "Your profile is temporarily unavailable.";

async function send(
  path: string,
  { quiet, ...init }: RequestInit & { quiet?: boolean } = {},
): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(`${BASE}${path}`, {
      cache: "no-store",
      ...init,
      signal: init.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MILLISECONDS),
      headers: {
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
        ...init.headers,
      },
    });
  } catch {
    throw new ProfileSectionRequestError(unavailable, 0);
  }
  if (!response.ok) {
    throw new ProfileSectionRequestError(
      await candidateSafeProblemMessage(response, "profile_sections"),
      response.status,
    );
  }
  if (init.method !== undefined && !quiet) window.dispatchEvent(new Event(PROFILE_CHANGED_EVENT));
  return response;
}

async function json<T>(response: Response, valid: (value: unknown) => boolean): Promise<T> {
  let value: unknown;
  try {
    value = await response.json();
  } catch {
    throw new ProfileSectionRequestError(unavailable, response.status);
  }
  if (!valid(value)) throw new ProfileSectionRequestError(unavailable, response.status);
  return value as T;
}

const command = (): Record<string, string> => ({
  "idempotency-key": `profile-${crypto.randomUUID()}`,
});

/** The saved Personal record, or undefined until the candidate first saves it. */
export async function loadPersonal(): Promise<ProfilePersonal | undefined> {
  try {
    return await json<ProfilePersonal>(await send("/personal"), validators.personal);
  } catch (error) {
    if (error instanceof ProfileSectionRequestError && error.status === 404) return undefined;
    throw error;
  }
}

export async function savePersonal(
  expectedVersion: number,
  fields: Record<string, unknown>,
): Promise<ProfilePersonal> {
  const response = await send("/personal", {
    method: "PUT",
    headers: command(),
    body: JSON.stringify({ expectedVersion, ...fields }),
  });
  return json<ProfilePersonal>(response, validators.personal);
}

export async function loadEntries(section: ProfileSectionConfig): Promise<ProfileEntryRecord[]> {
  const response = await send(`/${section.path}`);
  const value = await json<Record<string, ProfileEntryRecord[]>>(response, validators[section.key]);
  return value[section.collectionKey] ?? [];
}

export async function createEntry(
  section: ProfileSectionConfig,
  fields: Record<string, unknown>,
): Promise<ProfileEntryRecord> {
  const response = await send(`/${section.path}`, {
    method: "POST",
    headers: command(),
    body: JSON.stringify(fields),
  });
  return json<ProfileEntryRecord>(response, recordValidators[section.key]);
}

export async function updateEntry(
  section: ProfileSectionConfig,
  record: ProfileEntryRecord,
  patch: Record<string, unknown>,
): Promise<ProfileEntryRecord> {
  const response = await send(`/${section.path}/${encodeURIComponent(record.id)}`, {
    method: "PATCH",
    headers: command(),
    body: JSON.stringify({ expectedVersion: record.version, ...patch }),
  });
  return json<ProfileEntryRecord>(response, recordValidators[section.key]);
}

export async function deleteEntry(
  section: ProfileSectionConfig,
  record: ProfileEntryRecord,
): Promise<void> {
  await send(
    `/${section.path}/${encodeURIComponent(record.id)}?expectedVersion=${record.version}`,
    {
      method: "DELETE",
      headers: command(),
    },
  );
}

const aligning = new Map<string, Promise<ProfileEntryRecord[]>>();

/**
 * Stores work and education newest first. Applications and generated documents read the stored
 * order, and use its first education entry and first open job, so what an employer receives matches
 * what the Profile shows. Returns the entries as they are stored afterwards, and throws when the
 * order could not be stored. It changes no entry, so it does not announce a changed profile.
 */
async function storeDateOrder(
  section: ProfileSectionConfig,
  records: ProfileEntryRecord[],
): Promise<ProfileEntryRecord[]> {
  if (!section.dated) return records;
  const wanted = inDateOrder(records).map((record) => record.id);
  if (wanted.every((id, index) => id === records[index]?.id)) return records;
  // Two parts of a page can read the same entries at once; one request is enough.
  const key = wanted.join();
  const running =
    aligning.get(key) ??
    (async () => {
      try {
        const response = await send(`/${section.path}/reorder`, {
          method: "POST",
          headers: command(),
          body: JSON.stringify({ orderedEntryIds: wanted }),
          quiet: true,
        });
        const value = await json<Record<string, ProfileEntryRecord[]>>(
          response,
          validators[section.key],
        );
        return value[section.collectionKey] ?? [];
      } finally {
        aligning.delete(key);
      }
    })();
  aligning.set(key, running);
  return running;
}

/** For showing the Profile: a failure is left for the next read, which tries again. */
export async function alignStoredOrder(
  section: ProfileSectionConfig,
  records: ProfileEntryRecord[],
): Promise<void> {
  await storeDateOrder(section, records).catch(() => undefined);
}

/**
 * For applying: the entries, certain to be stored newest first. The server refuses an order when an
 * entry was added or removed meanwhile, so a failure is tried once more with fresh entries. Throws
 * after that, because an application must not start from an older order than the Profile shows.
 */
export async function loadEntriesInStoredOrder(
  section: ProfileSectionConfig,
): Promise<ProfileEntryRecord[]> {
  const records = await loadEntries(section);
  try {
    return await storeDateOrder(section, records);
  } catch {
    return storeDateOrder(section, await loadEntries(section));
  }
}

export async function loadDrafts(): Promise<ProfileImportDraft[]> {
  const value = await json<{ drafts: ProfileImportDraft[] }>(
    await send("/import-drafts"),
    validators.drafts,
  );
  return value.drafts;
}

export async function saveDraft(
  draftId: string,
  body: { values?: Record<string, unknown>; expectedPersonalVersion?: number },
  /** Given when the same press may be repeated, so the server saves the suggestion only once. */
  idempotencyKey?: string,
): Promise<ProfileEntryReference> {
  const response = await send(`/import-drafts/${encodeURIComponent(draftId)}/save`, {
    method: "POST",
    headers: idempotencyKey ? { "idempotency-key": idempotencyKey } : command(),
    body: JSON.stringify(body),
  });
  return json<ProfileEntryReference>(response, validators.reference);
}

export async function discardDraft(draftId: string): Promise<void> {
  await send(`/import-drafts/${encodeURIComponent(draftId)}`, {
    method: "DELETE",
    headers: command(),
  });
}
