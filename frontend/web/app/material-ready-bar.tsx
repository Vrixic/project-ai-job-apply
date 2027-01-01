"use client";

import type { Application } from "@ai-job-apply/api-contracts";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  APPLICATIONS_CHANGED_EVENT,
  applicationsCall,
  listApplications,
} from "../lib/applications-client";
import { GENERATION_POLL_LIMIT_MS } from "../lib/apply-flow";
import { isBeingMade, type ReadyMaterial, readyMaterial } from "../lib/ready-material";
import { useListClock } from "./application-status";
import { INBOX_CHANGED_EVENT } from "./use-inbox-unread";

const POLL_MS = 6_000;
/** The page that is opening reads first: the platform answers few requests at once. */
const FIRST_LOOK_MS = 1_500;
/** Coming back to this tab looks again, but not on every switch between two windows. */
const LOOK_AGAIN_MS = 60_000;

/** Dismissed for this browser session. Identifiers only, never content. */
const DISMISSED_KEY = "applydash.dismissed-materials";

function readDismissed(): string[] {
  try {
    const value: unknown = JSON.parse(window.sessionStorage.getItem(DISMISSED_KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

const nativeMaterials = () => process.env.NEXT_PUBLIC_NATIVE_MATERIAL_UI === "enabled";

/**
 * Says on every page that a tailored resume or cover letter is ready, for which job, and how long it
 * lasts. The applications are read when the app opens, on leaving a job and on coming back to this
 * tab; only while something is being made is that one application asked about again.
 */
export function MaterialReadyBar({ onDismissed }: { onDismissed: () => void }) {
  const openJobId = useSearchParams()?.get("job") ?? undefined;
  const [applications, setApplications] = useState<readonly Application[]>([]);
  const [titles, setTitles] = useState<ReadonlyMap<string, string>>(new Map());
  const [dismissed, setDismissed] = useState<readonly string[]>([]);
  const [visible, setVisible] = useState(true);
  const lookedAt = useRef(0);
  const looking = useRef<AbortController | undefined>(undefined);
  /** The job that was open at the last look; `null` until the first one. */
  const jobBefore = useRef<string | null | undefined>(null);

  const look = useCallback(() => {
    looking.current?.abort();
    const controller = new AbortController();
    looking.current = controller;
    lookedAt.current = Date.now();
    void listApplications({ signal: controller.signal }).then((result) => {
      if (controller.signal.aborted || !result.ok) return;
      setApplications(result.applications);
      setTitles(new Map(Array.from(result.jobs, ([id, { title }]) => [id, title])));
    });
  }, []);

  useEffect(() => {
    setDismissed(readDismissed());
    setVisible(document.visibilityState === "visible");
    const changed = () => look();
    const seen = () => {
      const now = document.visibilityState === "visible";
      setVisible(now);
      if (now && Date.now() - lookedAt.current > LOOK_AGAIN_MS) look();
    };
    window.addEventListener(APPLICATIONS_CHANGED_EVENT, changed);
    document.addEventListener("visibilitychange", seen);
    return () => {
      window.removeEventListener(APPLICATIONS_CHANGED_EVENT, changed);
      document.removeEventListener("visibilitychange", seen);
      looking.current?.abort();
      jobBefore.current = null;
    };
  }, [look]);

  // The open job follows its own application. What was started there is found on leaving it.
  useEffect(() => {
    const before = jobBefore.current;
    if (before === null) {
      const timer = window.setTimeout(() => {
        jobBefore.current = openJobId;
        look();
      }, FIRST_LOOK_MS);
      return () => window.clearTimeout(timer);
    }
    jobBefore.current = openJobId;
    if (before !== undefined && before !== openJobId) look();
    return undefined;
  }, [openJobId, look]);

  const makingIds = applications
    .filter(
      (application) =>
        application.canonicalJobId !== openJobId &&
        isBeingMade(application, nativeMaterials(), Date.now()),
    )
    .map(({ id }) => id)
    .join(" ");

  useEffect(() => {
    if (!makingIds || !visible) return;
    const controller = new AbortController();
    const until = Date.now() + GENERATION_POLL_LIMIT_MS;
    let timer: number | undefined;
    const ask = async () => {
      for (const id of makingIds.split(" ")) {
        const result = await applicationsCall("GET", `/api/platform/applications/${id}`, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (!result.ok || result.application.id !== id) continue;
        const fresh = result.application;
        setApplications((current) => current.map((entry) => (entry.id === id ? fresh : entry)));
      }
      if (Date.now() < until) timer = window.setTimeout(() => void ask(), POLL_MS);
    };
    timer = window.setTimeout(() => void ask(), POLL_MS);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [makingIds, visible]);

  const held = applications.some((application) => readyMaterial(application, Date.now()));
  const now = useListClock(held);
  const waiting = applications
    .flatMap((application) => {
      const material = readyMaterial(application, now);
      return material &&
        application.canonicalJobId !== openJobId &&
        !dismissed.includes(material.id)
        ? [{ application, material }]
        : [];
    })
    .sort((a, b) => a.material.deadline - b.material.deadline);
  const shown = waiting[0];
  const shownId = shown?.material.id;

  // What is ready here is also a message in the Inbox, so its count follows.
  useEffect(() => {
    if (shownId) window.dispatchEvent(new Event(INBOX_CHANGED_EVENT));
  }, [shownId]);

  const title = shown ? titles.get(shown.application.id) : undefined;
  const words = shown ? `${readyWords(shown.material)}${title ? `: ${title}` : ""}` : "";
  return (
    <>
      {/* Apart from the bar, whose minutes change, so it is announced once. */}
      <p className="visually-hidden" role="status">
        {words}
      </p>
      {shown ? (
        <section className="ready-bar" aria-label="Ready for you">
          <p>
            <strong>{words}</strong>
            <span>Deleted in {Math.ceil((shown.material.deadline - now) / 60_000)} min</span>
          </p>
          <Link
            className="button-link"
            href={`/jobs?job=${encodeURIComponent(shown.application.canonicalJobId)}`}
            aria-label={`Open ${title ?? "the job"}`}
          >
            Open
          </Link>
          <button
            type="button"
            className="ready-bar-close"
            aria-label="Hide this message"
            onClick={() => {
              const next = [...dismissed, shown.material.id];
              setDismissed(next);
              try {
                window.sessionStorage.setItem(DISMISSED_KEY, JSON.stringify(next));
              } catch {
                // Without storage it stays hidden until the page is loaded again.
              }
              onDismissed();
            }}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </section>
      ) : null}
    </>
  );
}

function readyWords({ resume, letter }: ReadyMaterial): string {
  if (resume && letter) return "Resume and cover letter ready";
  return resume ? "Resume ready" : "Cover letter ready";
}
