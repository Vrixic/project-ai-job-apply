"use client";

import type { ApplicationUploadedResumeFile, ResumeDocument } from "@ai-job-apply/api-contracts";
import { useEffect, useRef, useState } from "react";
import { candidateSafeProblemMessage } from "../lib/candidate-safe-problem";
import { ResumePdfViewer } from "./resume-pdf-viewer";

const readTimeoutMilliseconds = 30_000;
const maximumPagesShown = 20;
const failureMessage = "Could not open the file. Try again.";

interface LoadedFile {
  bytes: Uint8Array<ArrayBuffer>;
  fileName: string;
  mediaType: string;
}

async function readFile(document: ResumeDocument, signal: AbortSignal): Promise<LoadedFile> {
  const response = await fetch(`/api/platform/resumes/${document.id}/file`, {
    cache: "no-store",
    signal,
  });
  if (!response.ok)
    throw new CandidateMessage(await candidateSafeProblemMessage(response, "resume"));
  const file = (await response.json()) as ApplicationUploadedResumeFile;
  const bytes = Uint8Array.from(atob(file.contentBase64), (character) => character.charCodeAt(0));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const sha256 = [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  // Only the file that is in the list is shown, never another one or a damaged copy of it.
  if (
    file.documentId.toLowerCase() !== document.id.toLowerCase() ||
    bytes.byteLength !== file.sizeBytes ||
    sha256 !== file.sha256 ||
    sha256 !== document.sha256
  ) {
    bytes.fill(0);
    throw new CandidateMessage(failureMessage);
  }
  return { bytes, fileName: file.fileName, mediaType: file.mediaType };
}

class CandidateMessage extends Error {}

/** Shows one stored resume to the person who uploaded it. A Word file cannot be drawn, so it is saved. */
export function ResumeFileDialog({
  document: resume,
  onClose,
}: {
  document: ResumeDocument;
  onClose(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [file, setFile] = useState<LoadedFile>();
  const [failure, setFailure] = useState<string>();
  const [drawing, setDrawing] = useState<"busy" | "done" | "failed">("busy");
  const isPdf = resume.mediaType === "application/pdf";

  useEffect(() => {
    const element = dialog.current;
    if (!element || element.open) return;
    if (typeof element.showModal === "function") element.showModal();
    else element.setAttribute("open", "");
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` starts the read again.
  useEffect(() => {
    const controller = new AbortController();
    let current = true;
    let loaded: LoadedFile | undefined;
    const timeout = window.setTimeout(() => controller.abort(), readTimeoutMilliseconds);
    setFile(undefined);
    setFailure(undefined);
    setDrawing("busy");
    void readFile(resume, controller.signal)
      .then((value) => {
        if (!current) {
          value.bytes.fill(0);
          return;
        }
        loaded = value;
        setFile(value);
      })
      .catch((error: unknown) => {
        if (current) setFailure(error instanceof CandidateMessage ? error.message : failureMessage);
      })
      .finally(() => window.clearTimeout(timeout));
    return () => {
      current = false;
      window.clearTimeout(timeout);
      controller.abort();
      loaded?.bytes.fill(0);
    };
  }, [attempt, resume]);

  // Closing the dialog itself gives the keyboard back to the button that opened it.
  function close() {
    const element = dialog.current;
    if (element && typeof element.close === "function") element.close();
    else onClose();
  }

  function save() {
    if (!file) return;
    const url = URL.createObjectURL(new Blob([file.bytes], { type: file.mediaType }));
    const anchor = window.document.createElement("a");
    anchor.href = url;
    anchor.download = file.fileName;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby="resume-file-heading"
      className="screening-dialog resume-file-dialog"
      onClose={onClose}
    >
      <h3 id="resume-file-heading">{resume.fileName}</h3>
      {failure ? (
        <p role="alert">{failure}</p>
      ) : !file || (isPdf && drawing === "busy") ? (
        <p role="status">Opening your resume…</p>
      ) : !isPdf ? (
        <p>This is a Word file. Download it to open it.</p>
      ) : drawing === "failed" ? (
        <p role="alert">We cannot show this file here. Download it to open it.</p>
      ) : null}
      {file && isPdf && drawing !== "failed" && (
        <ResumePdfViewer
          bytes={file.bytes}
          label={`Your resume, ${resume.fileName}`}
          maximumPages={maximumPagesShown}
          onRendered={() => setDrawing("done")}
          onFailed={() => setDrawing("failed")}
        />
      )}
      <div className="screening-actions">
        {failure ? (
          <button type="button" onClick={() => setAttempt((value) => value + 1)}>
            Try again
          </button>
        ) : (
          <button type="button" disabled={!file} onClick={save}>
            Download
          </button>
        )}
        <button type="button" className="secondary-button" onClick={close}>
          Close
        </button>
      </div>
    </dialog>
  );
}
