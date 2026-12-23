"use client";

import { useEffect } from "react";
import {
  installSessionExpiryGuard,
  SESSION_EXPIRED_NOTICE,
  SESSION_EXPIRED_SIGN_OUT_PATH,
  SESSION_NOTICE_COOKIE,
} from "../lib/session-expiry";

/** Signs the candidate out when the platform says their session can no longer be used. */
export function SessionExpiryGuard() {
  useEffect(
    () =>
      installSessionExpiryGuard(window, () => {
        // biome-ignore lint/suspicious/noDocumentCookie: the Cookie Store API is not in every browser
        document.cookie = `${SESSION_NOTICE_COOKIE}=${SESSION_EXPIRED_NOTICE}; Max-Age=120; Path=/; SameSite=Lax`;
        window.location.assign(SESSION_EXPIRED_SIGN_OUT_PATH);
      }),
    [],
  );
  return null;
}
