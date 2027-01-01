import { validateApplication } from "@ai-job-apply/api-contracts/browser-validators";
import { applicationExecutionApi } from "./application-execution-api";
import { readJson } from "./application-handoff";
import { RECOVERY_BUDGET_MS } from "./execution-budget";
import { fillProviderForUrl } from "./providers";
import { isTokenRenewal } from "./session-change";
import { notifyPanel } from "./side-panel";
import {
  isSubmissionSignalMessage,
  SUBMISSION_WATCH,
  type SubmissionWatchMessage,
} from "./submission-watch-protocol";

export interface HandedOverApplication {
  applicationId: string;
  attemptId: string;
  packetHash: string;
  ownerFence: string;
  tabId: number;
  employerUrl: string;
  /** The run itself pressed submit before it ended without a confirmation. */
  submitPressed: boolean;
}

/** Identifiers, the employer address and times. Never an answer, a file, a token or page content. */
interface Watch {
  applicationId: string;
  attemptId: string;
  packetHash: string;
  ownerFence: string;
  employerUrl: string;
  tabIds: number[];
  untilMs: number;
  pressedAtMs?: number;
  /** The tab submit was last pressed in; only that tab can show the answer to it. */
  pressedTabId?: number;
  observedAtMs?: number;
  /** Kept, so a report sent again is the same command to the platform. */
  commandId: string;
  tries: number;
}

export const WATCH_STORAGE_KEY = "applicationSubmissionWatches";
export const WATCH_ALARM = "application-submission-report";
const WATCH_MS = 12 * 60 * 60_000;
/** A press this old no longer explains a confirmation page. Room for a challenge in between. */
const PRESS_MS = 15 * 60_000;
const MAXIMUM_WATCHES = 10;
const MAXIMUM_TABS = 5;
/** One a minute: past the platform's own 15-minute sweep of an attempt that never reported. */
const MAXIMUM_TRIES = 30;
const QUICK_RETRY_MS = 3_000;

const unavailable = () => Error("ApplicationSubmissionWatchUnavailable");

/**
 * Recognizes that the candidate submitted an application the extension filled (ADR-053 amendment
 * 2026-12-23). A run that ends without a confirmation arms it. It records a submission only when, in
 * the same tab, submit was pressed on this posting's form and the provider then showed its own
 * accepted state. Everything else is left to the candidate's Record submission.
 *
 * It lives in session storage, so a restarted worker goes on watching and a closed browser forgets.
 */
export function installSubmissionWatch(options: {
  apiOrigin: string;
  identity(signal: AbortSignal): Promise<{ accessToken: string; identityFence: string }>;
  /** ApplyDash has recorded that the employer confirmed this application. */
  onConfirmed?(applicationId: string): void;
}) {
  // One at a time: two page signals must never read and write the same list at once.
  let tail: Promise<unknown> = Promise.resolve();
  function queued<T>(work: () => Promise<T>): Promise<T> {
    const result = tail.then(work);
    tail = result.catch(() => undefined);
    return result;
  }
  async function read(): Promise<Watch[]> {
    const stored = (await chrome.storage.session.get(WATCH_STORAGE_KEY))[WATCH_STORAGE_KEY];
    return Array.isArray(stored)
      ? (stored as Watch[]).filter((watch) => Date.now() < watch.untilMs)
      : [];
  }
  const write = (watches: Watch[]) =>
    watches.length
      ? chrome.storage.session.set({ [WATCH_STORAGE_KEY]: watches })
      : chrome.storage.session.remove(WATCH_STORAGE_KEY);
  /** Changes one watch, or removes it when `change` answers undefined. */
  const update = (applicationId: string, change: (watch: Watch) => Watch | undefined) =>
    queued(async () => {
      await write(
        (await read()).flatMap((watch) => {
          if (watch.applicationId !== applicationId) return [watch];
          const next = change(watch);
          return next ? [next] : [];
        }),
      );
    });

  const relevant = (watch: Watch, url: string | undefined) => {
    const submission = fillProviderForUrl(watch.employerUrl)?.submission;
    return (
      url !== undefined &&
      submission !== undefined &&
      (submission.samePosting(watch.employerUrl, url) ||
        submission.confirmationUrl(watch.employerUrl, url))
    );
  };

  /** Puts the looking half in the page. It needs no permission beyond the provider's own site. */
  async function look(tabId: number, watches: readonly Watch[]) {
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      files: ["submission-watch.js"],
      world: "ISOLATED",
    });
    for (const watch of watches) {
      const message: SubmissionWatchMessage = {
        schema: SUBMISSION_WATCH,
        applicationId: watch.applicationId,
        employerUrl: watch.employerUrl,
        untilMs: watch.untilMs,
      };
      await chrome.tabs.sendMessage(tabId, message, { frameId: 0 });
    }
  }
  async function lookAt(tabId: number, url: string | undefined) {
    const watches = (await queued(read)).filter(
      (watch) =>
        watch.observedAtMs === undefined && watch.tabIds.includes(tabId) && relevant(watch, url),
    );
    if (watches.length) await look(tabId, watches);
  }

  async function report(watch: Watch): Promise<"done" | "again"> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), RECOVERY_BUDGET_MS);
    try {
      const session = await options.identity(controller.signal);
      // Another account is signed in: it must never receive or record this application.
      if (session.identityFence !== watch.ownerFence) return "done";
      const application = await readJson(
        new URL(`/v1/applications/${watch.applicationId}`, options.apiOrigin),
        session.accessToken,
        controller.signal,
      );
      if (!validateApplication(application) || application.id !== watch.applicationId)
        throw unavailable();
      const attempt = application.attempts.find((candidate) => candidate.id === watch.attemptId);
      const handedOver = attempt?.status === "ambiguous" || attempt?.status === "taken_over";
      // Already recorded, or answered by the candidate: that stands, and nothing is added to it.
      if (!attempt || (!handedOver && attempt.status !== "dispatched")) return "done";
      if (watch.observedAtMs === undefined) return "done";
      const observedAt = new Date(watch.observedAtMs).toISOString();
      const encoded = new TextEncoder().encode(
        JSON.stringify({
          v: 1,
          attemptId: watch.attemptId,
          packetHash: watch.packetHash,
          adapterVersion: attempt.adapterVersion,
          documentUrl: watch.employerUrl,
          pressedAt: watch.pressedAtMs,
          observedAt: watch.observedAtMs,
        }),
      );
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoded));
      const confirmation = {
        kind: "provider_confirmation_page" as const,
        observedAt,
        fingerprintSha256: [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join(""),
      };
      const api = applicationExecutionApi({
        apiOrigin: options.apiOrigin,
        accessToken: session.accessToken,
        applicationId: watch.applicationId,
        deadline: Date.now() + RECOVERY_BUDGET_MS,
        signal: controller.signal,
      });
      const recorded = handedOver
        ? await api.confirm(
            watch.attemptId,
            { kind: "provider_confirmation", confirmation },
            watch.commandId,
          )
        : // The run's own report never arrived: this is its result.
          await api.result(
            watch.attemptId,
            { kind: "confirmed", confirmation },
            `${watch.commandId}-r`,
          );
      if (recorded.id !== watch.applicationId || recorded.status !== "applied") throw unavailable();
      options.onConfirmed?.(watch.applicationId);
      notifyPanel();
      return "done";
    } catch {
      return "again";
    } finally {
      clearTimeout(timer);
    }
  }

  let reporting: Promise<void> | undefined;
  /** Sends what was observed. A failure is tried again; giving up leaves the candidate's prompt. */
  function deliver(): Promise<void> {
    reporting ??= (async () => {
      const due = (await queued(read)).filter((watch) => watch.observedAtMs !== undefined);
      if (!due.length) {
        await chrome.alarms.clear(WATCH_ALARM);
        return;
      }
      // Before the first attempt: a worker stopped in the middle of it is woken to try again.
      await chrome.alarms.create(WATCH_ALARM, { delayInMinutes: 1 });
      let again = false;
      for (const watch of due) {
        const outcome = await report(watch);
        await update(watch.applicationId, (current) => {
          if (current.attemptId !== watch.attemptId) return current;
          if (outcome === "done" || current.tries + 1 >= MAXIMUM_TRIES) return undefined;
          again = true;
          return { ...current, tries: current.tries + 1 };
        });
      }
      if (!again) {
        await chrome.alarms.clear(WATCH_ALARM);
        return;
      }
      // The first retries come sooner: the candidate is on their way back to ApplyDash.
      if (due.some((watch) => watch.tries < 2)) setTimeout(() => void deliver(), QUICK_RETRY_MS);
    })()
      .catch(() => undefined)
      .finally(() => {
        reporting = undefined;
      });
    return reporting;
  }

  async function signal(applicationId: string, kind: "pressed" | "accepted", tabId: number) {
    const url = (await chrome.tabs.get(tabId)).url;
    let observed = false;
    await queued(async () => {
      const watches = await read();
      const watch = watches.find((candidate) => candidate.applicationId === applicationId);
      if (!watch?.tabIds.includes(tabId) || watch.observedAtMs !== undefined) return;
      const now = Date.now();
      if (kind === "pressed") {
        // The page may already be on its way to the confirmation address.
        if (!relevant(watch, url)) return;
        watch.pressedAtMs = now;
        watch.pressedTabId = tabId;
        // A press belongs to one application: an earlier one in this tab no longer waits for a page.
        for (const other of watches)
          if (other !== watch && other.pressedTabId === tabId && !other.observedAtMs) {
            delete other.pressedAtMs;
            delete other.pressedTabId;
          }
      } else {
        const submission = fillProviderForUrl(watch.employerUrl)?.submission;
        if (
          !url ||
          !submission?.confirmationUrl(watch.employerUrl, url) ||
          watch.pressedAtMs === undefined ||
          now - watch.pressedAtMs > PRESS_MS ||
          // A provider that answers in a new tab: that tab was opened from the watched one.
          (watch.pressedTabId !== tabId && !watch.tabIds.includes(watch.pressedTabId ?? -1))
        )
          return;
        watch.observedAtMs = now;
        observed = true;
      }
      await write(watches);
    });
    if (observed) await deliver();
  }

  chrome.runtime.onMessage.addListener((message: unknown, sender) => {
    const tabId = sender.tab?.id;
    if (
      isSubmissionSignalMessage(message) &&
      sender.id === chrome.runtime.id &&
      sender.frameId === 0 &&
      tabId !== undefined &&
      !sender.tab?.incognito
    )
      void signal(message.applicationId, message.signal, tabId).catch(() => undefined);
    return false;
  });
  chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
    // Once as the new page starts (the script waits for its document), and once when it is done.
    if (change.status === "loading" || change.status === "complete" || change.url !== undefined)
      void lookAt(tabId, change.url ?? tab?.url).catch(() => undefined);
  });
  chrome.tabs.onCreated.addListener((tab) => {
    const { id, openerTabId } = tab;
    if (id === undefined || openerTabId === undefined || tab.incognito) return;
    void queued(async () => {
      const watches = await read();
      const from = watches.filter(
        (watch) => watch.tabIds.includes(openerTabId) && watch.tabIds.length < MAXIMUM_TABS,
      );
      if (!from.length) return;
      for (const watch of from) watch.tabIds.push(id);
      await write(watches);
    }).catch(() => undefined);
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    void queued(async () => {
      const watches = await read();
      if (!watches.some((watch) => watch.tabIds.includes(tabId))) return;
      for (const watch of watches) watch.tabIds = watch.tabIds.filter((id) => id !== tabId);
      // What was already observed is still reported.
      await write(watches.filter((watch) => watch.tabIds.length || watch.observedAtMs));
    }).catch(() => undefined);
  });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === WATCH_ALARM) void deliver();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (
      area === "session" &&
      Object.hasOwn(changes, "auth0Session") &&
      !isTokenRenewal(changes.auth0Session)
    )
      void queued(() => write([])).catch(() => undefined);
  });

  return {
    /** The run ended and the submit is the candidate's, or the run's own press was not answered. */
    async arm(handedOver: HandedOverApplication): Promise<void> {
      const { submitPressed, tabId, ...identifiers } = handedOver;
      const now = Date.now();
      const watch: Watch = {
        ...identifiers,
        tabIds: [tabId],
        untilMs: now + WATCH_MS,
        commandId: crypto.randomUUID(),
        tries: 0,
        ...(submitPressed ? { pressedAtMs: now, pressedTabId: tabId } : {}),
      };
      try {
        await queued(async () => {
          const others = (await read()).filter(
            (candidate) => candidate.applicationId !== watch.applicationId,
          );
          await write([...others.slice(-(MAXIMUM_WATCHES - 1)), watch]);
        });
        await lookAt(tabId, (await chrome.tabs.get(tabId)).url);
      } catch {
        // Not watched: the candidate records the outcome, as before.
      }
    },
    deliver,
  };
}
