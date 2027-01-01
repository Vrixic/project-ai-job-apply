import { describe, expect, it } from "vitest";
import { actionErrorCause, safeActionErrorMessage } from "../lib/action-error";

describe("extension privacy-safe action errors", () => {
  it.each([
    ["authorization_cancelled", "login", "Sign-in was cancelled."],
    ["access_denied", "login", "Sign-in was cancelled."],
    ["configuration_required", "login", "Sign-in is not working right now."],
    [
      "contribution_request_too_large",
      "enqueue",
      "The job details are too large to send. This job cannot be shared. No shortened text was shared.",
    ],
    ["development_contribution_disabled", "enqueue", "Jobs from this site cannot be shared yet."],
    ["token_request_failed", "login", "Sign-in did not finish. Try again in a minute."],
    ["token_request_failed", "refresh", "You are signed out. Sign in again to continue."],
    [
      "required_scope_missing",
      "login",
      "Sign-in worked, but your account is missing a permission. Contact support.",
    ],
    [
      "invalid_token_identity",
      "login",
      "Your account could not be confirmed. Sign in again to continue.",
    ],
    [
      "identity_changed",
      "refresh",
      "A different account answered, so you are not signed in. Sign in again before you share a job.",
    ],
    [
      "The authorization callback state did not match",
      "login",
      "Sign-in could not be confirmed. Sign in again.",
    ],
    [
      "revocation_failed",
      "logout",
      "You are signed out on this device and its saved data was cleared, but signing out everywhere could not be confirmed.",
    ],
  ])("projects %s during %s without raw provider detail", (error, action, expected) => {
    expect(safeActionErrorMessage(new Error(error), action)).toBe(expected);
  });

  it("names the cause apart, for support, and only causes of its own", () => {
    const cause = (text: string) => actionErrorCause(new Error(text), "login");
    expect(
      safeActionErrorMessage(new Error("Authorization page could not be loaded."), "login"),
    ).toBe("Sign-in did not open. Try again in a minute.");
    expect(cause("Authorization page could not be loaded.")).toBe("sign_in_page_not_loaded");
    expect(cause("token_request_failed")).toBe("token_request_failed");
    expect(cause("The authorization callback state did not match")).toBe("sign_in_answer_rejected");
    expect(cause("provider said: secret-token")).toBeUndefined();
  });

  it("does not call a session ended when nobody answered", () => {
    const silent = Object.assign(new Error("token_request_failed"), { unreached: true });
    expect(safeActionErrorMessage(silent, "refresh")).toContain("cannot be reached");
    expect(actionErrorCause(silent, "refresh")).toBe("sign_in_not_reached");
  });

  it("keeps unknown errors non-disclosing", () => {
    const message = safeActionErrorMessage(
      new Error("request included a token, provider body, and private identifier"),
      "login",
    );
    expect(message).toBe("The action did not complete.");
    expect(message).not.toContain("token");
    expect(message).not.toContain("provider body");
    expect(message).not.toContain("private identifier");
  });
});
