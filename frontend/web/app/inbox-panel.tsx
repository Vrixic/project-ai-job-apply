"use client";

import type { NotificationInboxPage, NotificationItem } from "@ai-job-apply/api-contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { applicationsCall } from "../lib/applications-client";
import { type InboxJob, readInboxJobs } from "../lib/inbox-jobs";
import { INBOX_CHANGED_EVENT } from "./use-inbox-unread";

const copy: Record<NotificationItem["kind"], { title: string; detail: string }> = {
  application_review_needed: {
    title: "Review your application",
    detail: "An application is ready for you to review and approve.",
  },
  application_outcome_needed: {
    title: "Confirm whether it was submitted",
    detail:
      "We could not confirm that an application was submitted. Record what happened so it is not sent twice.",
  },
  application_confirmed: {
    title: "Application submitted",
    detail: "This application is recorded as submitted.",
  },
  test_notification: {
    title: "Test notification",
    detail: "You asked for this from your notification settings.",
  },
};

/** What to do about a job we can name: the line under its title, and the button. */
const jobCopy: Partial<Record<NotificationItem["kind"], { detail: string; action: string }>> = {
  application_review_needed: {
    detail: "Ready for you to check and apply.",
    action: "Check and apply",
  },
  application_outcome_needed: { detail: "Did you submit this one?", action: "Answer" },
  application_confirmed: { detail: "Submitted.", action: "Open" },
};

/** Short, with the year only when it is not this one. */
function shortTime(value: string): string {
  const date = new Date(value);
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }),
  });
}

type View =
  | { status: "loading" }
  | { status: "absent" }
  | { status: "error" }
  | { status: "ready"; items: NotificationItem[]; unreadCount: number; next?: string };

function isItem(value: unknown): value is NotificationItem {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { id?: unknown }).id === "string" &&
    (value as { kind?: unknown }).kind !== undefined &&
    Object.hasOwn(copy, (value as { kind: string }).kind)
  );
}

function parsePage(value: unknown): NotificationInboxPage | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const page = value as Partial<NotificationInboxPage>;
  if (!Array.isArray(page.items) || !page.items.every(isItem)) return undefined;
  if (typeof page.unreadCount !== "number") return undefined;
  return page as NotificationInboxPage;
}

/** The candidate's in-app action inbox. Items are derived; acting on one never changes an application. */
export function InboxPanel({
  authenticated,
  navigate = (path) => window.location.assign(path),
}: {
  authenticated: boolean;
  /** Replaceable so tests need not leave the page. */
  navigate?: (path: string) => void;
}) {
  const [view, setView] = useState<View>({ status: "loading" });
  const [busy, setBusy] = useState<string>();
  const [jobs, setJobs] = useState<ReadonlyMap<string, InboxJob>>(new Map());
  const askedFor = useRef(new Set<string>());
  const unmounted = useRef(new AbortController());

  useEffect(() => {
    if (unmounted.current.signal.aborted) {
      unmounted.current = new AbortController();
      askedFor.current.clear();
    }
    return () => unmounted.current.abort();
  }, []);

  const load = useCallback(async (cursor?: string) => {
    try {
      const query = new URLSearchParams({ limit: "25" });
      if (cursor) query.set("cursor", cursor);
      const response = await fetch(`/api/platform/notifications?${query}`, { cache: "no-store" });
      if (response.status === 404) return setView({ status: "absent" });
      const page = response.ok ? parsePage(await response.json()) : undefined;
      if (!page) return setView({ status: "error" });
      setView((current) => ({
        status: "ready",
        items:
          cursor && current.status === "ready" ? [...current.items, ...page.items] : page.items,
        unreadCount: page.unreadCount,
        ...(page.nextCursor ? { next: page.nextCursor } : {}),
      }));
    } catch {
      setView({ status: "error" });
    }
  }, []);

  useEffect(() => {
    if (authenticated) void load();
  }, [authenticated, load]);

  // The list is shown first. The jobs are filled in when they arrive, and never hold it up.
  const items = view.status === "ready" ? view.items : undefined;
  useEffect(() => {
    const missing = (items ?? [])
      .filter((item) => item.kind !== "test_notification")
      .map((item) => item.applicationId)
      .filter((id) => !askedFor.current.has(id));
    if (missing.length === 0) return;
    for (const id of missing) askedFor.current.add(id);
    void readInboxJobs(missing, unmounted.current.signal).then((found) => {
      if (found.size > 0 && !unmounted.current.signal.aborted) {
        setJobs((current) => new Map([...current, ...found]));
      }
    });
  }, [items]);

  async function dismiss(item: NotificationItem) {
    setBusy(item.id);
    try {
      const response = await fetch(`/api/platform/notifications/${item.id}/dismissal`, {
        method: "POST",
        cache: "no-store",
      });
      const updated: unknown = response.ok ? await response.json() : undefined;
      if (!isItem(updated)) return setView({ status: "error" });
      window.dispatchEvent(new Event(INBOX_CHANGED_EVENT));
      setView((current) =>
        current.status !== "ready"
          ? current
          : {
              ...current,
              items:
                updated.state === "dismissed" || updated.state === "expired"
                  ? current.items.filter((entry) => entry.id !== item.id)
                  : current.items.map((entry) => (entry.id === item.id ? updated : entry)),
              unreadCount:
                item.state === "unread" && updated.state !== "unread"
                  ? Math.max(0, current.unreadCount - 1)
                  : current.unreadCount,
            },
      );
    } catch {
      setView({ status: "error" });
    } finally {
      setBusy(undefined);
    }
  }

  /** Opening an item is seeing it. A failure here never keeps the application from opening. */
  async function markSeen(item: NotificationItem) {
    if (item.state !== "unread") return;
    await fetch(`/api/platform/notifications/${item.id}/acknowledgement`, {
      method: "POST",
      cache: "no-store",
    }).catch(() => undefined);
  }

  /** Opens the job the item is about, with its application, rather than the whole job list. */
  async function open(item: NotificationItem) {
    setBusy(item.id);
    const [result] = await Promise.all([
      applicationsCall("GET", `/api/platform/applications/${item.applicationId}`),
      markSeen(item),
    ]);
    navigate(
      result.ok
        ? `/jobs?job=${encodeURIComponent(result.application.canonicalJobId)}&application=${encodeURIComponent(item.applicationId)}`
        : "/jobs",
    );
    setBusy(undefined);
  }

  if (!authenticated) return null;
  return (
    <section aria-labelledby="inbox-heading" className="inbox">
      <h2 id="inbox-heading">Inbox</h2>
      {view.status === "loading" ? <p role="status">Loading...</p> : null}
      {view.status === "absent" ? <p>The inbox is not available yet.</p> : null}
      {view.status === "error" ? (
        <p role="alert">
          The inbox is temporarily unavailable.{" "}
          <button type="button" onClick={() => void load()}>
            Try again
          </button>
        </p>
      ) : null}
      {view.status === "ready" && view.items.length === 0 ? (
        <div className="inbox-empty">
          <h3>Nothing here yet</h3>
          <p>
            Applications that are ready to check, or that need an answer from you, show up here.
          </p>
          <a className="button-link" href="/jobs">
            Find jobs
          </a>
        </div>
      ) : null}
      {view.status === "ready" && view.items.length > 0 ? (
        <>
          <ul className="inbox-list">
            {view.items.map((item) => {
              const job = jobs.get(item.applicationId);
              const named = job ? jobCopy[item.kind] : undefined;
              const title = job && named ? `${job.title}, ${job.company}` : copy[item.kind].title;
              const action = named?.action ?? "Open application";
              return (
                <li key={item.id} data-state={item.state} data-urgency={item.urgency}>
                  <h3>
                    {title}
                    {item.urgency === "high" ? (
                      <span className="inbox-flag"> Needs attention</span>
                    ) : null}
                  </h3>
                  <p>{named?.detail ?? copy[item.kind].detail}</p>
                  <p>
                    <time dateTime={item.createdAt}>{shortTime(item.createdAt)}</time>
                  </p>
                  <div className="inbox-actions">
                    {item.kind === "test_notification" ? null : (
                      <button
                        type="button"
                        disabled={busy === item.id}
                        aria-label={named ? `${action}: ${title}` : undefined}
                        onClick={() => void open(item)}
                      >
                        {action}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busy === item.id}
                      aria-label={`Dismiss: ${title}`}
                      onClick={() => void dismiss(item)}
                    >
                      Dismiss
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
          {view.next ? (
            <button type="button" onClick={() => void load(view.next)}>
              Show more
            </button>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
