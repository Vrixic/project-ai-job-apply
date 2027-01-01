"use client";

import type { Application, ApplicationJobCopy } from "@ai-job-apply/api-contracts";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  APPLICATIONS_CHANGED_EVENT,
  listApplications,
  removeApplication,
} from "../lib/applications-client";
import { parseJobDetail } from "../lib/job-detail";
import { applicationWaiting, canRemove, mayHaveBeenSent } from "./application-list-state";
import { ApplicationStatusLabel, useListClock } from "./application-status";
import { JobRow } from "./job-row";

/** The server answers few requests at once, and the rest of the page needs some of them. */
const POSTING_CHECKS_AT_ONCE = 4;

interface JobName {
  title: string;
  company?: string;
}

/** Asks for every application whose posting is gone, where one application is named by its id. */
const ALL_GONE = "all";

const jobHref = (application: Application) =>
  `/jobs?job=${encodeURIComponent(application.canonicalJobId)}`;

/** The candidate's applications: the ones still waiting for something, then the submitted ones. */
export function AppliedJobsPanel({
  authenticated,
  selectedJobId,
}: {
  authenticated: boolean;
  /** The job open beside this list, to mark its row. */
  selectedJobId?: string | undefined;
}) {
  const [applications, setApplications] = useState<Application[]>();
  const [copies, setCopies] = useState<ReadonlyMap<string, ApplicationJobCopy>>(new Map());
  /** Read from the posting, only for an application that carries no name. `null`: it is gone. */
  const [names, setNames] = useState<ReadonlyMap<string, JobName | null>>(new Map());
  const asked = useRef(new Set<string>());
  /** Jobs whose posting is gone, so an application for them cannot be finished. */
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const checked = useRef(new Set<string>());
  const [failed, setFailed] = useState(false);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const now = useListClock();
  const headingRef = useRef<HTMLHeadingElement>(null);
  /** What the candidate is asked about before it is removed. */
  const [asking, setAsking] = useState<string>();
  const [removing, setRemoving] = useState(false);
  const removingRef = useRef(false);
  const [removeNotice, setRemoveNotice] = useState<{ text: string; failed: boolean }>();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    const refresh = () => setRefreshVersion((value) => value + 1);
    window.addEventListener(APPLICATIONS_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(APPLICATIONS_CHANGED_EVENT, refresh);
  }, []);

  // What was done in an open job shows here once that job is closed or another one is opened.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the last two only trigger a fresh read.
  useEffect(() => {
    if (!authenticated) {
      setApplications(undefined);
      setNames(new Map());
      asked.current.clear();
      setGone(new Set());
      checked.current.clear();
      return;
    }
    const controller = new AbortController();
    setFailed(false);
    void listApplications({ signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return;
      if (!result.ok) {
        setFailed(true);
        return;
      }
      setCopies(result.jobs);
      setApplications(result.applications);
    });
    return () => controller.abort();
  }, [authenticated, refreshVersion, selectedJobId]);

  useEffect(() => {
    const readName = async (jobId: string) => {
      let name: JobName | null = { title: "A job whose name could not be loaded" };
      try {
        const response = await fetch(`/api/platform/jobs/${encodeURIComponent(jobId)}`, {
          cache: "no-store",
        });
        const job = response.ok ? parseJobDetail(await response.json()) : undefined;
        if (job) name = { title: job.title, company: job.company.name };
        else if (response.status === 404) name = null;
        else asked.current.delete(jobId);
      } catch {
        // Asked again with the next read of the list.
        asked.current.delete(jobId);
      }
      setNames((current) => new Map(current).set(jobId, name));
    };
    for (const { id, canonicalJobId } of applications ?? []) {
      if (copies.has(id) || asked.current.has(canonicalJobId)) continue;
      asked.current.add(canonicalJobId);
      void readName(canonicalJobId);
    }
  }, [applications, copies]);

  // An application keeps its job's name after the posting is gone, so only asking can tell. The
  // answers are shown together, so the list moves once. Without an answer the row stays as it is.
  useEffect(() => {
    const open = (applications ?? []).filter(
      (application) =>
        application.status !== "applied" &&
        !mayHaveBeenSent(application) &&
        copies.has(application.id) &&
        !checked.current.has(application.canonicalJobId),
    );
    const waitingIds = [...new Set(open.map((application) => application.canonicalJobId))];
    if (waitingIds.length === 0) return;
    for (const jobId of waitingIds) checked.current.add(jobId);
    const found: string[] = [];
    const check = async () => {
      for (let jobId = waitingIds.shift(); jobId; jobId = waitingIds.shift()) {
        try {
          const response = await fetch(`/api/platform/jobs/${encodeURIComponent(jobId)}`, {
            cache: "no-store",
          });
          if (response.status === 404) found.push(jobId);
          else if (!response.ok) checked.current.delete(jobId);
        } catch {
          // Asked again with the next read of the list.
          checked.current.delete(jobId);
        }
      }
    };
    void Promise.all(Array.from({ length: POSTING_CHECKS_AT_ONCE }, check)).then(() => {
      if (found.length > 0) setGone((current) => new Set([...current, ...found]));
    });
  }, [applications, copies]);

  if (!authenticated) return null;

  const nativeMaterials = process.env.NEXT_PUBLIC_NATIVE_MATERIAL_UI === "enabled";
  const isGone = (application: Application) =>
    !mayHaveBeenSent(application) &&
    (gone.has(application.canonicalJobId) ||
      (!copies.has(application.id) && names.get(application.canonicalJobId) === null));
  const unfinished = (applications ?? []).filter((application) => application.status !== "applied");
  const closed = unfinished.filter(isGone);
  const waiting = unfinished
    .filter((application) => !isGone(application))
    .map((application) => ({
      application,
      waiting: applicationWaiting(application, nativeMaterials, now),
    }))
    .sort((a, b) => a.waiting.order - b.waiting.order);
  const submitted = (applications ?? []).filter((application) => application.status === "applied");

  const named = (application: Application) => {
    const copy = copies.get(application.id);
    const name = copy ?? names.get(application.canonicalJobId);
    return {
      title: name?.title ?? (name === null ? "Posting no longer available" : "Loading job…"),
      company: name?.company,
      // Known to be gone only when its posting had to be read for its name.
      href: name === null ? undefined : jobHref(application),
      note: name === null ? "This job can no longer be viewed." : undefined,
      linkId: application.canonicalJobId,
      selected: application.canonicalJobId === selectedJobId,
    };
  };

  const removable = closed.filter(canRemove);

  /** Removes one after the other, and says exactly how many went. */
  async function remove(chosen: readonly Application[]) {
    if (removingRef.current || chosen.length === 0) return;
    removingRef.current = true;
    setRemoving(true);
    setRemoveNotice(undefined);
    const removed = new Set<string>();
    let problem: string | undefined;
    for (const application of chosen) {
      const result = await removeApplication(application);
      if (result.ok) removed.add(application.id);
      else problem ??= result.message;
    }
    removingRef.current = false;
    // Read again either way: a refused one has changed, and a lost answer may have removed it.
    window.dispatchEvent(new Event(APPLICATIONS_CHANGED_EVENT));
    if (!mounted.current) return;
    setRemoving(false);
    setAsking(undefined);
    setApplications((current) => current?.filter(({ id }) => !removed.has(id)));
    setRemoveNotice(
      chosen.length === 1
        ? { text: problem ?? "Application removed.", failed: problem !== undefined }
        : {
            text:
              problem === undefined
                ? `${removed.size} applications removed.`
                : `${removed.size} of ${chosen.length} removed. The others are still in this list, so you can try again.`,
            failed: problem !== undefined,
          },
    );
    headingRef.current?.focus();
  }

  const removeButton = (key: string, label: string, name: string, className: string) => (
    <button
      type="button"
      className={className}
      data-remove={key}
      aria-label={name}
      disabled={removing}
      onClick={() => {
        setRemoveNotice(undefined);
        setAsking(key);
      }}
    >
      {label}
    </button>
  );

  const question = (key: string, chosen: readonly Application[], words: string) =>
    asking === key ? (
      <fieldset className="applications-ask" aria-label={words}>
        <p>
          {words} You cannot pick {chosen.length === 1 ? "it" : "them"} up again.
          {chosen.some((application) => application.status === "approved")
            ? " If you already sent it to the employer, keep it."
            : ""}
        </p>
        <button
          type="button"
          className="danger-button"
          disabled={removing}
          onClick={() => void remove(chosen)}
        >
          {removing ? "Removing…" : chosen.length === 1 ? "Yes, remove it" : "Yes, remove them"}
        </button>
        <button
          type="button"
          className="secondary-button"
          // biome-ignore lint/a11y/noAutofocus: the question took the place of the button that had the focus
          autoFocus
          disabled={removing}
          onClick={(event) => {
            const list = event.currentTarget.closest("section");
            flushSync(() => setAsking(undefined));
            list?.querySelector<HTMLElement>(`[data-remove="${key}"]`)?.focus();
          }}
        >
          Keep {chosen.length === 1 ? "it" : "them"}
        </button>
      </fieldset>
    ) : null;

  const askToRemove = (application: Application, title: string) =>
    question(application.id, [application], `Remove your application for ${title}?`);

  return (
    <section aria-label="Applications" className="applications">
      {failed ? (
        <p role="alert" className="jobs-hint">
          Your applications could not be loaded.{" "}
          <button
            type="button"
            className="secondary-button"
            onClick={() => {
              setRefreshVersion((value) => value + 1);
              // The button goes away with the message.
              headingRef.current?.focus();
            }}
          >
            Try again
          </button>
        </p>
      ) : null}
      <h2 className="visually-hidden" ref={headingRef} tabIndex={-1}>
        Applications
      </h2>
      {removeNotice ? (
        <p
          role={removeNotice.failed ? "alert" : "status"}
          className="jobs-hint applications-removed"
        >
          {removeNotice.text}
        </p>
      ) : null}
      {!applications ? (
        failed ? null : (
          <p role="status" className="jobs-hint">
            Loading applications…
          </p>
        )
      ) : applications.length === 0 ? (
        failed ? null : (
          <div className="jobs-empty">
            <h3>No applications yet</h3>
            <p>Press Apply on any job and it shows up here.</p>
            <Link href="/jobs" className="button-link">
              Find jobs
            </Link>
          </div>
        )
      ) : (
        <>
          {waiting.length > 0 ? (
            <>
              <h2 className="applications-heading">In progress ({waiting.length})</h2>
              <ol className="job-results" aria-label="In progress">
                {waiting.map(({ application, waiting: { outcomeNeeded } }) => {
                  const row = named(application);
                  // Whether it was submitted can be answered even when the posting is gone.
                  const job = mayHaveBeenSent(application)
                    ? { ...row, href: jobHref(application), note: undefined }
                    : row;
                  const action = outcomeNeeded ? "Answer" : "Continue";
                  return (
                    <li key={application.id}>
                      <JobRow
                        {...job}
                        status={<ApplicationStatusLabel application={application} now={now} />}
                        action={
                          asking === application.id ? undefined : (
                            <>
                              {job.href ? (
                                <Link
                                  href={job.href}
                                  className={
                                    outcomeNeeded ? "button-link" : "button-link secondary-button"
                                  }
                                  aria-label={`${action}: ${job.title}`}
                                >
                                  {action}
                                </Link>
                              ) : null}
                              {canRemove(application)
                                ? removeButton(
                                    application.id,
                                    "Remove",
                                    `Remove: ${job.title}`,
                                    "link-button",
                                  )
                                : null}
                            </>
                          )
                        }
                      />
                      {askToRemove(application, job.title)}
                    </li>
                  );
                })}
              </ol>
            </>
          ) : null}
          {submitted.length > 0 ? (
            <>
              <h2 className="applications-heading">Submitted ({submitted.length})</h2>
              <ol className="job-results" aria-label="Submitted">
                {submitted.map((application) => {
                  return (
                    <li key={application.id}>
                      <JobRow
                        {...named(application)}
                        status={<ApplicationStatusLabel application={application} now={now} />}
                      />
                    </li>
                  );
                })}
              </ol>
            </>
          ) : null}
          {closed.length > 0 ? (
            <>
              <h2 className="applications-heading">Posting gone ({closed.length})</h2>
              <p className="jobs-hint">
                These jobs are no longer on ApplyDash, so these applications cannot be finished.
              </p>
              {removable.length > 1 && asking !== ALL_GONE
                ? removeButton(
                    ALL_GONE,
                    `Remove all ${removable.length}`,
                    `Remove all ${removable.length} applications whose job is gone`,
                    "secondary-button applications-remove-all",
                  )
                : null}
              {question(
                ALL_GONE,
                removable,
                `Remove all ${removable.length} applications whose job is gone?`,
              )}
              <ol className="job-results" aria-label="Posting gone">
                {closed.map((application) => {
                  const row = named(application);
                  const allowed = canRemove(application);
                  return (
                    <li key={application.id}>
                      <JobRow
                        {...row}
                        href={undefined}
                        note={
                          allowed
                            ? undefined
                            : "You pressed Apply on this one. If you did not send it, you can remove it a day later."
                        }
                        action={
                          allowed && asking !== application.id
                            ? removeButton(
                                application.id,
                                "Remove",
                                `Remove: ${row.title}`,
                                "link-button",
                              )
                            : undefined
                        }
                      />
                      {askToRemove(application, row.title)}
                    </li>
                  );
                })}
              </ol>
            </>
          ) : null}
        </>
      )}
    </section>
  );
}
