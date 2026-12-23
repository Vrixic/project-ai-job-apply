/**
 * A candidate whose session cookie is still there but whose access token can no longer be had (it
 * expired and could not be refreshed) is neither signed in nor signed out: the header still shows
 * their name while every request fails. The BFF says so with the problem code `session_expired`
 * (and only for this), and the signed-in pages answer by ending the session through the existing
 * sign-out, which also asks for the cleanup of temporary application documents.
 */
export const SESSION_EXPIRED_SIGN_OUT_PATH = "/auth/logout?reason=session_expired";

/**
 * Says why on the home page, which is where the sign-out ends when the deployment has no
 * signed-out page. It holds only this fixed word and lasts two minutes.
 */
export const SESSION_NOTICE_COOKIE = "session_notice";
export const SESSION_EXPIRED_NOTICE = "expired";

export const SESSION_RENEW_PATH = "/api/session/renew";
/** Renewing starts this long before the access token ends, so a slow request never outlives it. */
const RENEW_BEFORE_MILLISECONDS = 60_000;
/** After this long the page's request goes ahead anyway; the BFF still answers for the session. */
const RENEW_WAIT_MILLISECONDS = 8_000;

interface GuardedWindow {
  fetch: typeof fetch;
  location: { origin: string; href: string };
  navigator?: { locks?: Pick<LockManager, "request"> };
}

function requestUrl(input: RequestInfo | URL, base: string): URL | undefined {
  try {
    const value = input instanceof Request ? input.url : String(input);
    return new URL(value, base);
  } catch {
    return undefined;
  }
}

async function problemCode(response: Response): Promise<string | undefined> {
  try {
    if (!(response.headers.get("content-type") ?? "").includes("json")) return undefined;
    const body = (await response.json()) as { code?: unknown };
    return typeof body.code === "string" ? body.code : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Keeps the access token fresh. `ready` resolves at once while the token has time left; otherwise it
 * waits for one renewal, shared by every request of the page and taken in turn between tabs.
 */
function sessionRenewal(
  target: GuardedWindow,
  send: typeof fetch,
  secondsLeft: number,
  onExpired: () => void,
): () => Promise<void> {
  const until = (seconds: number) => Date.now() + seconds * 1000 - RENEW_BEFORE_MILLISECONDS;
  let renewAt = until(secondsLeft);
  let pending: Promise<void> | undefined;
  const renew = async () => {
    // `keepalive` lets the new cookie arrive even when the page is left in the meantime.
    const response = await send.call(target, SESSION_RENEW_PATH, {
      method: "POST",
      cache: "no-store",
      keepalive: true,
    });
    if (response.status === 401) {
      if ((await problemCode(response)) === "session_expired") onExpired();
      return;
    }
    if (!response.ok) return;
    const body = (await response.json()) as { secondsLeft?: unknown };
    if (typeof body.secondsLeft === "number") renewAt = until(body.secondsLeft);
  };
  return () => {
    if (Date.now() < renewAt) return Promise.resolve();
    if (!pending) {
      const locks = target.navigator?.locks;
      pending = (async () => {
        try {
          await (locks ? locks.request("session-renewal", renew) : renew());
        } catch {
          // The request goes ahead; the BFF renews or reports the session itself.
        }
      })().finally(() => {
        pending = undefined;
      });
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, RENEW_WAIT_MILLISECONDS);
    });
    return Promise.race([pending, waited]).finally(() => clearTimeout(timer));
  };
}

/**
 * Watches the page's own requests to its BFF (`/api/...`). The first `session_expired` answer
 * starts the sign-out; later ones, from the other requests of the same burst, do nothing more.
 * Every other response, including a plain "authentication required" (which the account-deletion
 * flow uses to ask for a recent sign-in), is left to the page. With `secondsLeft`, requests also wait
 * for the access token to be renewed first when it is about to end. Returns the function that
 * removes it.
 */
export function installSessionExpiryGuard(
  target: GuardedWindow,
  signOut: () => void,
  secondsLeft = Number.POSITIVE_INFINITY,
): () => void {
  const original = target.fetch;
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    signOut();
  };
  const ready = sessionRenewal(target, original, secondsLeft, end);
  const guarded: typeof fetch = async (input, init) => {
    const url = requestUrl(input, target.location.href);
    const ours =
      url?.origin === target.location.origin && url.pathname.startsWith("/api/") === true;
    if (ours) await ready();
    const response = await original.call(target, input, init);
    if (ours && !ended && response.status === 401) {
      void problemCode(response.clone()).then((code) => {
        if (code === "session_expired") end();
      });
    }
    return response;
  };
  target.fetch = guarded;
  return () => {
    if (target.fetch === guarded) target.fetch = original;
  };
}
