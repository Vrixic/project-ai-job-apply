"use client";

import type {
  Application,
  ApplicationJobCopy,
  CanonicalJobDetail,
} from "@ai-job-apply/api-contracts";
import { useEffect, useRef, useState } from "react";
import { APPLICATIONS_CHANGED_EVENT, listAppliedApplications } from "../lib/applications-client";
import { JobColumns, JobRow, rowLocation } from "./job-row";

const loadFailureMessage = "Applied jobs are temporarily unavailable.";

interface AppliedJobRow {
  application: Application;
  job: CanonicalJobDetail | undefined;
  /** Names the job when its posting can no longer be read. */
  copy: ApplicationJobCopy | undefined;
}

function confirmedAt(application: Application): string | undefined {
  for (let index = application.attempts.length - 1; index >= 0; index -= 1) {
    const confirmation = application.attempts[index]?.confirmation;
    if (confirmation) return confirmation.observedAt;
  }
  return undefined;
}

/** The candidate's confirmed-submitted applications, with the job details for each. */
export function AppliedJobsPanel({
  authenticated,
  selectedJobId,
}: {
  authenticated: boolean;
  /** The job open beside this list, to mark its row. */
  selectedJobId?: string | undefined;
}) {
  const [rows, setRows] = useState<AppliedJobRow[]>();
  const [loading, setLoading] = useState(authenticated);
  const [message, setMessage] = useState<string>();
  const [refreshVersion, setRefreshVersion] = useState(0);
  const mounted = useRef(true);
  useEffect(() => {
    const refresh = () => setRefreshVersion((value) => value + 1);
    window.addEventListener(APPLICATIONS_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(APPLICATIONS_CHANGED_EVENT, refresh);
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: owner-scoped submission notifications trigger a fresh read.
  useEffect(() => {
    if (!authenticated) {
      setRows(undefined);
      setLoading(false);
      setMessage(undefined);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setMessage(undefined);
    (async () => {
      const result = await listAppliedApplications({ signal: controller.signal });
      if (!mounted.current || controller.signal.aborted) return;
      if (!result.ok) {
        setMessage(loadFailureMessage);
        setLoading(false);
        return;
      }
      const resolved = await Promise.all(
        result.applications.map(async (application): Promise<AppliedJobRow> => {
          const copy = result.jobs.get(application.id);
          try {
            const response = await fetch(`/api/platform/jobs/${application.canonicalJobId}`, {
              cache: "no-store",
              signal: controller.signal,
            });
            if (!response.ok) return { application, copy, job: undefined };
            return { application, copy, job: (await response.json()) as CanonicalJobDetail };
          } catch {
            return { application, copy, job: undefined };
          }
        }),
      );
      if (!mounted.current || controller.signal.aborted) return;
      setRows(resolved);
      setLoading(false);
    })();
    return () => controller.abort();
  }, [authenticated, refreshVersion]);

  if (!authenticated) return null;

  return (
    <section aria-label="Applied jobs">
      <h2 className="visually-hidden">Applied jobs</h2>
      {loading ? (
        <p className="jobs-hint">Loading applied jobs…</p>
      ) : message ? (
        <output aria-live="polite">{message}</output>
      ) : !rows || rows.length === 0 ? (
        <p className="jobs-hint">No applications submitted yet. Jobs you apply to show up here.</p>
      ) : (
        <>
          <JobColumns date="Applied" />
          <ol className="job-results" aria-label="Applied jobs">
            {rows.map(({ application, copy, job }) => (
              <li key={application.id}>
                <JobRow
                  title={job?.title ?? copy?.title ?? "Posting no longer available"}
                  href={
                    job ? `/jobs?job=${encodeURIComponent(application.canonicalJobId)}` : undefined
                  }
                  linkId={application.canonicalJobId}
                  selected={application.canonicalJobId === selectedJobId}
                  company={job?.company.name ?? copy?.company}
                  department={job?.department ?? job?.suggestedDepartment}
                  location={
                    job
                      ? job.locations.length > 0
                        ? rowLocation(job.locations)
                        : "Location flexible"
                      : undefined
                  }
                  date={{ label: "Applied", value: confirmedAt(application) }}
                  note={
                    <>
                      {job ? null : "This job can no longer be viewed. "}
                      {application.attempts.some(
                        (attempt) => attempt.confirmation?.kind === "user_attested",
                      )
                        ? "Submission confirmed by you."
                        : "Submission confirmation recorded."}
                    </>
                  }
                />
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}
