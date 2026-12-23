"use client";

import { useEffect, useRef } from "react";
import {
  installSessionExpiryGuard,
  SESSION_EXPIRED_NOTICE,
  SESSION_EXPIRED_SIGN_OUT_PATH,
  SESSION_NOTICE_COOKIE,
} from "../lib/session-expiry";

/**
 * Keeps the session going while the candidate works, and signs them out when the platform says it
 * can no longer be used. `secondsLeft` is what the access token had left when the page was made.
 */
export function SessionExpiryGuard({ secondsLeft }: { secondsLeft: number }) {
  // Only the first value counts: from then on the guard knows better than a re-rendered page.
  const initial = useRef(secondsLeft);
  useEffect(
    () =>
      installSessionExpiryGuard(
        window,
        () => {
          // biome-ignore lint/suspicious/noDocumentCookie: the Cookie Store API is not in every browser
          document.cookie = `${SESSION_NOTICE_COOKIE}=${SESSION_EXPIRED_NOTICE}; Max-Age=120; Path=/; SameSite=Lax`;
          window.location.assign(SESSION_EXPIRED_SIGN_OUT_PATH);
        },
        initial.current,
      ),
    [],
  );
  return null;
}
