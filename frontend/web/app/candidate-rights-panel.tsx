"use client";

import {
  type AccountDeletionRequest,
  type CandidateDataExport,
  type CandidateDataExportAccess,
  type CandidateDataExportDownloadGrant,
  compileComponentValidator,
} from "@ai-job-apply/api-contracts";
import { useEffect, useRef, useState } from "react";
import {
  type CandidateRightsStep,
  candidateRightsReauthenticationPath,
  returnedCandidateRightsStep,
} from "../lib/candidate-rights-reauthentication";

const validateExport = compileComponentValidator("CandidateDataExport");
const validateExportAccess = compileComponentValidator("CandidateDataExportAccess");
const validateDeletion = compileComponentValidator("AccountDeletionRequest");
const requestTimeoutMilliseconds = 20_000;
/** The parts of Settings above this one load after it and push it down. */
const settleMilliseconds = 3_000;

const exportStateText: Readonly<Record<CandidateDataExport["state"], string>> = {
  queued: "Your export is waiting to start.",
  building: "Your export is being prepared.",
  ready: "Your export is ready.",
  expired: "Your export expired. Reload this page to request a new one.",
  failed: "Your export could not be prepared. Reload this page to request a new one.",
};

interface Intent {
  idempotencyKey: string;
  body: string;
}

interface ExportAccessView {
  export: CandidateDataExport;
  download?: CandidateDataExportDownloadGrant;
}

async function exactJson<T>(
  path: string,
  init: RequestInit,
  validate: (value: unknown) => boolean,
): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), requestTimeoutMilliseconds);
  try {
    const response = await fetch(path, {
      ...init,
      cache: "no-store",
      signal: controller.signal,
      headers: { ...init.headers, accept: "application/json" },
    });
    if (!response.ok) {
      try {
        void response.body?.cancel().catch(() => undefined);
      } catch {
        // Candidate-facing copy remains fixed and never consumes an upstream failure body.
      }
      throw new Error(response.status === 401 ? "reauthenticate" : "unavailable");
    }
    const value: unknown = await response.json();
    if (!validate(value)) throw new Error("unavailable");
    return value as T;
  } finally {
    clearTimeout(timeout);
  }
}

async function exactNoContent(path: string, init: RequestInit): Promise<void> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), requestTimeoutMilliseconds);
  try {
    const response = await fetch(path, {
      ...init,
      cache: "no-store",
      signal: controller.signal,
    });
    if (response.status !== 204 || response.body !== null) {
      try {
        void response.body?.cancel().catch(() => undefined);
      } catch {
        // Fixed candidate-facing copy is used by the caller.
      }
      throw new Error(response.status === 401 ? "reauthenticate" : "unavailable");
    }
  } finally {
    clearTimeout(timeout);
  }
}

function newIntent(body: unknown, prefix: string): Intent {
  return { idempotencyKey: `${prefix}-${crypto.randomUUID()}`, body: JSON.stringify(body) };
}

export function CandidateRightsPanel({ authenticated }: { authenticated: boolean }) {
  const [dataExport, setDataExport] = useState<ExportAccessView | null>(null);
  const [deletion, setDeletion] = useState<AccountDeletionRequest | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  /** The part the person chose before signing in again. Nothing is asked for until they press it. */
  const [step, setStep] = useState<CandidateRightsStep>();
  const [signInNeeded, setSignInNeeded] = useState(false);
  const section = useRef<HTMLElement>(null);
  const generation = useRef(0);
  const exportIntent = useRef<Intent | null>(null);
  const requestDeletionIntent = useRef<Intent | null>(null);
  const confirmDeletionIntent = useRef<Intent | null>(null);
  const cancelDeletionKey = useRef<string | null>(null);

  useEffect(() => {
    generation.current += 1;
    if (!authenticated) {
      setDataExport(null);
      setDeletion(null);
      setAcknowledged(false);
      setConfirmation("");
      setMessage("");
      setStep(undefined);
      setSignInNeeded(false);
      exportIntent.current = null;
      requestDeletionIntent.current = null;
      confirmDeletionIntent.current = null;
      cancelDeletionKey.current = null;
    }
  }, [authenticated]);

  const run = async (name: string, work: (owner: number) => Promise<void>) => {
    const owner = generation.current;
    setBusy(name);
    setMessage("");
    setSignInNeeded(false);
    try {
      await work(owner);
    } catch (error) {
      if (owner !== generation.current) return;
      if (error instanceof Error && error.message === "reauthenticate") {
        setSignInNeeded(true);
        return;
      }
      setMessage(
        "This is temporarily unavailable. Your last request may still be going through; it is safe to try again.",
      );
    } finally {
      if (owner === generation.current) setBusy(null);
    }
  };

  const createExport = () =>
    run("export", async (owner) => {
      exportIntent.current ??= newIntent(
        { format: "candidate-data-export-v1" },
        "candidate-export",
      );
      const result = await exactJson<CandidateDataExport>(
        "/api/platform/data-exports",
        {
          method: "POST",
          body: exportIntent.current.body,
          headers: {
            "content-type": "application/json",
            "idempotency-key": exportIntent.current.idempotencyKey,
          },
        },
        validateExport,
      );
      if (owner !== generation.current) return;
      setDataExport({ export: result });
      exportIntent.current = null;
      setMessage("Your data export was requested. Check its status here in a few minutes.");
    });

  const refreshExport = () => {
    if (dataExport) void readExport(dataExport.export.id);
  };

  const createDeletion = () =>
    run("deletion-request", async (owner) => {
      requestDeletionIntent.current ??= newIntent(
        { acknowledgement: "ACCOUNT_DELETION_IS_IRREVERSIBLE" },
        "account-deletion-request",
      );
      const result = await exactJson<AccountDeletionRequest>(
        "/api/platform/account-deletion-requests",
        {
          method: "POST",
          body: requestDeletionIntent.current.body,
          headers: {
            "content-type": "application/json",
            "idempotency-key": requestDeletionIntent.current.idempotencyKey,
          },
        },
        validateDeletion,
      );
      if (owner !== generation.current) return;
      setDeletion(result);
      requestDeletionIntent.current = null;
      setMessage("The deletion request is created but not confirmed. You may still cancel it.");
    });

  const cancelDeletion = () => {
    if (deletion?.state !== "requested") return;
    void run("deletion-cancel", async (owner) => {
      cancelDeletionKey.current ??= `account-deletion-cancel-${crypto.randomUUID()}`;
      await exactNoContent(`/api/platform/account-deletion-requests/${deletion.id}`, {
        method: "DELETE",
        headers: {
          "idempotency-key": cancelDeletionKey.current,
          "if-match": `"${deletion.version}"`,
        },
      });
      if (owner !== generation.current) return;
      setDeletion(null);
      setAcknowledged(false);
      setConfirmation("");
      cancelDeletionKey.current = null;
      setMessage("The unconfirmed deletion request was cancelled.");
    });
  };

  const confirmDeletion = () => {
    if (deletion?.state !== "requested" || confirmation !== "DELETE_MY_ACCOUNT") return;
    void run("deletion-confirm", async (owner) => {
      confirmDeletionIntent.current ??= newIntent(
        { expectedVersion: deletion.version, confirmation: "DELETE_MY_ACCOUNT" },
        "account-deletion-confirm",
      );
      const result = await exactJson<AccountDeletionRequest>(
        `/api/platform/account-deletion-requests/${deletion.id}/confirm`,
        {
          method: "POST",
          body: confirmDeletionIntent.current.body,
          headers: {
            "content-type": "application/json",
            "idempotency-key": confirmDeletionIntent.current.idempotencyKey,
          },
        },
        validateDeletion,
      );
      if (owner !== generation.current) return;
      setDeletion(result);
      confirmDeletionIntent.current = null;
      setMessage("Your account is locked and is being permanently deleted.");
    });
  };

  const refreshDeletion = () => {
    if (!deletion) return;
    void readDeletion(deletion.id, (state) => `Account deletion is ${state.replaceAll("_", " ")}.`);
  };

  const readExport = (exportId: string) =>
    run("export-refresh", async (owner) => {
      const result = await exactJson<CandidateDataExportAccess>(
        `/api/platform/data-exports/${exportId}`,
        { method: "GET" },
        validateExportAccess,
      );
      if (owner !== generation.current) return;
      setDataExport(result);
      setMessage(
        result.export.state === "ready"
          ? "The download link works for a limited time."
          : "Export status checked.",
      );
    });

  const readDeletion = (requestId: string, after: (state: string) => string) =>
    run("deletion-refresh", async (owner) => {
      const result = await exactJson<AccountDeletionRequest>(
        `/api/platform/account-deletion-requests/${requestId}`,
        { method: "GET" },
        validateDeletion,
      );
      if (owner !== generation.current) return;
      setDeletion(result);
      setMessage(after(result.state));
    });

  // Back from signing in: open the part the person chose, and read a request they already made.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once on arrival.
  useEffect(() => {
    if (!authenticated) return;
    const returned = returnedCandidateRightsStep(window.location.search);
    if (!returned) return;
    window.history.replaceState(window.history.state, "", window.location.pathname);
    setStep(returned.step);
    if (returned.requestId) {
      if (returned.step === "export") void readExport(returned.requestId);
      else void readDeletion(returned.requestId, () => "");
    }
    const element = section.current;
    element?.focus({ preventScroll: true });
    const show = () => element?.scrollIntoView?.({ block: "start" });
    show();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(show);
    observer.observe(window.document.body);
    const stop = () => {
      observer.disconnect();
      for (const event of ["wheel", "touchmove", "keydown", "pointerdown"]) {
        window.removeEventListener(event, stop);
      }
    };
    for (const event of ["wheel", "touchmove", "keydown", "pointerdown"]) {
      window.addEventListener(event, stop, { passive: true });
    }
    window.setTimeout(stop, settleMilliseconds);
  }, [authenticated]);

  if (!authenticated) return null;

  const requestId = step === "export" ? dataExport?.export.id : deletion?.id;

  return (
    <section
      ref={section}
      className="candidate-rights"
      aria-labelledby="candidate-rights-heading"
      tabIndex={-1}
    >
      <h2 id="candidate-rights-heading">Your data and account</h2>
      {step === "export" ? (
        <div className="candidate-rights-card">
          <h3>Download your data</h3>
          <p>Get a copy of the data we hold about you.</p>
          {!dataExport ? (
            <button type="button" disabled={busy !== null} onClick={() => void createExport()}>
              Request my data export
            </button>
          ) : (
            <div className="candidate-rights-actions">
              <p>{exportStateText[dataExport.export.state]}</p>
              <button type="button" disabled={busy !== null} onClick={refreshExport}>
                Check export status
              </button>
              {dataExport.download && (
                <a href={dataExport.download.url} rel="noreferrer" download>
                  Download my export
                </a>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="candidate-rights-row">
          <div>
            <h3>Download your data</h3>
            <p>A copy of the data we hold about you.</p>
          </div>
          <a
            className="button-link quiet-link"
            aria-label="Download your data"
            href={candidateRightsReauthenticationPath("export")}
          >
            Download
          </a>
        </div>
      )}

      {step === "delete" ? (
        <div className="candidate-rights-card danger-zone">
          <h3>Delete account</h3>
          <p>
            Once you confirm, your account is locked at once and your data is permanently deleted.
            Backup copies are removed later, as they expire.
          </p>
          {!deletion ? (
            <>
              <label className="acknowledgement">
                <input
                  type="checkbox"
                  checked={acknowledged}
                  onChange={(event) => setAcknowledged(event.target.checked)}
                />
                I understand that confirmed account deletion cannot be undone.
              </label>
              <button
                type="button"
                disabled={!acknowledged || busy !== null}
                onClick={() => void createDeletion()}
              >
                Start account deletion
              </button>
            </>
          ) : (
            <div className="candidate-rights-actions">
              <p>Deletion status: {deletion.state.replaceAll("_", " ")}</p>
              {deletion.state === "requested" && (
                <>
                  <label>
                    Type DELETE_MY_ACCOUNT to confirm
                    <input
                      value={confirmation}
                      autoComplete="off"
                      onChange={(event) => setConfirmation(event.target.value)}
                    />
                  </label>
                  <a href={candidateRightsReauthenticationPath("delete", deletion.id)}>
                    Confirm it is you before deleting
                  </a>
                  <button
                    type="button"
                    disabled={confirmation !== "DELETE_MY_ACCOUNT" || busy !== null}
                    onClick={confirmDeletion}
                  >
                    Permanently delete my account
                  </button>
                  <button type="button" disabled={busy !== null} onClick={cancelDeletion}>
                    Cancel deletion request
                  </button>
                </>
              )}
              {deletion.state !== "requested" && (
                <button type="button" disabled={busy !== null} onClick={refreshDeletion}>
                  Check deletion status
                </button>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="candidate-rights-row">
          <div>
            <h3>Delete account</h3>
            <p>Permanent. We explain each step first.</p>
          </div>
          <a
            className="button-link danger-link"
            aria-label="Delete account"
            href={candidateRightsReauthenticationPath("delete")}
          >
            Delete
          </a>
        </div>
      )}
      <p className="candidate-rights-note">
        For your safety, we ask you to sign in again first, with a second step such as a code.
      </p>
      {signInNeeded && step && (
        <p role="alert">
          For your safety, this needs a new sign-in.{" "}
          <a href={candidateRightsReauthenticationPath(step, requestId)}>Sign in again</a>
        </p>
      )}
      {message && <output aria-live="polite">{message}</output>}
    </section>
  );
}
