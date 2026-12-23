/** Note a page run adds when it pressed submit itself. The worker removes it before the panel. */
export const SUBMIT_PRESSED = "submit_pressed";

/** Worker to page: watch this application here. */
export const SUBMISSION_WATCH = "application-submission-watch.v1";
/** Page to worker: submit was pressed, or the provider's accepted state is shown. No page content. */
export const SUBMISSION_SIGNAL = "application-submission-signal.v1";

export interface SubmissionWatchMessage {
  schema: typeof SUBMISSION_WATCH;
  applicationId: string;
  employerUrl: string;
  untilMs: number;
}
export interface SubmissionSignalMessage {
  schema: typeof SUBMISSION_SIGNAL;
  applicationId: string;
  signal: "pressed" | "accepted";
}

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;

function exact(value: unknown, keys: number): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && Object.keys(value).length === keys;
}
export function isSubmissionWatchMessage(value: unknown): value is SubmissionWatchMessage {
  return (
    exact(value, 4) &&
    value.schema === SUBMISSION_WATCH &&
    typeof value.applicationId === "string" &&
    UUID.test(value.applicationId) &&
    typeof value.employerUrl === "string" &&
    value.employerUrl.length <= 2048 &&
    typeof value.untilMs === "number"
  );
}
export function isSubmissionSignalMessage(value: unknown): value is SubmissionSignalMessage {
  return (
    exact(value, 3) &&
    value.schema === SUBMISSION_SIGNAL &&
    typeof value.applicationId === "string" &&
    UUID.test(value.applicationId) &&
    (value.signal === "pressed" || value.signal === "accepted")
  );
}
