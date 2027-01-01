"use client";

import { useEffect, useState } from "react";

/** Sent after the candidate marks or dismisses an item, so the navigation count follows. */
export const INBOX_CHANGED_EVENT = "ai-job-apply:inbox-changed";

/**
 * The unread count for the navigation. `undefined` means it is not known (still loading, or the
 * platform is down), so the navigation shows the link without a count.
 */
export function useInboxUnread(authenticated: boolean): number | undefined {
  const [unread, setUnread] = useState<number>();
  useEffect(() => {
    if (!authenticated) return;
    let live = true;
    const read = async () => {
      try {
        const response = await fetch("/api/platform/notifications?state=unread&limit=1", {
          cache: "no-store",
        });
        if (!response.ok) return;
        const page: unknown = await response.json();
        const count =
          typeof page === "object" && page !== null
            ? (page as { unreadCount?: unknown }).unreadCount
            : undefined;
        if (live && typeof count === "number" && Number.isSafeInteger(count) && count >= 0)
          setUnread(count);
      } catch {
        // The link is shown without a count.
      }
    };
    const changed = () => void read();
    // A message may have come while the candidate was on the employer's page.
    const returned = () => {
      if (document.visibilityState === "visible") changed();
    };
    changed();
    window.addEventListener(INBOX_CHANGED_EVENT, changed);
    document.addEventListener("visibilitychange", returned);
    return () => {
      live = false;
      window.removeEventListener(INBOX_CHANGED_EVENT, changed);
      document.removeEventListener("visibilitychange", returned);
    };
  }, [authenticated]);
  return unread;
}
