export function safeActionErrorMessage(error: unknown, action: string): string {
  if (action.startsWith("application_native_"))
    return "Press Apply on the ApplyDash website, then open the matching employer page.";
  if (action === "application_form_capture")
    return "Open the exact employer page of this application, then try again. A page Autofill does not know is yours to fill in.";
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
  // The browser's own sign-in window errors (chrome.identity.launchWebAuthFlow). Auth0 answers an
  // unregistered callback URL with an error page, which the browser reports as one of these two.
  if (action === "login" && message.includes("Authorization page could not be loaded")) {
    return "Auth0 did not open the sign-in page. Register this extension's exact callback URL in the Auth0 application, then try again.";
  }
  if (action === "login" && message.includes("did not approve access")) {
    return "The sign-in window closed before sign-in finished. If it showed an Auth0 error, register this extension's exact callback URL in the Auth0 application.";
  }
  if (message === "configuration_required") return "Public Auth0 configuration is required.";
  if (message === "api_configuration_required") {
    return "Configure the API origin before using account delivery.";
  }
  if (message === "reauthentication_required" || message === "authentication_required") {
    return "Log in again to continue.";
  }
  if (message === "capture_required") {
    return "Press Read this page again before you share the job.";
  }
  if (message === "private_save_unsupported") {
    return "This job can be shared, but not saved privately.";
  }
  if (message === "retention_policy_required") {
    return "Pending-item retention must be configured before adding a job.";
  }
  if (message === "contribution_capability_disabled") {
    return "Sharing jobs is switched off right now.";
  }
  if (message === "development_contribution_disabled") {
    return "Jobs from this site cannot be shared with this build yet.";
  }
  if (message === "queue_capacity_reached") {
    return "The delivery queue is full. Retry pending items or remove stopped items.";
  }
  if (message === "contribution_request_too_large") {
    return "The job details are too large to send. This job cannot be shared. No shortened text was shared.";
  }
  if (message === "token_request_failed") {
    return action === "login"
      ? "Auth0 did not accept the sign-in token exchange. Check the exact callback URL and application grants, then try again."
      : "Auth0 did not refresh the session. Sign in again to continue.";
  }
  if (message === "invalid_token_response") {
    return "Auth0 returned an invalid session response. Sign in again to continue.";
  }
  if (message === "invalid_token_identity") {
    return "Auth0 returned an invalid account identity. Sign in again to continue.";
  }
  if (message === "identity_changed") {
    return "Auth0 returned a different account during refresh. Sign in again before adding a job.";
  }
  if (message === "required_scope_missing") {
    return "The Auth0 application grant is missing a required API permission.";
  }
  if (
    message === "provider_error" ||
    message.includes("authorization callback") ||
    message.includes("callback state")
  ) {
    return "The authentication response was rejected. Start sign in again.";
  }
  if (message === "revocation_failed") {
    return "Auth0 revocation could not be confirmed. Local extension data was cleared.";
  }
  return "The action did not complete.";
}
