"use client";

import type { CanonicalJobDetail } from "@ai-job-apply/api-contracts";
import { useEffect, useId, useRef, useState } from "react";
import { parseJobDetail } from "../lib/job-detail";
import { unconfirmedShareLabel } from "../lib/job-origin";
import { ApplicationsWorkspace } from "./applications-workspace";
import { JobDescriptionView } from "./job-description-view";
import { JobReportControl } from "./job-report-control";
import { MatchAssessmentPanel } from "./match-assessment-panel";

// Applications is shown only when the deployment turns the surface on at build time; the platform
// still refuses callers whose token lacks the Applications permissions.
const applicationsUiEnabled = process.env.NEXT_PUBLIC_APPLICATIONS_UI === "enabled";

const requestTimeoutMilliseconds = 20_000;
const unavailableMessage = "Job details are temporarily unavailable. Try again.";
const timeoutMessage = "Job details timed out. Try again.";

const providerLabels = {
  greenhouse: "See it on Greenhouse",
  lever: "See it on Lever",
  ashby: "See it on Ashby",
  workday: "See it on Workday",
  ugc: "See the original posting",
  other: "See the original posting",
} satisfies Record<CanonicalJobDetail["sources"][number]["provider"], string>;

const provenanceLabels = {
  permitted_api: "From the employer's public job board",
  authorized_fixture: "Test job",
  explicit_ugc: unconfirmedShareLabel,
} satisfies Record<CanonicalJobDetail["sources"][number]["provenance"], string>;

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
  if (status === 404) return "This posting is no longer available.";
  return unavailableMessage;
}

/**
 * One open job: the apply flow, its match evidence, its description and its sources. The details load as soon as the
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

  return (
    <div className="job-detail">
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
                : ""}
          </p>
          <div aria-busy={loading}>
            {result.phase === "error" && (
              <>
                <p role="alert" data-job-gone={result.gone ? "true" : undefined}>
                  {result.message}
                </p>
                {result.gone ? null : (
                  <button className="secondary-button" type="button" onClick={() => void load()}>
                    Try again
                  </button>
                )}
              </>
            )}
            {result.phase === "ready" && (
              <>
                <div className="job-detail-facts">
                  <p>
                    {result.detail.company.name}
                    {result.detail.department ? ` · ${result.detail.department}` : ""}
                  </p>
                  <p>
                    {result.detail.locations.length
                      ? result.detail.locations.join(" · ")
                      : "Location not provided"}
                  </p>
                  {result.detail.sources.length > 0 &&
                  result.detail.sources.every((source) => source.provenance === "explicit_ugc") ? (
                    <p>{provenanceLabels.explicit_ugc}</p>
                  ) : null}
                </div>
                {applicationsUiEnabled && result.detail.status === "active" ? (
                  <ApplicationsWorkspace
                    jobId={result.detail.id}
                    jobTitle={result.detail.title}
                    {...(applicationId ? { applicationId } : {})}
                    applyUrl={result.detail.sources[0]?.canonicalUrl}
                    requireBasics
                  />
                ) : null}
                <MatchAssessmentPanel jobId={jobId} />
                <JobDescriptionView
                  key={result.detail.id}
                  description={result.detail.description}
                  companyName={result.detail.company.name}
                />
                <h3>Where this job was found</h3>
                <ul className="job-detail-sources">
                  {result.detail.sources.map((source) => (
                    <li key={`${source.provider}-${source.canonicalUrl}`}>
                      <a
                        href={source.canonicalUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        referrerPolicy="no-referrer"
                      >
                        {providerLabels[source.provider]} (opens in a new tab)
                      </a>
                      <p>{provenanceLabels[source.provenance]}</p>
                      <p>
                        First seen{" "}
                        <time dateTime={source.firstObservedAt}>
                          {new Date(source.firstObservedAt).toLocaleDateString()}
                        </time>
                        {" · "}Last checked{" "}
                        <time dateTime={source.lastVerifiedAt}>
                          {new Date(source.lastVerifiedAt).toLocaleDateString()}
                        </time>
                      </p>
                      {source.validThrough && (
                        <p>
                          Open until{" "}
                          <time dateTime={source.validThrough}>
                            {new Date(source.validThrough).toLocaleDateString()}
                          </time>
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
                <JobReportControl jobId={jobId} />
              </>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
