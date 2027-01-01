"use client";

import type { CanonicalJobDetail } from "@ai-job-apply/api-contracts";
import { resolveProductBrand } from "@ai-job-apply/config/brand";
import Link from "next/link";
import { useContext, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { findLiveApplication } from "../lib/applications-client";
import { parseJobDetail } from "../lib/job-detail";
import { readLastJobSearch } from "../lib/last-job-search";
import { fullDate } from "../lib/short-date";
import { mayHaveBeenSent } from "./application-list-state";
import { ApplicationsWorkspace } from "./applications-workspace";
import { JobDescriptionView } from "./job-description-view";
import { JobPostingSlot } from "./job-posting-slot";
import { JobReportControl } from "./job-report-control";
import { JobSkills } from "./job-skills";
import { JobsListAddress } from "./jobs-list-address";

// Applications is shown only when the deployment turns the surface on at build time; the platform
// still refuses callers whose token lacks the Applications permissions.
const applicationsUiEnabled = process.env.NEXT_PUBLIC_APPLICATIONS_UI === "enabled";

const brandName = resolveProductBrand({
  name: process.env.NEXT_PUBLIC_PRODUCT_BRAND_NAME,
  candidateDomain: process.env.NEXT_PUBLIC_PRODUCT_BRAND_DOMAIN,
}).name;

const requestTimeoutMilliseconds = 20_000;
const unavailableMessage = "Job details are temporarily unavailable. Try again.";
const timeoutMessage = "Job details timed out. Try again.";

const goneMessage = `This job is no longer on ${brandName}`;

type DetailScope = { jobId: string; authenticated: boolean };
type DetailResult =
  | { phase: "loading" }
  | { phase: "error"; message: string; gone?: boolean }
  | { phase: "ready"; detail: CanonicalJobDetail };
type DetailState = { scope: DetailScope; result: DetailResult };
type DetailRequest = {
  scope: DetailScope;
  generation: number;
  controller: AbortController;
  timeout: number | undefined;
  rejectDeadline: ((reason: Error) => void) | undefined;
  timedOut: boolean;
};

function cancelRequest(request: DetailRequest | undefined) {
  if (!request) return;
  window.clearTimeout(request.timeout);
  request.timeout = undefined;
  request.controller.abort();
  request.rejectDeadline?.(new Error("Job detail request cancelled."));
  request.rejectDeadline = undefined;
}

function failureMessage(status: number): string {
  if (status === 401) return "Sign in again to view job details and sources.";
  if (status === 403) return "Your session is not allowed to view job details and sources.";
  if (status === 404) return goneMessage;
  return unavailableMessage;
}

/**
 * The apply step for a job whose posting is gone or closed, only while an earlier application still
 * waits for the candidate to say whether they submitted it. Nothing new can be started from here.
 */
function UnansweredApplication({ jobId }: { jobId: string }) {
  const [applicationId, setApplicationId] = useState<string>();
  useEffect(() => {
    const controller = new AbortController();
    setApplicationId(undefined);
    void findLiveApplication(jobId, { signal: controller.signal }).then((found) => {
      if (controller.signal.aborted || !found.ok || !found.application) return;
      if (mayHaveBeenSent(found.application)) setApplicationId(found.application.id);
    });
    return () => controller.abort();
  }, [jobId]);
  return applicationId ? (
    <ApplicationsWorkspace jobId={jobId} applicationId={applicationId} jobGone requireBasics />
  ) : null;
}

/** A job that is gone: said calmly, with somewhere to go. Why it is gone is not known. */
function GoneJob({ jobId }: { jobId: string }) {
  const listAddress = useContext(JobsListAddress);
  // Only a job from the last search still has a name here; the page itself was given none.
  const [title] = useState(
    () => readLastJobSearch()?.items.find((item) => item.id === jobId)?.title,
  );
  return (
    <>
      <h3 data-job-gone="true">{goneMessage}</h3>
      <p>It may have closed. You cannot apply to it here.</p>
      <div className="button-row">
        <Link
          className="button-link"
          href={title ? `/jobs?${new URLSearchParams({ query: title })}` : "/jobs"}
        >
          Find similar jobs
        </Link>
        <Link className="button-link secondary-button" href={listAddress}>
          Back to my list
        </Link>
      </div>
      {applicationsUiEnabled ? <UnansweredApplication jobId={jobId} /> : null}
    </>
  );
}

/**
 * One open job: the apply flow, its description and a link to its posting. The details load as soon as the
 * page opens (there is nothing to expand), and a job or session change drops whatever was loaded
 * before a late answer can be shown.
 */
export function JobDetailView({
  jobId,
  authenticated,
  applicationId,
}: {
  jobId: string;
  authenticated: boolean;
  /** An existing application to open, from a link to the job. */
  applicationId?: string;
}) {
  const panelId = useId();
  const headingId = `${panelId}-heading`;
  const postingSlot = useContext(JobPostingSlot);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusHeading = useRef(false);
  const generation = useRef(0);
  const activeRequest = useRef<DetailRequest | undefined>(undefined);
  const scopeRef = useRef<DetailScope>({ jobId, authenticated });
  const [state, setState] = useState<DetailState>();

  // Fence rendering as well as callbacks before passive effect cleanup can run.
  if (scopeRef.current.jobId !== jobId || scopeRef.current.authenticated !== authenticated) {
    scopeRef.current = { jobId, authenticated };
  }
  const scope = scopeRef.current;
  const result = authenticated && state?.scope === scope ? state.result : undefined;
  const loading = result?.phase === "loading";

  useEffect(() => {
    if (scopeRef.current !== scope) return;
    generation.current += 1;
    const previous = activeRequest.current;
    activeRequest.current = undefined;
    cancelRequest(previous);
    focusHeading.current = false;
    setState(undefined);
    return () => {
      generation.current += 1;
      const pending = activeRequest.current;
      activeRequest.current = undefined;
      cancelRequest(pending);
    };
  }, [scope]);

  // The view shows its details at once, with no toggle.
  // biome-ignore lint/correctness/useExhaustiveDependencies: load reads the current scope through its ref.
  useEffect(() => {
    if (authenticated) void load();
  }, [authenticated, scope]);

  useEffect(() => {
    if (authenticated && result && focusHeading.current) {
      focusHeading.current = false;
      heading.current?.focus();
    }
  }, [authenticated, result]);

  // The browser tab is named after the open job, so several open jobs can be told apart.
  const tabTitle =
    result?.phase === "ready"
      ? `${result.detail.title}, ${result.detail.company.name} | ${brandName}`
      : undefined;
  useEffect(() => {
    if (!tabTitle) return;
    const before = document.title;
    document.title = tabTitle;
    return () => {
      // Another page may have named itself already.
      if (document.title === tabTitle) document.title = before;
    };
  }, [tabTitle]);

  async function load() {
    if (!scopeRef.current.authenticated || activeRequest.current) return;
    const request: DetailRequest = {
      scope: scopeRef.current,
      generation: ++generation.current,
      controller: new AbortController(),
      timeout: undefined,
      rejectDeadline: undefined,
      timedOut: false,
    };
    activeRequest.current = request;
    const ownsRequest = () =>
      activeRequest.current === request &&
      generation.current === request.generation &&
      scopeRef.current === request.scope &&
      scopeRef.current.authenticated;
    const deadline = new Promise<never>((_resolve, reject) => {
      request.rejectDeadline = reject;
      request.timeout = window.setTimeout(() => {
        if (!ownsRequest()) return;
        request.timedOut = true;
        request.timeout = undefined;
        request.controller.abort();
        request.rejectDeadline?.(new Error(timeoutMessage));
        request.rejectDeadline = undefined;
      }, requestTimeoutMilliseconds);
    });
    focusHeading.current = true;
    setState({ scope: request.scope, result: { phase: "loading" } });
    try {
      const next = await Promise.race([
        (async (): Promise<DetailResult> => {
          const response = await fetch(
            `/api/platform/jobs/${encodeURIComponent(request.scope.jobId)}`,
            {
              method: "GET",
              cache: "no-store",
              credentials: "same-origin",
              redirect: "error",
              referrerPolicy: "no-referrer",
              signal: request.controller.signal,
            },
          );
          try {
            if (request.controller.signal.aborted) throw new Error("Job detail request cancelled.");
            // Never read or render provider-controlled problem bodies or transport messages.
            if (!response.ok)
              return {
                phase: "error",
                message: failureMessage(response.status),
                gone: response.status === 404,
              };
            const detail = parseJobDetail(await response.json());
            if (!detail) return { phase: "error", message: unavailableMessage };
            // A requested alias may resolve to another canonical ID. The request's scope,
            // not response.id equality, establishes ownership of this result.
            return { phase: "ready", detail };
          } finally {
            if (response.body) {
              void Promise.resolve(response.body.cancel()).catch(() => undefined);
            }
          }
        })(),
        deadline,
      ]);
      if (!ownsRequest() || request.controller.signal.aborted) return;
      setState({ scope: request.scope, result: next });
    } catch {
      if (!ownsRequest() || (request.controller.signal.aborted && !request.timedOut)) return;
      setState({
        scope: request.scope,
        result: { phase: "error", message: request.timedOut ? timeoutMessage : unavailableMessage },
      });
    } finally {
      window.clearTimeout(request.timeout);
      request.timeout = undefined;
      request.rejectDeadline = undefined;
      if (activeRequest.current === request) activeRequest.current = undefined;
    }
  }

  if (!authenticated) return null;

  // The employer's department, or the one we chose when they named none (ADR-072).
  const department =
    result?.phase === "ready"
      ? (result.detail.department ?? result.detail.suggestedDepartment)
      : undefined;
  const postingUrl = result?.phase === "ready" ? result.detail.sources[0]?.canonicalUrl : undefined;
  const postingLink = postingUrl ? (
    <a
      className="button-link secondary-button"
      href={postingUrl}
      target="_blank"
      rel="noopener noreferrer"
      referrerPolicy="no-referrer"
    >
      View posting<span className="visually-hidden"> (opens in a new tab)</span>
    </a>
  ) : null;

  return (
    <div className="job-detail">
      {postingSlot ? createPortal(postingLink, postingSlot) : postingLink}
      {!result ? <p role="status">Loading job details…</p> : null}
      {result && (
        <section id={panelId} className="job-detail-content" aria-labelledby={headingId}>
          <h2 id={headingId} className="job-detail-title" ref={heading} tabIndex={-1}>
            {result.phase === "ready" ? result.detail.title : "Job details"}
          </h2>
          <p role="status" aria-live="polite" className={loading ? undefined : "visually-hidden"}>
            {loading
              ? "Loading job details and sources…"
              : result.phase === "ready"
                ? "Job details loaded."
                : result.gone
                  ? goneMessage
                  : ""}
          </p>
          <div aria-busy={loading}>
            {result.phase === "error" && result.gone && <GoneJob jobId={jobId} />}
            {result.phase === "error" && !result.gone && (
              <>
                <p role="alert">{result.message}</p>
                <button className="secondary-button" type="button" onClick={() => void load()}>
                  Try again
                </button>
              </>
            )}
            {result.phase === "ready" && (
              <>
                <div className="job-detail-facts">
                  <p>
                    {result.detail.company.name}
                    {department ? ` · ${department}` : ""}
                  </p>
                  <p>
                    {result.detail.locations.length
                      ? result.detail.locations.join(" · ")
                      : "Location not provided"}
                  </p>
                  <p>Last checked {fullDate(result.detail.lastVerifiedAt)}</p>
                </div>
                {applicationsUiEnabled && result.detail.status === "active" ? (
                  <ApplicationsWorkspace
                    jobId={result.detail.id}
                    jobTitle={result.detail.title}
                    {...(applicationId ? { applicationId } : {})}
                    applyUrl={result.detail.sources[0]?.canonicalUrl}
                    requireBasics
                  />
                ) : applicationsUiEnabled ? (
                  <UnansweredApplication jobId={result.detail.id} />
                ) : null}
                <JobSkills key={`skills-${result.detail.id}`} skills={result.detail.skills} />
                <JobDescriptionView
                  key={result.detail.id}
                  description={result.detail.description}
                  companyName={result.detail.company.name}
                />
                <JobReportControl jobId={jobId} />
              </>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
