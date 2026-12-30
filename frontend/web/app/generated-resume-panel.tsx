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
import {
  elapsedSeconds,
  expiresInMinutes,
  formatElapsed,
  GENERATED_RESUME_LIFETIME_MINUTES,
  GENERATION_TYPICAL_DURATION,
  type GenerationView,
  generationFailureCopy,
} from "../lib/apply-flow";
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
import { useMaterialExpiry } from "./use-material-expiry";

type Packet = NonNullable<Application["currentPacket"]>;

/**
 * The generated-resume step: Generate, then a loading indicator that is honest about the cold start,
 * then the resume itself as a rendered PDF with its fixed expiry, a failure with a retry, or an
 * expiry with one-click regeneration. Only the candidate's own bullets are reordered or trimmed.
 */
export function GeneratedResumePanel({
  application,
  view,
  nativeMaterials,
  nowMs,
  busy,
  updating = false,
  fileName,
  onGenerate,
  onApplyWithUploaded,
  onPreviewShown,
  onReload,
  fetchImplementation,
}: {
  application: Application | undefined;
  view: GenerationView;
  nativeMaterials: boolean;
  nowMs: number;
  busy: boolean;
  /** The application is being changed right now, so a read of the version before it may fail. */
  updating?: boolean;
  /** The name a downloaded or attached resume carries: `User_Job_Name_ID.pdf`. */
  fileName: string;
  onGenerate(): void;
  onApplyWithUploaded(): void;
  /** Called once the exact preview of this packet's resume has been displayed to the candidate. */
  onPreviewShown(contentSha256: string): void;
  /** Reads the application again before another try at loading the resume. */
  onReload?: (() => Promise<void>) | undefined;
  fetchImplementation?: typeof globalThis.fetch;
}) {
  const headingId = useId();
  const packet = application?.currentPacket;
  return (
    <section aria-labelledby={headingId} className="resume-step resume-main">
      <h3 id={headingId}>Your resume for this job</h3>
      {view.kind === "idle" ? (
        <>
          <p>
            Apply with your uploaded resume, or generate a version tailored to this job first. We
            reorder, trim and may reword your own bullets. We never add a bullet, a number or a
            skill you did not list.
          </p>
          <button type="button" disabled={busy} onClick={onGenerate}>
            Generate resume
          </button>
        </>
      ) : null}
      {view.kind === "preparing" ? (
        <div className="generating" role="status" aria-live="polite">
          <p className="generating-line">
            <span className="spinner" aria-hidden="true" />
            <strong>Generating your resume</strong>
          </p>
          <p>
            This usually takes {GENERATION_TYPICAL_DURATION}: we start a private, temporary
            workspace for your resume.
            {view.requestedAtMs !== undefined
              ? ` Started ${formatElapsed(elapsedSeconds(view.requestedAtMs, nowMs))} ago.`
              : ""}{" "}
            This page updates by itself.
          </p>
          <p>
            <button
              type="button"
              className="link-button"
              disabled={busy}
              onClick={onApplyWithUploaded}
            >
              Skip and apply with my uploaded resume
            </button>
          </p>
        </div>
      ) : null}
      {view.kind === "failed" ? (
        <>
          <p role="alert">{generationFailureCopy(view.code)}</p>
          <p>
            <button type="button" disabled={busy} onClick={onGenerate}>
              Try again
            </button>{" "}
            {view.code === "no_resume" ? (
              <a href="/resume">Add a resume</a>
            ) : (
              <button
                type="button"
                className="link-button"
                disabled={busy}
                onClick={onApplyWithUploaded}
              >
                Apply with my uploaded resume
              </button>
            )}
          </p>
        </>
      ) : null}
      {view.kind === "expired" ? (
        <>
          <p role="alert">
            Your generated resume expired and was deleted ({GENERATED_RESUME_LIFETIME_MINUTES}{" "}
            minutes after it was made). Generate it again, or apply with your uploaded resume.
          </p>
          <p>
            <button type="button" disabled={busy} onClick={onGenerate}>
              Generate again
            </button>{" "}
            <button
              type="button"
              className="link-button"
              disabled={busy}
              onClick={onApplyWithUploaded}
            >
              Apply with my uploaded resume
            </button>
          </p>
        </>
      ) : null}
      {view.kind === "ready" && application && packet ? (
        <ReadyResume
          key={
            // A cover letter changes the packet but not this file, so the same file stays on screen.
            nativeMaterials && view.material
              ? `${application.id}:${view.material.generationId}:${view.material.version}:${view.material.contentSha256}`
              : `${application.id}:${packet.id}:${packet.packetHash}`
          }
          application={application}
          packet={packet}
          material={view.material}
          nativeMaterials={nativeMaterials}
          nowMs={nowMs}
          busy={busy}
          updating={updating}
          fileName={fileName}
          onPreviewShown={onPreviewShown}
          onReload={onReload}
          {...(fetchImplementation ? { fetchImplementation } : {})}
        />
      ) : null}
    </section>
  );
}

type Loaded =
  | { phase: "loading" }
  | { phase: "error"; message: string }
  | { phase: "ready"; bytes: Uint8Array; contentSha256: string };

type Comparison =
  | { phase: "closed" }
  | { phase: "loading" }
  | { phase: "error"; message: string }
  | { phase: "open"; original: Uint8Array };

function ReadyResume({
  application,
  packet,
  material,
  nativeMaterials,
  nowMs,
  busy,
  updating,
  fileName,
  onPreviewShown,
  onReload,
  fetchImplementation,
}: {
  application: Application;
  packet: Packet;
  material: ApplicationTemporaryMaterial | undefined;
  nativeMaterials: boolean;
  nowMs: number;
  busy: boolean;
  updating: boolean;
  fileName: string;
  onPreviewShown(contentSha256: string): void;
  onReload: (() => Promise<void>) | undefined;
  fetchImplementation?: typeof globalThis.fetch;
}) {
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<Loaded>({ phase: "loading" });
  const [displayFailed, setDisplayFailed] = useState(false);
  const [message, setMessage] = useState<string>();
  const [comparison, setComparison] = useState<Comparison>({ phase: "closed" });
  // The candidate's own file once read: kept across hiding and showing the comparison. The bytes
  // belong to lib/uploaded-resume-cache, which zeroes them; this only remembers where they are.
  const originalHeld = useRef<Uint8Array | undefined>(undefined);
  // The comparison opens by itself once per mount, when the preview is ready; closing it keeps it closed.
  const autoOpened = useRef(false);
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
    const fail = (message: string) =>
      setComparison(automatic ? { phase: "closed" } : { phase: "error", message });
    // Already read in this browser session (this application or another with the same resume): no request.
    const key = uploadedResumeKey(application.id, packet.packetHash);
    const known = originalHeld.current ?? cachedUploadedResume(key);
    if (known) {
      originalHeld.current = known;
      setComparison({ phase: "open", original: known });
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
    setComparison({ phase: "open", original: bytes });
  }

  // Shows what changed as soon as the generated resume is on screen: after generation, and on coming back
  // to an application that already has one.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per ready preview, not per render.
  useEffect(() => {
    if (loaded.phase !== "ready" || autoOpened.current) return;
    autoOpened.current = true;
    void openComparison(true);
  }, [loaded.phase]);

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
          Generated resume ready. It is deleted {GENERATED_RESUME_LIFETIME_MINUTES} minutes after it
          was made, in about <strong>{expiresInMinutes(material, nowMs)} min</strong>.
        </p>
      ) : (
        <p className="resume-expiry">Tailored resume ready.</p>
      )}
      {loaded.phase === "loading" || (loaded.phase === "error" && updating) ? (
        <p role="status">Loading your resume...</p>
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
      {comparison.phase === "loading" ? <p role="status">Loading your uploaded resume...</p> : null}
      {comparison.phase === "error" ? <p role="alert">{comparison.message}</p> : null}
      {comparison.phase === "open" && loaded.phase === "ready" ? (
        <ResumeCompareSheet title="What changed in your resume" onClose={closeComparison}>
          <ResumeDiffViewer originalBytes={comparison.original} tailoredBytes={loaded.bytes} />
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

/** The two are made one after the other: a letter started now would discard the unfinished resume. */
const WAITING_FOR_RESUME =
  "Your resume is being generated first. You can generate the cover letter as soon as it is ready.";

/**
 * The explicit, opt-in cover letter, shown whenever the packet carries one. It is separate from the
 * resume: a cover letter exists only because the candidate asked for it, and it is read through
 * the same authenticated BFF boundary and expires with its own fixed deadline.
 */
export function GeneratedCoverLetterPanel({
  application,
  busy = false,
  waitingForResume = false,
  onGenerate,
  fetchImplementation,
}: {
  application: Application;
  busy?: boolean;
  waitingForResume?: boolean;
  /** Drafts a new cover letter. Each draft is its own explicit request. */
  onGenerate?: (() => void) | undefined;
  fetchImplementation?: typeof globalThis.fetch;
}) {
  const packet = application.currentPacket;
  const material = packet?.temporaryMaterials?.find((item) => item.kind === "cover_letter");
  const [state, setState] = useState<
    | { phase: "loading" }
    | { phase: "error"; message: string }
    | { phase: "ready"; paragraphs: string[] }
  >({ phase: "loading" });
  const [attempt, setAttempt] = useState(0);
  const expired = useMaterialExpiry(material ? materialDeadline(material) : undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: one verified read per packet and retry.
  useEffect(() => {
    if (!packet || !material || expired) return;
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
  if (!packet || !material) return null;
  if (expired)
    return (
      <section aria-label="Your cover letter" className="resume-step">
        <h3>Your cover letter</h3>
        <p role="alert">Your cover letter expired and was deleted. Generate it again.</p>
        {onGenerate && waitingForResume ? <p>{WAITING_FOR_RESUME}</p> : null}
        {onGenerate ? (
          <button type="button" disabled={busy || waitingForResume} onClick={onGenerate}>
            Generate cover letter
          </button>
        ) : null}
      </section>
    );
  return (
    <section aria-label="Your cover letter" className="resume-step">
      <h3>Your cover letter</h3>
      {state.phase === "loading" ? <p role="status">Loading your cover letter...</p> : null}
      {state.phase === "error" ? (
        <>
          <p role="alert">{state.message}</p>
          <button type="button" onClick={() => setAttempt((current) => current + 1)}>
            Try loading again
          </button>
        </>
      ) : null}
      {state.phase === "ready"
        ? keyed(state.paragraphs, (paragraph) => paragraph).map(({ key, item }) => (
            <p key={key}>{item}</p>
          ))
        : null}
      {onGenerate && state.phase === "ready" ? (
        <p>
          <button type="button" className="link-button" disabled={busy} onClick={onGenerate}>
            Generate again
          </button>
        </p>
      ) : null}
    </section>
  );
}

/**
 * The optional cover letter, laid out like the resume step: a short description and one Generate
 * button before it exists, then its own preview. The request still carries the disclosure version
 * the Gateway requires; the page itself states only what the step does.
 */
export function CoverLetterSection({
  application,
  enabled,
  busy,
  waitingForResume = false,
  onGenerate,
  fetchImplementation,
}: {
  application: Application | undefined;
  enabled: boolean;
  busy: boolean;
  /** The resume is still being generated, so the letter waits its turn. */
  waitingForResume?: boolean;
  onGenerate(): void;
  fetchImplementation?: typeof globalThis.fetch;
}) {
  const headingId = useId();
  const descriptionId = useId();
  const hasLetter = application?.currentPacket?.temporaryMaterials?.some(
    (item) => item.kind === "cover_letter",
  );
  if (application && hasLetter)
    return (
      <GeneratedCoverLetterPanel
        application={application}
        busy={busy}
        waitingForResume={waitingForResume}
        onGenerate={enabled ? onGenerate : undefined}
        {...(fetchImplementation ? { fetchImplementation } : {})}
      />
    );
  if (!enabled) return null;
  return (
    <section aria-labelledby={headingId} className="resume-step">
      <h3 id={headingId}>Cover letter (optional)</h3>
      <p id={descriptionId}>
        {waitingForResume
          ? WAITING_FOR_RESUME
          : "Generates a cover letter based on your resume and the job description."}
      </p>
      <button
        type="button"
        aria-describedby={descriptionId}
        disabled={busy || waitingForResume}
        onClick={onGenerate}
      >
        Generate cover letter
      </button>
    </section>
  );
}
