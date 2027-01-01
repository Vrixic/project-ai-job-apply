"use client";

import {
  type Application,
  type ApplicationPacketPreparation,
  COVER_LETTER_DISCLOSURE_VERSION,
  type PrepareApplicationPacketRequest,
} from "@ai-job-apply/api-contracts";
import { validateApplication } from "@ai-job-apply/api-contracts/browser-validators";
import Link from "next/link";
import { Fragment, useCallback, useEffect, useId, useRef, useState } from "react";
import { applicationFieldLabel } from "../lib/application-field-labels";
import { materialDeadline, materialsExpired } from "../lib/application-material-lifetime";
import {
  preparationFailureCopy,
  prepareApplicationPacket,
} from "../lib/application-preparation-client";
import {
  APPLICATIONS_CHANGED_EVENT,
  type ApplicationsCallResult,
  applicationsCall,
  commandKey,
  findLiveApplication,
  sha256Hex,
  startManualApplicationSubmission,
} from "../lib/applications-client";
import {
  type AnswerChange,
  applyPlan,
  elapsedSeconds,
  expiresInMinutes,
  formatElapsed,
  GENERATED_RESUME_LIFETIME_MINUTES,
  GENERATION_POLL_LIMIT_MS,
  GENERATION_TYPICAL_DURATION,
  type GenerationView,
  generationFailureCopy,
  generationView,
  liveCoverLetter,
  ownResumeChoice,
  packetCarries,
  packetHoldsResume,
  packetResumeDocument,
  packetResumeSource,
  profileChanges,
  resumeToKeep,
  resumeToName,
  unseenChanges,
} from "../lib/apply-flow";
import {
  appliesWithoutExtension,
  forgetQuestionDrafts,
  forgetWantedCoverLetter,
  keepQuestionDrafts,
  questionDrafts,
  rememberApplyWithoutExtension,
  rememberWantedCoverLetter,
  wantsCoverLetter,
} from "../lib/apply-memory";
import { extensionInstallUrl, extensionMissing, onPhone } from "../lib/extension-install";
import {
  discardTransferredNativeMaterials,
  type NativeExtensionMessenger,
  nativeExtensionId,
  nativeExtensionMessenger,
  requestExtensionPanel,
  sendApplyIntent,
  transferWhenSelected,
} from "../lib/native-extension-transfer";
import {
  announceNativeMaterialSignOut,
  NATIVE_MATERIAL_SIGN_OUT_CHANNEL,
} from "../lib/native-material-sign-out-signal";
import {
  forgetPendingCoverLetter,
  pendingCoverLetter,
  rememberPendingCoverLetter,
} from "../lib/pending-cover-letter";
import { resumeFileName } from "../lib/resume-file-name";
import { SALARY_FIELD_KEY } from "../lib/salary-expectation";
import { shortDate } from "../lib/short-date";
import { dropUploadedResume } from "../lib/uploaded-resume-cache";
import { ApplicationBasicsDialog } from "./application-basics-gate";
import {
  ApplicationPreparationProgress,
  CoverLetterAlreadyRunning,
} from "./application-preparation-progress";
import { ApplicationReviewPanel } from "./application-review-panel";
import {
  acknowledgementsForApply,
  applyBlockers,
  canApply,
  explicitReviewFields,
  formatFieldValue,
  hasBlankProfileHistory,
  needsInputCopy,
  reviewGroups,
} from "./application-review-state";
import { ApplyBar } from "./apply-bar";
import { ApplyPanel, type ExtensionHandoffState, safeApplyUrl } from "./apply-panel";
import { CoverLetterPreview, TailoredResume, useTicker } from "./generated-resume-panel";
import type { ManualFormObservation } from "./manual-form-confirmation";
import { OpenQuestions, type QuestionAnswers } from "./open-questions";
import {
  type SavedApplicationAnswerSelection,
  SavedApplicationAnswers,
} from "./saved-application-answers";
import { useApplicationBasics } from "./use-application-basics";
import { useMaterialExpiry } from "./use-material-expiry";
import { useOwnResumes } from "./use-resume-file-name";

type Entries = Readonly<Record<string, string | number | boolean>>;
const coverLetterUiEnabled = process.env.NEXT_PUBLIC_COVER_LETTER_PREPARATION_UI === "enabled";
const savedAnswersUiEnabled =
  process.env.NEXT_PUBLIC_APPLICATION_SAVED_ANSWER_SELECTION_UI === "enabled";
const nativeMaterialsUiEnabled = () => process.env.NEXT_PUBLIC_NATIVE_MATERIAL_UI === "enabled";

/** Back from the employer's page: how long, and how often, to ask whether it was recorded. */
const RETURN_CHECK_MS = 6_000;
const RETURN_CHECK_EVERY_MS = 1_500;

const GENERATION_UNAVAILABLE_COPY =
  "Tailoring is not available right now. You can still apply with your own resume.";

const TAILORED_TOO_OLD_COPY =
  "Your tailored resume is about to be deleted, so we stopped before changing anything. Make it again after that, or use your own resume.";
const TAILORED_CHANGED_COPY =
  "Your resume or cover letter changed while we prepared this. Check them above, then press Apply.";

const RESUME_GONE_COPY =
  "The resume in this application is not on your Resume page any more. Check which one is chosen above, then press Apply.";
const RESUME_DIFFERENT_COPY =
  "We stopped because the application came back with a different resume. Check which one is chosen above, then press Apply.";
const RESUME_REFUSED_COPY =
  "We could not use the resume you chose, so nothing was sent. Try again, or choose another one.";

const NONE_ACKNOWLEDGED: ReadonlySet<string> = new Set();

/** What an Apply press covers: answers typed just now, kept while the extension is suggested. */
interface ApplyPress {
  answers?: QuestionAnswers | undefined;
}

/** Names one approval: the packet, and the Profile answers it was made with. */
function approvalKey(packetHash: string | undefined, profile: Entries): string {
  return JSON.stringify([
    packetHash,
    Object.entries(profile).sort(([left], [right]) => left.localeCompare(right)),
  ]);
}

/** A Profile answer in words. The desired salary is an amount of money. */
function answerCopy(fieldKey: string, value: AnswerChange["value"]): string {
  if (fieldKey === SALARY_FIELD_KEY && typeof value === "number")
    return `$${value.toLocaleString("en-US")}`;
  return formatFieldValue(value) || "no answer";
}

/** Answers that are different from before, each with what it is now and what it was. */
function ChangedAnswers({ changes }: { changes: readonly AnswerChange[] }) {
  return (
    <dl className="changed-answers">
      {changes.map((change) => (
        <Fragment key={change.fieldKey}>
          <dt>{applicationFieldLabel(change.fieldKey)}</dt>
          <dd>
            {answerCopy(change.fieldKey, change.value)}
            {change.previous === undefined ? null : (
              <small> (was {answerCopy(change.fieldKey, change.previous)})</small>
            )}
          </dd>
        </Fragment>
      ))}
    </dl>
  );
}

/**
 * One job's apply step: a single card that holds the resume choice, the cover letter tick and one
 * button, and that turns into whatever comes next. Apply opens the employer's page and arms the
 * extension with the exact resume to use. Nothing is submitted here; the candidate confirms the
 * final submit on the employer's page. Every generation costs something, so each one starts only
 * from a press of the button: never by opening the job, coming back, or after a failure.
 */
export function ApplicationsWorkspace({
  jobId,
  jobTitle,
  applicationId,
  applyUrl,
  fetchImplementation,
  coverLetterPreparationEnabled = coverLetterUiEnabled,
  savedAnswerSelectionEnabled = savedAnswersUiEnabled,
  requireBasics = false,
  jobGone = false,
  onApplied,
}: {
  jobId: string;
  /** Names the generated resume file; omitted when only the application is known. */
  jobTitle?: string | undefined;
  applicationId?: string;
  /** The employer's application page, from the job's own source link. */
  applyUrl?: string | undefined;
  fetchImplementation?: typeof globalThis.fetch;
  coverLetterPreparationEnabled?: boolean;
  savedAnswerSelectionEnabled?: boolean;
  /** Holds Apply and Tailor back until the Profile has the basics every application asks. */
  requireBasics?: boolean;
  /** The job is gone: all that is left is to say whether its application was submitted. */
  jobGone?: boolean;
  /** Called once the candidate's submission is logged. The caller then owns showing it. */
  onApplied?: () => void;
}) {
  return (
    <JobApplicationWorkspace
      key={`${jobId}:${applicationId ?? ""}`}
      jobId={jobId}
      jobTitle={jobTitle}
      {...(applicationId ? { applicationId } : {})}
      applyUrl={applyUrl}
      coverLetterPreparationEnabled={coverLetterPreparationEnabled}
      savedAnswerSelectionEnabled={savedAnswerSelectionEnabled}
      requireBasics={requireBasics}
      jobGone={jobGone}
      {...(onApplied ? { onApplied } : {})}
      {...(fetchImplementation ? { fetchImplementation } : {})}
    />
  );
}

function JobApplicationWorkspace({
  jobId,
  jobTitle,
  applicationId,
  applyUrl,
  fetchImplementation,
  coverLetterPreparationEnabled,
  savedAnswerSelectionEnabled,
  requireBasics = false,
  jobGone = false,
  onApplied,
}: Parameters<typeof ApplicationsWorkspace>[0]) {
  const headingId = useId();
  const basics = useApplicationBasics(requireBasics);
  const basicsBlocked = requireBasics && (basics.status !== "ready" || basics.missing.length > 0);
  const basicsLoading = requireBasics && basics.status === "loading";
  // The window about an unfinished Profile opens only when Apply or Tailor is pressed too early.
  const [basicsOpen, setBasicsOpen] = useState(false);
  useEffect(() => {
    if (!basicsBlocked) setBasicsOpen(false);
  }, [basicsBlocked]);
  // What the candidate set in their Profile (screening answers, desired salary), kept where the
  // asynchronous prepare steps can read it. An application carries it as the candidate's own entries.
  const screening = useRef<Record<string, boolean | number | string>>({});
  screening.current = {
    ...basics.answers,
    ...(basics.salary === undefined ? {} : { [SALARY_FIELD_KEY]: basics.salary }),
  };
  // The Profile name, never the sign-in account's: an account can carry a different name.
  const resumeFileNameFor = (current: Application) =>
    resumeFileName({ candidateName: basics.fullName, jobTitle, applicationId: current.id });
  const [nativeMaterials] = useState(nativeMaterialsUiEnabled);
  const [createKey] = useState(() => `web-create-${crypto.randomUUID()}`);
  const [application, setApplication] = useState<Application>();
  const card = useRef<HTMLElement>(null);
  /** The resume the candidate picked here; without a pick the application's own state decides. */
  const [picked, setPicked] = useState<"own" | "tailored">();
  /** The cover letter tick; without one, a letter this application had and lost is ticked again. */
  const [letterTick, setLetterTick] = useState<boolean>();
  // The application whose cover letter follows its resume, from the one press that asked for both.
  // The ref is taken before the request, so the letter can never be asked for twice.
  const [letterNext, setLetterNext] = useState<string>();
  const letterNextRef = useRef<string | undefined>(undefined);
  /** An Apply press waiting while the extension is suggested. */
  const [extensionAsk, setExtensionAsk] = useState<ApplyPress>();
  const [installOpened, setInstallOpened] = useState(false);
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
  /** Answers that turned out different after an update, to check before Apply can approve them. */
  const [unseen, setUnseen] = useState<readonly AnswerChange[]>([]);
  /** The packet and Profile answers of the last approval made here, or kept on purpose. */
  const [settledApproval, setSettledApproval] = useState<string>();
  const { resumes: ownResumes, loading: resumesLoading, reload: reloadResumes } = useOwnResumes();
  /** Which of several own resumes the candidate picked for this job. */
  const [pickedResume, setPickedResume] = useState<string>();
  const [notice, setNotice] = useState<string>();
  /** Why the last cover letter could not be written, shown where the candidate asked for it. */
  const [coverLetterNotice, setCoverLetterNotice] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(true);
  const [lookupFailed, setLookupFailed] = useState(false);
  const [lookupAttempt, setLookupAttempt] = useState(0);
  const [preparation, setPreparation] = useState<ApplicationPacketPreparation>();
  /** The server is writing a letter this page holds no operation for. */
  const [letterAlreadyRunning, setLetterAlreadyRunning] = useState(false);
  const letterPending = Boolean(preparation) || letterAlreadyRunning;
  /** Where the running action reports a failure: beside the cover letter, or at the foot. */
  const reportFailure = useRef<(message: string) => void>(setNotice);
  const [shownResumeHash, setShownResumeHash] = useState<string>();
  const [pollExpired, setPollExpired] = useState(false);
  // The hand-off belongs to one packet: it is ignored for any other, with no reset race.
  const [handoffState, setHandoffState] = useState<{
    packetHash: string;
    state: ExtensionHandoffState;
  }>();
  /** The candidate is away, or just back and the platform is being asked what was recorded. */
  const [checkingOutcome, setCheckingOutcome] = useState(false);
  const handoffPacket = useRef<string | undefined>(undefined);
  const prepareIntent = useRef<{ signature: string; key: string } | undefined>(undefined);
  const reconciliationIntent = useRef<{ signature: string; body: unknown } | undefined>(undefined);
  const recordIntent = useRef<{ revision: number; body: unknown } | undefined>(undefined);
  const lifetime = useRef(new AbortController());
  const starting = useRef(false);
  const handoffAbort = useRef<AbortController | undefined>(undefined);
  const transferred = useRef<
    | {
        messenger: NativeExtensionMessenger;
        extensionId: string;
        receipt: Parameters<typeof discardTransferredNativeMaterials>[2];
      }
    | undefined
  >(undefined);

  const packet = application?.currentPacket;
  const handoff: ExtensionHandoffState =
    handoffState && handoffState.packetHash === packet?.packetHash
      ? handoffState.state
      : application && !nativeExtensionMessenger()
        ? { phase: "by_hand" }
        : { phase: "none" };
  const material = packet?.temporaryMaterials?.find((item) => item.kind === "tailored_resume");
  // Flips the page at the fixed expiry even when it is idle in a background tab.
  useMaterialExpiry(material ? materialDeadline(material) : undefined);
  const letterDeadline = packet?.temporaryMaterials?.find((item) => item.kind === "cover_letter");
  useMaterialExpiry(letterDeadline ? materialDeadline(letterDeadline) : undefined);
  const liveLetter = liveCoverLetter(application, Date.now());
  const baseView = generationView(application, nativeMaterials, Date.now());
  const view: GenerationView =
    baseView.kind === "preparing" && pollExpired
      ? { kind: "failed", code: "generation_timed_out" }
      : baseView;
  const clock = useTicker(
    view.kind === "preparing" || view.kind === "ready" || liveLetter !== undefined,
    view.kind === "preparing" ? 1000 : 15_000,
  );
  const groups = application ? reviewGroups(application) : undefined;
  // The candidate's own saved answers need no per-application check, so none is asked for.
  const autoAcknowledged = new Set(
    groups ? explicitReviewFields(groups).map((f) => f.fieldKey) : [],
  );
  const blockers = groups ? applyBlockers(groups, autoAcknowledged) : [];
  // The answers only the candidate can give, listed in the Apply card where they are counted.
  const openQuestionsId = useId();
  const openQuestions =
    groups &&
    (application?.status === "review_required" || application?.status === "approved") &&
    application.packetAvailability !== "withheld"
      ? groups.needsInput
      : [];
  // An Apply that found open questions leads to them; once the last is saved, back to Apply.
  const mainButton = useRef<HTMLButtonElement>(null);
  const questionsHeading = useRef<HTMLHeadingElement>(null);
  const toQuestions = useRef(false);
  const hadOpenQuestions = useRef(false);
  useEffect(() => {
    const open = openQuestions.length > 0;
    if (open && toQuestions.current && questionsHeading.current) {
      toQuestions.current = false;
      questionsHeading.current.focus();
    } else if (hadOpenQuestions.current && !open && document.activeElement === document.body)
      mainButton.current?.focus();
    hadOpenQuestions.current = open;
  });
  const href = safeApplyUrl(applyUrl);

  const acceptApplication = useCallback((next: Application) => {
    setApplication((current) =>
      current?.id === next.id && current.revision > next.revision ? current : next,
    );
  }, []);
  const withdrawTransfer = useCallback(() => {
    handoffAbort.current?.abort();
    handoffAbort.current = undefined;
    const previous = transferred.current;
    transferred.current = undefined;
    if (previous)
      discardTransferredNativeMaterials(previous.messenger, previous.extensionId, previous.receipt);
  }, []);
  const preparationResolved = useCallback(
    (operation: ApplicationPacketPreparation, current: Application) => {
      acceptApplication(current);
      forgetPendingCoverLetter(operation.applicationId);
      setPreparation(undefined);
      setLetterAlreadyRunning(false);
      const failed = operation.state === "failed";
      setCoverLetterNotice(failed ? preparationFailureCopy(operation.errorCode) : undefined);
      // Still ticked after a failure, so what is missing stays clear; only a press asks again.
      setLetterTick(failed);
      setNotice(
        !failed && liveCoverLetter(current, Date.now()) ? "Your cover letter is ready." : undefined,
      );
    },
    [acceptApplication],
  );
  const openedId = application?.id;
  const preparationMissing = useCallback(() => {
    if (openedId) forgetPendingCoverLetter(openedId);
    setPreparation(undefined);
    setLetterTick(true);
    setCoverLetterNotice("We could not find that cover letter. Ask for it again if you want one.");
  }, [openedId]);
  const options = {
    get signal() {
      return lifetime.current.signal;
    },
    ...(fetchImplementation ? { fetch: fetchImplementation } : {}),
  };

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => {
      controller.abort();
      withdrawTransfer();
    };
  }, [withdrawTransfer]);

  // Withdraw everything held in this page when the candidate signs out here or in another tab.
  useEffect(() => {
    let channel: BroadcastChannel | undefined;
    const signedOut = () => {
      leave();
      // Typed answers outlive a page change inside the app, never the sign-in they belong to.
      forgetQuestionDrafts();
      setDrafts({});
    };
    const leave = () => {
      withdrawTransfer();
      setHandoffState(undefined);
      // The candidate's own resume, held for the comparison view, goes with everything else.
      dropUploadedResume();
    };
    try {
      channel = new BroadcastChannel(NATIVE_MATERIAL_SIGN_OUT_CHANNEL);
      channel.onmessage = (event: MessageEvent<unknown>) => {
        if (event.data === "withdraw") signedOut();
      };
    } catch {
      // Without the channel only this tab's own sign-out and unload clear the held copies.
    }
    const signingOut = (event: MouseEvent) => {
      const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(anchor instanceof HTMLAnchorElement)) return;
      const target = new URL(anchor.href);
      if (target.origin === window.location.origin && target.pathname === "/auth/logout") {
        announceNativeMaterialSignOut();
        signedOut();
      }
    };
    document.addEventListener("click", signingOut, true);
    window.addEventListener("pagehide", leave);
    return () => {
      document.removeEventListener("click", signingOut, true);
      channel?.close();
      window.removeEventListener("pagehide", leave);
    };
  }, [withdrawTransfer]);

  // A new packet means new answers to check and a new exact resume to have seen.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only when the packet identity changes.
  useEffect(() => {
    // The same file under a new packet (a cover letter was added) has already been seen.
    setShownResumeHash((shown) => (shown === packet?.artifactHashes.resume ? shown : undefined));
    // Only a hand-off for another packet is withdrawn; the current packet's own is kept.
    if (handoffPacket.current !== undefined && handoffPacket.current !== packet?.packetHash) {
      handoffPacket.current = undefined;
      withdrawTransfer();
    }
  }, [packet?.id, packet?.packetHash]);

  // Open the candidate's existing live application for this job, if there is one.
  // biome-ignore lint/correctness/useExhaustiveDependencies: run once per job; `options` is derived from a stable prop.
  useEffect(() => {
    const controller = new AbortController();
    setChecking(true);
    setLookupFailed(false);
    const timeout = setTimeout(() => {
      controller.abort();
      setChecking(false);
      setLookupFailed(Boolean(applicationId));
    }, 20_000);
    const lookup = async () => {
      if (!applicationId)
        return findLiveApplication(jobId, { ...options, signal: controller.signal });
      const result = await applicationsCall("GET", `/api/platform/applications/${applicationId}`, {
        ...options,
        signal: controller.signal,
      });
      return result.ok &&
        result.application.id === applicationId &&
        result.application.canonicalJobId === jobId
        ? { ok: true as const, application: result.application }
        : { ok: false as const };
    };
    void lookup().then((found) => {
      if (controller.signal.aborted) return;
      clearTimeout(timeout);
      if (found.ok && found.application) {
        const opened = found.application;
        setApplication(opened);
        setDrafts(questionDrafts(opened.id));
        // A letter chosen together with a resume is still ticked after a reload, and only ticked.
        if (wantsCoverLetter(opened.id)) setLetterTick(true);
        // A letter requested before this page was loaded is followed again, with no click.
        const pending = pendingCoverLetter(opened.id);
        if (pending && liveCoverLetter(opened, Date.now())) forgetPendingCoverLetter(opened.id);
        else if (pending) {
          const requestedAt = new Date(pending.requestedAtMs).toISOString();
          setPreparation({
            id: pending.preparationId,
            applicationId: opened.id,
            state: "running",
            createdAt: requestedAt,
            updatedAt: requestedAt,
          });
        }
      }
      if (applicationId && (!found.ok || !found.application)) setLookupFailed(true);
      setChecking(false);
    });
    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
  }, [jobId, applicationId, lookupAttempt]);

  // While generating, follow the application by itself until it is ready, failed or expired.
  // biome-ignore lint/correctness/useExhaustiveDependencies: restart only when the application or its generation state changes.
  useEffect(() => {
    const id = application?.id;
    if (!id || baseView.kind !== "preparing") return;
    setPollExpired(false);
    const controller = new AbortController();
    const startedAt = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      if (controller.signal.aborted) return;
      if (Date.now() - startedAt > GENERATION_POLL_LIMIT_MS) {
        setPollExpired(true);
        return;
      }
      const result = await applicationsCall("GET", `/api/platform/applications/${id}`, {
        ...options,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (
        result.ok &&
        validateApplication(result.application) &&
        result.application.id === id &&
        result.application.canonicalJobId === jobId
      )
        acceptApplication(result.application);
      timer = setTimeout(() => void read(), 3_000);
    };
    timer = setTimeout(() => void read(), 3_000);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [application?.id, baseView.kind]);

  // Extension submission changes server state while this workspace is in another tab. When the
  // candidate comes back, the outcome question waits until the platform has been asked whether the
  // extension already recorded the submission, so an application the employer confirmed never asks.
  const outcomeOpen =
    application !== undefined &&
    ["approved", "submitting", "takeover", "reconciliation_required"].includes(application.status);
  const latestStatus = useRef(application?.status);
  latestStatus.current = application?.status;
  useEffect(() => {
    const id = application?.id;
    if (!id || !outcomeOpen) return;
    let pending: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    const read = () => {
      if (disposed || pending || document.visibilityState !== "visible") return;
      const controller = new AbortController();
      pending = controller;
      timer = setTimeout(() => controller.abort(), 10_000);
      void applicationsCall("GET", `/api/platform/applications/${id}`, {
        signal: controller.signal,
        ...(fetchImplementation ? { fetch: fetchImplementation } : {}),
      })
        .then((result) => {
          if (
            disposed ||
            controller.signal.aborted ||
            !result.ok ||
            !validateApplication(result.application) ||
            result.application.id !== id ||
            result.application.canonicalJobId !== jobId
          )
            return;
          acceptApplication(result.application);
          if (result.application.status === "applied")
            window.dispatchEvent(new Event(APPLICATIONS_CHANGED_EVENT));
        })
        .finally(() => {
          clearTimeout(timer);
          if (pending === controller) pending = undefined;
        });
    };
    let checks: ReturnType<typeof setInterval> | undefined;
    const refreshOnReturn = () => {
      clearInterval(checks);
      setCheckingOutcome(true);
      if (document.visibilityState !== "visible") return;
      read();
      const until = Date.now() + RETURN_CHECK_MS;
      checks = setInterval(() => {
        // Still approved after a read: no fill was handed over, so nothing can be on its way.
        if (Date.now() < until && (pending || latestStatus.current !== "approved")) {
          read();
          return;
        }
        clearInterval(checks);
        setCheckingOutcome(false);
      }, RETURN_CHECK_EVERY_MS);
    };
    if (document.visibilityState !== "visible") setCheckingOutcome(true);
    window.addEventListener("focus", read);
    document.addEventListener("visibilitychange", refreshOnReturn);
    // A fill that was interrupted, or a confirmation that arrives late; look now and then.
    const poll = setInterval(() => {
      if (latestStatus.current !== "approved") read();
    }, 20_000);
    return () => {
      disposed = true;
      setCheckingOutcome(false);
      clearInterval(checks);
      clearInterval(poll);
      clearTimeout(timer);
      pending?.abort();
      window.removeEventListener("focus", read);
      document.removeEventListener("visibilitychange", refreshOnReturn);
    };
  }, [application?.id, outcomeOpen, jobId, fetchImplementation, acceptApplication]);

  async function refresh(id: string) {
    const latest = await applicationsCall("GET", `/api/platform/applications/${id}`, options);
    if (latest.ok && !lifetime.current.signal.aborted && latest.application.id === id)
      acceptApplication(latest.application);
  }

  /** Applies a result to state; a failure sets the fixed copy and throws so the caller stops. */
  async function settle(result: ApplicationsCallResult, id?: string): Promise<Application> {
    if (lifetime.current.signal.aborted) throw new Error("Workspace closed");
    if (result.ok) {
      acceptApplication(result.application);
      if (result.application.status === "applied")
        window.dispatchEvent(new Event(APPLICATIONS_CHANGED_EVENT));
      return result.application;
    }
    reportFailure.current(result.message);
    if (result.code === "application_revision_conflict" && id) await refresh(id);
    throw new Error(result.code);
  }

  async function ensureApplication(): Promise<Application> {
    if (application) return application;
    const result = await applicationsCall("POST", "/api/platform/applications", {
      ...options,
      body: { jobId },
      idempotencyKey: createKey,
    });
    if (!result.ok && result.code === "application_already_exists") {
      // A live application appeared since this page loaded: use it instead of failing.
      const found = await findLiveApplication(jobId, options);
      if (found.ok && found.application) {
        setApplication(found.application);
        return found.application;
      }
    }
    return settle(result);
  }

  /** An approved application is reopened before a new packet can be prepared; nothing else changes. */
  async function ensureEditable(current: Application): Promise<Application> {
    if (current.status !== "approved") return current;
    return settle(
      await applicationsCall("POST", `/api/platform/applications/${current.id}/reopen`, {
        ...options,
        body: { expectedRevision: current.revision },
        idempotencyKey: commandKey("reopen", current.id, current.revision),
      }),
      current.id,
    );
  }

  /** Builds a new packet. Returns the application, or nothing when a cover-letter operation started. */
  async function prepare(
    current: Application,
    settings: {
      resume: "generate" | "uploaded";
      /** The Profile answers the packet is to carry, as they were when the button was pressed. */
      profile: Entries;
      answers?: Entries;
      includeCoverLetter?: boolean;
      /** This is the one repeat for an application that had changed since the page read it. */
      repeated?: boolean;
      selected?: SavedApplicationAnswerSelection;
      /** The own resume to use, only with `uploaded`. Left out when it is not known. */
      ownResume?: string | undefined;
    },
  ): Promise<Application | undefined> {
    // A withheld packet grants no authority to send answers typed for it.
    const answers = current.packetAvailability === "withheld" ? {} : (settings.answers ?? {});
    const previousEntries = Object.fromEntries(
      (current.currentPacket?.fields ?? [])
        .filter(
          (field) =>
            field.origin === "user_entered" &&
            (typeof field.value === "string" ||
              typeof field.value === "number" ||
              typeof field.value === "boolean"),
        )
        .map((field) => [field.fieldKey, field.value as string | number | boolean]),
    );
    // Reconstruct only exact selection metadata; values remain owned by the protected vault read.
    const selections: PrepareApplicationPacketRequest["vaultSelections"] =
      settings.selected?.vaultSelections ??
      (current.currentPacket?.fields ?? []).flatMap((field) =>
        field.origin === "answer_vault" &&
        field.vaultReference &&
        !Object.hasOwn(answers, field.fieldKey)
          ? [
              {
                id: field.vaultReference.id,
                version: field.vaultReference.version,
                fieldKey: field.fieldKey,
                context: field.vaultReference.context,
                questionHash: field.vaultReference.questionHash,
                meaningConfirmed: true as const,
              },
            ]
          : [],
      );
    const form = settings.selected?.form ?? current.currentPacket?.form;
    const selectedKeys = new Set(selections.map((selection) => selection.fieldKey));
    const userEntries = Object.entries({ ...previousEntries, ...answers, ...settings.profile })
      .filter(([fieldKey]) => !selectedKeys.has(fieldKey))
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([fieldKey, value]) => ({ fieldKey, value }));
    const coverLetter = settings.includeCoverLetter
      ? {
          disclosure: {
            noticeVersion: COVER_LETTER_DISCLOSURE_VERSION,
            acknowledged: true as const,
          },
        }
      : undefined;
    const resumeDocumentId =
      settings.resume === "uploaded" ? resumeToName(settings.ownResume, ownResumes) : undefined;
    const signature = JSON.stringify([
      current.id,
      current.revision,
      settings.resume,
      resumeDocumentId,
      userEntries,
      coverLetter,
      form,
      selections,
    ]);
    if (prepareIntent.current?.signature !== signature)
      prepareIntent.current = { signature, key: `web-prepare-${crypto.randomUUID()}` };
    const result = await prepareApplicationPacket(
      current.id,
      {
        expectedRevision: current.revision,
        ...(userEntries.length ? { userEntries } : {}),
        ...(coverLetter ? { coverLetter } : {}),
        ...(form ? { form } : {}),
        ...(selections.length ? { vaultSelections: selections } : {}),
        ...(settings.resume === "uploaded" ? { resume: "uploaded" as const } : {}),
        ...(resumeDocumentId ? { resumeDocumentId } : {}),
      },
      prepareIntent.current.key,
      options,
    );
    if (lifetime.current.signal.aborted) return undefined;
    if (result.ok && result.kind === "preparation") {
      rememberPendingCoverLetter(current.id, result.preparation.id);
      setPreparation(result.preparation);
      // Accepting the letter gave the application a new packet. The page must hold it, or its
      // reads of the resume are refused for naming the old one.
      await refresh(current.id);
      return undefined;
    }
    if (
      settings.includeCoverLetter &&
      !result.ok &&
      result.code === "application_revision_conflict"
    ) {
      const latest = await applicationsCall(
        "GET",
        `/api/platform/applications/${current.id}`,
        options,
      );
      if (lifetime.current.signal.aborted) return undefined;
      if (latest.ok && latest.application.id === current.id) {
        acceptApplication(latest.application);
        // Refused although nothing changed: a letter is already being written.
        if (latest.application.revision === current.revision) {
          setLetterAlreadyRunning(true);
          return undefined;
        }
        if (
          !settings.repeated &&
          // Asking for the letter must never start a second resume.
          resumeToKeep(latest.application.currentPacket, nativeMaterials, Date.now()) === "generate"
        )
          return prepare(await ensureEditable(latest.application), { ...settings, repeated: true });
      }
    }
    if (result.ok) return settle({ ok: true, application: result.application }, current.id);
    // The choice stays as it is: no other resume is sent in its place.
    const refused =
      resumeDocumentId !== undefined &&
      result.status >= 400 &&
      result.status < 500 &&
      // A Gateway from before the choice (ADR-076) refuses it without a code of its own.
      (result.code === "application_resume_unavailable" ||
        result.code === "applications_unavailable");
    if (refused) reloadResumes();
    return settle(refused ? { ...result, message: RESUME_REFUSED_COPY } : result, current.id);
  }

  async function run(action: () => Promise<void>) {
    if (starting.current || lifetime.current.signal.aborted) return;
    starting.current = true;
    setBusy(true);
    setNotice(undefined);
    try {
      await action();
    } catch {
      // The notice already carries the fixed copy for this failure.
    } finally {
      starting.current = false;
      reportFailure.current = setNotice;
      if (!lifetime.current.signal.aborted) setBusy(false);
    }
  }

  const liveResume = view.kind === "ready";
  /** The resume this card is about: the candidate's pick, or what the application already holds. */
  const choice = picked ?? (view.kind === "idle" ? "own" : "tailored");
  const ownChoice = ownResumeChoice(ownResumes, pickedResume, packet);
  const ownResumeMissing = choice === "own" && ownChoice.missing;
  const severalResumes = (ownResumes?.length ?? 0) > 1;
  const lostLetter = letterDeadline !== undefined && liveLetter === undefined;
  const letterTicked = letterTick ?? lostLetter;
  const letterOffered =
    Boolean(coverLetterPreparationEnabled) && liveLetter === undefined && !letterPending;
  const letterChosen = letterOffered && letterTicked && choice === "tailored";

  function stopLetter() {
    letterNextRef.current = undefined;
    setLetterNext(undefined);
  }

  /** Makes the tailored resume, and the cover letter after it when it is ticked. */
  function tailor() {
    if (basicsBlocked) {
      setBasicsOpen(true);
      return;
    }
    const withLetter = letterChosen;
    const profile = { ...screening.current };
    void run(async () => {
      setCoverLetterNotice(undefined);
      setUnseen([]);
      const current = await ensureEditable(await ensureApplication());
      const next = await prepare(current, { resume: "generate", profile });
      if (!next) return;
      if (nativeMaterials && generationView(next, nativeMaterials, Date.now()).kind === "idle") {
        setNotice(GENERATION_UNAVAILABLE_COPY);
        return;
      }
      setPicked(undefined);
      setPollExpired(false);
      if (!withLetter) return;
      rememberWantedCoverLetter(next.id);
      setLetterTick(true);
      letterNextRef.current = next.id;
      setLetterNext(next.id);
    });
  }

  /** Writes the cover letter for the tailored resume the candidate has now. Never makes a resume. */
  function writeLetter() {
    if (!application) return;
    const opened = application;
    const profile = { ...screening.current };
    void run(async () => {
      setCoverLetterNotice(undefined);
      reportFailure.current = setCoverLetterNotice;
      if (resumeToKeep(opened.currentPacket, nativeMaterials, Date.now()) !== "generate") {
        setCoverLetterNotice(
          "Your tailored resume is deleted in under 2 minutes, so a cover letter cannot be added to it. Apply without one, or make the resume again after that.",
        );
        return;
      }
      await prepare(await ensureEditable(opened), {
        resume: "generate",
        includeCoverLetter: true,
        profile,
      });
      forgetWantedCoverLetter(opened.id);
      setLetterTick(false);
    });
  }

  // The second half of one press: the cover letter follows the resume it was asked for with.
  // biome-ignore lint/correctness/useExhaustiveDependencies: acts on the resume's state; `writeLetter` reads the rest at that moment.
  useEffect(() => {
    if (!letterNext || letterNextRef.current !== letterNext) return;
    if (application?.id !== letterNext || (view.kind !== "preparing" && view.kind !== "ready")) {
      stopLetter();
      return;
    }
    if (view.kind !== "ready" || busy || letterPending) return;
    stopLetter();
    if (!liveLetter) writeLetter();
  }, [letterNext, application?.id, view.kind, busy, letterPending]);

  const resumeShown =
    choice === "own" ||
    (packet?.artifactHashes.resume !== undefined &&
      shownResumeHash === packet.artifactHashes.resume);
  const withheld = application?.packetAvailability === "withheld";
  // What stands in the way besides the open questions, which have their own place in the card.
  const otherBlockers = blockers.filter(
    (blocker) => !groups || blocker !== needsInputCopy(groups.needsInput.length),
  );
  const applyDisabled =
    busy ||
    checking ||
    basicsLoading ||
    !href ||
    otherBlockers.length > 0 ||
    !resumeShown ||
    ownResumeMissing ||
    (application?.status !== undefined &&
      !["preparing", "review_required", "approved"].includes(application.status)) ||
    withheld ||
    letterPending;

  /** Everything a press of Apply asks for first, then Apply itself. */
  function pressApply(press: ApplyPress = {}) {
    // Nothing starts until the Profile holds the basics every application asks.
    if (basicsBlocked) {
      setBasicsOpen(true);
      return;
    }
    if (extensionMissing() && !appliesWithoutExtension()) {
      setNotice(undefined);
      setExtensionAsk(press);
      return;
    }
    apply(press);
  }

  /**
   * Runs the steps of an Apply press. The employer's page opens now, on the click, so no popup
   * blocker applies, and is pointed at the job only once the application is approved.
   */
  function onEmployerPage(steps: () => Promise<Application>) {
    // A second click while one is running must not open another employer tab.
    if (starting.current) return;
    // The extension's side panel opens beside the employer page, in the turn of this click. This
    // must come before window.open: opening a window uses up the click's permission to open a
    // panel (Chrome then refuses it: "may only be called in response to a user gesture").
    if (href) requestExtensionPanel(nativeExtensionId(), nativeExtensionMessenger());
    // The link back to this page is severed first, and the new page carries no data.
    let employerTab: Window | null = null;
    try {
      employerTab = href ? window.open("", "_blank") : null;
      if (employerTab) employerTab.opener = null;
    } catch {
      employerTab = null;
    }
    void run(async () => {
      try {
        const approved = await steps();
        if (href && employerTab && !employerTab.closed) employerTab.location.replace(href);
        employerTab = null;
        const source = packetResumeSource(approved.currentPacket);
        await startHandoff(approved, source === "generated" ? "generated" : "uploaded");
      } finally {
        if (employerTab && !employerTab.closed) employerTab.close();
      }
    });
  }

  /** Stops an Apply press with words in place of an approval. */
  function stop(copy: string): never {
    setNotice(copy);
    throw new Error("Stopped");
  }

  function apply({ answers }: ApplyPress) {
    const resume = choice === "own" ? "uploaded" : "generated";
    const displayed = packet;
    const displayedLetter = liveLetter;
    const ownResume = ownChoice.id;
    const profile = { ...screening.current };
    onEmployerPage(async () => {
      stopLetter();
      let current = await ensureApplication();
      const before = current.currentPacket;
      const atMs = Date.now();
      const ready = generationView(current, nativeMaterials, atMs).kind === "ready";
      if (resume === "generated" && !ready) stop(TAILORED_TOO_OLD_COPY);
      const holdsOwnResume = (value: Application["currentPacket"]) =>
        packetResumeSource(value) === "uploaded" &&
        (ownResume === undefined || packetHoldsResume(value, ownResume, ownResumes));
      const needsNewPacket =
        answers !== undefined ||
        (resume === "generated"
          ? applyPlan(current, { kind: "ready" }, profile, atMs).needsNewPacket
          : !holdsOwnResume(before) || !packetCarries(before, profile));
      if (needsNewPacket) {
        // An update keeps the tailored resume as it is. It never makes another or swaps it.
        if (resume === "generated" && resumeToKeep(before, nativeMaterials, atMs) !== "generate")
          stop(TAILORED_TOO_OLD_COPY);
        current = await ensureEditable(current);
        const next = await prepare(current, {
          resume: resume === "generated" ? "generate" : "uploaded",
          profile,
          ownResume,
          ...(answers ? { answers } : {}),
        });
        if (!next) throw new Error("Preparation started");
        current = next;
        if (answers) {
          forgetQuestionDrafts(current.id);
          setDrafts({});
        }
      }
      // The approval covers the resume and letter the candidate was shown, and no other.
      if (resume === "generated" && !sameFiles(current, displayed, displayedLetter !== undefined))
        stop(TAILORED_CHANGED_COPY);
      // The same for an own resume: what the server put in must be the one chosen on the card.
      if (resume === "uploaded" && ownResume && !holdsOwnResume(current.currentPacket)) {
        setPickedResume(ownResume);
        reloadResumes();
        stop(RESUME_DIFFERENT_COPY);
      }
      current = await approveForApply(current);
      forgetWantedCoverLetter(current.id);
      setUnseen([]);
      setSettledApproval(approvalKey(current.currentPacket?.packetHash, profile));
      return current;
    });
  }

  /** Whether the application still holds the exact resume and letter of the packet shown before. */
  function sameFiles(
    current: Application,
    shown: Application["currentPacket"],
    withLetter: boolean,
  ): boolean {
    const now = current.currentPacket;
    const letterOf = (value: Application["currentPacket"]) =>
      value?.temporaryMaterials?.find((item) => item.kind === "cover_letter")?.contentSha256;
    return (
      now?.artifactHashes.resume !== undefined &&
      now.artifactHashes.resume === shown?.artifactHashes.resume &&
      letterOf(now) === (withLetter ? letterOf(shown) : undefined)
    );
  }

  /**
   * Replaces the earlier approval after the Profile changed. The press approves the changed answers
   * it was shown with and no others: if anything else turned out different, it is listed and the
   * candidate presses Apply again.
   */
  function updateAndApply(changes: readonly AnswerChange[], profile: Entries) {
    const opened = application;
    if (!opened) return;
    const resume =
      packetResumeSource(opened.currentPacket) === "generated" ? "generate" : "uploaded";
    const hadLetter = liveLetter !== undefined;
    // An update keeps the very resume that was approved, also when a newer one was uploaded since.
    const ownResume = packetResumeDocument(opened.currentPacket);
    const ownResumeGone =
      ownResume !== undefined &&
      ownResumes !== undefined &&
      !ownResumes.some((item) => item.id === ownResume);
    onEmployerPage(async () => {
      if (
        resume === "generate" &&
        resumeToKeep(opened.currentPacket, nativeMaterials, Date.now()) !== "generate"
      )
        stop(TAILORED_TOO_OLD_COPY);
      const editable = await ensureEditable(opened);
      if (ownResumeGone) stop(RESUME_GONE_COPY);
      const next = await prepare(editable, { resume, profile, ownResume });
      if (!next) throw new Error("Preparation started");
      if (
        resume === "uploaded" &&
        (packetResumeDocument(next.currentPacket) !== ownResume ||
          next.currentPacket?.artifactHashes.resume !== opened.currentPacket?.artifactHashes.resume)
      ) {
        setPickedResume(ownResume);
        reloadResumes();
        stop(RESUME_DIFFERENT_COPY);
      }
      if (resume === "generate" && !sameFiles(next, opened.currentPacket, hadLetter))
        stop(TAILORED_CHANGED_COPY);
      const others = unseenChanges(
        opened.currentPacket,
        next.currentPacket,
        new Set(changes.map((change) => change.fieldKey)),
      );
      // A changed answer that was saved as something else than what was shown counts as unseen too.
      const different = profileChanges(next.currentPacket, profile).flatMap(({ fieldKey }) => {
        const field = next.currentPacket?.fields.find((item) => item.fieldKey === fieldKey);
        return [{ fieldKey, value: field?.value ?? null }];
      });
      if (others.length || different.length) {
        setUnseen([...others, ...different]);
        stop("More answers changed than we showed you. Check them above, then press Apply.");
      }
      const approved = await approveForApply(next);
      setSettledApproval(approvalKey(approved.currentPacket?.packetHash, profile));
      return approved;
    });
  }

  /** Apply is the approval of the exact packet. The server still binds it to that packet. */
  async function approveForApply(current: Application): Promise<Application> {
    let next = current;
    if (next.status === "approved" && next.currentAction === "re_review")
      next = await ensureEditable(next);
    if (next.status === "review_required") {
      const nextGroups = reviewGroups(next);
      const confirmed: ReadonlySet<string> = new Set(
        explicitReviewFields(nextGroups).map((field) => field.fieldKey),
      );
      if (nextGroups.needsInput.length > 0) {
        toQuestions.current = true;
        stop("We did not open the employer's page yet. It needs these answers from you first.");
      }
      if (!canApply(nextGroups, confirmed))
        stop("Some answers are still missing. Complete your profile, then press Apply.");
      next = await settle(
        await applicationsCall("POST", `/api/platform/applications/${next.id}/approval`, {
          ...options,
          body: {
            expectedRevision: next.revision,
            packetHash: next.currentPacket?.packetHash,
            acknowledgedFieldKeys: acknowledgementsForApply(nextGroups, confirmed),
          },
          idempotencyKey: commandKey("approve", next.id, next.revision),
        }),
        next.id,
      );
    }
    if (next.status !== "approved" || next.currentAction !== "ready_to_submit")
      stop("That action is not available in the current state.");
    return next;
  }

  /** Arms the extension with identifiers only, then hands the generated PDF over when it asks. */
  async function startHandoff(current: Application, resume: "generated" | "uploaded") {
    const extensionId = nativeExtensionId();
    const messenger = nativeExtensionMessenger();
    const approved = current.approval;
    const currentPacket = current.currentPacket;
    if (!currentPacket) return;
    const settleHandoff = (state: ExtensionHandoffState) =>
      setHandoffState({ packetHash: currentPacket.packetHash, state });
    if (!extensionId || !messenger || !approved) {
      settleHandoff({ phase: approved ? "by_hand" : "unavailable" });
      return;
    }
    withdrawTransfer();
    handoffPacket.current = currentPacket.packetHash;
    const controller = new AbortController();
    handoffAbort.current = controller;
    // The extension identifies this page by its review link.
    try {
      window.history.replaceState(
        window.history.state,
        "",
        `/jobs?application=${current.id}&job=${current.canonicalJobId}`,
      );
    } catch {
      // The extension then refuses the sender; the manual path below still works.
    }
    const armed = await sendApplyIntent({
      extensionId,
      messenger,
      intent: {
        applicationId: current.id,
        jobId: current.canonicalJobId,
        packetId: currentPacket.id,
        packetHash: currentPacket.packetHash,
      },
      signal: controller.signal,
    });
    if (!armed) {
      settleHandoff({ phase: "unavailable" });
      return;
    }
    const materials = currentPacket.temporaryMaterials ?? [];
    if (resume === "uploaded" || !materials.length) {
      settleHandoff({ phase: "armed" });
      return;
    }
    settleHandoff({ phase: "waiting_for_extension" });
    const giveUpAtMs = Math.min(
      armed.expiresAtMs,
      Date.parse(approved.expiresAt),
      ...materials.map(materialDeadline),
    );
    void transferWhenSelected({
      extensionId,
      messenger,
      binding: {
        applicationId: current.id,
        packetId: currentPacket.id,
        packetHash: currentPacket.packetHash,
        approvalId: approved.id,
        revision: current.revision,
        approvalExpiresAtMs: Date.parse(approved.expiresAt),
        materials,
      },
      resumeFileName: resumeFileNameFor(current),
      isCurrent: () => !controller.signal.aborted && !lifetime.current.signal.aborted,
      signal: controller.signal,
      giveUpAtMs,
      // Every delivery replaces the earlier one: the extension may take the resume again after its
      // employer page reloads.
      onReceipt: (receipt) => {
        if (controller.signal.aborted) {
          discardTransferredNativeMaterials(messenger, extensionId, receipt);
          return;
        }
        transferred.current = { messenger, extensionId, receipt };
        settleHandoff({ phase: "resume_sent" });
      },
      ...(fetchImplementation ? { fetch: fetchImplementation } : {}),
    }).catch(() => {
      if (!controller.signal.aborted) settleHandoff({ phase: "armed" });
    });
  }

  /** Reports the candidate's own statement of what happened. The same body is retried on a replay. */
  async function reconcile(
    current: Application,
    attemptId: string,
    kind: "submitted" | "not_submitted",
  ): Promise<Application> {
    const path = `/api/platform/applications/${current.id}/attempts/${attemptId}/reconciliation`;
    const signature = `${attemptId}:${kind}`;
    if (reconciliationIntent.current?.signature !== signature) {
      const observedAt = new Date().toISOString();
      const body =
        kind === "submitted"
          ? {
              kind: "user_attested_submitted",
              observedAt,
              fingerprintSha256: await sha256Hex(`user-attested:${attemptId}:${observedAt}`),
            }
          : { kind: "user_attested_not_submitted", acknowledgesDuplicateRisk: true };
      reconciliationIntent.current = { signature, body };
    }
    return settle(
      await applicationsCall("POST", path, {
        ...options,
        body: reconciliationIntent.current.body,
        idempotencyKey: commandKey(`reconcile-${kind}`, current.id, current.revision),
      }),
      current.id,
    );
  }

  /**
   * Asks the platform to log an application that was already sent although its approval can no
   * longer start one: the job is gone, or the approval ran out. It refuses, and changes nothing,
   * while the approval is still good. The same body is retried on a replay.
   */
  async function recordSent(current: Application): Promise<ApplicationsCallResult> {
    if (recordIntent.current?.revision !== current.revision) {
      const observedAt = new Date().toISOString();
      recordIntent.current = {
        revision: current.revision,
        body: {
          expectedRevision: current.revision,
          observedAt,
          fingerprintSha256: await sha256Hex(
            `user-attested:${current.id}:${current.revision}:${observedAt}`,
          ),
        },
      };
    }
    return applicationsCall(
      "POST",
      `/api/platform/applications/${current.id}/recorded-submissions`,
      {
        ...options,
        body: recordIntent.current.body,
        idempotencyKey: commandKey("record-submission", current.id, current.revision),
      },
    );
  }

  /**
   * Records the candidate's outcome. When the extension recorded the employer's confirmation at the
   * same moment the platform refuses the second answer; the application is then simply submitted.
   */
  async function recordSubmission(
    outcome: "submitted" | "not_submitted",
    observation?: ManualFormObservation,
  ) {
    try {
      await recordOutcome(outcome, observation);
    } catch (error) {
      const latest = application
        ? await applicationsCall("GET", `/api/platform/applications/${application.id}`, options)
        : undefined;
      if (!latest?.ok || latest.application.status !== "applied") throw error;
      await settle(latest);
    }
  }

  /** Starts the manual attempt when none is open, then records the candidate's outcome. */
  async function recordOutcome(
    outcome: "submitted" | "not_submitted",
    observation?: ManualFormObservation,
  ) {
    if (!application) return;
    let current = application;
    if (outcomeClosed && outcome === "not_submitted") {
      // No attempt can be opened any more, so the approval ends.
      await ensureEditable(current);
      window.dispatchEvent(new Event(APPLICATIONS_CHANGED_EVENT));
      return;
    }
    if (current.status === "approved" && outcome === "submitted") {
      // Asked first even when the approval looks good here: the job may have gone, or the approval
      // run out, since this page was read, and starting an attempt would then end the approval.
      const sent = await recordSent(current);
      if (sent.ok) {
        await settle(sent);
        return;
      }
      // `not_found` is a platform that does not have this command yet.
      const useOrdinaryPath =
        sent.code === "application_attempt_refused" || sent.code === "not_found";
      if (outcomeClosed || !useOrdinaryPath) {
        if (sent.code === "application_revision_conflict") await refresh(current.id);
        throw new Error(sent.code);
      }
    }
    if (current.status === "approved") {
      const result = await startManualApplicationSubmission(
        current.id,
        current.revision,
        options,
        observation,
      );
      // A lost response may already have started takeover. Read it before offering another capture.
      if (!result.ok && observation) await refresh(current.id);
      current = await settle(result, current.id);
    }
    // An attempt whose page run has not reported back is answered for as well: the platform takes
    // it from the run when it records the answer.
    const attempt = current.attempts.find((candidate) =>
      ["ambiguous", "taken_over", "started", "dispatched"].includes(candidate.status),
    );
    if (!attempt) {
      // Something in the application had changed, so the platform ended the approval instead.
      if (outcome === "not_submitted" && current.status === "review_required") {
        window.dispatchEvent(new Event(APPLICATIONS_CHANGED_EVENT));
        return;
      }
      setNotice(
        current.status === "review_required"
          ? "We could not record that, because the job or your application changed. If you sent it, do not apply again."
          : "That action is not available in the current state.",
      );
      throw new Error("No open attempt");
    }
    const settled = await reconcile(current, attempt.id, outcome);
    // Nothing reached the employer, so go back to preparing and let the candidate apply again.
    if (outcome === "not_submitted" && settled.status === "approved")
      await ensureEditable(settled).catch(() => undefined);
    window.dispatchEvent(new Event(APPLICATIONS_CHANGED_EVENT));
  }

  /** Prepares the packet again with what it has, keeping a tailored resume that is still good. */
  async function prepareAgain(current: Application, selected?: SavedApplicationAnswerSelection) {
    const editable = await ensureEditable(current);
    const resume = resumeToKeep(editable.currentPacket, nativeMaterials, Date.now());
    const own = ownResumeChoice(ownResumes, pickedResume, editable.currentPacket);
    if (resume === "uploaded" && own.missing) stop(RESUME_GONE_COPY);
    await prepare(editable, {
      resume,
      ownResume: own.id,
      profile: { ...screening.current },
      ...(selected ? { selected } : {}),
    });
  }

  // An older packet may hold saved work history and education it could not fill. Those come from
  // the Profile, so the packet is prepared again once, keeping its answers, resume and cover letter.
  const historyRefill = useRef<string | undefined>(undefined);
  const refillPacketHash =
    application?.status === "review_required" &&
    application.packetAvailability !== "withheld" &&
    !letterPending &&
    !busy &&
    // It must keep the resume the packet carries, which takes knowing which ones there are.
    !resumesLoading &&
    !ownChoice.missing &&
    hasBlankProfileHistory(application)
      ? application.currentPacket?.packetHash
      : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per packet; `application` is read at that moment.
  useEffect(() => {
    if (!application || !refillPacketHash || historyRefill.current === refillPacketHash) return;
    historyRefill.current = refillPacketHash;
    void run(() => prepareAgain(application));
  }, [refillPacketHash]);

  const applied = application?.status === "applied";
  const onAppliedRef = useRef(onApplied);
  onAppliedRef.current = onApplied;
  useEffect(() => {
    if (applied) onAppliedRef.current?.();
  }, [applied]);
  const terminal = application?.status === "applied" || application?.status === "cancelled";
  const approvedReady =
    application?.status === "approved" &&
    application.currentAction === "ready_to_submit" &&
    !(application.approval && Date.parse(application.approval.expiresAt) <= Date.now()) &&
    application.packetAvailability !== "withheld";
  const inFlight =
    application?.status === "submitting" ||
    application?.status === "takeover" ||
    application?.status === "reconciliation_required";
  // A page run started and has not reported back, so how far it got is not known. The candidate is
  // asked at once whether they submitted, instead of waiting for the platform's sweep.
  const runUnreported =
    application?.status === "submitting" &&
    application.attempts.some(
      (attempt) => attempt.status === "started" || attempt.status === "dispatched",
    );
  // The candidate is on the employer's page with an attempt open and only the outcome is missing.
  const awaitingOutcome =
    runUnreported ||
    ((application?.status === "takeover" || application?.status === "reconciliation_required") &&
      application.attempts.some(
        (attempt) => attempt.status === "ambiguous" || attempt.status === "taken_over",
      ));

  // Approved with a tailored resume or letter that has since been deleted: nothing can be sent from
  // it, so the choice comes back instead of the employer step.
  const approvalExpired =
    application?.status === "approved" && materialsExpired(packet?.temporaryMaterials);
  const choosing = !jobGone && !terminal && !inFlight && (!approvedReady || approvalExpired);
  // Apply was pressed, and nothing can be sent from it any more: only how it ended is still asked.
  const outcomeClosed = application?.status === "approved" && (jobGone || withheld || choosing);
  // Profile answers saved after the approval. They are shown, and only a press covers them.
  const changedAnswers =
    approvedReady &&
    !jobGone &&
    !approvalExpired &&
    settledApproval !== approvalKey(packet?.packetHash, screening.current)
      ? profileChanges(packet, screening.current)
      : [];
  // A live cover letter belongs to the resume it was written for, so the server makes no other one.
  const blockedByLetter =
    nativeMaterials && liveLetter !== undefined && !liveResume && view.kind !== "preparing";
  const generating = choosing && choice === "tailored" && view.kind === "preparing";
  const step: "tailor" | "letter" | "questions" | "apply" =
    choice === "tailored" && !liveResume
      ? "tailor"
      : letterChosen
        ? "letter"
        : openQuestions.length > 0
          ? "questions"
          : "apply";
  const stage =
    checking && !application
      ? "checking"
      : lookupFailed
        ? "lost"
        : !choosing
          ? changedAnswers.length > 0
            ? "update"
            : (application?.status ?? "none")
          : extensionAsk
            ? "extension"
            : view.kind === "expired" && picked === undefined
              ? "expired"
              : generating || letterPending
                ? "working"
                : "choose";

  // When a press replaces what is on the card, the pressed button is gone: focus goes to the new
  // heading. A card that changes by itself after working leaves focus alone.
  const previousStage = useRef(stage);
  useEffect(() => {
    const previous = previousStage.current;
    previousStage.current = stage;
    if (previous === stage || previous === "checking") return;
    if (previous === "working" && stage === "choose") return;
    if (document.activeElement === document.body)
      card.current?.querySelector<HTMLElement>('h3[tabindex="-1"]')?.focus();
  }, [stage]);

  // Once the submission is logged this step keeps one word and nothing else, unless the caller
  // shows the submitted state itself.
  if (application?.status === "applied")
    return onApplied ? null : (
      <p role="status" className="apply-submitted">
        Submitted
      </p>
    );

  const phone = onPhone();
  const applyHint = (
    <p className="apply-hint">
      Opens the employer's page. You confirm sensitive answers and the final submit there.
    </p>
  );
  const letterMinutes = liveLetter ? expiresInMinutes(liveLetter, clock) : 0;
  const makeLabel =
    view.kind === "failed"
      ? "Try again"
      : view.kind === "expired"
        ? "Make it again"
        : "Tailor my resume";
  const letterTickBox = letterOffered ? (
    <>
      <label className="letter-choice">
        <input
          type="checkbox"
          checked={letterTicked && choice === "tailored"}
          disabled={busy || choice === "own"}
          aria-describedby={choice === "own" ? `${headingId}-letter` : undefined}
          onChange={(event) => {
            setLetterTick(event.target.checked);
            setCoverLetterNotice(undefined);
            if (!event.target.checked) {
              stopLetter();
              if (application) forgetWantedCoverLetter(application.id);
            }
          }}
        />
        Add a cover letter
      </label>
      {choice === "own" ? (
        <p id={`${headingId}-letter`} className="apply-hint">
          A cover letter can only be added to a tailored resume.
        </p>
      ) : null}
    </>
  ) : null;
  const tailorButton = (
    <>
      <button
        ref={mainButton}
        type="button"
        className="apply-main"
        disabled={busy || checking || basicsLoading || letterPending || blockedByLetter}
        onClick={tailor}
      >
        {busy ? "Working…" : basicsLoading ? "Checking your profile…" : makeLabel}
      </button>
      {blockedByLetter ? (
        <p className="apply-hint">
          You can tailor your resume in about {letterMinutes} min, when your cover letter for this
          job is deleted.
        </p>
      ) : null}
    </>
  );

  // Apply from the comparison: the same press as the card's own button, and only when that one is
  // there to press. A cover letter is part of what is approved, so it must be read on the card first.
  const comparisonApply =
    (step !== "apply" && step !== "questions") || applyDisabled
      ? undefined
      : liveLetter
        ? { note: "Your cover letter goes with this resume. Close this to read it, then apply." }
        : step === "questions"
          ? {
              note: `The employer needs ${
                openQuestions.length === 1 ? "an answer" : `${openQuestions.length} answers`
              } from you first.`,
              press: () => questionsHeading.current?.focus(),
            }
          : {
              note: "Opens the employer's page. You confirm sensitive answers and the final submit there.",
              press: () => {
                mainButton.current?.focus();
                pressApply();
              },
            };

  const chooseCard = (
    <>
      <h3 id={headingId} tabIndex={-1}>
        Apply to this job
      </h3>
      <fieldset className="resume-options" disabled={busy || letterPending}>
        <legend className="visually-hidden">Which resume to send</legend>
        <label className="resume-option">
          <input
            type="radio"
            name={`${headingId}-resume`}
            checked={choice === "own"}
            onChange={() => {
              setPicked("own");
              stopLetter();
            }}
          />
          <span>
            <strong>Use my resume</strong>
            {choice === "own" && (severalResumes || ownResumeMissing) ? null : (
              <span>
                {ownResumes?.find((item) => item.id === ownChoice.id)?.fileName ??
                  (ownChoice.id
                    ? "The one already in this application."
                    : "The newest one on your Resume page.")}
              </span>
            )}
          </span>
        </label>
        {choice === "own" && ownResumes?.length && (severalResumes || ownResumeMissing) ? (
          <fieldset className="own-resumes">
            <legend className="visually-hidden">Which of your resumes to send</legend>
            {ownResumes.map((item) => (
              <label key={item.id}>
                <input
                  type="radio"
                  name={`${headingId}-own-resume`}
                  checked={ownChoice.id === item.id}
                  onChange={() => {
                    setPicked("own");
                    setPickedResume(item.id);
                  }}
                />
                <span>
                  {item.fileName}
                  <span>Added {shortDate(item.createdAt)}</span>
                </span>
              </label>
            ))}
          </fieldset>
        ) : null}
        {ownResumeMissing ? (
          <p role="status">
            The resume you chose is not on your Resume page any more.{" "}
            {ownResumes?.length ? "Choose which one to send." : <a href="/resume">Add a resume</a>}
          </p>
        ) : null}
        <label className="resume-option">
          <input
            type="radio"
            name={`${headingId}-resume`}
            checked={choice === "tailored"}
            onChange={() => setPicked("tailored")}
          />
          <span>
            <strong>Tailor it to this job</strong>
            <span>We never add a bullet, a number or a skill you did not list.</span>
            {severalResumes &&
            choice === "tailored" &&
            view.kind !== "ready" &&
            view.kind !== "preparing" ? (
              <span>Starts from your newest resume, {ownResumes?.[0]?.fileName}.</span>
            ) : null}
          </span>
        </label>
      </fieldset>
      {generating ? (
        <div className="generating">
          <p role="status" className="generating-line">
            <span className="spinner" aria-hidden="true" />
            Tailoring your resume. This usually takes {GENERATION_TYPICAL_DURATION}.
          </p>
          <p className="apply-hint">
            {view.requestedAtMs === undefined
              ? null
              : `Started ${formatElapsed(elapsedSeconds(view.requestedAtMs, clock))} ago. `}
            You can leave this page. To apply now, pick your own resume above.
          </p>
        </div>
      ) : null}
      {choice === "tailored" && view.kind === "ready" && application ? (
        <TailoredResume
          application={application}
          material={view.material}
          nativeMaterials={nativeMaterials}
          nowMs={clock}
          busy={busy || letterPending}
          updating={busy}
          fileName={resumeFileNameFor(application)}
          onPreviewShown={setShownResumeHash}
          onReload={() => refresh(application.id)}
          {...(comparisonApply ? { apply: comparisonApply } : {})}
          {...(fetchImplementation ? { fetchImplementation } : {})}
        />
      ) : null}
      {preparation ? (
        <ApplicationPreparationProgress
          key={preparation.id}
          preparation={preparation}
          onResolved={preparationResolved}
          onMissing={preparationMissing}
          {...(fetchImplementation ? { fetchImplementation } : {})}
        />
      ) : letterAlreadyRunning && application ? (
        <CoverLetterAlreadyRunning
          applicationId={application.id}
          onArrived={(current) => {
            acceptApplication(current);
            setLetterAlreadyRunning(false);
            setNotice("Your cover letter is ready.");
          }}
          onGaveUp={() => {
            setLetterAlreadyRunning(false);
            setLetterTick(true);
            setCoverLetterNotice("The cover letter did not arrive. Ask for it again.");
          }}
          {...(fetchImplementation ? { fetchImplementation } : {})}
        />
      ) : liveLetter && application ? (
        <CoverLetterPreview
          key={`${application.id}:${packet?.id}:${packet?.packetHash}`}
          application={application}
          material={liveLetter}
          nowMs={clock}
          busy={busy || checking}
          note={
            choice === "own"
              ? "It is sent only with your tailored resume, not with your own."
              : undefined
          }
          onWriteAgain={
            coverLetterPreparationEnabled && liveResume && choice === "tailored"
              ? writeLetter
              : undefined
          }
          {...(fetchImplementation ? { fetchImplementation } : {})}
        />
      ) : null}
      {letterTickBox}
      {generating && letterChosen ? (
        <p className="apply-hint">
          {letterNext
            ? "We write your cover letter as soon as your resume is ready."
            : `When your resume is ready, press "Write my cover letter".`}
        </p>
      ) : null}
      {!letterPending && coverLetterNotice ? <p role="alert">{coverLetterNotice}</p> : null}
      {application &&
      !letterPending &&
      savedAnswerSelectionEnabled &&
      application.status === "review_required" ? (
        <SavedApplicationAnswers
          key={`${application.id}:${application.revision}`}
          application={application}
          {...(fetchImplementation ? { fetchImplementation } : {})}
          onPrepare={(selection) => run(() => prepareAgain(application, selection))}
        />
      ) : null}
      {unseen.length > 0 ? (
        <section aria-label="Check what changed" className="check-changes">
          <h4>Check what changed</h4>
          <ChangedAnswers changes={unseen} />
        </section>
      ) : null}
      {approvalExpired ? (
        <p>
          Your tailored resume or cover letter timed out after you pressed Apply. If you already
          submitted this application, do not apply again.
        </p>
      ) : null}
      {choice === "tailored" && view.kind === "failed" ? (
        <p role="alert">
          {generationFailureCopy(view.code)}
          {view.code === "no_resume" ? (
            <>
              {" "}
              <a href="/resume">Add a resume</a>
            </>
          ) : null}
        </p>
      ) : null}
      {generating ? null : letterPending ? (
        <p className="apply-hint">You can apply when your cover letter is ready.</p>
      ) : step === "tailor" ? (
        <>
          {tailorButton}
          <p className="apply-hint">You see the new resume before you apply.</p>
        </>
      ) : step === "letter" ? (
        <>
          <button
            ref={mainButton}
            type="button"
            className="apply-main"
            disabled={busy || checking}
            onClick={writeLetter}
          >
            {busy ? "Working…" : "Write my cover letter"}
          </button>
          <p className="apply-hint">
            You see the letter before you apply. Untick it to apply without one.
          </p>
        </>
      ) : (
        <>
          {withheld ? (
            <p>We cannot open the answers saved for this application right now. Try again later.</p>
          ) : null}
          {!href ? (
            <p>
              We do not have a safe link to this application page. Find the job on the employer's
              site.
            </p>
          ) : null}
          {otherBlockers.length > 0 ? (
            <ul aria-label="Why you cannot apply yet" aria-live="polite">
              {otherBlockers.map((blocker) => (
                <li key={blocker}>{blocker}</li>
              ))}
            </ul>
          ) : null}
          {!resumeShown ? (
            <p className="apply-hint">
              You can apply once your tailored resume is shown above, or pick your own resume.
            </p>
          ) : null}
          {step === "questions" && application ? (
            <OpenQuestions
              key={application.id}
              fields={openQuestions}
              idPrefix={openQuestionsId}
              headingRef={questionsHeading}
              disabled={busy || letterPending}
              canSubmit={!applyDisabled}
              submitLabel={busy ? "Working…" : "Save and apply"}
              drafts={drafts}
              onDraftsChange={(next) => {
                keepQuestionDrafts(application.id, next);
                setDrafts(next);
              }}
              onSubmit={(answers) => pressApply({ answers })}
            >
              {applyHint}
            </OpenQuestions>
          ) : (
            <>
              <button
                ref={mainButton}
                type="button"
                className="apply-main"
                disabled={applyDisabled}
                onClick={() => pressApply()}
              >
                {busy ? "Working…" : basicsLoading ? "Checking your profile…" : "Apply"}
              </button>
              {applyHint}
            </>
          )}
        </>
      )}
    </>
  );

  const expiredCard = (
    <>
      <h3 id={headingId} tabIndex={-1}>
        Your tailored resume timed out
      </h3>
      <p>
        We delete it after {GENERATED_RESUME_LIFETIME_MINUTES} minutes to protect your information.
      </p>
      {approvalExpired ? (
        <p>If you already submitted this application, do not apply again.</p>
      ) : null}
      {letterTickBox}
      {tailorButton}
      <button
        type="button"
        className="secondary-button apply-main"
        disabled={busy}
        onClick={() => {
          setNotice(undefined);
          setPicked("own");
        }}
      >
        Use my own resume
      </button>
    </>
  );

  const withoutExtension = () => {
    const press = extensionAsk ?? {};
    rememberApplyWithoutExtension();
    setExtensionAsk(undefined);
    apply(press);
  };
  const notNow = (
    <button type="button" className="link-button" onClick={() => setExtensionAsk(undefined)}>
      Not now
    </button>
  );
  const extensionCard = phone ? (
    <>
      <h3 id={headingId} tabIndex={-1}>
        We fill in forms on a computer
      </h3>
      <p>
        In Chrome on a computer, our extension fills in the employer's form for you. On this phone
        you fill it in yourself.
      </p>
      <button type="button" className="apply-main" onClick={withoutExtension}>
        Apply on this phone
      </button>
      <p className="apply-links">{notNow}</p>
    </>
  ) : (
    <>
      <h3 id={headingId} tabIndex={-1}>
        Add the extension once
      </h3>
      <p>It fills in the employer's form for you. Without it you copy everything by hand.</p>
      <a
        className="button-link apply-main"
        href={extensionInstallUrl()}
        target="_blank"
        rel="noopener noreferrer"
        onClick={() => setInstallOpened(true)}
      >
        Get the Chrome extension<span className="visually-hidden"> (opens in a new tab)</span>
      </a>
      {installOpened ? (
        <p role="status">
          When you have added it, reload this page and press Apply.
          {Object.values(drafts).some((draft) => draft.trim())
            ? " Reloading clears the answers you typed here."
            : ""}
        </p>
      ) : null}
      <p className="apply-links">
        <button type="button" className="link-button" onClick={withoutExtension}>
          Apply without it
        </button>
        {notNow}
      </p>
    </>
  );

  const updateCard = (
    <>
      <h3 id={headingId} tabIndex={-1}>
        Your profile changed
      </h3>
      <p>
        You changed {changedAnswers.length === 1 ? "this answer" : "these answers"} after you
        approved this application.
      </p>
      <ChangedAnswers changes={changedAnswers} />
      <button
        type="button"
        className="apply-main"
        disabled={busy || !href}
        onClick={() => updateAndApply(changedAnswers, { ...screening.current })}
      >
        {busy ? "Working…" : "Update and apply"}
      </button>
      <p className="apply-hint">
        This replaces your earlier approval with one for the new answers. It opens the employer's
        page. You confirm sensitive answers and the final submit there.
      </p>
      <p className="apply-links">
        <button
          type="button"
          className="link-button"
          disabled={busy}
          onClick={() => setSettledApproval(approvalKey(packet?.packetHash, screening.current))}
        >
          I already used the earlier answers
        </button>
      </p>
    </>
  );

  return (
    <>
      <section
        ref={card}
        aria-label={stage === "checking" || stage === "lost" ? "Apply to this job" : undefined}
        aria-labelledby={
          stage === "checking" || stage === "lost" || (!choosing && stage !== "update")
            ? undefined
            : headingId
        }
        className="apply-flow"
        tabIndex={-1}
      >
        {requireBasics ? (
          <ApplicationBasicsDialog
            basics={basics}
            open={basicsOpen}
            onClose={() => setBasicsOpen(false)}
          />
        ) : null}
        {application && outcomeClosed && stage !== "checking" && stage !== "lost" ? (
          <ApplyPanel
            key={application.id}
            application={application}
            closed
            onRecordSubmission={({ outcome }) => recordSubmission(outcome)}
          />
        ) : null}
        {stage === "checking" ? (
          <p role="status">Checking for an existing application…</p>
        ) : stage === "lost" ? (
          <>
            <p role="alert">
              This application could not be opened. Check your account and try again.
            </p>
            <button
              type="button"
              className="secondary-button"
              onClick={() => setLookupAttempt((current) => current + 1)}
            >
              Reload application
            </button>
          </>
        ) : stage === "extension" ? (
          extensionCard
        ) : stage === "expired" ? (
          expiredCard
        ) : choosing ? (
          chooseCard
        ) : stage === "update" ? (
          updateCard
        ) : application && inFlight && !awaitingOutcome ? (
          <>
            <h3 tabIndex={-1}>We are waiting for your application</h3>
            <p role="status">
              This application is between steps and cannot be recorded yet. This clears by itself
              within about 15 minutes. Then you can say what happened or start over.
            </p>
            <button
              type="button"
              className="secondary-button"
              onClick={() => void refresh(application.id)}
            >
              Check again
            </button>
          </>
        ) : application && !outcomeClosed && (approvedReady || awaitingOutcome) ? (
          <ApplyPanel
            application={application}
            applyUrl={applyUrl}
            handoff={handoff}
            checkingOutcome={checkingOutcome}
            resumeFileName={
              severalResumes
                ? ownResumes?.find((item) => item.id === packetResumeDocument(packet))?.fileName
                : undefined
            }
            {...(fetchImplementation ? { fetchImplementation } : {})}
            onRecordSubmission={({ outcome, observation }) =>
              recordSubmission(outcome, observation)
            }
            onStartOver={() =>
              run(async () => {
                await ensureEditable(application);
              })
            }
          />
        ) : application && terminal ? (
          <ApplicationReviewPanel
            application={application}
            actions={{ onProvideEntry: () => undefined }}
            acknowledged={NONE_ACKNOWLEDGED}
            onToggle={() => undefined}
          />
        ) : application && jobGone && !outcomeClosed ? (
          <>
            <h3 tabIndex={-1}>Not marked as submitted</h3>
            <p role="status">
              You can remove it from <Link href="/jobs?view=applications">your applications</Link>.
            </p>
          </>
        ) : null}
        {notice ? <p role="status">{notice}</p> : null}
      </section>
      {href &&
      !withheld &&
      !busy &&
      (stage === "choose" || stage === "expired" || stage === "update") ? (
        <ApplyBar card={card} jobTitle={jobTitle} />
      ) : null}
    </>
  );
}
