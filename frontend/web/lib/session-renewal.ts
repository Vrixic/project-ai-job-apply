import { logAccessTokenUnavailable } from "./access-token-failure";

/**
 * Renews the access token on its own, before the page's data requests need it (ADR-012, amended
 * 2026-12-23). The refresh token works once, so a renewal that rides on a slow data request is lost
 * when the page is left, and the next use of the old token ends the session. The browser asks for
 * this at most once at a time. The answer holds only the seconds left, never a token.
 */
const RENEW_WHEN_SECONDS_LEFT = 120;

interface RenewableSession {
  getAccessToken(options?: { refresh?: boolean }): Promise<{ expiresAt?: number }>;
  getSession(): Promise<{ tokenSet?: { expiresAt?: number } } | null>;
}

function problem(status: number, code: string, title: string): Response {
  return Response.json(
    { type: `urn:ai-job-apply:problem:${code}`, title, status, code },
    {
      status,
      headers: { "cache-control": "no-store", "content-type": "application/problem+json" },
    },
  );
}

export function accessTokenSecondsLeft(expiresAt: number | undefined, now = Date.now()): number {
  return typeof expiresAt === "number" ? Math.max(0, Math.floor(expiresAt - now / 1000)) : 0;
}

const answer = (secondsLeft: number) =>
  Response.json({ secondsLeft }, { headers: { "cache-control": "no-store" } });

export async function renewSession(request: Request, auth0: RenewableSession): Promise<Response> {
  if (request.headers.get("sec-fetch-site") !== "same-origin")
    return problem(403, "forbidden", "Not allowed");
  let secondsLeft: number;
  try {
    const session = await auth0.getSession();
    if (!session) return problem(401, "authentication_required", "Authentication required");
    secondsLeft = accessTokenSecondsLeft(session.tokenSet?.expiresAt);
  } catch {
    return problem(503, "platform_unavailable", "The platform API is unavailable");
  }
  // Another tab may have renewed it already; then there is nothing to do.
  if (secondsLeft > RENEW_WHEN_SECONDS_LEFT) return answer(secondsLeft);
  try {
    return answer(
      accessTokenSecondsLeft((await auth0.getAccessToken({ refresh: true })).expiresAt),
    );
  } catch (error) {
    logAccessTokenUnavailable(error);
    return problem(401, "session_expired", "The session has expired");
  }
}
