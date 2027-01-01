"use client";

import type { Application, ApplicationJobCopy } from "@ai-job-apply/api-contracts";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { APPLICATIONS_CHANGED_EVENT, listApplications } from "../lib/applications-client";
import { parseJobDetail } from "../lib/job-detail";
import { applicationWaiting, confirmedAt, mayHaveBeenSent } from "./application-list-state";
import { JobRow, RowDate } from "./job-row";

/** Minutes left on a tailored resume are shown, so the list follows the clock. */
const CLOCK_MS = 15_000;

interface JobName {
  title: string;
  company?: string;
}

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
  const [failed, setFailed] = useState(false);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [now, setNow] = useState(Date.now);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const refresh = () => setRefreshVersion((value) => value + 1);
    window.addEventListener(APPLICATIONS_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(APPLICATIONS_CHANGED_EVENT, refresh);
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => window.clearInterval(timer);
  }, []);

  // What was done in an open job shows here once that job is closed or another one is opened.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the last two only trigger a fresh read.
  useEffect(() => {
    if (!authenticated) {
      setApplications(undefined);
      setNames(new Map());
      asked.current.clear();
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
      setNow(Date.now());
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

  if (!authenticated) return null;

  const nativeMaterials = process.env.NEXT_PUBLIC_NATIVE_MATERIAL_UI === "enabled";
  const waiting = (applications ?? [])
    .filter((application) => application.status !== "applied")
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
                {waiting.map(({ application, waiting: { text, outcomeNeeded } }) => {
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
                        status={<span data-urgent={outcomeNeeded}>{text}</span>}
                        action={
                          job.href ? (
                            <Link
                              href={job.href}
                              className={
                                outcomeNeeded ? "button-link" : "button-link secondary-button"
                              }
                              aria-label={`${action}: ${job.title}`}
                            >
                              {action}
                            </Link>
                          ) : undefined
                        }
                      />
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
                  const at = confirmedAt(application);
                  return (
                    <li key={application.id}>
                      <JobRow
                        {...named(application)}
                        status={
                          <span>
                            {at ? (
                              <RowDate label="Submitted" word="Submitted" value={at} />
                            ) : (
                              "Submitted"
                            )}
                          </span>
                        }
                      />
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
