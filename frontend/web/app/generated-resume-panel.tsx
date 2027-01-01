"use client";

import type {
  Application,
  ApplicationCoverLetterPreview,
  ApplicationTemporaryMaterial,
} from "@ai-job-apply/api-contracts";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { materialDeadline } from "../lib/application-material-lifetime";
import {
  fetchGeneratedResumeOriginal,
  fetchResumeFile,
  sha256OfBytes,
} from "../lib/applications-client";
import { expiresInMinutes, GENERATED_RESUME_LIFETIME_MINUTES } from "../lib/apply-flow";
import { comparisonSeen, rememberComparisonSeen } from "../lib/apply-memory";
import { keyed } from "../lib/keyed";
import { nativeMaterialReadFailureCopy, readNativeMaterial } from "../lib/native-material-client";
import {
  cachedUploadedResume,
  holdUploadedResume,
  uploadedResumeKey,
} from "../lib/uploaded-resume-cache";
import { ResumeCompareSheet } from "./resume-compare-sheet";
import { ResumeDiffViewer } from "./resume-diff-viewer";
import { ResumePdfViewer } from "./resume-pdf-viewer";

type Packet = NonNullable<Application["currentPacket"]>;

type Loaded =
  | { phase: "loading" }
  | { phase: "error"; message: string }
  | { phase: "ready"; bytes: Uint8Array; contentSha256: string };

type Comparison =
  | { phase: "closed" }
  | { phase: "loading" }
  | { phase: "error"; message: string }
  | { phase: "open"; original: Uint8Array };

/**
 * The tailored resume itself, once it is ready: the exact PDF with its fixed expiry, a download and
 * what changed. Only the candidate's own bullets are reordered or trimmed. Asking for a resume,
 * waiting for one and its failures belong to the card around it.
 */
export function TailoredResume(props: TailoredResumeProps) {
  const { application, material, nativeMaterials } = props;
  const packet = application.currentPacket;
  if (!packet) return null;
  return (
    <ReadyResume
      key={
        // A cover letter changes the packet but not this file, so the same file stays on screen.
        nativeMaterials && material
          ? `${application.id}:${material.generationId}:${material.version}:${material.contentSha256}`
          : `${application.id}:${packet.id}:${packet.packetHash}`
      }
      packet={packet}
      {...props}
    />
  );
}

interface TailoredResumeProps {
  application: Application;
  material: ApplicationTemporaryMaterial | undefined;
  nativeMaterials: boolean;
  nowMs: number;
  busy: boolean;
  /** The application is being changed right now, so a read of the version before it may fail. */
  updating?: boolean;
  /** The name a downloaded or attached resume carries: `User_Job_Name_ID.pdf`. */
  fileName: string;
  /** Called once the exact preview of this packet's resume has been displayed to the candidate. */
  onPreviewShown(contentSha256: string): void;
  /** Reads the application again before another try at loading the resume. */
  onReload?: (() => Promise<void>) | undefined;
  /** Applying from the comparison: what to know first and, when it can be done there, the press. */
  apply?: { note: string; press?: () => void };
  fetchImplementation?: typeof globalThis.fetch;
}

function ReadyResume({
  application,
  packet,
  material,
  nativeMaterials,
  nowMs,
  busy,
  updating = false,
  fileName,
  onPreviewShown,
  onReload,
  apply,
  fetchImplementation,
}: TailoredResumeProps & { packet: Packet }) {
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<Loaded>({ phase: "loading" });
  const [displayFailed, setDisplayFailed] = useState(false);
  const [message, setMessage] = useState<string>();
  const [comparison, setComparison] = useState<Comparison>({ phase: "closed" });
  // The candidate's own file once read: kept across hiding and showing the comparison. The bytes
  // belong to lib/uploaded-resume-cache, which zeroes them; this only remembers where they are.
  const originalHeld = useRef<Uint8Array | undefined>(undefined);
  // The comparison opens by itself once for each tailored resume, when its preview is ready. That is
  // remembered by the resume's own id for the browser session, so coming back goes straight to the job.
  const comparisonId = material
    ? `${material.generationId}:${material.version}`
    : `${application.id}:${packet.artifactHashes.resume ?? packet.packetHash}`;
  const autoOpened = useRef(false);
  /** The two resumes are on screen in the comparison, so this one can be approved from there. */
  const [compared, setCompared] = useState(false);
  const seeButton = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  const resumeHash = packet.artifactHashes.resume;
  // The server only answers for the current packet. A file already read stays as it is; one still
  // being read, or refused, is read again for the new packet.
  const [readFor, setReadFor] = useState({ id: packet.id, packetHash: packet.packetHash });
  useEffect(() => {
    if (loaded.phase === "ready") return;
    setReadFor((current) =>
      current.id === packet.id && current.packetHash === packet.packetHash
        ? current
        : { id: packet.id, packetHash: packet.packetHash },
    );
  }, [packet.id, packet.packetHash, loaded.phase]);

  async function loadAgain() {
    await onReload?.();
    setAttempt((current) => current + 1);
  }

  function closeComparison() {
    setComparison({ phase: "closed" });
  }

  // One verified read of the PDF per file and retry. The same bytes are shown and downloaded, so
  // what the candidate reviews is exactly the file they get.
  // biome-ignore lint/correctness/useExhaustiveDependencies: one verified read per packet and retry.
  useEffect(() => {
    const controller = new AbortController();
    setLoaded({ phase: "loading" });
    setDisplayFailed(false);
    setMessage(undefined);
    originalHeld.current = undefined;
    autoOpened.current = false;
    setComparison({ phase: "closed" });
    const options = {
      signal: controller.signal,
      ...(fetchImplementation ? { fetch: fetchImplementation } : {}),
    };
    let held: Uint8Array | undefined;
    void (async () => {
      try {
        let expectedSha: string;
        let contentSha256: string;
        let size: number;
        let base64: string;
        if (nativeMaterials && material) {
          const value = await readNativeMaterial(
            {
              applicationId: application.id,
              packetId: readFor.id,
              packetHash: readFor.packetHash,
              material,
            },
            "pdf",
            options,
          );
          if (!("contentBase64" in value) || typeof value.contentBase64 !== "string")
            throw Error("ResumeUnavailable");
          ({ sha256: expectedSha, sizeBytes: size, contentSha256 } = value);
          base64 = value.contentBase64;
          value.contentBase64 = "";
        } else {
          const result = await fetchResumeFile(application.id, "pdf", options);
          if (!result.ok || (resumeHash && result.file.contentSha256 !== resumeHash))
            throw Error("ResumeUnavailable");
          expectedSha = result.file.sha256;
          size = result.file.sizeBytes;
          contentSha256 = result.file.contentSha256;
          base64 = result.file.contentBase64;
        }
        held = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
        if (
          held.byteLength !== size ||
          new TextDecoder().decode(held.subarray(0, 5)) !== "%PDF-" ||
          (await sha256OfBytes(held)) !== expectedSha
        )
          throw Error("ResumeUnavailable");
        if (controller.signal.aborted) return;
        setLoaded({ phase: "ready", bytes: held, contentSha256 });
      } catch (error) {
        held?.fill(0);
        held = undefined;
        if (!controller.signal.aborted)
          setLoaded({ phase: "error", message: nativeMaterialReadFailureCopy(error) });
      }
    })();
    return () => {
      controller.abort();
      held?.fill(0);
    };
  }, [application.id, readFor.id, readFor.packetHash, attempt]);

  // The candidate's own file, read the same verified way. `automatic` is the panel opening it on its own:
  // when that cannot be done it stays quiet, and the button still explains if the candidate asks.
  async function openComparison(automatic = false) {
    if (loaded.phase !== "ready" || comparison.phase === "loading") return;
    const show = (original: Uint8Array) => {
      rememberComparisonSeen(comparisonId);
      setComparison({ phase: "open", original });
    };
    const fail = (message: string) =>
      setComparison(automatic ? { phase: "closed" } : { phase: "error", message });
    // Already read in this browser session (this application or another with the same resume): no request.
    const key = uploadedResumeKey(application.id, packet.packetHash);
    const known = originalHeld.current ?? cachedUploadedResume(key);
    if (known) {
      originalHeld.current = known;
      show(known);
      return;
    }
    setComparison({ phase: "loading" });
    const result = await fetchGeneratedResumeOriginal(application.id, {
      ...(fetchImplementation ? { fetch: fetchImplementation } : {}),
    });
    if (!result.ok) {
      fail(result.message);
      return;
    }
    const { file } = result;
    if (file.format !== "pdf") {
      fail("Comparing is available when your uploaded resume is a PDF.");
      return;
    }
    let bytes: Uint8Array | undefined;
    try {
      bytes = Uint8Array.from(atob(file.contentBase64), (character) => character.charCodeAt(0));
      if (
        bytes.byteLength !== file.sizeBytes ||
        new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-" ||
        (await sha256OfBytes(bytes)) !== file.sha256
      )
        throw Error("UploadedResumeUnavailable");
    } catch {
      bytes?.fill(0);
      fail("That did not go through. Try again.");
      return;
    }
    holdUploadedResume(key, bytes);
    originalHeld.current = bytes;
    show(bytes);
  }

  // Shows what changed as soon as a new tailored resume is on screen, and never again by itself.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per ready preview, not per render.
  useEffect(() => {
    if (loaded.phase !== "ready" || autoOpened.current) return;
    autoOpened.current = true;
    if (!comparisonSeen(comparisonId)) void openComparison(true);
  }, [loaded.phase]);

  // The panel goes away at once and the press runs in the same click, as the card's button would.
  function applyFromComparison(press: () => void) {
    wasOpen.current = false;
    closeComparison();
    press();
  }

  // Closing the panel hands focus back to the button that opens it again.
  useEffect(() => {
    if (comparison.phase === "open") {
      wasOpen.current = true;
      return;
    }
    if (wasOpen.current) {
      wasOpen.current = false;
      seeButton.current?.focus();
    }
  }, [comparison.phase]);

  const shown = useCallback(() => {
    if (loaded.phase === "ready") onPreviewShown(loaded.contentSha256);
  }, [loaded, onPreviewShown]);

  function download() {
    if (loaded.phase !== "ready" || busy) return;
    setMessage(undefined);
    if (material && Date.now() >= material.expiresAtMs) {
      setMessage("The resume could not be downloaded. Try again.");
      return;
    }
    const url = URL.createObjectURL(
      new Blob([loaded.bytes.buffer as ArrayBuffer], { type: "application/pdf" }),
    );
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = fileName;
    anchor.rel = "noopener";
    try {
      document.body.append(anchor);
      anchor.click();
      setMessage(`${fileName} downloaded.`);
    } catch {
      setMessage("The resume could not be downloaded. Try again.");
    } finally {
      anchor.remove();
      URL.revokeObjectURL(url);
    }
  }

  return (
    <div className="resume-ready">
      {material ? (
        <p className="resume-expiry">
          Your tailored resume is ready. It is deleted {GENERATED_RESUME_LIFETIME_MINUTES} minutes
          after it was made, in about <strong>{expiresInMinutes(material, nowMs)} min</strong>.
        </p>
      ) : (
        <p className="resume-expiry">Your tailored resume is ready.</p>
      )}
      {loaded.phase === "loading" || (loaded.phase === "error" && updating) ? (
        <p role="status">Loading your resume…</p>
      ) : null}
      {loaded.phase === "error" && !updating ? (
        <>
          <p role="alert">{loaded.message}</p>
          <button type="button" onClick={() => void loadAgain()}>
            Try loading again
          </button>
        </>
      ) : null}
      {loaded.phase === "ready" ? (
        displayFailed ? (
          <p role="alert">
            Your resume is ready but could not be shown here. You can still download it.
          </p>
        ) : (
          <ResumePdfViewer
            bytes={loaded.bytes}
            label="Preview of your tailored resume"
            onRendered={shown}
            onFailed={() => setDisplayFailed(true)}
          />
        )
      ) : null}
      <p>
        <button type="button" disabled={busy || loaded.phase !== "ready"} onClick={download}>
          Download PDF
        </button>{" "}
        {comparison.phase === "open" ? null : (
          <button
            ref={seeButton}
            type="button"
            disabled={busy || loaded.phase !== "ready" || comparison.phase === "loading"}
            onClick={() => void openComparison()}
          >
            See what changed
          </button>
        )}
      </p>
      {comparison.phase === "loading" ? <p role="status">Loading your uploaded resume…</p> : null}
      {comparison.phase === "error" ? <p role="alert">{comparison.message}</p> : null}
      {comparison.phase === "open" && loaded.phase === "ready" ? (
        <ResumeCompareSheet
          title="What changed in your resume"
          onClose={closeComparison}
          footer={
            compared && apply ? (
              <>
                <p>{apply.note}</p>
                {apply.press ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => apply.press && applyFromComparison(apply.press)}
                  >
                    Apply with this resume
                  </button>
                ) : null}
              </>
            ) : undefined
          }
        >
          <ResumeDiffViewer
            originalBytes={comparison.original}
            tailoredBytes={loaded.bytes}
            onReady={setCompared}
          />
        </ResumeCompareSheet>
      ) : null}
      <p role="status" aria-live="polite">
        {message}
      </p>
    </div>
  );
}

export function useTicker(active: boolean, intervalMs = 1000): number {
  const [now, setNow] = useState(Date.now);
  const tick = useCallback(() => setNow(Date.now()), []);
  useEffect(() => {
    if (!active) return;
    tick();
    const timer = window.setInterval(tick, intervalMs);
    return () => window.clearInterval(timer);
  }, [active, intervalMs, tick]);
  return now;
}

/**
 * The cover letter the packet carries, shown only because the candidate asked for it. It is read
 * through the same authenticated BFF boundary as the resume and has its own fixed deadline.
 */
export function CoverLetterPreview({
  application,
  material,
  nowMs,
  busy = false,
  note,
  onWriteAgain,
  fetchImplementation,
}: {
  application: Application;
  material: ApplicationTemporaryMaterial;
  nowMs: number;
  busy?: boolean;
  /** Where the letter goes, when that is not with the application. */
  note?: string | undefined;
  /** Writes a new cover letter. Each one is its own explicit request. */
  onWriteAgain?: (() => void) | undefined;
  fetchImplementation?: typeof globalThis.fetch;
}) {
  const headingId = useId();
  const packet = application.currentPacket;
  const [state, setState] = useState<
    | { phase: "loading" }
    | { phase: "error"; message: string }
    | { phase: "ready"; paragraphs: string[] }
  >({ phase: "loading" });
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: one verified read per packet and retry.
  useEffect(() => {
    if (!packet || Date.now() >= materialDeadline(material)) return;
    const controller = new AbortController();
    setState({ phase: "loading" });
    readNativeMaterial(
      {
        applicationId: application.id,
        packetId: packet.id,
        packetHash: packet.packetHash,
        material,
      },
      "preview",
      {
        signal: controller.signal,
        ...(fetchImplementation ? { fetch: fetchImplementation } : {}),
      },
    )
      .then((value) => {
        if (controller.signal.aborted) return;
        const letter = value as ApplicationCoverLetterPreview;
        if (letter.status !== "ready") throw Error("CoverLetterUnavailable");
        setState({ phase: "ready", paragraphs: letter.paragraphs.map((item) => item.text) });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setState({
            phase: "error",
            message: nativeMaterialReadFailureCopy(error, "cover letter"),
          });
      });
    return () => controller.abort();
  }, [application.id, packet?.id, packet?.packetHash, attempt]);
  return (
    <section aria-labelledby={headingId} className="letter-step">
      <h4 id={headingId}>Your cover letter</h4>
      <p className="resume-expiry">
        It is deleted in about <strong>{expiresInMinutes(material, nowMs)} min</strong>.
      </p>
      {note ? <p>{note}</p> : null}
      {state.phase === "loading" ? <p role="status">Loading your cover letter…</p> : null}
      {state.phase === "error" ? (
        <>
          <p role="alert">{state.message}</p>
          <button
            type="button"
            className="secondary-button"
            onClick={() => setAttempt((current) => current + 1)}
          >
            Try loading again
          </button>
        </>
      ) : null}
      {state.phase === "ready" ? (
        <div className="letter-text">
          {keyed(state.paragraphs, (paragraph) => paragraph).map(({ key, item }) => (
            <p key={key}>{item}</p>
          ))}
        </div>
      ) : null}
      {onWriteAgain && state.phase !== "loading" ? (
        <p>
          <button type="button" className="link-button" disabled={busy} onClick={onWriteAgain}>
            Write it again
          </button>
        </p>
      ) : null}
    </section>
  );
}
