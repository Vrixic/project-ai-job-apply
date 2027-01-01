/** Nobody answered, so nothing is known about the session: it is not refused. */
const notReached = (error: unknown) => (error as { unreached?: unknown }).unreached === true;

export function safeActionErrorMessage(error: unknown, action: string): string {
  if (action.startsWith("application_native_"))
    return "Press Apply on the ApplyDash website, then open the matching employer page.";
  if (action === "application_form_capture")
    return "Open the exact employer page of this application, then try again. A page ApplyDash does not know is yours to fill in.";
  if (action.startsWith("application_handoff_"))
    return "Open the matching employer page and try again. If the approval has run out, press Apply on the ApplyDash website again. Sign in again if needed.";
  const message = error instanceof Error ? error.message : "";
  if (
    message.includes("cancel") ||
    message.includes("access_denied") ||
    message === "authorization_cancelled"
  ) {
    return "Sign-in was cancelled.";
  }
  // The browser's own sign-in window errors (chrome.identity.launchWebAuthFlow). An
  // unregistered callback URL is answered with an error page, reported as one of these two.
  if (action === "login" && message.includes("Authorization page could not be loaded")) {
    return "Sign-in did not open. Try again in a minute.";
  }
  if (action === "login" && message.includes("did not approve access")) {
    return "The sign-in window closed before sign-in finished. Try again.";
  }
  if (message === "configuration_required") return "Sign-in is not working right now.";
  if (message === "api_configuration_required") {
    return "Sharing jobs is not available right now.";
  }
  if (message === "reauthentication_required" || message === "authentication_required") {
    return "Sign in again to continue.";
  }
  if (message === "capture_required") {
    return "Press Read this page again before you share the job.";
  }
  if (message === "private_save_unsupported") {
    return "This job can be shared, but not saved privately.";
  }
  if (message === "retention_policy_required") {
    return "Sharing jobs is not available right now.";
  }
  if (message === "contribution_capability_disabled") {
    return "Sharing jobs is switched off right now.";
  }
  if (message === "development_contribution_disabled") {
    return "Jobs from this site cannot be shared yet.";
  }
  if (message === "queue_capacity_reached") {
    return "Too many jobs are waiting to be shared. Try again later.";
  }
  if (message === "contribution_request_too_large") {
    return "The job details are too large to send. This job cannot be shared. No shortened text was shared.";
  }
  if (message === "token_request_failed") {
    if (action !== "login" && notReached(error))
      return "ApplyDash cannot be reached right now. Check your connection, then try again.";
    return action === "login"
      ? "Sign-in did not finish. Try again in a minute."
      : "You are signed out. Sign in again to continue.";
  }
  if (message === "invalid_token_response") {
    return "Sign-in did not finish. Sign in again to continue.";
  }
  if (message === "invalid_token_identity") {
    return "Your account could not be confirmed. Sign in again to continue.";
  }
  if (message === "identity_changed") {
    return "A different account answered, so you are not signed in. Sign in again before you share a job.";
  }
  if (message === "required_scope_missing") {
    return "Sign-in worked, but your account is missing a permission. Contact support.";
  }
  if (
    message === "provider_error" ||
    message.includes("authorization callback") ||
    message.includes("callback state")
  ) {
    return "Sign-in could not be confirmed. Sign in again.";
  }
  if (message === "revocation_failed") {
    return "You are signed out on this device and its saved data was cleared, but signing out everywhere could not be confirmed.";
  }
  return "The action did not complete.";
}

/** Causes with a fixed name of our own. Any other error stays unnamed: it may hold private text. */
const NAMED_CAUSES = [
  "configuration_required",
  "api_configuration_required",
  "retention_policy_required",
  "token_request_failed",
  "invalid_token_response",
  "invalid_token_identity",
  "identity_changed",
  "required_scope_missing",
  "revocation_failed",
  "provider_error",
];

/** The technical cause, as a fixed name for support. Shown apart from what the candidate reads. */
export function actionErrorCause(error: unknown, action: string): string | undefined {
  const message = error instanceof Error ? error.message : "";
  if (message === "token_request_failed" && notReached(error)) return "sign_in_not_reached";
  if (NAMED_CAUSES.includes(message)) return message;
  if (message.includes("authorization callback") || message.includes("callback state"))
    return "sign_in_answer_rejected";
  // The usual cause is that the sign-in provider does not know this extension's callback address.
  if (action === "login" && message.includes("Authorization page could not be loaded"))
    return "sign_in_page_not_loaded";
  return undefined;
}
