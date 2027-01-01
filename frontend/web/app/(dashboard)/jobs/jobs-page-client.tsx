"use client";

import { AppliedJobsPanel } from "../../applied-jobs-panel";
import { JobDetailView } from "../../job-detail-view";
import { JobSearchForm } from "../../job-search-form";
import { SavedJobsPanel } from "../../saved-jobs-panel";
import { SetupLine } from "../../setup-line";

// Applications is shown only when the deployment turns the surface on at build time; the platform
// still refuses callers whose token lacks the Applications permissions.
const applicationsUiEnabled = process.env.NEXT_PUBLIC_APPLICATIONS_UI === "enabled";

export function JobsPageClient({
  authenticated,
  accountKey = "",
  initialJob,
}: {
  authenticated: boolean;
  /** A one-way key of the account, for what is kept in this browser. */
  accountKey?: string;
  /** The open job, optionally with an application of the candidate's for it. */
  initialJob?: { jobId: string; applicationId?: string };
}) {
  // A link to one job (and, optionally, its application) opens it over the same search, so the list it
  // was opened from is still there: beside it on a wide screen, behind it on a narrow one.
  const job = authenticated ? initialJob : undefined;
  return (
    <section aria-label="Jobs" className="jobs-page">
      <JobSearchForm
        authenticated={authenticated}
        savedPanel={<SavedJobsPanel authenticated={authenticated} selectedJobId={job?.jobId} />}
        appliedPanel={
          applicationsUiEnabled ? (
            <AppliedJobsPanel authenticated={authenticated} selectedJobId={job?.jobId} />
          ) : undefined
        }
        {...(applicationsUiEnabled && authenticated
          ? { setupLine: <SetupLine accountKey={accountKey} /> }
          : {})}
        {...(job
          ? {
              selectedJobId: job.jobId,
              detail: (
                <JobDetailView
                  key={`${job.jobId}:${job.applicationId ?? ""}`}
                  authenticated
                  jobId={job.jobId}
                  {...(job.applicationId ? { applicationId: job.applicationId } : {})}
                />
              ),
            }
          : {})}
      />
    </section>
  );
}
