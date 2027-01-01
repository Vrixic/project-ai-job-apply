"use client";

import type {
  CreateResumeUploadRequest,
  CreateResumeUploadResponse,
  ResumeDocument,
  ResumeDocumentCollection,
} from "@ai-job-apply/api-contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { candidateSafeProblemMessage } from "../lib/candidate-safe-problem";
import {
  noResumeActions,
  RESUME_ACTIONS_HEADER,
  type ResumeActions,
  readResumeActions,
} from "../lib/resume-actions";
import { ResumeFileDialog } from "./resume-file-dialog";

const MAXIMUM_RESUME_BYTES = 5 * 1024 * 1024;
/** The largest original the server hands back. A larger one keeps its other buttons. */
const MAXIMUM_VIEWABLE_BYTES = 2 * 1024 * 1024;
const PDF = "application/pdf" as const;
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document" as const;
const resumeReadTimeoutMilliseconds = 20_000;
const resumeReadTimeoutMessage = "Loading resume status timed out. Try again.";
const resumeReadFailureMessage = "Resume processing is temporarily unavailable.";
const resumeRegistrationTimeoutMilliseconds = 20_000;
const resumeRegistrationTimeoutMessage = "The upload took too long to start. Try again.";
const resumeStorageTimeoutMilliseconds = 60_000;
const resumeStorageTimeoutMessage = "The upload took too long. Try again.";
const resumeUploadFailureMessage = "Could not upload the resume. Try again.";
const resumeDeleteTimeoutMilliseconds = 20_000;
const resumeDeleteTimeoutMessage =
  "Deleting the resume timed out. Check your resumes and try again.";
const resumeDeleteFailureMessage = "Could not delete the resume. Try again.";
const resumeDeletedMessage = "Resume deleted. You can upload a new one.";
const resumeFileInputId = "resume-file-input";
const resumeSectionId = "resume-intake";

/** A resume can be deleted only once processing has ended (ADR-033). */
function isDeletableResume(document: ResumeDocument): boolean {
  return ["parsed", "failed", "rejected"].includes(document.status);
}

class ResumeUploadCandidateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ResumeUploadCandidateError";
  }
}

class ResumeReadTimeoutError extends Error {
  constructor() {
    super("The resume status request timed out");
    this.name = "ResumeReadTimeoutError";
  }
}

async function request<T>(
  path: string,
  init: RequestInit = {},
  onResponse?: (response: Response) => void,
): Promise<T> {
  const response = await fetch(path, {
    ...init,
    cache: "no-store",
    headers: { "content-type": "application/json", ...init.headers },
  });
  if (!response.ok) {
    throw new ResumeUploadCandidateError(await candidateSafeProblemMessage(response, "resume"));
  }
  onResponse?.(response);
  return (await response.json()) as T;
}

function addedOn(instant: string, now = new Date()): string {
  const date = new Date(instant);
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

function approvedMediaType(file: File): typeof PDF | typeof DOCX {
  const lowerName = file.name.toLowerCase();
  if (file.type === PDF && lowerName.endsWith(".pdf")) return PDF;
  if (file.type === DOCX && lowerName.endsWith(".docx")) return DOCX;
  throw new ResumeUploadCandidateError("Choose a PDF or Word (.docx) file.");
}

async function sha256(file: File): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function waitForDelay(delay: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  await new Promise<void>((resolve) => {
    const finish = () => {
      window.clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = window.setTimeout(finish, delay);
    signal.addEventListener("abort", finish, { once: true });
  });
}

const statusLabels: Readonly<Record<ResumeDocument["status"], string>> = {
  awaiting_upload: "Waiting for the file",
  scanning: "Checking the file",
  parsing: "Reading your resume",
  parsed: "Ready",
  rejected: "Not accepted",
  failed: "Could not be read",
};
const failureLabels: Readonly<Record<NonNullable<ResumeDocument["failureCode"]>, string>> = {
  malware_detected: "It did not pass the virus check",
  scan_unsupported: "It could not be checked for viruses. Save it as a new PDF and try again",
  scan_failed: "It could not be checked for viruses. Upload it again",
  object_mismatch: "The upload was incomplete. Upload it again",
  invalid_document: "It could not be opened. Use a normal PDF or Word (.docx) file",
  parse_failed: "We could not read its text. Use a PDF whose text you can select",
};

export function recoverableResumeIds(
  documents: readonly ResumeDocument[],
  now = Date.now(),
): string[] {
  return documents
    .filter(
      (document) =>
        ["scanning", "parsing"].includes(document.status) ||
        (document.status === "awaiting_upload" &&
          now - Date.parse(document.createdAt) <= 15 * 60 * 1000),
    )
    .map((document) => document.id);
}

const uploadInProgressMessage =
  "Your resume is still being processed. You can upload another when it finishes.";

/**
 * Whether a new upload may be started, from what the candidate can already see (ADR-032). An unfinished upload always
 * blocks, on every plan; a parsed resume blocks once the plan's stored-resume limit is reached. The server enforces
 * both authoritatively, so an unknown limit (entitlements unavailable) only means the server decides.
 */
export function resumeUploadGate(
  documents: readonly ResumeDocument[],
  maxStoredResumes: number | undefined,
  now = Date.now(),
): { blocked: false } | { blocked: true; reason: "processing" | "plan"; message: string } {
  if (recoverableResumeIds(documents, now).length > 0) {
    return { blocked: true, reason: "processing", message: uploadInProgressMessage };
  }
  if (maxStoredResumes !== undefined) {
    const stored = documents.filter((document) => document.status === "parsed").length;
    if (stored >= maxStoredResumes) {
      return {
        blocked: true,
        reason: "plan",
        message: `Your plan includes ${maxStoredResumes} resume${maxStoredResumes === 1 ? "" : "s"}. Delete one to add another${maxStoredResumes === 1 ? ", or upgrade in Settings" : ""}.`,
      };
    }
  }
  return { blocked: false };
}

export class ResumePollingTargets {
  readonly #ids = new Set<string>();

  add(documentIds: readonly string[]): void {
    for (const documentId of documentIds) this.#ids.add(documentId);
  }

  beginRound(): Set<string> {
    return new Set(this.#ids);
  }

  has(documentId: string): boolean {
    return this.#ids.has(documentId);
  }

  resolve(documentId: string): void {
    this.#ids.delete(documentId);
  }

  roundComplete(round: ReadonlySet<string>): boolean {
    return [...round].every((documentId) => !this.#ids.has(documentId));
  }

  expire(round: ReadonlySet<string>): void {
    for (const documentId of round) this.#ids.delete(documentId);
  }

  get pending(): boolean {
    return this.#ids.size > 0;
  }

  clear(): void {
    this.#ids.clear();
  }
}

interface ResumeUploadOwner {
  controller: AbortController;
  generation: number;
  rejectDeadline: ((reason?: unknown) => void) | undefined;
  timeout: number | undefined;
  timeoutMessage: string | undefined;
}

interface ResumeReadOwner {
  controller: AbortController;
  rejectDeadline: ((reason?: unknown) => void) | undefined;
  timeout: number | undefined;
}

export function ResumeUploadForm({
  authenticated,
  maxStoredResumes,
}: {
  authenticated: boolean;
  /** The plan's stored-resume limit from the entitlement summary, when it is known. */
  maxStoredResumes?: number | undefined;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [documents, setDocuments] = useState<ResumeDocument[]>([]);
  const [file, setFile] = useState<File>();
  const [loading, setLoading] = useState(authenticated);
  const [uploading, setUploading] = useState(false);
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string>();
  const [deletingId, setDeletingId] = useState<string>();
  const [focusTarget, setFocusTarget] = useState<string>();
  const [actions, setActions] = useState<ResumeActions>(noResumeActions);
  const [viewing, setViewing] = useState<ResumeDocument>();
  const replaceInput = useRef<HTMLInputElement>(null);
  const replaceTarget = useRef<string | undefined>(undefined);
  /** New upload to the resume it takes over from, while the new one is being read. */
  const replacements = useRef(new Map<string, string>());
  const [message, setMessage] = useState<string>();
  const [readFailure, setReadFailure] = useState<string>();
  const authenticatedRef = useRef(authenticated);
  authenticatedRef.current = authenticated;
  const sessionGeneration = useRef(0);
  const documentRevision = useRef(0);
  const activeControllers = useRef(new Set<AbortController>());
  const activeUpload = useRef<ResumeUploadOwner | undefined>(undefined);
  const activeRead = useRef<ResumeReadOwner | undefined>(undefined);
  const pollingGeneration = useRef<number | undefined>(undefined);
  const pollingTargets = useRef(new ResumePollingTargets());
  const mounted = useRef(true);

  const sessionIsCurrent = useCallback((generation: number, signal?: AbortSignal): boolean => {
    return (
      mounted.current &&
      authenticatedRef.current &&
      generation === sessionGeneration.current &&
      !signal?.aborted
    );
  }, []);

  const createSessionController = useCallback(
    (generation: number): AbortController | undefined => {
      if (!sessionIsCurrent(generation)) return undefined;
      const controller = new AbortController();
      activeControllers.current.add(controller);
      return controller;
    },
    [sessionIsCurrent],
  );

  const releaseSessionController = useCallback((controller: AbortController): void => {
    activeControllers.current.delete(controller);
  }, []);

  const abortSessionRequests = useCallback((): void => {
    for (const controller of activeControllers.current) controller.abort();
    activeControllers.current.clear();
  }, []);

  const cancelActiveRead = useCallback((): void => {
    const read = activeRead.current;
    activeRead.current = undefined;
    if (!read) return;
    if (read.timeout !== undefined) window.clearTimeout(read.timeout);
    read.timeout = undefined;
    read.rejectDeadline?.(new Error("resume status request cancelled"));
    read.rejectDeadline = undefined;
    read.controller.abort();
  }, []);

  const cancelActiveUpload = useCallback((): void => {
    const upload = activeUpload.current;
    activeUpload.current = undefined;
    if (!upload) return;
    if (upload.timeout !== undefined) window.clearTimeout(upload.timeout);
    upload.timeout = undefined;
    upload.rejectDeadline?.(new Error("resume upload request cancelled"));
    upload.rejectDeadline = undefined;
    upload.controller.abort();
  }, []);

  const readResumeCollection = useCallback(
    async (controller: AbortController): Promise<ResumeDocumentCollection | undefined> => {
      if (activeRead.current) return undefined;
      const owner: ResumeReadOwner = {
        controller,
        rejectDeadline: undefined,
        timeout: undefined,
      };
      const deadline = new Promise<never>((_resolve, reject) => {
        owner.rejectDeadline = reject;
      });
      activeRead.current = owner;
      owner.timeout = window.setTimeout(() => {
        if (activeRead.current !== owner) return;
        owner.timeout = undefined;
        owner.rejectDeadline?.(new ResumeReadTimeoutError());
        owner.rejectDeadline = undefined;
        owner.controller.abort();
      }, resumeReadTimeoutMilliseconds);
      try {
        return await Promise.race([
          request<ResumeDocumentCollection>(
            "/api/platform/resumes",
            { signal: controller.signal },
            (response) => {
              if (!controller.signal.aborted) {
                setActions(readResumeActions(response.headers?.get(RESUME_ACTIONS_HEADER)));
              }
            },
          ),
          deadline,
        ]);
      } finally {
        if (owner.timeout !== undefined) window.clearTimeout(owner.timeout);
        owner.timeout = undefined;
        owner.rejectDeadline = undefined;
        if (activeRead.current === owner) activeRead.current = undefined;
      }
    },
    [],
  );

  const pollUntilTerminal = useCallback(
    async (documentIds: readonly string[], generation: number) => {
      if (!sessionIsCurrent(generation) || documentIds.length === 0) return;
      pollingTargets.current.add(documentIds);
      if (pollingGeneration.current === generation) return;
      const controller = createSessionController(generation);
      if (!controller) return;
      pollingGeneration.current = generation;
      const delays = [2_000, 3_000, 5_000, 8_000, 10_000, 15_000, 20_000, 30_000];
      try {
        while (sessionIsCurrent(generation, controller.signal) && pollingTargets.current.pending) {
          const round = pollingTargets.current.beginRound();
          let completed = false;
          for (const delay of delays) {
            await waitForDelay(delay, controller.signal);
            if (!sessionIsCurrent(generation, controller.signal)) return;
            const revision = documentRevision.current;
            const result = await readResumeCollection(controller);
            if (!result) return;
            if (!sessionIsCurrent(generation, controller.signal)) return;
            if (revision !== documentRevision.current) {
              setReadFailure(resumeReadFailureMessage);
              return;
            }
            setReadFailure(undefined);
            setDocuments(result.documents);
            let parsed = false;
            let terminalWithoutParsedFacts = false;
            let replaced = false;
            let replacementFailed = false;
            for (const document of result.documents) {
              if (
                pollingTargets.current.has(document.id) &&
                !["awaiting_upload", "scanning", "parsing"].includes(document.status)
              ) {
                pollingTargets.current.resolve(document.id);
                parsed ||= document.status === "parsed";
                terminalWithoutParsedFacts ||= document.status !== "parsed";
                const replacedId = replacements.current.get(document.id);
                if (replacedId !== undefined) {
                  replacements.current.delete(document.id);
                  const oldStays = result.documents.some(({ id }) => id === replacedId);
                  replaced ||= document.status === "parsed" && !oldStays;
                  replacementFailed ||= document.status !== "parsed" && oldStays;
                }
              }
            }
            if (parsed) {
              setMessage(
                `${replaced ? "Your new resume is ready and the old one is gone." : "Your resume is ready."} Any details we found are waiting for you in your Profile.`,
              );
            } else if (terminalWithoutParsedFacts) {
              setMessage(
                replacementFailed
                  ? "We could not use the new file. Your current resume is still in use. The reason is shown next to the new one."
                  : "We could not use this resume. The reason is shown next to it.",
              );
            }
            if (pollingTargets.current.roundComplete(round)) {
              completed = true;
              break;
            }
          }
          if (!completed) {
            pollingTargets.current.expire(round);
            if (sessionIsCurrent(generation, controller.signal)) {
              setMessage(
                "This is taking longer than usual. Your upload is safe; reload this page later to check.",
              );
            }
          }
        }
      } catch (error) {
        if (
          sessionIsCurrent(
            generation,
            error instanceof ResumeReadTimeoutError ? undefined : controller.signal,
          )
        ) {
          setReadFailure(
            error instanceof ResumeReadTimeoutError
              ? resumeReadTimeoutMessage
              : resumeReadFailureMessage,
          );
        }
      } finally {
        releaseSessionController(controller);
        if (pollingGeneration.current === generation) pollingGeneration.current = undefined;
      }
    },
    [createSessionController, readResumeCollection, releaseSessionController, sessionIsCurrent],
  );

  const loadDocuments = useCallback(
    async (generation: number): Promise<void> => {
      if (!sessionIsCurrent(generation) || activeRead.current) return;
      const controller = createSessionController(generation);
      if (!controller) return;
      const revision = documentRevision.current;
      setLoading(true);
      setReadFailure(undefined);
      try {
        const result = await readResumeCollection(controller);
        if (!result || !sessionIsCurrent(generation, controller.signal)) return;
        if (revision !== documentRevision.current) {
          setReadFailure(resumeReadFailureMessage);
          return;
        }
        setDocuments(result.documents);
        const processingIds = recoverableResumeIds(result.documents);
        void pollUntilTerminal(processingIds, generation);
      } catch (error) {
        if (
          sessionIsCurrent(
            generation,
            error instanceof ResumeReadTimeoutError ? undefined : controller.signal,
          )
        ) {
          setReadFailure(
            error instanceof ResumeReadTimeoutError
              ? resumeReadTimeoutMessage
              : resumeReadFailureMessage,
          );
        }
      } finally {
        releaseSessionController(controller);
        if (sessionIsCurrent(generation)) setLoading(false);
      }
    },
    [
      createSessionController,
      pollUntilTerminal,
      readResumeCollection,
      releaseSessionController,
      sessionIsCurrent,
    ],
  );

  useEffect(() => {
    mounted.current = true;
    const generation = ++sessionGeneration.current;
    documentRevision.current += 1;
    cancelActiveRead();
    cancelActiveUpload();
    abortSessionRequests();
    pollingTargets.current.clear();
    pollingGeneration.current = undefined;
    replacements.current.clear();
    setActions(noResumeActions);
    setViewing(undefined);

    if (!authenticated) {
      setDocuments([]);
      setFile(undefined);
      setLoading(false);
      setUploading(false);
      setConfirmingDeleteId(undefined);
      setDeletingId(undefined);
      setMessage(undefined);
      setReadFailure(undefined);
      if (fileInput.current) fileInput.current.value = "";
      return;
    }

    void loadDocuments(generation);

    return () => {
      if (sessionGeneration.current === generation) sessionGeneration.current += 1;
      cancelActiveRead();
      cancelActiveUpload();
      abortSessionRequests();
      pollingTargets.current.clear();
      pollingGeneration.current = undefined;
    };
  }, [abortSessionRequests, authenticated, cancelActiveRead, cancelActiveUpload, loadDocuments]);

  useEffect(
    () => () => {
      mounted.current = false;
      sessionGeneration.current += 1;
      cancelActiveRead();
      cancelActiveUpload();
      abortSessionRequests();
      pollingTargets.current.clear();
      pollingGeneration.current = undefined;
    },
    [abortSessionRequests, cancelActiveRead, cancelActiveUpload],
  );

  // Moving focus is explicit because the control that had it is replaced or removed by the change.
  useEffect(() => {
    if (!focusTarget) return;
    (
      window.document.getElementById(focusTarget) ?? window.document.getElementById(resumeSectionId)
    )?.focus();
    setFocusTarget(undefined);
  }, [focusTarget]);

  async function deleteDocument(documentId: string) {
    const generation = sessionGeneration.current;
    if (!sessionIsCurrent(generation) || deletingId) return;
    const controller = createSessionController(generation);
    if (!controller) return;
    setDeletingId(documentId);
    setMessage(undefined);
    let timedOut = false;
    const timeout = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, resumeDeleteTimeoutMilliseconds);
    try {
      const response = await fetch(`/api/platform/resumes/${documentId}`, {
        method: "DELETE",
        cache: "no-store",
        signal: controller.signal,
      });
      if (!sessionIsCurrent(generation, controller.signal)) return;
      if (response.status !== 204) {
        throw new ResumeUploadCandidateError(await candidateSafeProblemMessage(response, "resume"));
      }
      documentRevision.current += 1;
      setDocuments((current) => current.filter((document) => document.id !== documentId));
      setMessage(resumeDeletedMessage);
      setFocusTarget(resumeFileInputId);
    } catch (error) {
      if (mounted.current && authenticatedRef.current && generation === sessionGeneration.current) {
        setMessage(
          timedOut
            ? resumeDeleteTimeoutMessage
            : error instanceof ResumeUploadCandidateError
              ? error.message
              : resumeDeleteFailureMessage,
        );
      }
    } finally {
      window.clearTimeout(timeout);
      releaseSessionController(controller);
      if (sessionIsCurrent(generation)) {
        setDeletingId(undefined);
        setConfirmingDeleteId(undefined);
      }
    }
  }

  async function upload(selectedFile: File | undefined, replacesDocumentId?: string) {
    const generation = sessionGeneration.current;
    if (!selectedFile || !sessionIsCurrent(generation) || activeUpload.current) return;
    const controller = createSessionController(generation);
    if (!controller) return;
    const uploadOwner: ResumeUploadOwner = {
      controller,
      generation,
      rejectDeadline: undefined,
      timeout: undefined,
      timeoutMessage: undefined,
    };
    activeUpload.current = uploadOwner;
    setUploading(true);
    setMessage(undefined);
    async function settleUploadStage<T>(
      operation: () => Promise<T>,
      timeoutMilliseconds: number,
      timeoutMessage: string,
    ): Promise<T> {
      uploadOwner.timeoutMessage = undefined;
      const deadline = new Promise<never>((_resolve, reject) => {
        uploadOwner.rejectDeadline = reject;
        uploadOwner.timeout = window.setTimeout(() => {
          if (activeUpload.current !== uploadOwner) return;
          uploadOwner.timeout = undefined;
          uploadOwner.timeoutMessage = timeoutMessage;
          uploadOwner.rejectDeadline?.(new Error(timeoutMessage));
          uploadOwner.rejectDeadline = undefined;
          uploadOwner.controller.abort();
        }, timeoutMilliseconds);
      });
      try {
        return await Promise.race([operation(), deadline]);
      } finally {
        if (uploadOwner.timeout !== undefined) window.clearTimeout(uploadOwner.timeout);
        uploadOwner.timeout = undefined;
        uploadOwner.rejectDeadline = undefined;
      }
    }
    try {
      if (selectedFile.size < 1 || selectedFile.size > MAXIMUM_RESUME_BYTES) {
        throw new ResumeUploadCandidateError(
          "Choose a file that is not empty and is no larger than 5 MB.",
        );
      }
      const mediaType = approvedMediaType(selectedFile);
      const digest = await sha256(selectedFile);
      if (!sessionIsCurrent(generation, controller.signal)) return;
      const metadata: CreateResumeUploadRequest = {
        fileName: selectedFile.name,
        mediaType,
        sizeBytes: selectedFile.size,
        sha256: digest,
        ...(replacesDocumentId === undefined ? {} : { replacesDocumentId }),
      };
      const registered = await settleUploadStage(
        () =>
          request<CreateResumeUploadResponse>("/api/platform/resumes", {
            method: "POST",
            headers: { "idempotency-key": `resume-upload-${crypto.randomUUID()}` },
            body: JSON.stringify(metadata),
            signal: controller.signal,
          }),
        resumeRegistrationTimeoutMilliseconds,
        resumeRegistrationTimeoutMessage,
      );
      if (!sessionIsCurrent(generation, controller.signal)) return;
      const form = new FormData();
      for (const [name, value] of Object.entries(registered.upload.fields)) {
        form.append(name, value);
      }
      form.append("file", selectedFile, selectedFile.name);
      const uploaded = await settleUploadStage(
        () =>
          fetch(registered.upload.url, {
            method: registered.upload.method,
            body: form,
            signal: controller.signal,
          }),
        resumeStorageTimeoutMilliseconds,
        resumeStorageTimeoutMessage,
      );
      if (!sessionIsCurrent(generation, controller.signal)) return;
      if (uploaded.status !== 204) {
        throw new ResumeUploadCandidateError("The upload was not accepted. Try again.");
      }
      setFile(undefined);
      if (fileInput.current) {
        fileInput.current.value = "";
      }
      documentRevision.current += 1;
      setDocuments((current) => [registered.document, ...current]);
      if (replacesDocumentId !== undefined) {
        replacements.current.set(registered.document.id, replacesDocumentId);
      }
      setMessage(
        replacesDocumentId === undefined
          ? "Resume uploaded. We are checking it and reading it now."
          : "New file uploaded. Your current resume stays in use until we have read it.",
      );
      void pollUntilTerminal([registered.document.id], generation);
    } catch (error) {
      if (
        mounted.current &&
        authenticatedRef.current &&
        generation === sessionGeneration.current &&
        activeUpload.current === uploadOwner
      ) {
        setMessage(
          uploadOwner.timeoutMessage ??
            (error instanceof ResumeUploadCandidateError
              ? error.message
              : resumeUploadFailureMessage),
        );
        // Reset the native value (not the `file` state) so re-picking the identical file
        // still fires a change event; the "Selected file" text stays visible from `file`.
        if (fileInput.current) {
          fileInput.current.value = "";
        }
      }
    } finally {
      releaseSessionController(controller);
      if (activeUpload.current === uploadOwner) {
        activeUpload.current = undefined;
        if (sessionIsCurrent(generation)) setUploading(false);
      }
    }
  }

  const visibleDocuments = authenticated ? documents : [];
  const uploadGate = authenticated
    ? resumeUploadGate(documents, maxStoredResumes)
    : { blocked: false as const };
  const visibleFile = authenticated ? file : undefined;
  const visibleLoading = authenticated && loading;
  const visibleUploading = authenticated && uploading;
  const parsedCount = visibleDocuments.filter(({ status }) => status === "parsed").length;
  const atPlanLimit = maxStoredResumes !== undefined && parsedCount >= maxStoredResumes;
  const canReplace = authenticated && actions.replace;
  // A button that cannot work is left out where Replace does the job instead.
  const showAdd = !(canReplace && atPlanLimit);
  const replaceIsMain = !showAdd && parsedCount === 1;
  const visibleMessage = authenticated ? message : undefined;
  const visibleReadFailure = authenticated ? readFailure : undefined;

  return (
    <section
      id={resumeSectionId}
      className="resume-intake"
      aria-label="Your source resumes"
      tabIndex={-1}
    >
      <div className="resume-intake-header">
        <form className="resume-add" onSubmit={(event) => event.preventDefault()}>
          {showAdd && (
            <>
              <label className="resume-add-trigger" htmlFor={resumeFileInputId}>
                {visibleUploading ? "Uploading…" : "+ Add resume"}
              </label>
              <input
                ref={fileInput}
                id={resumeFileInputId}
                className="resume-add-input"
                type="file"
                accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                onChange={(event) => {
                  const selected = event.target.files?.[0];
                  if (authenticatedRef.current) {
                    setFile(selected);
                    if (selected) void upload(selected);
                  } else {
                    event.target.value = "";
                    setFile(undefined);
                  }
                }}
                disabled={!authenticated || visibleUploading || uploadGate.blocked}
                required
              />
            </>
          )}
          {visibleFile && !visibleUploading && (
            <span className="resume-add-filename" aria-live="polite">
              Selected file: {visibleFile.name}
            </span>
          )}
          {uploadGate.blocked && (showAdd || uploadGate.reason === "processing") && (
            <p role="status">{uploadGate.message}</p>
          )}
        </form>
        {canReplace && (
          <input
            ref={replaceInput}
            className="resume-add-input"
            type="file"
            aria-label="Choose the new resume file"
            tabIndex={-1}
            accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            onChange={(event) => {
              const selected = event.target.files?.[0];
              const replaced = replaceTarget.current;
              replaceTarget.current = undefined;
              if (selected && replaced) void upload(selected, replaced);
              event.target.value = "";
            }}
          />
        )}
      </div>

      {visibleLoading && visibleDocuments.length === 0 ? (
        <p>Loading resumes…</p>
      ) : visibleDocuments.length === 0 && !visibleReadFailure ? (
        <p>No resumes uploaded yet.</p>
      ) : visibleDocuments.length > 0 ? (
        <ul className="fact-list">
          {visibleDocuments.map((document) => (
            <li key={document.id}>
              <div>
                <strong>{document.fileName}</strong>
                {/* Ready is the normal state, so it is said aloud but not written out. */}
                <span
                  aria-live="polite"
                  className={document.status === "parsed" ? "visually-hidden" : undefined}
                >
                  {statusLabels[document.status]}
                </span>
                <small>
                  {document.status === "parsed" && parsedCount === 1 ? "Used when you apply. " : ""}
                  {document.failureCode
                    ? `${failureLabels[document.failureCode] ?? "Try another file"}. `
                    : ""}
                  {document.pageCount
                    ? `${document.pageCount} ${document.pageCount === 1 ? "page" : "pages"}, added `
                    : "Added "}
                  {addedOn(document.createdAt)}
                </small>
              </div>
              {isDeletableResume(document) &&
                (confirmingDeleteId === document.id ? (
                  <fieldset aria-label={`Confirm deleting ${document.fileName}`}>
                    <p>
                      Delete {document.fileName}? Details you already saved stay in your profile.
                      Suggestions you have not reviewed are removed.
                    </p>
                    <button
                      type="button"
                      className="danger-button"
                      onClick={() => void deleteDocument(document.id)}
                      disabled={deletingId !== undefined}
                    >
                      {deletingId === document.id ? "Deleting…" : "Confirm delete"}
                    </button>
                    <button
                      type="button"
                      id={`resume-delete-cancel-${document.id}`}
                      className="secondary-button"
                      onClick={() => {
                        setConfirmingDeleteId(undefined);
                        setFocusTarget(`resume-delete-${document.id}`);
                      }}
                      disabled={deletingId !== undefined}
                    >
                      Cancel
                    </button>
                  </fieldset>
                ) : (
                  <div className="button-row">
                    {canReplace && document.status === "parsed" && (
                      <button
                        type="button"
                        className={replaceIsMain ? undefined : "secondary-button"}
                        aria-label={`Replace ${document.fileName}`}
                        onClick={() => {
                          replaceTarget.current = document.id;
                          replaceInput.current?.click();
                        }}
                        disabled={
                          visibleUploading ||
                          deletingId !== undefined ||
                          (uploadGate.blocked && uploadGate.reason === "processing")
                        }
                      >
                        {visibleUploading && replaceIsMain ? "Uploading…" : "Replace"}
                      </button>
                    )}
                    {actions.view &&
                      document.status === "parsed" &&
                      document.sizeBytes <= MAXIMUM_VIEWABLE_BYTES && (
                        <button
                          type="button"
                          className="secondary-button"
                          aria-label={`View ${document.fileName}`}
                          onClick={() => setViewing(document)}
                        >
                          View
                        </button>
                      )}
                    <button
                      type="button"
                      id={`resume-delete-${document.id}`}
                      className="secondary-button"
                      aria-label={`Delete ${document.fileName}`}
                      onClick={() => {
                        setConfirmingDeleteId(document.id);
                        setFocusTarget(`resume-delete-cancel-${document.id}`);
                      }}
                      disabled={deletingId !== undefined}
                    >
                      Delete
                    </button>
                  </div>
                ))}
            </li>
          ))}
        </ul>
      ) : null}

      {visibleReadFailure && !visibleLoading && (
        <div>
          <p role="status">{visibleReadFailure}</p>
          <button
            type="button"
            className="secondary-button"
            onClick={() => void loadDocuments(sessionGeneration.current)}
          >
            Try again
          </button>
        </div>
      )}

      {visibleMessage && <output>{visibleMessage}</output>}
      {authenticated && viewing && (
        <ResumeFileDialog document={viewing} onClose={() => setViewing(undefined)} />
      )}
    </section>
  );
}
