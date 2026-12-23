import { afterEach, describe, expect, it, vi } from "vitest";
import { installSessionExpiryGuard, SESSION_RENEW_PATH } from "./session-expiry";
import { renewSession } from "./session-renewal";

const ORIGIN = "https://app.example.test";
const request = (site = "same-origin") =>
  new Request(`${ORIGIN}${SESSION_RENEW_PATH}`, {
    method: "POST",
    headers: { "sec-fetch-site": site },
  });
const inSeconds = (seconds: number) => Math.floor(Date.now() / 1000) + seconds;
const auth0 = (secondsLeft: number | undefined) => ({
  getSession: vi.fn(async () =>
    secondsLeft === undefined ? null : { tokenSet: { expiresAt: inSeconds(secondsLeft) } },
  ),
  getAccessToken: vi.fn(async () => ({ token: "private-token", expiresAt: inSeconds(600) })),
});

afterEach(() => vi.restoreAllMocks());

describe("session renewal route", () => {
  it("renews a token that is about to end and never returns it", async () => {
    const session = auth0(30);
    const response = await renewSession(request(), session);
    const body = await response.text();
    expect(session.getAccessToken).toHaveBeenCalledWith({ refresh: true });
    expect(JSON.parse(body).secondsLeft).toBeGreaterThan(590);
    expect(body).not.toContain("private-token");
  });

  it("leaves a fresh token alone, so a second tab does not use a refresh token again", async () => {
    const session = auth0(500);
    expect((await renewSession(request(), session)).status).toBe(200);
    expect(session.getAccessToken).not.toHaveBeenCalled();
  });

  it("refuses other sites and people without a session", async () => {
    const session = auth0(0);
    expect((await renewSession(request("cross-site"), session)).status).toBe(403);
    expect(session.getSession).not.toHaveBeenCalled();
    expect((await renewSession(request(), auth0(undefined))).status).toBe(401);
  });

  it("says the session expired when it cannot be renewed", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const session = auth0(0);
    session.getAccessToken.mockRejectedValue(new Error("private-detail"));
    const body = await (await renewSession(request(), session)).text();
    expect(JSON.parse(body).code).toBe("session_expired");
    expect(body).not.toContain("private-detail");
  });
});

describe("session renewal in the page", () => {
  function setup(secondsLeft: number, renewal: () => Response | Promise<Response>) {
    const calls: string[] = [];
    const target = {
      fetch: vi.fn(async (input: RequestInfo | URL) => {
        calls.push(String(input));
        return String(input) === SESSION_RENEW_PATH ? renewal() : new Response("{}");
      }) as typeof fetch,
      location: { origin: ORIGIN, href: `${ORIGIN}/jobs` },
    };
    const signOut = vi.fn();
    installSessionExpiryGuard(target, signOut, secondsLeft);
    return { target, calls, signOut };
  }

  it("renews once, before a burst of requests, and not again while the token lasts", async () => {
    const { target, calls } = setup(0, () => Response.json({ secondsLeft: 600 }));
    await Promise.all([target.fetch("/api/a"), target.fetch("/api/b"), target.fetch("/api/c")]);
    await target.fetch("/api/d");
    expect(calls).toEqual([SESSION_RENEW_PATH, "/api/a", "/api/b", "/api/c", "/api/d"]);
  });

  it("does not renew a fresh token or for requests that are not to the BFF", async () => {
    const fresh = setup(600, () => Response.json({}));
    await fresh.target.fetch("/api/a");
    expect(fresh.calls).toEqual(["/api/a"]);
    const other = setup(0, () => Response.json({}));
    await other.target.fetch("https://other.example.test/api/a");
    expect(other.calls).toEqual(["https://other.example.test/api/a"]);
  });

  it("signs out when the session cannot be renewed, but not for an outage", async () => {
    const problem = (status: number, code: string) =>
      Response.json({ code }, { status, headers: { "content-type": "application/problem+json" } });
    const expired = setup(0, () => problem(401, "session_expired"));
    await expired.target.fetch("/api/a");
    expect(expired.signOut).toHaveBeenCalledTimes(1);
    const outage = setup(0, () => problem(503, "platform_unavailable"));
    await outage.target.fetch("/api/a");
    expect(outage.signOut).not.toHaveBeenCalled();
    expect(outage.calls).toContain("/api/a");
  });
});
