"use client";

import type { Application } from "@ai-job-apply/api-contracts";
import { workdayPosting } from "@ai-job-apply/ats-sdk/workday-url";
import { useEffect, useId, useRef, useState } from "react";
import { materialsExpired } from "../lib/application-material-lifetime";
import { applicationsProblemCode, applicationsProblemCopy } from "../lib/applications-client";
import { packetResumeSource } from "../lib/apply-flow";
import { ManualFormConfirmation, type ManualFormObservation } from "./manual-form-confirmation";

const ASHBY_POSTING =
  /^\/[^/]+\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/?$/iu;
// A hosted Lever posting has the same shape: /<site>/<posting id>.
const LEVER_POSTING = ASHBY_POSTING;

/**
 * Only a plain https link with no credentials is ever offered as the place to apply. A hosted Ashby
 * or Lever posting opens on its application page, where the form the extension fills actually is.
 * A Workday posting opens on its "apply manually" page: the candidate signs in there, and the
 * extension fills each step after that (ADR-063).
 */
export function safeApplyUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return undefined;
    if (url.hostname === "jobs.ashbyhq.com" && ASHBY_POSTING.test(url.pathname))
      url.pathname = `${url.pathname.replace(/\/$/u, "")}/application`;
    if (url.hostname === "jobs.lever.co" && LEVER_POSTING.test(url.pathname))
      url.pathname = `${url.pathname.replace(/\/$/u, "")}/apply`;
    const workday = workdayPosting(url.href);
    if (workday && !workday.mode)
      url.pathname = `${url.pathname.replace(/\/$/u, "")}/apply/applyManually`;
    return url.href;
  } catch {
    return undefined;
  }
}

/** What the website knows about handing the application to the extension. */
export type ExtensionHandoffState =
  | { phase: "none" }
  | { phase: "armed" }
  | { phase: "waiting_for_extension" }
  | { phase: "resume_sent" }
  /** The extension is installed but did not answer. */
  | { phase: "unavailable" }
  /** There is no extension to hand anything to: the candidate fills in the form. */
  | { phase: "by_hand" };

/**
 * Why the platform can no longer record an approved application as submitted: its job is gone, its
 * answers cannot be read, or the approval or a file in it ran out. Asked to, it would end the
 * approval instead, as if nothing had been sent.
 */
export type OutcomeClosed = "gone" | "withheld" | "lapsed";

const NOT_RECORDABLE: Record<OutcomeClosed, string> = {
  gone: "We cannot record that any more, because this job is gone. Nothing was changed, and the application stays in your list. Do not apply again.",
  withheld:
    "We cannot open this application right now, so we cannot record that yet. Nothing was changed. Do not apply again. Try again later.",
  lapsed:
    "We cannot record that any more, because too much time has passed since you pressed Apply. Nothing was changed, and the application stays in your list. Do not apply again.",
};

/**
 * Shown once the candidate pressed Apply. The employer page is open and, when the extension is
 * installed, it already knows this application and which resume to use. Nothing is submitted from
 * here. For Greenhouse and Ashby the candidate answers every sensitive question on the employer
 * page and then presses the extension's fill-and-submit button, which submits once (ADR-053). On
 * Lever the extension fills and attaches, and the candidate presses the page's own submit button;
 * anywhere else the candidate submits by hand. Whether it was submitted is asked right here, and
 * saying it was not takes a second step that warns about sending a duplicate.
 *
 * With `closed` only that question is left. "I did not" ends the approval; "I submitted it" cannot
 * be recorded, so it says so and changes nothing.
 */
export function ApplyPanel({
  application,
  applyUrl,
  handoff = { phase: "none" },
  checkingOutcome = false,
  resumeFileName,
  closed,
  onRecordSubmission,
  onStartOver,
  fetchImplementation,
}: {
  application: Application;
  applyUrl?: string | undefined;
  handoff?: ExtensionHandoffState;
  /** True while it is still being asked whether the extension recorded the submission. */
  checkingOutcome?: boolean;
  /** Names the own resume in the application, when the candidate has several. */
  resumeFileName?: string | undefined;
  /** Set when only the question can still be asked. */
  closed?: OutcomeClosed | undefined;
  /** Records what the candidate says happened on the employer's page. */
  onRecordSubmission(input: {
    outcome: "submitted" | "not_submitted";
    observation?: ManualFormObservation | undefined;
  }): Promise<void> | void;
  /** Goes back to preparing the application from the start, with nothing sent to the employer. */
  onStartOver?(): Promise<void> | void;
  fetchImplementation?: typeof globalThis.fetch;
}) {
  const headingId = useId();
  const questionId = useId();
  const [message, setMessage] = useState<string>();
  const [recording, setRecording] = useState(false);
  /** "I did not" was pressed, so the warning about a duplicate is shown before it is recorded. */
  const [confirming, setConfirming] = useState(false);
  const [observation, setObservation] = useState<ManualFormObservation>();
  const didNot = useRef<HTMLButtonElement>(null);
  const warning = useRef<HTMLParagraphElement>(null);
  const packet = application.currentPacket;
  const href = safeApplyUrl(applyUrl);
  const source = packetResumeSource(packet);
  // Before recording starts, the tailored resume must still be valid. Once an attempt is open
  // (the candidate is already on the employer's page) only the outcome is asked for.
  const starting = application.status === "approved";
  const expired = starting && materialsExpired(packet?.temporaryMaterials);

  useEffect(() => {
    if (confirming) warning.current?.focus();
  }, [confirming]);

  function goBack() {
    setConfirming(false);
    setMessage(undefined);
    requestAnimationFrame(() => didNot.current?.focus());
  }

  const formUnconfirmed = Boolean(
    !closed &&
      starting &&
      packet?.form &&
      (!observation || Date.now() >= observation.capturedAtEpochMs + 60_000),
  );

  async function recordSubmission(outcome: "submitted" | "not_submitted") {
    if ((expired && !closed) || formUnconfirmed) return;
    if (closed && outcome === "submitted") {
      setMessage(NOT_RECORDABLE[closed]);
      return;
    }
    setRecording(true);
    setMessage(undefined);
    try {
      await onRecordSubmission({ outcome, observation });
      setConfirming(false);
    } catch (error) {
      // A known failure code carries its own fixed copy; anything else keeps the general text.
      const code = error instanceof Error ? error.message : "";
      setMessage(
        applicationsProblemCode(code) === code
          ? applicationsProblemCopy(code)
          : "That did not go through. Check the application state and try again.",
      );
    } finally {
      setRecording(false);
    }
  }

  // A withheld packet grants nothing. With an attempt already open only the outcome is asked for.
  const withheld = application.packetAvailability === "withheld";
  if (withheld && starting && !closed) return null;

  const resumeName =
    source === "generated"
      ? "tailored resume (PDF)"
      : resumeFileName
        ? `own resume, ${resumeFileName}`
        : "own resume";
  // With a page run still open, or a result that is not known, opening the page again is not the
  // next step: a second submission would be a duplicate.
  const openIsMain = starting || application.status === "takeover";
  const unsure = application.status === "reconciliation_required";

  const question = (
    <section aria-labelledby={questionId} className="apply-outcome">
      <h4 id={questionId}>Did you submit it?</h4>
      {starting && packet?.form && !closed ? (
        <ManualFormConfirmation
          key={`${application.id}:${application.revision}`}
          application={application}
          {...(fetchImplementation ? { fetchImplementation } : {})}
          onChange={setObservation}
        />
      ) : null}
      {checkingOutcome ? <p role="status">Checking whether your submission was recorded…</p> : null}
      {confirming ? (
        <>
          <p ref={warning} tabIndex={-1}>
            Are you sure it was not submitted? If it did go through, applying again sends the
            employer a duplicate.
          </p>
          <div className="button-row">
            <button
              type="button"
              className="secondary-button"
              disabled={recording || formUnconfirmed}
              onClick={() => void recordSubmission("not_submitted")}
            >
              {recording ? "Saving…" : "Yes, it was not submitted"}
            </button>
            <button
              type="button"
              className="secondary-button"
              disabled={recording}
              onClick={goBack}
            >
              Go back
            </button>
          </div>
        </>
      ) : (
        <div className="button-row">
          <button
            type="button"
            className="secondary-button"
            disabled={recording || formUnconfirmed}
            onClick={() => void recordSubmission("submitted")}
          >
            {recording ? "Saving…" : "I submitted it"}
          </button>
          <button
            ref={didNot}
            type="button"
            className="secondary-button"
            disabled={recording || formUnconfirmed}
            onClick={() => {
              setMessage(undefined);
              setConfirming(true);
            }}
          >
            I did not
          </button>
        </div>
      )}
      <p role="status" aria-live="polite">
        {message}
      </p>
    </section>
  );
  if (closed) return question;

  return (
    <section aria-labelledby={headingId} className="apply-panel">
      <h3 id={headingId} tabIndex={-1}>
        {unsure ? "Check whether it was submitted" : "Finish on the employer's page"}
      </h3>
      {expired ? (
        <p>
          Your tailored resume timed out and was deleted. Start over to make it again or to use your
          own resume. If you already submitted this application, do not apply again.
        </p>
      ) : unsure ? (
        <p role="alert">
          We could not confirm whether this was submitted. Check the employer's page or your email,
          then answer below before you apply again.
        </p>
      ) : application.status === "submitting" ? (
        <p role="status">
          The extension started filling in the form and has not reported back. It may still be
          filling, or waiting for you there. Finish on the employer's page, then answer below.
        </p>
      ) : application.status === "takeover" ? (
        <p role="status">
          Check the form there and submit it. When the employer confirms it, the ApplyDash extension
          records it here.
        </p>
      ) : handoff.phase === "by_hand" ? (
        <p role="status">Fill in the form there and submit it, then tell us below.</p>
      ) : handoff.phase === "unavailable" ? (
        <p role="status">
          The extension did not answer. Fill in the form there and submit it, then tell us below.
        </p>
      ) : handoff.phase !== "none" && href && workdayPosting(href) ? (
        <>
          <ol className="apply-steps">
            <li>
              Sign in on the employer's page yourself, then click the ApplyDash icon if the panel is
              not open.
            </li>
            <li>
              Press <strong>Fill only, I will submit</strong>. It fills each step with your approved
              answers.
            </li>
            <li>
              Read each step, press Next, and submit at the end. Finish by hand any step it cannot
              fill.
            </li>
          </ol>
          <p role="status">It attaches your {resumeName}.</p>
        </>
      ) : handoff.phase !== "none" ? (
        <>
          <ol className="apply-steps">
            <li>On the employer's page, click the ApplyDash icon if the panel is not open.</li>
            <li>
              Press <strong>Fill only, I will submit</strong> to check it and send it yourself, or{" "}
              <strong>Fill and submit my application</strong> to have it sent once.
            </li>
            <li>
              Answer anything it leaves for you, sensitive questions included, and check that the
              form was sent.
            </li>
          </ol>
          <p role="status">
            It uses your {resumeName}. When the employer confirms it, we record it here.
          </p>
        </>
      ) : (
        <p>Check the form there and submit it. When the employer confirms it, we record it here.</p>
      )}
      {href && !expired && !withheld ? (
        <a
          className={openIsMain ? "button-link apply-main" : "button-link secondary-button"}
          href={href}
          target="_blank"
          rel="noopener noreferrer"
        >
          Open the employer's page<span className="visually-hidden"> (opens in a new tab)</span>
        </a>
      ) : !href && !withheld ? (
        <p>
          We do not have a safe link to this application page. Find the job on the employer's site.
        </p>
      ) : null}
      {expired ? null : question}
      {starting && onStartOver ? (
        <p>
          <button
            type="button"
            className="link-button"
            disabled={recording}
            onClick={() => void onStartOver()}
          >
            Start over
          </button>
        </p>
      ) : null}
    </section>
  );
}
