"use client";

import type {
  NotificationDeliveryStatus,
  NotificationPreferences,
} from "@ai-job-apply/api-contracts";
import { useCallback, useEffect, useRef, useState } from "react";

type View =
  | { status: "loading" }
  | { status: "absent" }
  | { status: "error" }
  | { status: "ready"; delivery: NotificationDeliveryStatus; preferences: NotificationPreferences };

interface Draft {
  emailEnabled: boolean;
  quietEnabled: boolean;
  start: string;
  end: string;
}

/** One switch or the pair of times, and how saving it went. */
interface Notice {
  about: "email" | "quiet";
  state: "saving" | "saved" | "failed" | "changed";
  /** What to send again, for times the person typed. */
  retry?: Partial<Draft>;
}

const noticeText: Readonly<Record<Notice["state"], string>> = {
  saving: "Saving…",
  saved: "Saved.",
  failed: "Could not save, so nothing changed. Try again.",
  changed: "These settings were changed somewhere else. This is how they are now.",
};

export function minutesToTime(minutes: number): string {
  const hours = String(Math.floor(minutes / 60)).padStart(2, "0");
  return `${hours}:${String(minutes % 60).padStart(2, "0")}`;
}

export function timeToMinutes(value: string): number | undefined {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  return match ? Number(match[1]) * 60 + Number(match[2]) : undefined;
}

function draftFrom(preferences: NotificationPreferences): Draft {
  return {
    emailEnabled: preferences.emailEnabled,
    quietEnabled: preferences.quietHours.enabled,
    start: minutesToTime(preferences.quietHours.startMinute),
    end: minutesToTime(preferences.quietHours.endMinute),
  };
}

function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

async function call(
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; json: () => Promise<unknown> }> {
  const response = await fetch(`/api/platform/notifications${path}`, {
    method,
    cache: "no-store",
    // A change saves itself, so it must still arrive when the person leaves the page right away.
    keepalive: method === "PUT" && path === "/preferences",
    ...(body === undefined
      ? {}
      : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  return { status: response.status, json: () => response.json().catch(() => ({})) };
}

/**
 * Where the candidate hears about new inbox items. The inbox itself is always on and keeps every
 * update; email is an extra, off until the candidate turns it on.
 */
export function NotificationSettings({ authenticated }: { authenticated: boolean }) {
  const [view, setView] = useState<View>({ status: "loading" });
  const [draft, setDraft] = useState<Draft>();
  const [notice, setNotice] = useState<Notice>();
  /** What the server holds. Every save starts from this, one after another. */
  const saved = useRef<NotificationPreferences | undefined>(undefined);
  const queue = useRef<Promise<void>>(Promise.resolve());

  const load = useCallback(async () => {
    try {
      // The account email is the notification address. Recording it can fail (for example when the
      // provider has not verified it); the status below then shows no address.
      await call("PUT", "/delivery/email").catch(() => undefined);
      const [deliveryResponse, preferencesResponse] = await Promise.all([
        call("GET", "/delivery"),
        call("GET", "/preferences"),
      ]);
      if (deliveryResponse.status === 404 || preferencesResponse.status === 404)
        return setView({ status: "absent" });
      if (deliveryResponse.status !== 200 || preferencesResponse.status !== 200)
        return setView({ status: "error" });
      const delivery = (await deliveryResponse.json()) as NotificationDeliveryStatus;
      const preferences = (await preferencesResponse.json()) as NotificationPreferences;
      saved.current = preferences;
      setView({ status: "ready", delivery, preferences });
      setDraft(draftFrom(preferences));
    } catch {
      setView({ status: "error" });
    }
  }, []);

  useEffect(() => {
    if (authenticated) void load();
  }, [authenticated, load]);

  if (!authenticated || view.status === "absent") return null;
  if (view.status === "loading") return <p role="status">Loading notification settings...</p>;
  if (view.status === "error" || !draft) {
    return (
      <section className="notification-settings" aria-labelledby="notification-settings-heading">
        <h2 id="notification-settings-heading">Notifications</h2>
        <p role="alert">
          Notification settings are temporarily unavailable.{" "}
          <button type="button" onClick={() => void load()}>
            Try again
          </button>
        </p>
      </section>
    );
  }

  const { delivery } = view;
  const email = delivery.email;
  const emailVerified = email?.state === "verified";
  const startMinute = timeToMinutes(draft.start);
  const endMinute = timeToMinutes(draft.end);
  const quietInvalid =
    draft.quietEnabled &&
    (startMinute === undefined || endMinute === undefined || startMinute === endMinute);

  /** Saves one change on top of what the server holds. A switch that cannot be saved goes back. */
  function save(about: Notice["about"], change: Partial<Draft>, typed = false) {
    setDraft((current) => (current ? { ...current, ...change } : current));
    setNotice({ about, state: "saving" });
    queue.current = queue.current.then(async () => {
      const held = saved.current;
      if (!held) return;
      const next = { ...draftFrom(held), ...change };
      let status = 0;
      try {
        const response = await call("PUT", "/preferences", {
          expectedVersion: held.version,
          emailEnabled: next.emailEnabled && emailVerified,
          quietHours: {
            enabled: next.quietEnabled,
            startMinute: timeToMinutes(next.start) ?? held.quietHours.startMinute,
            endMinute: timeToMinutes(next.end) ?? held.quietHours.endMinute,
            timeZone: next.quietEnabled ? browserTimeZone() : held.quietHours.timeZone,
          },
        });
        status = response.status;
        if (status === 200) {
          saved.current = (await response.json()) as NotificationPreferences;
          return setNotice({ about, state: "saved" });
        }
      } catch {
        // Treated like any other failed save.
      }
      if (status === 409) {
        await load();
        return setNotice({ about, state: "changed" });
      }
      if (!typed) {
        const before = draftFrom(held);
        setDraft((current) =>
          current
            ? {
                ...current,
                ...("emailEnabled" in change ? { emailEnabled: before.emailEnabled } : {}),
                ...("quietEnabled" in change ? { quietEnabled: before.quietEnabled } : {}),
              }
            : current,
        );
      }
      setNotice({ about, state: "failed", ...(typed ? { retry: change } : {}) });
    });
  }

  /** Times are saved together when the person leaves a field, and only as a valid pair. */
  function saveTimes() {
    const held = saved.current;
    if (!held || !draft?.quietEnabled || quietInvalid) return;
    const before = draftFrom(held);
    if (before.quietEnabled && before.start === draft.start && before.end === draft.end) return;
    save("quiet", { quietEnabled: true, start: draft.start, end: draft.end }, true);
  }

  function switchQuietHours(enabled: boolean) {
    const pair = draft ? [timeToMinutes(draft.start), timeToMinutes(draft.end)] : [];
    const valid = pair[0] !== undefined && pair[1] !== undefined && pair[0] !== pair[1];
    if (enabled && !valid) {
      // Nothing to save yet: the two times have to be chosen first.
      setDraft((current) => (current ? { ...current, quietEnabled: true } : current));
      setNotice(undefined);
      return;
    }
    save(
      "quiet",
      enabled && draft
        ? { quietEnabled: true, start: draft.start, end: draft.end }
        : { quietEnabled: enabled },
    );
  }

  const noticeFor = (about: Notice["about"]) =>
    notice?.about === about ? (
      <p
        className="notification-note"
        role={notice.state === "failed" || notice.state === "changed" ? "alert" : "status"}
      >
        {notice.retry ? "Could not save the times." : noticeText[notice.state]}
        {notice.retry && (
          <>
            {" "}
            <button
              type="button"
              className="link-button"
              onClick={() => notice.retry && save(about, notice.retry, true)}
            >
              Try again
            </button>
          </>
        )}
      </p>
    ) : null;

  return (
    <section className="notification-settings" aria-labelledby="notification-settings-heading">
      <div className="section-heading">
        <h2 id="notification-settings-heading">How you hear about updates</h2>
      </div>
      <p>
        Your inbox always keeps every update. You can also get an email. It contains no details
        about your applications; it only tells you to open the inbox.
      </p>

      <h3>Email</h3>
      {email?.state === "verified" ? (
        <label>
          <input
            type="checkbox"
            checked={draft.emailEnabled}
            onChange={(event) => save("email", { emailEnabled: event.target.checked })}
          />{" "}
          Email me at <strong>{email.address}</strong> when something new is in my inbox
        </label>
      ) : email?.state === "suppressed" ? (
        <p role="alert">
          We could not deliver to {email.address}, so email notifications are off. Change the email
          address on your account to turn them back on.
        </p>
      ) : (
        <p>
          Email notifications use the email address you signed up with, and we could not confirm it
          yet. Reload this page. If it stays this way, check that your sign-in provider has verified
          the address.
        </p>
      )}

      {noticeFor("email")}

      <h3>Quiet hours</h3>
      <label>
        <input
          type="checkbox"
          checked={draft.quietEnabled}
          onChange={(event) => switchQuietHours(event.target.checked)}
        />{" "}
        Hold email notifications during these hours
      </label>
      {draft.quietEnabled && (
        <div>
          <label>
            From
            <input
              type="time"
              value={draft.start}
              onChange={(event) => setDraft({ ...draft, start: event.target.value })}
              onBlur={saveTimes}
            />
          </label>
          <label>
            Until
            <input
              type="time"
              value={draft.end}
              onChange={(event) => setDraft({ ...draft, end: event.target.value })}
              onBlur={saveTimes}
            />
          </label>
          <p>
            Times use your browser&apos;s time zone ({browserTimeZone()}). Items that need attention
            right away still arrive.
          </p>
          {quietInvalid && (
            <p role="alert">Choose two different times. Nothing is saved until you do.</p>
          )}
        </div>
      )}

      {!quietInvalid && noticeFor("quiet")}
    </section>
  );
}
