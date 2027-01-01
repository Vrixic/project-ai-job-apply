import type {
  Application,
  ApplicationJobCopy,
  ApplicationResumeFile,
  ApplicationResumePreview,
  ApplicationSubmissionStart,
  ApplicationUploadedResumeFile,
  StartManualApplicationSubmissionRequest,
} from "@ai-job-apply/api-contracts";

/**
 * Browser-side calls to the Applications BFF. Every command carries an idempotency key that is
 * stable for one user action at one application revision, so a double click replays instead of
 * repeating. Failures collapse to fixed, candidate-safe copy; no upstream text is displayed.
 */

export type ApplicationsCallResult =
  | { ok: true; application: Application }
  | { ok: false; status: number; code: string; message: string };

export const APPLICATIONS_CHANGED_EVENT = "applications-changed";

const COPY: Readonly<Record<string, string>> = {
  authentication_required: "Sign in again to continue.",
  session_expired: "Your session expired. Sign in again to continue.",
  forbidden: "Applications are not enabled for your account yet.",
  application_not_found: "We could not find that application.",
  application_job_unavailable: "This job is no longer available to apply to.",
  application_revision_conflict: "This application changed. Reloading the latest version.",
  application_already_exists: "You already have a live application for this job.",
  application_limit_reached: "You have reached the application limit.",
  application_packet_stale:
    "The job, form, or documents changed. Prepare the application again to review the new version.",
  application_resume_too_large:
    "Your uploaded resume is larger than 2 MB, which is too large to attach automatically. Upload a smaller copy in your profile, or generate a resume for this job.",
  application_resume_unavailable:
    "The resume you chose is no longer available. Choose another one. Nothing was sent.",
  application_approval_refused: "That approval was not accepted. Review the highlighted answers.",
  application_state_conflict: "That action is not available in the current state.",
  application_attempt_refused: "That submission step is not allowed right now.",
  application_attempt_run_live:
    "The fill may still be running on the employer's page. Wait about a minute, then answer again.",
  invalid_application_packet: "One of your answers is not valid. Check it and try again.",
  applications_unavailable: "Applications are temporarily unavailable. Try again shortly.",
  application_integrity_failure: "This application cannot be shown safely. Try again later.",
};

export function applicationsProblemCopy(code: string): string {
  return COPY[code] ?? "That did not go through. Try again.";
}

export function applicationsProblemCode(code: unknown): string {
  return typeof code === "string" && Object.hasOwn(COPY, code) ? code : "applications_unavailable";
}

export interface ApplicationsCallOptions {
  fetch?: typeof globalThis.fetch;
  signal?: AbortSignal;
}

export async function applicationsCall(
  method: "GET" | "POST",
  path: string,
  options: ApplicationsCallOptions & { body?: unknown; idempotencyKey?: string } = {},
): Promise<ApplicationsCallResult> {
  const send = options.fetch ?? fetch;
  try {
    const response = await send(path, {
      method,
      cache: "no-store",
      credentials: "same-origin",
      ...(options.signal ? { signal: options.signal } : {}),
      headers: {
        ...(options.body === undefined ? {} : { "content-type": "application/json" }),
        ...(options.idempotencyKey ? { "idempotency-key": options.idempotencyKey } : {}),
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    });
    const value: unknown = await response.json().catch(() => undefined);
    if (
      response.ok &&
      response.status !== 202 &&
      value &&
      typeof value === "object" &&
      "id" in value
    ) {
      return { ok: true, application: value as Application };
    }
    const code =
      value && typeof value === "object" && typeof (value as { code?: unknown }).code === "string"
        ? (value as { code: string }).code
        : "applications_unavailable";
    return { ok: false, status: response.status, code, message: applicationsProblemCopy(code) };
  } catch {
    return {
      ok: false,
      status: 0,
      code: "applications_unavailable",
      message: applicationsProblemCopy("applications_unavailable"),
    };
  }
}

/**
 * Starts the candidate-attested manual path. The server returns a submission-start envelope, but
 * the workspace needs only its owner-scoped application state to expose the existing reconciliation
 * controls. The BFF validates the full envelope before this browser-side identity check.
 */
export async function startManualApplicationSubmission(
  applicationId: string,
  expectedRevision: number,
  options: ApplicationsCallOptions = {},
  observedForm?: StartManualApplicationSubmissionRequest["observedForm"],
): Promise<ApplicationsCallResult> {
  const send = options.fetch ?? fetch;
  try {
    const response = await send(`/api/platform/applications/${applicationId}/manual-submissions`, {
      method: "POST",
      cache: "no-store",
      credentials: "same-origin",
      ...(options.signal ? { signal: options.signal } : {}),
      headers: {
        "content-type": "application/json",
        "idempotency-key": commandKey("manual-submission", applicationId, expectedRevision),
      },
      body: JSON.stringify({ expectedRevision, ...(observedForm ? { observedForm } : {}) }),
    });
    const value: unknown = await response.json().catch(() => undefined);
    if (response.ok && value && typeof value === "object") {
      const result = value as Partial<ApplicationSubmissionStart>;
      if (
        (result.outcome === "started" || result.outcome === "approval_invalidated") &&
        result.application?.id === applicationId
      ) {
        return { ok: true, application: result.application };
      }
    }
    const code =
      value && typeof value === "object" && typeof (value as { code?: unknown }).code === "string"
        ? (value as { code: string }).code
        : "applications_unavailable";
    return { ok: false, status: response.status, code, message: applicationsProblemCopy(code) };
  } catch {
    return {
      ok: false,
      status: 0,
      code: "applications_unavailable",
      message: applicationsProblemCopy("applications_unavailable"),
    };
  }
}

/** Why an application was not removed, when it is not simply that the platform could not be asked. */
const REMOVE_REFUSED: Readonly<Record<string, string>> = {
  application_state_conflict:
    "It may have been sent, so it stays. Open the job and say whether you submitted it.",
  application_revision_conflict:
    "It changed a moment ago, so it was not removed. Check it, then try again.",
};

/**
 * Takes an unfinished application off the list for good. It names the revision the candidate was
 * shown, so the server refuses one that has moved on since, above all one that may have been sent.
 */
export async function removeApplication(
  application: Pick<Application, "id" | "revision">,
  options: ApplicationsCallOptions = {},
): Promise<{ ok: true } | { ok: false; message: string }> {
  const result = await applicationsCall(
    "POST",
    `/api/platform/applications/${application.id}/cancel`,
    {
      ...options,
      body: { expectedRevision: application.revision },
      idempotencyKey: commandKey("cancel", application.id, application.revision),
    },
  );
  if (result.ok && result.application.status === "cancelled") return { ok: true };
  return {
    ok: false,
    message:
      (result.ok ? undefined : REMOVE_REFUSED[result.code]) ??
      "It could not be removed. Try again.",
  };
}

/** One key per user action at one revision: a repeated click replays the same command. */
export function commandKey(action: string, applicationId: string, revision: number): string {
  return `web-${action}-${revision}-${applicationId}`.slice(0, 128);
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * The candidate's live application for a job: the newest one for that job, unless it was
 * cancelled (a cancelled application may be restarted, so it is not "live"). `ok: false` means the
 * lookup itself failed and the caller must not assume there is none.
 */
export async function findLiveApplication(
  jobId: string,
  options: ApplicationsCallOptions = {},
): Promise<{ ok: true; application: Application | undefined } | { ok: false }> {
  const send = options.fetch ?? fetch;
  try {
    const response = await send("/api/platform/applications/search", {
      method: "POST",
      cache: "no-store",
      credentials: "same-origin",
      ...(options.signal ? { signal: options.signal } : {}),
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jobId, limit: 1 }),
    });
    if (!response.ok) return { ok: false };
    const value: unknown = await response.json().catch(() => undefined);
    const items = (value as { items?: unknown } | undefined)?.items;
    if (!Array.isArray(items)) return { ok: false };
    const newest: unknown = items[0];
    if (newest === undefined) return { ok: true, application: undefined };
    if (
      !newest ||
      typeof newest !== "object" ||
      typeof (newest as { id?: unknown }).id !== "string" ||
      typeof (newest as { status?: unknown }).status !== "string" ||
      (newest as { canonicalJobId?: unknown }).canonicalJobId !== jobId
    ) {
      return { ok: false };
    }
    const application = newest as Application;
    return { ok: true, application: application.status === "cancelled" ? undefined : application };
  } catch {
    return { ok: false };
  }
}

const applicationListMaxPages = 20;
const applicationListPageSize = 50;

export type ApplicationListResult =
  | {
      ok: true;
      applications: Application[];
      /** By application: the job as it was when the application was started. */
      jobs: ReadonlyMap<string, ApplicationJobCopy>;
    }
  | { ok: false };

/**
 * Every one of the candidate's applications except cancelled ones, newest first. The search contract
 * has no status filter, so this pages through everything (bounded). `ok: false` means the lookup
 * itself failed and the caller must not assume there are none.
 */
export async function listApplications(
  options: ApplicationsCallOptions = {},
): Promise<ApplicationListResult> {
  const send = options.fetch ?? fetch;
  const applications: Application[] = [];
  const jobs = new Map<string, ApplicationJobCopy>();
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < applicationListMaxPages; page += 1) {
    let value: unknown;
    try {
      const response = await send("/api/platform/applications/search", {
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
        ...(options.signal ? { signal: options.signal } : {}),
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          limit: applicationListPageSize,
          ...(cursor ? { cursor } : {}),
        }),
      });
      if (!response.ok) return { ok: false };
      value = await response.json().catch(() => undefined);
    } catch {
      return { ok: false };
    }
    const items = (value as { items?: unknown } | undefined)?.items;
    if (!Array.isArray(items)) return { ok: false };
    for (const item of items) {
      const status =
        item && typeof item === "object" ? (item as { status?: unknown }).status : undefined;
      if (typeof status === "string" && status !== "cancelled") {
        applications.push(item as Application);
      }
    }
    const copies = (value as { jobs?: unknown }).jobs;
    for (const copy of Array.isArray(copies) ? (copies as ApplicationJobCopy[]) : []) {
      jobs.set(copy.applicationId, copy);
    }
    const nextCursor = (value as { nextCursor?: unknown } | undefined)?.nextCursor;
    if (typeof nextCursor !== "string" || nextCursor.length === 0) break;
    if (seenCursors.has(nextCursor) || page === applicationListMaxPages - 1) return { ok: false };
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }
  return { ok: true, applications, jobs };
}

/** Only the applications with a confirmed `applied` status, with the same failure rule. */
export async function listAppliedApplications(
  options: ApplicationsCallOptions = {},
): Promise<ApplicationListResult> {
  const result = await listApplications(options);
  return result.ok
    ? {
        ...result,
        applications: result.applications.filter((entry) => entry.status === "applied"),
      }
    : result;
}

/**
 * Reads the tailored-resume preview for one application. Returns nothing on any failure so the
 * caller shows fixed copy; the preview is display-only and never feeds a command.
 */
export async function fetchResumePreview(
  applicationId: string,
  options: ApplicationsCallOptions = {},
): Promise<ApplicationResumePreview | undefined> {
  const send = options.fetch ?? fetch;
  try {
    const response = await send(`/api/platform/applications/${applicationId}/resume`, {
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (!response.ok) return undefined;
    const value: unknown = await response.json().catch(() => undefined);
    if (
      value &&
      typeof value === "object" &&
      ["ready", "no_resume", "unavailable"].includes((value as { status?: string }).status ?? "") &&
      typeof (value as { matchesPacket?: unknown }).matchesPacket === "boolean"
    ) {
      return value as ApplicationResumePreview;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export async function sha256OfBytes(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes.buffer as ArrayBuffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export type ResumeFileResult =
  | { ok: true; file: ApplicationResumeFile }
  | { ok: false; message: string };

/** Fetches the tailored resume file the current packet carries; failures collapse to fixed copy. */
export async function fetchResumeFile(
  applicationId: string,
  format: "docx" | "pdf",
  options: ApplicationsCallOptions = {},
): Promise<ResumeFileResult> {
  const send = options.fetch ?? fetch;
  try {
    const response = await send(
      `/api/platform/applications/${applicationId}/resume/file?format=${format}`,
      {
        method: "GET",
        cache: "no-store",
        credentials: "same-origin",
        ...(options.signal ? { signal: options.signal } : {}),
      },
    );
    const value: unknown = await response.json().catch(() => undefined);
    if (response.ok && value && typeof value === "object") {
      const file = value as Partial<ApplicationResumeFile>;
      if (
        (file.format === "pdf" || file.format === "docx") &&
        typeof file.contentBase64 === "string" &&
        typeof file.sha256 === "string" &&
        typeof file.fileName === "string" &&
        typeof file.mediaType === "string" &&
        typeof file.sizeBytes === "number"
      ) {
        return { ok: true, file: file as ApplicationResumeFile };
      }
      return { ok: false, message: "That did not go through. Try again." };
    }
    const code =
      value && typeof value === "object" ? String((value as { code?: unknown }).code ?? "") : "";
    return { ok: false, message: applicationsProblemCopy(code) };
  } catch {
    return { ok: false, message: "That did not go through. Try again." };
  }
}

export type OriginalResumeFileResult =
  | { ok: true; file: ApplicationUploadedResumeFile }
  | { ok: false; message: string };

/**
 * Fetches the candidate's own original resume, byte for byte: the file the packet's generated resume
 * was made from, which the server finds itself (this names no document). Used to compare the two;
 * failures collapse to fixed copy. This is not the attach route, which serves a packet bound to the
 * original and refuses one that carries a generated resume.
 */
export async function fetchGeneratedResumeOriginal(
  applicationId: string,
  options: ApplicationsCallOptions = {},
): Promise<OriginalResumeFileResult> {
  const send = options.fetch ?? fetch;
  try {
    const response = await send(`/api/platform/applications/${applicationId}/resume/original`, {
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
      ...(options.signal ? { signal: options.signal } : {}),
    });
    const value: unknown = await response.json().catch(() => undefined);
    if (response.ok && value && typeof value === "object") {
      const file = value as Partial<ApplicationUploadedResumeFile>;
      if (
        (file.format === "pdf" || file.format === "docx") &&
        typeof file.contentBase64 === "string" &&
        typeof file.sha256 === "string" &&
        typeof file.fileName === "string" &&
        typeof file.mediaType === "string" &&
        typeof file.sizeBytes === "number"
      ) {
        return { ok: true, file: file as ApplicationUploadedResumeFile };
      }
      return { ok: false, message: "That did not go through. Try again." };
    }
    const code =
      value && typeof value === "object" ? String((value as { code?: unknown }).code ?? "") : "";
    return { ok: false, message: applicationsProblemCopy(code) };
  } catch {
    return { ok: false, message: "That did not go through. Try again." };
  }
}
