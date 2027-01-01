import { safeSignInReturnPath } from "./sign-in-return";

/** Which part of "Your data and account" the person chose before signing in again. */
export type CandidateRightsStep = "export" | "delete";

/**
 * A new sign-in with a second step, then back to the chosen part of Settings. `requestId` names a
 * request the person already made, so they can go on with it.
 */
export function candidateRightsReauthenticationPath(
  step: CandidateRightsStep,
  requestId?: string,
): string {
  const returnTo = safeSignInReturnPath(
    `/settings?account=${step}${requestId ? `&request=${requestId}` : ""}`,
  );
  return `/auth/login?returnTo=${encodeURIComponent(returnTo)}&max_age=0&acr_values=http%3A%2F%2Fschemas.openid.net%2Fpape%2Fpolicies%2F2007%2F06%2Fmulti-factor`;
}

/** Reads the chosen part back from the address after signing in. */
export function returnedCandidateRightsStep(
  search: string,
): { step: CandidateRightsStep; requestId?: string } | undefined {
  const parameters = new URLSearchParams(search);
  const step = parameters.get("account");
  if (step !== "export" && step !== "delete") return undefined;
  const request = parameters.get("request");
  const known =
    request !== null &&
    safeSignInReturnPath(`/settings?account=${step}&request=${request}`) !== "/";
  return { step, ...(known ? { requestId: request } : {}) };
}
