"use client";

import {
  type Application,
  type ApplicationPacketPreparation,
  COVER_LETTER_DISCLOSURE_VERSION,
  type PrepareApplicationPacketRequest,
} from "@ai-job-apply/api-contracts";
import { validateApplication } from "@ai-job-apply/api-contracts/browser-validators";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { materialDeadline } from "../lib/application-material-lifetime";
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
  applyPlan,
  GENERATION_POLL_LIMIT_MS,
  type GenerationView,
  generationView,
  packetCarries,
  packetResumeSource,
  resumeToKeep,
} from "../lib/apply-flow";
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
import { dropUploadedResume } from "../lib/uploaded-resume-cache";
import { ApplicationBasicsDialog } from "./application-basics-gate";
import {
  ApplicationPreparationProgress,
  CoverLetterAlreadyRunning,
} from "./application-preparation-progress";
import { type ApplicationReviewActions, ApplicationReviewPanel } from "./application-review-panel";
import {
  acknowledgementsForApply,
  applyBlockers,
  canApply,
  explicitReviewFields,
  hasBlankProfileHistory,
  needsInputCopy,
  reviewGroups,
} from "./application-review-state";
import { ApplyPanel, type ExtensionHandoffState, safeApplyUrl } from "./apply-panel";
import { CoverLetterSection, GeneratedResumePanel, useTicker } from "./generated-resume-panel";
import type { ManualFormObservation } from "./manual-form-confirmation";
import { OpenQuestions, openQuestionInputId } from "./open-questions";
import {
  type SavedApplicationAnswerSelection,
  SavedApplicationAnswers,
} from "./saved-application-answers";
import { useApplicationBasics } from "./use-application-basics";
import { useMaterialExpiry } from "./use-material-expiry";

type Entries = Readonly<Record<string, string | number | boolean>>;
const coverLetterUiEnabled = process.env.NEXT_PUBLIC_COVER_LETTER_PREPARATION_UI === "enabled";
const savedAnswersUiEnabled =
  process.env.NEXT_PUBLIC_APPLICATION_SAVED_ANSWER_SELECTION_UI === "enabled";
const nativeMaterialsUiEnabled = () => process.env.NEXT_PUBLIC_NATIVE_MATERIAL_UI === "enabled";

/** Back from the employer's page: how long, and how often, to ask whether it was recorded. */
const RETURN_CHECK_MS = 6_000;
const RETURN_CHECK_EVERY_MS = 1_500;

const GENERATION_UNAVAILABLE_COPY =
  "Resume generation is not available right now. You can still apply with your uploaded resume.";

/**
 * One job's apply flow, in the order a candidate thinks about it: read the position, then either
 * Generate a resume (a loading step that resolves by itself to ready, failed or expired) or apply
 * directly, then Apply. Apply opens the employer's page and arms the extension with the exact
 * resume to use: the valid generated PDF, otherwise the candidate's own uploaded resume. Nothing is
 * submitted here or by the extension; the candidate confirms the final submit on the employer page.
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
  /** Holds Apply back until the Profile has the basics every application asks. */
  requireBasics?: boolean;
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
      {...(onApplied ? { onApplied } : {})}
      {...(fetchImplementation ? { fetchImplementation } : {})}
    />
  );
}

/** Whether the packet holds a generated cover letter that has not reached its fixed expiry. */
function carriesLiveLetter(application: Application): boolean {
  const letter = application.currentPacket?.temporaryMaterials?.find(
    (item) => item.kind === "cover_letter",
  );
  return letter !== undefined && Date.now() < materialDeadline(letter);
}

/** Whether the popup about an unfinished Profile already opened by itself since the page loaded. */
let basicsAnnounced = false;
export function resetBasicsAnnouncement(): void {
  basicsAnnounced = false;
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
  onApplied,
}: Parameters<typeof ApplicationsWorkspace>[0]) {
  const headingId = useId();
  const basics = useApplicationBasics(requireBasics);
  const basicsBlocked = requireBasics && (basics.status !== "ready" || basics.missing.length > 0);
  // The popup opens by itself once per visit, not on every job looked at, and always on Apply.
  const [basicsOpen, setBasicsOpen] = useState(false);
  useEffect(() => {
    if (!requireBasics || basics.status === "loading") return;
    if (!basicsBlocked) {
      basicsAnnounced = false;
      setBasicsOpen(false);
    } else if (!basicsAnnounced) {
      basicsAnnounced = true;
      setBasicsOpen(true);
    }
  }, [requireBasics, basics.status, basicsBlocked]);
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
  const [entries, setEntries] = useState<Entries>({});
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
  const [acknowledged, setAcknowledged] = useState<ReadonlySet<string>>(new Set());
  const [shownResumeHash, setShownResumeHash] = useState<string>();
  const [pollExpired, setPollExpired] = useState(false);
  // The hand-off belongs to one packet: it is ignored for any other, with no reset race.
  const [handoffState, setHandoffState] = useState<{
    packetHash: string;
    state: ExtensionHandoffState;
  }>();
  // The packet the candidate just applied with: its outcome prompt opens by itself.
  const [appliedPacketHash, setAppliedPacketHash] = useState<string>();
  /** The candidate is away, or just back and the platform is being asked what was recorded. */
  const [checkingOutcome, setCheckingOutcome] = useState(false);
  const handoffPacket = useRef<string | undefined>(undefined);
  const prepareIntent = useRef<{ signature: string; key: string } | undefined>(undefined);
  const reconciliationIntent = useRef<{ signature: string; body: unknown } | undefined>(undefined);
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
      : { phase: "none" };
  const material = packet?.temporaryMaterials?.find((item) => item.kind === "tailored_resume");
  // Flips the page at the fixed expiry even when it is idle in a background tab.
  useMaterialExpiry(material ? materialDeadline(material) : undefined);
  const baseView = generationView(application, nativeMaterials, Date.now());
  const view: GenerationView =
    baseView.kind === "preparing" && pollExpired
      ? { kind: "failed", code: "generation_timed_out" }
      : baseView;
  const clock = useTicker(
    view.kind === "preparing" || view.kind === "ready",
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
  // When the last open question is saved its form goes away, so focus moves on to Apply.
  const applyButton = useRef<HTMLButtonElement>(null);
  const hadOpenQuestions = useRef(false);
  useEffect(() => {
    const open = openQuestions.length > 0;
    if (hadOpenQuestions.current && !open && document.activeElement === document.body)
      applyButton.current?.focus();
    hadOpenQuestions.current = open;
  }, [openQuestions.length]);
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
      setNotice(!failed && carriesLiveLetter(current) ? "Your cover letter is ready." : undefined);
    },
    [acceptApplication],
  );
  const openedId = application?.id;
  const preparationMissing = useCallback(() => {
    if (openedId) forgetPendingCoverLetter(openedId);
    setPreparation(undefined);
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
    const leave = () => {
      withdrawTransfer();
      setHandoffState(undefined);
      // The candidate's own resume, held for the comparison view, goes with everything else.
      dropUploadedResume();
    };
    try {
      channel = new BroadcastChannel(NATIVE_MATERIAL_SIGN_OUT_CHANNEL);
      channel.onmessage = (event: MessageEvent<unknown>) => {
        if (event.data === "withdraw") leave();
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
        leave();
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
    setAcknowledged(new Set());
    // The same file under a new packet (a cover letter was added) has already been seen.
    setShownResumeHash((shown) => (shown === packet?.artifactHashes.resume ? shown : undefined));
    // Only a hand-off for another packet is withdrawn; the current packet's own is kept.
    if (handoffPacket.current !== undefined && handoffPacket.current !== packet?.packetHash) {
      handoffPacket.current = undefined;
      withdrawTransfer();
    }
  }, [packet?.id, packet?.packetHash]);

  useEffect(() => {
    if (application?.packetAvailability === "withheld") setEntries({});
  }, [application?.packetAvailability]);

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
        // A letter requested before this page was loaded is followed again, with no click.
        const pending = pendingCoverLetter(opened.id);
        if (pending && carriesLiveLetter(opened)) forgetPendingCoverLetter(opened.id);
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
      answers?: Entries;
      includeCoverLetter?: boolean;
      /** This is the one repeat for an application that had changed since the page read it. */
      repeated?: boolean;
      selected?: SavedApplicationAnswerSelection;
    },
  ): Promise<Application | undefined> {
    // A withheld packet grants no authority to reuse answers kept in this workspace's memory.
    const answers = current.packetAvailability === "withheld" ? {} : (settings.answers ?? entries);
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
    const userEntries = Object.entries({ ...previousEntries, ...answers, ...screening.current })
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
    const signature = JSON.stringify([
      current.id,
      current.revision,
      settings.resume,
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
          generationView(latest.application, nativeMaterials, Date.now()).kind !== "preparing"
        )
          return prepare(await ensureEditable(latest.application), { ...settings, repeated: true });
      }
    }
    return settle(result.ok ? { ok: true, application: result.application } : result, current.id);
  }

  async function run(action: () => Promise<void>) {
    if (starting.current) return;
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

  function generate(withCoverLetter = false) {
    void run(async () => {
      if (withCoverLetter) reportFailure.current = setCoverLetterNotice;
      let current = await ensureApplication();
      current = await ensureEditable(current);
      const next = await prepare(current, {
        resume: "generate",
        includeCoverLetter: withCoverLetter && Boolean(coverLetterPreparationEnabled),
      });
      if (
        next &&
        generationView(next, nativeMaterials, Date.now()).kind === "idle" &&
        nativeMaterials
      )
        setNotice(GENERATION_UNAVAILABLE_COPY);
      setPollExpired(false);
    });
  }

  /** The resume the Apply button will use, shown beside it so the choice is never hidden. */
  const plan = applyPlan(application, view, screening.current);
  const resumeShown =
    plan.resume === "uploaded" ||
    (packet?.artifactHashes.resume !== undefined &&
      shownResumeHash === packet.artifactHashes.resume);
  const applyDisabled =
    busy ||
    checking ||
    !href ||
    blockers.length > 0 ||
    !resumeShown ||
    (application?.status !== undefined &&
      !["preparing", "review_required", "approved"].includes(application.status)) ||
    application?.packetAvailability === "withheld" ||
    letterPending;

  function apply(forceUploaded = false) {
    // Nothing starts until the Profile holds the basics every application asks.
    if (basicsBlocked) {
      setBasicsOpen(true);
      return;
    }
    // A second click while one is running must not open another employer tab.
    if (starting.current) return;
    const displayedHash = packet?.packetHash;
    // The extension's side panel opens beside the employer page, in the turn of this click. This
    // must come before window.open: opening a window uses up the click's permission to open a
    // panel (Chrome then refuses it: "may only be called in response to a user gesture").
    if (href) requestExtensionPanel(nativeExtensionId(), nativeExtensionMessenger());
    // Open the employer page now, on the candidate's click, so no popup blocker applies; it is
    // pointed at the page only after the application is ready. The link back to this page is
    // severed first, and it carries no data.
    let employerTab: Window | null = null;
    try {
      employerTab = href ? window.open("", "_blank") : null;
      if (employerTab) employerTab.opener = null;
    } catch {
      employerTab = null;
    }
    void run(async () => {
      try {
        let current = await ensureApplication();
        const chosen = forceUploaded
          ? {
              resume: "uploaded" as const,
              needsNewPacket:
                packetResumeSource(current.currentPacket) !== "uploaded" ||
                !packetCarries(current.currentPacket, screening.current),
            }
          : applyPlan(
              current,
              generationView(current, nativeMaterials, Date.now()),
              screening.current,
            );
        if (chosen.needsNewPacket) {
          current = await ensureEditable(current);
          const next = await prepare(current, { resume: "uploaded" });
          if (!next) throw new Error("Preparation started");
          current = next;
        }
        current = await approveForApply(current, displayedHash, chosen.resume);
        setAppliedPacketHash(current.currentPacket?.packetHash);
        if (href && employerTab && !employerTab.closed) employerTab.location.replace(href);
        employerTab = null;
        await startHandoff(current, chosen.resume);
      } finally {
        if (employerTab && !employerTab.closed) employerTab.close();
      }
    });
  }

  /** Apply is the approval of the exact packet shown. The server still binds it to that packet. */
  async function approveForApply(
    current: Application,
    displayedHash: string | undefined,
    resume: "generated" | "uploaded",
  ): Promise<Application> {
    let next = current;
    if (next.status === "approved" && next.currentAction === "re_review")
      next = await ensureEditable(next);
    if (next.status === "review_required") {
      const nextGroups = reviewGroups(next);
      // Checks and the resume preview belong to the packet the candidate was shown. A packet that
      // was rebuilt during this click inherits none of them.
      const rebuilt = next.currentPacket?.packetHash !== displayedHash;
      const confirmed: ReadonlySet<string> = new Set(
        explicitReviewFields(nextGroups).map((field) => field.fieldKey),
      );
      if (!canApply(nextGroups, confirmed) || (rebuilt && resume === "generated")) {
        setNotice(
          rebuilt
            ? "Your answers were updated. Check the resume shown above, then press Apply."
            : "Some answers are still missing. Complete your profile, then press Apply.",
        );
        throw new Error("Needs input");
      }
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
    if (next.status !== "approved" || next.currentAction !== "ready_to_submit") {
      setNotice("That action is not available in the current state.");
      throw new Error("Not approved");
    }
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
      settleHandoff({ phase: "unavailable" });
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
      setNotice("That action is not available in the current state.");
      throw new Error("No open attempt");
    }
    const settled = await reconcile(current, attempt.id, outcome);
    // Nothing reached the employer, so go back to preparing and let the candidate apply again.
    if (outcome === "not_submitted" && settled.status === "approved")
      await ensureEditable(settled).catch(() => undefined);
  }

  /** Saves the candidate's answers together in one packet update. */
  async function provideEntries(current: Application, values: Entries) {
    const next = { ...entries, ...values };
    setEntries(next);
    const editable = await ensureEditable(current);
    await prepare(editable, {
      resume: resumeToKeep(editable.currentPacket, nativeMaterials, Date.now()),
      answers: next,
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
    hasBlankProfileHistory(application)
      ? application.currentPacket?.packetHash
      : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per packet; `application` is read at that moment.
  useEffect(() => {
    if (!application || !refillPacketHash || historyRefill.current === refillPacketHash) return;
    historyRefill.current = refillPacketHash;
    void run(() => provideEntries(application, {}));
  }, [refillPacketHash]);

  const actions: ApplicationReviewActions | undefined = application
    ? {
        async onProvideEntry({ fieldKey, value }) {
          await provideEntries(application, { [fieldKey]: value });
        },
      }
    : undefined;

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

  // Once the submission is logged this step keeps one word and nothing else, unless the caller
  // shows the submitted state itself.
  if (application?.status === "applied")
    return onApplied ? null : (
      <p role="status" className="apply-submitted">
        Submitted
      </p>
    );

  return (
    <section aria-labelledby={headingId} className="apply-flow">
      <h2 id={headingId} className="visually-hidden">
        Apply to this job
      </h2>
      {requireBasics ? (
        <ApplicationBasicsDialog
          basics={basics}
          open={basicsOpen}
          onClose={() => setBasicsOpen(false)}
        />
      ) : null}
      {checking && !application ? (
        <p role="status">Checking for an existing application...</p>
      ) : lookupFailed ? (
        <>
          <p role="alert">
            This application could not be opened. Check your account and try again.
          </p>
          <button type="button" onClick={() => setLookupAttempt((current) => current + 1)}>
            Reload application
          </button>
        </>
      ) : (
        <>
          {!terminal && !inFlight && !approvedReady ? (
            <>
              {/* A cover letter being written never hides the resume: only the letter's own
                  section shows its progress, and the resume's actions wait for it. */}
              <GeneratedResumePanel
                application={application}
                view={view}
                nativeMaterials={nativeMaterials}
                nowMs={clock}
                busy={busy || letterPending}
                updating={busy}
                fileName={application ? resumeFileNameFor(application) : ""}
                onGenerate={() => generate()}
                onApplyWithUploaded={() => apply(true)}
                onPreviewShown={setShownResumeHash}
                onReload={async () => {
                  if (application) await refresh(application.id);
                }}
                {...(fetchImplementation ? { fetchImplementation } : {})}
              />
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
                    setCoverLetterNotice("The cover letter did not arrive. Generate it again.");
                  }}
                  {...(fetchImplementation ? { fetchImplementation } : {})}
                />
              ) : (
                <CoverLetterSection
                  key={`${application?.id}:${packet?.id}:${packet?.packetHash}`}
                  application={application}
                  enabled={Boolean(coverLetterPreparationEnabled)}
                  busy={busy || checking}
                  waitingForResume={view.kind === "preparing"}
                  onGenerate={() => {
                    setCoverLetterNotice(undefined);
                    generate(true);
                  }}
                  {...(fetchImplementation ? { fetchImplementation } : {})}
                />
              )}
              {!letterPending && coverLetterNotice ? <p role="alert">{coverLetterNotice}</p> : null}
              {application &&
              !letterPending &&
              savedAnswerSelectionEnabled &&
              application.status === "review_required" ? (
                <SavedApplicationAnswers
                  key={`${application.id}:${application.revision}`}
                  application={application}
                  {...(fetchImplementation ? { fetchImplementation } : {})}
                  onPrepare={async (selection) => {
                    await run(async () => {
                      await prepare(application, {
                        resume: resumeToKeep(
                          application.currentPacket,
                          nativeMaterials,
                          Date.now(),
                        ),
                        selected: selection,
                      });
                    });
                  }}
                />
              ) : null}
              <section aria-label="Apply" className="apply-action">
                <p>
                  {plan.resume === "generated"
                    ? "Apply will use your generated resume (PDF), exactly as shown above."
                    : view.kind === "preparing"
                      ? "Apply now uses your own uploaded resume. To use the generated one, wait for it to finish."
                      : "Apply will use your own uploaded resume, unchanged."}{" "}
                  It opens the employer's page. You confirm sensitive answers and the final submit
                  there.
                </p>
                {!href ? (
                  <p>
                    We do not have a safe link to this application page. Find the job on the
                    employer's site.
                  </p>
                ) : null}
                {blockers.length > 0 ? (
                  <ul aria-label="Why you cannot apply yet" aria-live="polite">
                    {blockers.map((blocker) => (
                      <li key={blocker}>
                        {blocker}
                        {openQuestions.length > 0 &&
                        blocker === needsInputCopy(openQuestions.length) ? (
                          <>
                            {" "}
                            <button
                              type="button"
                              className="link-action"
                              onClick={() =>
                                document
                                  .getElementById(openQuestionInputId(openQuestionsId, 0))
                                  ?.focus()
                              }
                            >
                              {openQuestions.length === 1
                                ? "Answer the open question"
                                : `Answer the ${openQuestions.length} open questions`}
                            </button>
                          </>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {application && openQuestions.length > 0 ? (
                  <OpenQuestions
                    key={`${application.id}:${packet?.packetHash ?? ""}`}
                    fields={openQuestions}
                    idPrefix={openQuestionsId}
                    disabled={busy || letterPending}
                    onSave={(values) => run(() => provideEntries(application, values))}
                  />
                ) : null}
                <button
                  ref={applyButton}
                  type="button"
                  className="primary-action"
                  disabled={applyDisabled}
                  onClick={() => apply()}
                >
                  {busy ? "Working..." : "Apply"}
                </button>
              </section>
            </>
          ) : null}
          {application && inFlight && !awaitingOutcome ? (
            <section aria-label="Apply" className="apply-action">
              <p role="status">
                This application is between steps and cannot be recorded yet. This clears by itself
                within about 15 minutes. Then you can say what happened or start over.
              </p>
              <button type="button" onClick={() => void refresh(application.id)}>
                Check again
              </button>
            </section>
          ) : null}
          {approvedReady && !packetCarries(packet, screening.current) ? (
            <p role="status">
              Your Profile has answers this application was approved without, such as your desired
              salary, so the employer's form will not get them. Choose Start over, then press Apply.
            </p>
          ) : null}
          {application && (approvedReady || awaitingOutcome) ? (
            <ApplyPanel
              application={application}
              applyUrl={applyUrl}
              handoff={handoff}
              promptOutcome={
                runUnreported ||
                (appliedPacketHash !== undefined && appliedPacketHash === packet?.packetHash)
              }
              checkingOutcome={checkingOutcome}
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
          ) : null}
          {application && terminal ? (
            <ApplicationReviewPanel
              application={application}
              actions={
                actions ?? {
                  onProvideEntry: () => undefined,
                }
              }
              acknowledged={acknowledged}
              onToggle={() => undefined}
            />
          ) : null}
        </>
      )}
      {notice ? <p role="status">{notice}</p> : null}
    </section>
  );
}
