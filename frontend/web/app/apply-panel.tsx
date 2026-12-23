"use client";

import type { Application } from "@ai-job-apply/api-contracts";
import { workdayPosting } from "@ai-job-apply/ats-sdk/workday-url";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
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
  | { phase: "unavailable" };

/**
 * Shown once the candidate pressed Apply. The employer page is open and, when the extension is
 * installed, it already knows this application and which resume to use. Nothing is submitted from
 * here. For Greenhouse and Ashby the candidate answers every sensitive question on the employer
 * page and then presses the extension's fill-and-submit button, which submits once (ADR-053). On
 * Lever the extension fills and attaches, and the candidate presses the page's own submit button;
 * anywhere else the candidate submits by hand. Recording what happened opens a small dialog, so the
 * page stays minimal.
 */
export function ApplyPanel({
  application,
  applyUrl,
  handoff = { phase: "none" },
  promptOutcome = false,
  checkingOutcome = false,
  onRecordSubmission,
  onStartOver,
  fetchImplementation,
}: {
  application: Application;
  applyUrl?: string | undefined;
  handoff?: ExtensionHandoffState;
  /**
   * True once the candidate pressed Apply and was sent to the employer's page: the outcome dialog
   * is then waiting when they come back, so they never have to find the button.
   */
  promptOutcome?: boolean;
  /**
   * True while it is still being asked whether the extension recorded the submission. The dialog
   * that opens by itself waits for the answer; one the candidate opened does not.
   */
  checkingOutcome?: boolean;
  /** Records what the candidate says happened on the employer's page. One step, no second panel. */
  onRecordSubmission(input: {
    outcome: "submitted" | "not_submitted";
    observation?: ManualFormObservation | undefined;
  }): Promise<void> | void;
  /** Goes back to preparing the application from the start, with nothing sent to the employer. */
  onStartOver?(): Promise<void> | void;
  fetchImplementation?: typeof globalThis.fetch;
}) {
  const headingId = useId();
  const dialogHeadingId = useId();
  const [message, setMessage] = useState<string>();
  const [recording, setRecording] = useState(false);
  const [open, setOpen] = useState(false);
  const [prompted, setPrompted] = useState(false);
  const [observation, setObservation] = useState<ManualFormObservation>();
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const packet = application.currentPacket;
  const href = safeApplyUrl(applyUrl);
  const source = packetResumeSource(packet);
  // Before recording starts, the generated resume must still be valid. Once an attempt is open
  // (the candidate is already on the employer's page) only the outcome is asked for.
  const starting = application.status === "approved";
  const expired = starting && materialsExpired(packet?.temporaryMaterials);

  function close() {
    setOpen(false);
    setMessage(undefined);
    trigger.current?.focus();
  }

  const shown = open && !(prompted && checkingOutcome);
  useEffect(() => {
    if (shown) dialog.current?.focus();
  }, [shown]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: open once when Apply is pressed.
  useEffect(() => {
    if (promptOutcome && !expired) {
      setPrompted(true);
      setOpen(true);
    }
  }, [promptOutcome]);

  const formUnconfirmed = Boolean(
    starting &&
      packet?.form &&
      (!observation || Date.now() >= observation.capturedAtEpochMs + 60_000),
  );

  async function recordSubmission(outcome: "submitted" | "not_submitted") {
    if (expired || formUnconfirmed) return;
    setRecording(true);
    setMessage(undefined);
    try {
      await onRecordSubmission({ outcome, observation });
      setOpen(false);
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

  function onDialogKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.stopPropagation();
      close();
      return;
    }
    if (event.key !== "Tab") return;
    // Keep keyboard focus inside the open dialog.
    const items = Array.from(
      dialog.current?.querySelectorAll<HTMLElement>(
        "button:not([disabled]), textarea, input, a[href]",
      ) ?? [],
    );
    const first = items[0];
    const last = items[items.length - 1];
    if (!first || !last) return;
    if (
      event.shiftKey &&
      (document.activeElement === first || document.activeElement === dialog.current)
    ) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  // A withheld packet grants nothing. With an attempt already open only the outcome is asked for.
  const withheld = application.packetAvailability === "withheld";
  if (withheld && starting) return null;

  const resumeName = source === "generated" ? "generated resume (PDF)" : "uploaded resume";

  return (
    <section aria-labelledby={headingId} className="apply-panel">
      <h3 id={headingId}>Finish on the employer's page</h3>
      {expired ? (
        <p role="alert">
          Your generated resume expired. Start over to generate it again, or apply with your
          uploaded resume.
        </p>
      ) : application.status === "reconciliation_required" ? (
        <p role="alert">
          We could not confirm whether this was submitted. Check, then press Record submission
          before you apply again.
        </p>
      ) : application.status === "submitting" ? (
        <p role="status">
          A fill on the employer's page started and has not reported back, so it is not known how
          far it got. It may still be filling, or waiting for you there. Finish on the employer's
          page, then record whether you submitted the application.
        </p>
      ) : application.status === "takeover" ? (
        <p role="status">
          Submit the application on the employer's page. When the employer's page confirms it, the
          ApplyDash extension records it here. If it does not, record it yourself.
        </p>
      ) : !starting ? null : handoff.phase === "unavailable" ? (
        <p role="status">The extension did not answer. Finish on the employer's page by hand.</p>
      ) : handoff.phase !== "none" && href && workdayPosting(href) ? (
        <p role="status">
          Sign in on the employer's page yourself, then open the ApplyDash extension and press the
          fill button. It fills each step with your approved answers and attaches your {resumeName}.
          You read each step, press Next, and submit at the end. If it cannot fill a step, finish
          that step by hand.
        </p>
      ) : handoff.phase !== "none" ? (
        <p role="status">
          Answer any sensitive questions yourself on the employer's page, then open the ApplyDash
          extension and press "Fill and submit my application". It will use your {resumeName} and
          submit once. If it cannot, finish by hand.
        </p>
      ) : null}
      {open && !shown ? <p role="status">Checking whether your submission was recorded…</p> : null}
      {href && !expired && !withheld ? (
        <p>
          <a href={href} target="_blank" rel="noopener noreferrer">
            Open the employer's page (new tab)
          </a>
        </p>
      ) : !href && !withheld ? (
        <p>
          We do not have a safe link to this application page. Find the job on the employer's site.
        </p>
      ) : null}
      <button
        type="button"
        ref={trigger}
        disabled={expired}
        onClick={() => {
          setPrompted(false);
          setOpen(true);
        }}
      >
        Record submission
      </button>
      {starting && onStartOver ? (
        <button type="button" disabled={recording} onClick={() => void onStartOver()}>
          Start over
        </button>
      ) : null}
      {shown ? (
        <div className="modal-backdrop">
          {/* biome-ignore lint/a11y/noStaticElementInteractions: the dialog handles Escape and Tab for its own focus trap. */}
          <div
            ref={dialog}
            className="modal-panel"
            role="dialog"
            aria-modal="true"
            aria-labelledby={dialogHeadingId}
            tabIndex={-1}
            onKeyDown={onDialogKeyDown}
          >
            <h4 id={dialogHeadingId}>Record submission</h4>
            <p>
              {starting && packet?.form
                ? "Confirm the current form below, then tell us what happened on the employer's site."
                : "Did you submit the application on the employer's site?"}
            </p>
            {starting && packet?.form ? (
              <ManualFormConfirmation
                key={`${application.id}:${application.revision}`}
                application={application}
                {...(fetchImplementation ? { fetchImplementation } : {})}
                onChange={setObservation}
              />
            ) : null}
            <p role="status" aria-live="polite">
              {message}
            </p>
            <p>
              Choose “It was not submitted” only if you are sure. If it did go through, applying
              again sends the employer a duplicate.
            </p>
            <div className="modal-actions">
              <button
                type="button"
                disabled={recording || formUnconfirmed}
                onClick={() => void recordSubmission("submitted")}
              >
                I submitted it
              </button>
              <button
                type="button"
                disabled={recording || formUnconfirmed}
                onClick={() => void recordSubmission("not_submitted")}
              >
                It was not submitted
              </button>
              <button type="button" onClick={close}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
