import {
  validateApplication,
  validateApplicationExecutionProof,
  validateCanonicalJobDetail,
} from "@ai-job-apply/api-contracts/browser-validators";
import { extractGenericForm } from "@ai-job-apply/ats-sdk/extract";
import {
  employerPageForSource,
  parseObservedApplicationForm,
} from "@ai-job-apply/ats-sdk/observed-form";
import { actionErrorCause, safeActionErrorMessage } from "../lib/action-error";
import {
  type ApprovedHandoff,
  HANDOFF_FAILURE,
  parseHandoffLink,
  plainHttpsUrl,
  readApprovedHandoff,
  readJson,
} from "../lib/application-handoff";
import {
  capabilityForPage,
  DEFAULT_DARK_DETECTOR_POLICY_REVISION,
  extensionDetectorActivationPolicy,
} from "../lib/capability-policy";
import { extensionConfiguration } from "../lib/config";
import {
  cancelContribution,
  fileContributionAppeal,
  getContributionHistory,
  getContributionStatus,
  getOwnerTrustStatus,
  withdrawContribution,
} from "../lib/contribution-owner-api";
import {
  CONTRIBUTION_RECEIPTS_KEY,
  type ContributionReceipt,
  mergeContributionHistory,
  parseContributionReceipts,
  receiptFromContribution,
  receiptsForIdentity,
  updateContributionStatus,
  updateTrustStatus,
  upsertContributionReceipt,
} from "../lib/contribution-receipts";
import { detectPublicJob, isEmployerPage, isShareableWebsite } from "../lib/detectors";
import { DevelopmentContributionRuntime } from "../lib/development-contributions";
import { isFillProgressMessage } from "../lib/fill-progress";
import type { CaptureField, SanitizedJobCapture } from "../lib/job-capture";
import { prepareContribution, sendJobIntent } from "../lib/job-intent-api";
import { parseExtensionMessage } from "../lib/messages";
import { isNarrativeAnswerMessage } from "../lib/narrative-answer-protocol";
import { installNativeTransferBackground } from "../lib/native-transfer-background";
import { captureCurrentPublicJobPage } from "../lib/page-inspection";
import {
  createPendingIntent,
  deferPendingIntent,
  dueForDispatch,
  fenceMismatchedIntent,
  MAXIMUM_QUEUE_ITEMS,
  PENDING_QUEUE_KEY,
  type PendingJobIntent,
  restartStoppedIntent,
  retainUnexpiredIntents,
  settleDispatch,
} from "../lib/pending-queue";
import {
  authenticatedApiSession,
  authenticationStatus,
  login,
  logout,
  refresh,
} from "../lib/protocol";
import { applicationExecutionRegistry } from "../lib/providers";
import {
  type NamedContributionReceipt,
  nameReceipts,
  parseSharedJobNames,
  rememberSharedJobName,
  SHARED_JOB_NAMES_KEY,
  type SharedJobName,
} from "../lib/shared-job-names";
import { type IconClick, notifyReading, registerSidePanel, takeIconClick } from "../lib/side-panel";
import {
  CONTRIBUTION_CAPABILITY_POLICY_CACHE_KEY,
  ExtensionContributionPolicyRuntime,
  fetchSignedContributionCapabilityPolicy,
  type SignedExtensionContributionCapabilityPolicy,
} from "../lib/signed-capability-policy";
import { isStepChoiceMessage } from "../lib/step-choices";
import { restrictExtensionStorageToTrustedContexts } from "../lib/storage-boundary";
import { installSubmissionWatch } from "../lib/submission-watch";
import { captureWebsiteJobPage } from "../lib/website-page-inspection";

const LAST_CAPTURE_KEY = "d2LastJobCaptureV1";
const RETRY_ALARM = "d2PendingJobIntentRetry";
let identityGeneration = 0;
let handoffGeneration = 0;
let handoffPending: AbortController | undefined;
let handoffTimer: ReturnType<typeof setTimeout> | undefined;
let handoffContext:
  | {
      snapshotId: string;
      reviewLink: string;
      tabId: number;
      tabUrl: string;
      identityFence: string;
      binding: Pick<ApprovedHandoff, "revision" | "packetHash" | "approvalId" | "deadline">;
    }
  | undefined;
function clearHandoff() {
  handoffGeneration++;
  handoffPending?.abort();
  handoffPending = undefined;
  clearTimeout(handoffTimer);
  handoffContext = undefined;
}

async function captureApplicationForm(reviewLink: string, generation: number) {
  const origin = extensionConfiguration.applicationHandoffWebOrigin;
  const apiOrigin = extensionConfiguration.apiOrigin;
  const link = origin && parseHandoffLink(reviewLink, origin);
  if (!link || !apiOrigin || handoffPending) throw new Error(HANDOFF_FAILURE);
  clearHandoff();
  const fence = handoffGeneration;
  const controller = new AbortController();
  handoffPending = controller;
  const timeout = setTimeout(() => controller.abort(), 30_000);
  try {
    assertIdentityGeneration(generation);
    const tab = await activeBrowserTab();
    const tabUrl = tab?.url && plainHttpsUrl(tab.url);
    if (tab?.id === undefined || !tabUrl) throw new Error(HANDOFF_FAILURE);
    const session = await authenticatedApiSession();
    const readApplication = () =>
      readJson(
        new URL(`/v1/applications/${link.applicationId}`, apiOrigin),
        session.accessToken,
        controller.signal,
      );
    const application = await readApplication();
    if (
      !validateApplication(application) ||
      application.id !== link.applicationId ||
      application.canonicalJobId !== link.jobId ||
      !["preparing", "review_required", "approved"].includes(application.status) ||
      application.attempts.some((attempt) =>
        ["started", "dispatched", "ambiguous"].includes(attempt.status),
      )
    )
      throw new Error(HANDOFF_FAILURE);
    const job = await readJson(
      new URL(`/v1/jobs/${link.jobId}`, apiOrigin),
      session.accessToken,
      controller.signal,
    );
    if (
      !validateCanonicalJobDetail(job) ||
      job.id !== link.jobId ||
      Date.parse(job.expiresAt) <= Date.now() ||
      (job.validThrough && Date.parse(job.validThrough) <= Date.now()) ||
      !job.sources.some((source) => employerPageForSource(source.canonicalUrl, tabUrl))
    )
      throw new Error(HANDOFF_FAILURE);
    const destination = job.sources
      .map((source) => employerPageForSource(source.canonicalUrl, tabUrl))
      .find(Boolean);
    const capturedAt = Date.now();
    const executions = await Promise.race([
      chrome.scripting.executeScript({ func: extractGenericForm, target: { tabId: tab.id } }),
      new Promise<never>((_, reject) => {
        controller.signal.addEventListener("abort", () => reject(new Error(HANDOFF_FAILURE)), {
          once: true,
        });
        if (controller.signal.aborted) reject(new Error(HANDOFF_FAILURE));
      }),
    ]);
    if (executions.length !== 1 || !executions[0]?.result) throw new Error(HANDOFF_FAILURE);
    const current = await readApplication();
    const currentTab = await activeBrowserTab();
    const identity = await authenticatedApiSession({ refreshIfNeeded: false });
    assertIdentityGeneration(generation);
    if (
      controller.signal.aborted ||
      fence !== handoffGeneration ||
      !validateApplication(current) ||
      current.id !== application.id ||
      current.canonicalJobId !== application.canonicalJobId ||
      current.revision !== application.revision ||
      currentTab?.id !== tab.id ||
      currentTab.url !== tab.url ||
      identity.identityFence !== session.identityFence
    )
      throw new Error(HANDOFF_FAILURE);
    const text = JSON.stringify({
      schema: "application-observed-form.v1",
      applicationId: application.id,
      jobId: job.id,
      destination,
      capturedAt,
      form: executions[0].result,
    });
    if (!parseObservedApplicationForm(text, Date.now())) throw new Error(HANDOFF_FAILURE);
    return { ok: true, observedForm: text };
  } catch {
    throw new Error(HANDOFF_FAILURE);
  } finally {
    clearTimeout(timeout);
    if (fence === handoffGeneration) clearHandoff();
  }
}

async function applicationHandoff(
  message: Extract<
    import("../lib/messages").ExtensionMessage,
    { action: "application_handoff_read" | "application_handoff_copy" }
  >,
  generation: number,
) {
  const origin = extensionConfiguration.applicationHandoffWebOrigin;
  const apiOrigin = extensionConfiguration.apiOrigin;
  if (!origin || !apiOrigin || handoffPending) throw new Error(HANDOFF_FAILURE);
  const prior = message.action === "application_handoff_copy" ? handoffContext : undefined;
  if (
    message.action === "application_handoff_copy" &&
    (!prior || prior.snapshotId !== message.snapshotId || Date.now() >= prior.binding.deadline)
  )
    throw new Error(HANDOFF_FAILURE);
  const link = parseHandoffLink(
    message.action === "application_handoff_read" ? message.reviewLink : (prior?.reviewLink ?? ""),
    origin,
  );
  if (!link) throw new Error(HANDOFF_FAILURE);
  if (message.action === "application_handoff_read") clearHandoff();
  const handoffFence = handoffGeneration;
  const controller = new AbortController();
  handoffPending = controller;
  try {
    assertIdentityGeneration(generation);
    const tab = await activeBrowserTab();
    if (
      tab?.id === undefined ||
      !tab.url ||
      (prior && (prior.tabId !== tab.id || prior.tabUrl !== tab.url))
    )
      throw new Error(HANDOFF_FAILURE);
    const session = await authenticatedApiSession();
    if (prior && prior.identityFence !== session.identityFence) throw new Error(HANDOFF_FAILURE);
    const snapshot = await readApprovedHandoff(
      link,
      tab.url,
      apiOrigin,
      session.accessToken,
      controller.signal,
    );
    const current = await activeBrowserTab();
    const identity = await authenticatedApiSession({ refreshIfNeeded: false });
    assertIdentityGeneration(generation);
    if (
      controller.signal.aborted ||
      handoffFence !== handoffGeneration ||
      current?.id !== tab.id ||
      current.url !== tab.url ||
      identity.identityFence !== session.identityFence ||
      Date.now() >= snapshot.deadline
    )
      throw new Error(HANDOFF_FAILURE);
    if (message.action === "application_handoff_copy") {
      if (
        !prior ||
        Date.now() >= prior.binding.deadline ||
        snapshot.revision !== prior.binding.revision ||
        snapshot.packetHash !== prior.binding.packetHash ||
        snapshot.approvalId !== prior.binding.approvalId
      )
        throw new Error(HANDOFF_FAILURE);
      const field = snapshot.fields.find((candidate) => candidate.fieldKey === message.fieldKey);
      if (!field) throw new Error(HANDOFF_FAILURE);
      return { ok: true, value: field.value };
    }
    const snapshotId = crypto.randomUUID();
    handoffContext = {
      snapshotId,
      reviewLink: link.href,
      tabId: tab.id,
      tabUrl: tab.url,
      identityFence: session.identityFence,
      binding: {
        revision: snapshot.revision,
        packetHash: snapshot.packetHash,
        approvalId: snapshot.approvalId,
        deadline: snapshot.deadline,
      },
    };
    handoffTimer = setTimeout(clearHandoff, snapshot.deadline - Date.now());
    return { ok: true, snapshotId, handoff: snapshot };
  } catch {
    if (handoffGeneration === handoffFence) clearHandoff();
    throw new Error(HANDOFF_FAILURE);
  } finally {
    if (handoffPending === controller) handoffPending = undefined;
  }
}
let identityTransition: number | undefined;
/** The signed-in session for one application call, refused while the account is changing. */
async function applicationIdentity(signal: AbortSignal) {
  const generation = identityGeneration;
  assertIdentityGeneration(generation);
  const session = await authenticatedApiSession();
  assertIdentityGeneration(generation);
  if (signal.aborted) throw Error("NativeMaterialTransferUnavailable");
  return session;
}
const submissionWatch =
  extensionConfiguration.applicationExecutionEnabled && extensionConfiguration.apiOrigin
    ? installSubmissionWatch({
        apiOrigin: extensionConfiguration.apiOrigin,
        identity: applicationIdentity,
        onConfirmed: (applicationId) => nativeTransfer?.confirmed(applicationId),
      })
    : undefined;
const nativeTransfer: ReturnType<typeof installNativeTransferBackground> | undefined =
  extensionConfiguration.applicationExecutionEnabled &&
  extensionConfiguration.applicationHandoffWebOrigin &&
  extensionConfiguration.apiOrigin
    ? installNativeTransferBackground({
        webOrigin: extensionConfiguration.applicationHandoffWebOrigin,
        apiOrigin: extensionConfiguration.apiOrigin,
        // Fixture acceptance and accountable live-effect approval remain default dark.
        registry: applicationExecutionRegistry,
        identity: applicationIdentity,
        onHandedOver: (handedOver) => void submissionWatch?.arm(handedOver),
      })
    : undefined;
let localMutationTail: Promise<void> = Promise.resolve();
let pendingDispatch:
  | { generation: number; promise: Promise<ReturnType<typeof summarizeQueue>> }
  | undefined;

function assertIdentityGeneration(generation: number, allowTransition = false): void {
  if (generation !== identityGeneration || (!allowTransition && identityTransition !== undefined)) {
    throw new Error("identity_changed");
  }
}

function queueLocalMutation<T>(operation: () => Promise<T>): Promise<T> {
  const result = localMutationTail.then(async () => {
    await storageBoundaryStartup;
    return operation();
  });
  localMutationTail = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

function withLocalMutation<T>(generation: number, operation: () => Promise<T>): Promise<T> {
  return queueLocalMutation(async () => {
    assertIdentityGeneration(generation);
    const value = await operation();
    assertIdentityGeneration(generation);
    return value;
  });
}

function clearLocalForLogout(): Promise<void> {
  // This fixed barrier is queued at message acceptance, before any await or newer mutation.
  return queueLocalMutation(async () => {
    await chrome.storage.session.remove(LAST_CAPTURE_KEY);
    await chrome.storage.local.set({
      [PENDING_QUEUE_KEY]: [],
      [CONTRIBUTION_RECEIPTS_KEY]: [],
      [SHARED_JOB_NAMES_KEY]: [],
    });
    await chrome.alarms.clear(RETRY_ALARM);
  });
}

const contributionPolicy = extensionConfiguration.developmentContributions
  ? new DevelopmentContributionRuntime(
      extensionDetectorActivationPolicy,
      extensionConfiguration.developmentContributionProviders,
    )
  : new ExtensionContributionPolicyRuntime(
      extensionConfiguration.capabilityPolicyPublicKeys,
      {
        async read() {
          return (await chrome.storage.local.get(CONTRIBUTION_CAPABILITY_POLICY_CACHE_KEY))[
            CONTRIBUTION_CAPABILITY_POLICY_CACHE_KEY
          ];
        },
        async remove() {
          await chrome.storage.local.remove(CONTRIBUTION_CAPABILITY_POLICY_CACHE_KEY);
        },
        async write(envelope: SignedExtensionContributionCapabilityPolicy) {
          await chrome.storage.local.set({
            [CONTRIBUTION_CAPABILITY_POLICY_CACHE_KEY]: envelope,
          });
        },
      },
      async () => {
        if (!extensionConfiguration.apiOrigin) {
          throw new Error("The API origin is not configured");
        }
        return fetchSignedContributionCapabilityPolicy(extensionConfiguration.apiOrigin);
      },
    );

const storageBoundaryStartup = restrictExtensionStorageToTrustedContexts(chrome.storage);
let contributionPolicyStartup = storageBoundaryStartup.then(() => contributionPolicy.start());

interface LastCapture {
  capture: SanitizedJobCapture;
  tabId: number;
  tabUrl: string;
}

type DeliveryReadinessReason =
  | "development_capture_disabled"
  | "api_configuration_required"
  | "identity_configuration_required"
  | "policy_configuration_required"
  | "preview_required"
  | "ready"
  | "retention_configuration_required"
  | "sign_in_required"
  | "signed_policy_disabled"
  | "signed_policy_unavailable";

interface DeliveryReadiness {
  contribution: { ready: boolean; reason: DeliveryReadinessReason };
  privateSave: { ready: boolean; reason: DeliveryReadinessReason };
}

function trustedSender(sender: chrome.runtime.MessageSender): boolean {
  return (
    sender.id === chrome.runtime.id &&
    sender.tab === undefined &&
    typeof sender.url === "string" &&
    sender.url.startsWith(chrome.runtime.getURL(""))
  );
}

function unavailable(reason: DeliveryReadinessReason) {
  return { ready: false, reason } as const;
}

async function activeStoredCapture(): Promise<SanitizedJobCapture | undefined> {
  const tab = await activeBrowserTab();
  const stored = await chrome.storage.session.get(LAST_CAPTURE_KEY);
  const last = stored[LAST_CAPTURE_KEY] as LastCapture | undefined;
  return last && tab?.id === last.tabId && tab.url === last.tabUrl ? last.capture : undefined;
}

async function activeBrowserTab(): Promise<chrome.tabs.Tab | undefined> {
  // A service worker's current window can be detached DevTools. Resolve a browser
  // window explicitly; do not fall back to a previously captured or arbitrary tab.
  try {
    const window = await chrome.windows.getLastFocused({ windowTypes: ["normal", "popup"] });
    if (
      !Number.isInteger(window.id) ||
      window.id === undefined ||
      window.id < 0 ||
      (window.type !== "normal" && window.type !== "popup")
    )
      return undefined;
    const tabs = await chrome.tabs.query({ active: true, windowId: window.id });
    return tabs.length === 1 ? tabs[0] : undefined;
  } catch {
    return undefined;
  }
}

async function deliveryReadiness(
  capture: SanitizedJobCapture | undefined,
): Promise<DeliveryReadiness> {
  const status = await authenticationStatus();
  const baseReason = !status.configured
    ? "identity_configuration_required"
    : !status.authenticated
      ? "sign_in_required"
      : !status.apiConfigured
        ? "api_configuration_required"
        : !extensionConfiguration.pendingRetentionMilliseconds
          ? "retention_configuration_required"
          : undefined;
  if (baseReason) {
    return { contribution: unavailable(baseReason), privateSave: unavailable(baseReason) };
  }

  if (!capture) {
    return {
      contribution: unavailable("preview_required"),
      privateSave: unavailable("preview_required"),
    };
  }
  const privateSave = { ready: true, reason: "ready" } as const;
  if (
    !extensionConfiguration.ugcContributionPolicyVersion ||
    (!extensionConfiguration.developmentContributions &&
      Object.keys(extensionConfiguration.capabilityPolicyPublicKeys).length === 0)
  ) {
    return { contribution: unavailable("policy_configuration_required"), privateSave };
  }
  try {
    await contributionPolicyStartup;
    await contributionPolicy.refreshForReadiness();
  } catch {
    return {
      contribution: unavailable(
        extensionConfiguration.developmentContributions
          ? "development_capture_disabled"
          : "signed_policy_unavailable",
      ),
      privateSave,
    };
  }
  const decision = contributionPolicy.decision(capture, chrome.runtime.getManifest().version);
  if (!decision.allowed) {
    return {
      contribution: unavailable(
        extensionConfiguration.developmentContributions
          ? "development_capture_disabled"
          : ["policy_missing", "policy_expired", "policy_not_yet_valid"].includes(decision.reason)
            ? "signed_policy_unavailable"
            : "signed_policy_disabled",
      ),
      privateSave,
    };
  }
  return { contribution: { ready: true, reason: "ready" }, privateSave };
}

async function readPendingQueue(generation: number): Promise<PendingJobIntent[]> {
  const result = await chrome.storage.local.get(PENDING_QUEUE_KEY);
  assertIdentityGeneration(generation);
  const stored = result[PENDING_QUEUE_KEY];
  const queue = Array.isArray(stored) ? (stored as PendingJobIntent[]) : [];
  const retained = retainUnexpiredIntents(queue);
  if (retained.length !== queue.length) await writePendingQueue(retained, generation);
  return retained;
}

function pendingQueue(generation = identityGeneration): Promise<PendingJobIntent[]> {
  return withLocalMutation(generation, () => readPendingQueue(generation));
}

function updatePendingQueue(
  generation: number,
  update: (queue: PendingJobIntent[]) => PendingJobIntent[],
): Promise<PendingJobIntent[]> {
  return withLocalMutation(generation, async () => {
    const queue = update(await readPendingQueue(generation));
    await writePendingQueue(queue, generation);
    return queue;
  });
}

async function writeLocalRecords(
  key: typeof PENDING_QUEUE_KEY | typeof CONTRIBUTION_RECEIPTS_KEY | typeof SHARED_JOB_NAMES_KEY,
  value: PendingJobIntent[] | ContributionReceipt[] | SharedJobName[],
  generation: number,
): Promise<void> {
  const previous = await chrome.storage.local.get(key);
  assertIdentityGeneration(generation, true);
  await chrome.storage.local.set({ [key]: value });
  if (generation !== identityGeneration) {
    // The lock still excludes newer mutations. Restore the pre-write value before allowing a
    // newer login/clear to proceed, including when that login ultimately cancels.
    if (previous[key] === undefined) await chrome.storage.local.remove(key);
    else await chrome.storage.local.set({ [key]: previous[key] });
    throw new Error("identity_changed");
  }
}

// Raw storage helpers are called only inside the short local mutation lock, never across HTTP.
async function writePendingQueue(queue: PendingJobIntent[], generation: number): Promise<void> {
  await writeLocalRecords(PENDING_QUEUE_KEY, queue, generation);
  const next = queue
    .filter((intent) => intent.state === "pending")
    .filter(
      (intent) =>
        intent.intent === "private_save" ||
        contributionPolicy.decision(intent.capture, chrome.runtime.getManifest().version).allowed,
    )
    .map((intent) => Date.parse(intent.nextAttemptAt))
    .filter(Number.isFinite)
    .sort((left, right) => left - right)[0];
  if (next) {
    chrome.alarms.create(RETRY_ALARM, { when: Math.max(next, Date.now() + 1_000) });
  } else {
    await chrome.alarms.clear(RETRY_ALARM);
  }
}

function summarizeQueue(queue: readonly PendingJobIntent[]) {
  const lastError =
    [...queue].reverse().find((intent) => intent.state === "pending" && intent.lastError)
      ?.lastError ?? [...queue].reverse().find((intent) => intent.lastError)?.lastError;
  return {
    blocked: queue.filter((intent) => intent.state === "blocked").length,
    pending: queue.filter((intent) => intent.state === "pending").length,
    stopped: queue.filter((intent) => intent.state === "terminal").length,
    ...(lastError ? { lastError } : {}),
  };
}

async function readContributionReceipts(generation: number): Promise<ContributionReceipt[]> {
  const stored = (await chrome.storage.local.get(CONTRIBUTION_RECEIPTS_KEY))[
    CONTRIBUTION_RECEIPTS_KEY
  ];
  assertIdentityGeneration(generation);
  const parsed = parseContributionReceipts(stored);
  if (stored !== undefined && (!Array.isArray(stored) || parsed.length !== stored.length)) {
    throw new Error("contribution_history_unavailable");
  }
  return parsed;
}

function contributionReceipts(generation = identityGeneration): Promise<ContributionReceipt[]> {
  return withLocalMutation(generation, () => readContributionReceipts(generation));
}

async function writeContributionReceipts(
  receipts: ContributionReceipt[],
  generation: number,
): Promise<void> {
  await writeLocalRecords(CONTRIBUTION_RECEIPTS_KEY, receipts, generation);
}

async function readSharedJobNames(): Promise<SharedJobName[]> {
  return parseSharedJobNames(
    (await chrome.storage.local.get(SHARED_JOB_NAMES_KEY))[SHARED_JOB_NAMES_KEY],
  );
}

/** One account's receipts with the job names kept on this device. A missing name is not an error. */
async function namedReceipts(
  receipts: readonly ContributionReceipt[],
  identityFence: string,
): Promise<NamedContributionReceipt[]> {
  return nameReceipts(
    receiptsForIdentity(receipts, identityFence),
    await readSharedJobNames().catch(() => []),
  );
}

type SharedJobsState =
  | "cached"
  | "refreshed"
  | "sign_in_required"
  | "storage_unavailable"
  | "unavailable"
  | "rejected";

function sharedJobsFailure(error: unknown): SharedJobsState {
  const message = error instanceof Error ? error.message : "";
  return [
    "authentication_required",
    "reauthentication_required",
    "configuration_required",
    "token_request_failed",
    "invalid_token_response",
    "invalid_token_identity",
    "identity_changed",
    "required_scope_missing",
  ].includes(message)
    ? "sign_in_required"
    : "storage_unavailable";
}

async function sharedJobsSnapshot(generation: number): Promise<{
  receipts: NamedContributionReceipt[];
  sharedJobsState: SharedJobsState;
}> {
  try {
    // Cached display must not depend on a proactive OAuth exchange. This still rejects
    // expired/missing sessions and fences records to the currently authenticated owner.
    const session = await authenticatedApiSession({ refreshIfNeeded: false });
    assertIdentityGeneration(generation);
    return {
      receipts: await namedReceipts(await contributionReceipts(generation), session.identityFence),
      sharedJobsState: "cached",
    };
  } catch (error) {
    // Hide records when ownership/storage cannot be established, but never call that empty history.
    return { receipts: [], sharedJobsState: sharedJobsFailure(error) };
  }
}

async function refreshSharedJobs(generation: number): Promise<SharedJobsState> {
  if (!extensionConfiguration.apiOrigin) return "unavailable";
  const session = await authenticatedApiSession();
  assertIdentityGeneration(generation);
  const result = await getContributionHistory(
    session.accessToken,
    extensionConfiguration.apiOrigin,
  );
  assertIdentityGeneration(generation);
  const currentSession = await authenticatedApiSession();
  if (currentSession.identityFence !== session.identityFence) throw new Error("identity_changed");
  if (result.outcome !== "ok") {
    return result.outcome === "rejected" ? "rejected" : "unavailable";
  }
  await withLocalMutation(generation, async () => {
    const current = await readContributionReceipts(generation);
    const merged = mergeContributionHistory(current, result.value.items, session.identityFence);
    await writeContributionReceipts(merged, generation);
  });
  return "refreshed";
}

async function dispatchPending(
  ignoreBackoff = false,
  generation = identityGeneration,
): Promise<ReturnType<typeof summarizeQueue>> {
  assertIdentityGeneration(generation);
  if (pendingDispatch?.generation === generation) return pendingDispatch.promise;
  const promise = runDispatch(generation, ignoreBackoff);
  pendingDispatch = { generation, promise };
  try {
    return await promise;
  } finally {
    if (pendingDispatch?.promise === promise) pendingDispatch = undefined;
  }
}

async function runDispatch(
  generation: number,
  ignoreBackoff: boolean,
): Promise<ReturnType<typeof summarizeQueue>> {
  const queue = await pendingQueue(generation);
  if (queue.length === 0) return summarizeQueue(queue);
  if (queue.some((intent) => intent.state === "pending" && intent.intent === "contribute")) {
    let policyReady = false;
    try {
      await contributionPolicyStartup;
      policyReady = await contributionPolicy.refresh();
    } catch {
      // The pending item remains local and records the actionable delivery gate below.
    }
    if (!policyReady) {
      const deferred = await updatePendingQueue(generation, (current) =>
        current.map((intent) =>
          intent.intent === "contribute"
            ? deferPendingIntent(intent, "contribution_capability_policy_unavailable")
            : intent,
        ),
      );
      return summarizeQueue(deferred);
    }
  }
  let session: Awaited<ReturnType<typeof authenticatedApiSession>>;
  try {
    session = await authenticatedApiSession();
  } catch {
    const deferred = await updatePendingQueue(generation, (current) =>
      current.map((intent) => deferPendingIntent(intent, "authentication_required")),
    );
    return summarizeQueue(deferred);
  }
  assertIdentityGeneration(generation);
  for (const queued of queue) {
    const now = new Date();
    const intent = await withLocalMutation(generation, async () => {
      const current = await readPendingQueue(generation);
      const found = current.find(
        (item) => item.id === queued.id && item.identityFence === queued.identityFence,
      );
      if (!found) return undefined; // Explicit removal wins over an older dispatch snapshot.
      let replacement: PendingJobIntent | undefined;
      if (found.state === "pending" && found.identityFence !== session.identityFence) {
        replacement = fenceMismatchedIntent(found);
      } else if (!dueForDispatch(found, session.identityFence, now, ignoreBackoff)) {
        return undefined;
      } else if (
        found.intent === "contribute" &&
        !contributionPolicy.decision(found.capture, chrome.runtime.getManifest().version, now)
          .allowed
      ) {
        replacement = deferPendingIntent(found, "contribution_capability_policy_unavailable");
      }
      if (replacement) {
        await writePendingQueue(
          current.map((item) =>
            item.id === found.id && item.identityFence === found.identityFence ? replacement : item,
          ),
          generation,
        );
        return undefined;
      }
      return found;
    });
    if (!intent) continue;
    assertIdentityGeneration(generation);
    const result = await sendJobIntent(
      intent,
      session.accessToken,
      (...args) => {
        // One intent can send consent and intake separately; logout also fences the latter.
        assertIdentityGeneration(generation);
        return fetch(...args);
      },
      chrome.runtime.getManifest().version,
    );
    await withLocalMutation(generation, async () => {
      const current = await readPendingQueue(generation);
      if (
        !current.some(
          (item) => item.id === intent.id && item.identityFence === intent.identityFence,
        )
      )
        return;
      if (intent.intent === "contribute" && result.outcome === "accepted" && result.contribution) {
        await writeContributionReceipts(
          upsertContributionReceipt(
            await readContributionReceipts(generation),
            receiptFromContribution(result.contribution, session.identityFence),
          ),
          generation,
        );
      }
      const settled = settleDispatch(intent, result, now);
      await writePendingQueue(
        current.flatMap((item) =>
          item.id === intent.id && item.identityFence === intent.identityFence
            ? settled
              ? [settled]
              : []
            : [item],
        ),
        generation,
      );
      if (intent.intent === "contribute" && result.outcome === "accepted" && result.contribution) {
        // Only the list's wording depends on this, so a failed write must not undo a delivery.
        await writeLocalRecords(
          SHARED_JOB_NAMES_KEY,
          rememberSharedJobName(
            await readSharedJobNames(),
            intent,
            await readContributionReceipts(generation),
          ),
          generation,
        ).catch(() => undefined);
      }
    });
  }
  return summarizeQueue(await pendingQueue(generation));
}

async function ownerAction(
  message: Extract<ReturnType<typeof parseExtensionMessage>, { contributionId: string }>,
  generation: number,
) {
  if (!message || !extensionConfiguration.apiOrigin) {
    throw new Error("api_configuration_required");
  }
  const session = await authenticatedApiSession();
  const all = await contributionReceipts(generation);
  const receipt = receiptsForIdentity(all, session.identityFence).find(
    (item) => item.contributionId === message.contributionId,
  );
  if (!receipt) throw new Error("contribution_required");
  assertIdentityGeneration(generation);
  const result =
    message.action === "cancel_contribution" && !receipt.trust
      ? await cancelContribution(
          receipt.contributionId,
          session.accessToken,
          extensionConfiguration.apiOrigin,
        )
      : message.action === "contribution_refresh"
        ? await getContributionStatus(
            receipt.contributionId,
            session.accessToken,
            extensionConfiguration.apiOrigin,
          )
        : message.action === "trust_refresh"
          ? await getOwnerTrustStatus(
              receipt.contributionId,
              session.accessToken,
              extensionConfiguration.apiOrigin,
            )
          : message.action === "withdraw" && receipt.trust
            ? await withdrawContribution(
                receipt.contributionId,
                receipt.trust.version,
                session.accessToken,
                extensionConfiguration.apiOrigin,
              )
            : message.action === "appeal" && receipt.trust
              ? await fileContributionAppeal(
                  receipt.contributionId,
                  receipt.trust.version,
                  message.evidenceDigestSha256,
                  session.accessToken,
                  extensionConfiguration.apiOrigin,
                )
              : { outcome: "rejected" as const };
  if (result.outcome === "ok") {
    const currentSession = await authenticatedApiSession();
    if (generation !== identityGeneration || currentSession.identityFence !== session.identityFence)
      return "rejected" as const;
    const committed = await withLocalMutation(generation, async () => {
      const currentReceipts = await readContributionReceipts(generation);
      const currentReceipt = receiptsForIdentity(currentReceipts, session.identityFence).find(
        (item) => item.contributionId === receipt.contributionId,
      );
      if (!currentReceipt) return false;
      const updated =
        message.action === "contribution_refresh" || message.action === "cancel_contribution"
          ? updateContributionStatus(
              currentReceipt,
              result.value as import("@ai-job-apply/api-contracts").JobContribution,
            )
          : updateTrustStatus(
              currentReceipt,
              result.value as import("@ai-job-apply/api-contracts").OwnerTrustCase,
            );
      if (message.action === "contribution_refresh" || message.action === "cancel_contribution") {
        if (Date.parse(updated.updatedAt) < Date.parse(currentReceipt.updatedAt)) return true;
      } else if (currentReceipt.trust && updated.trust) {
        if (updated.trust.version < currentReceipt.trust.version) return true;
        if (updated.trust.version === currentReceipt.trust.version) {
          // An old identical read is harmless; contradictory evidence at the same version is not.
          return (
            updated.trust.state === currentReceipt.trust.state &&
            updated.trust.appealed === currentReceipt.trust.appealed &&
            updated.trust.updatedAt === currentReceipt.trust.updatedAt &&
            updated.trust.appealDeadlineAt === currentReceipt.trust.appealDeadlineAt
          );
        }
      }
      await writeContributionReceipts(
        upsertContributionReceipt(currentReceipts, updated),
        generation,
      );
      return true;
    });
    if (!committed) return "rejected" as const;
  }
  return result.outcome;
}

/** Reads a shared job's progress and its review together. */
async function refreshSharedJob(contributionId: string, generation: number) {
  const [progress, review] = await Promise.all([
    ownerAction({ action: "contribution_refresh", contributionId }, generation),
    ownerAction({ action: "trust_refresh", contributionId }, generation),
  ]);
  // A job has no review record until it reaches review, and one refused earlier never gets one.
  return progress === "ok" && review !== "not_found" ? review : progress;
}

async function captureCurrentPage(
  generation: number,
  /** Read only if this is still the page in front. */
  only?: IconClick,
): Promise<{ capture: SanitizedJobCapture; ok: true } | { error: string; ok: false }> {
  const tab = await activeBrowserTab();
  if (!tab?.id || !tab.url) {
    // The browser shares a tab with the extension only when its toolbar icon is clicked there.
    return {
      error:
        "ApplyDash cannot see this tab yet. Click the ApplyDash icon in the browser toolbar while this tab is open, then press Read this page.",
      ok: false,
    };
  }
  if (only && (tab.id !== only.tabId || tab.url !== only.url))
    return { error: "The page changed while it was being read. Try again.", ok: false };
  const capability = (url: string) =>
    capabilityForPage(url, chrome.runtime.getManifest().version, extensionDetectorActivationPolicy);
  const employerPage = isEmployerPage(tab.url);
  if (employerPage && !isShareableWebsite(new URL(tab.url).hostname)) {
    return {
      error:
        "Jobs cannot be shared from this site. Open the job on the employer's own website and read that page.",
      ok: false,
    };
  }
  let decision = capability(tab.url);
  // A careers page can also be a front for its Workday site (ADR-064 amendment), which needs only the
  // Workday switch. The host is a placeholder for Workday's one host rule.
  if (employerPage && !decision.allowed) {
    const workday = capability("https://employer.myworkdayjobs.com/");
    if (workday.allowed) decision = workday;
  }
  if (!decision.allowed) {
    const error =
      decision.reason === "configuration_missing"
        ? "Reading job pages is switched off right now."
        : decision.reason === "provider_disabled"
          ? "Jobs from this site cannot be shared yet."
          : "ApplyDash cannot read a job on this page.";
    return { error, ok: false };
  }
  // The panel only asked whether a page was clicked; now it can say that one is being read.
  if (only) notifyReading();
  const [execution] = await chrome.scripting.executeScript({
    func: employerPage ? captureWebsiteJobPage : captureCurrentPublicJobPage,
    target: { tabId: tab.id },
  });
  const currentTab = await chrome.tabs.get(tab.id);
  if (currentTab.url !== tab.url) {
    return { error: "The page changed while it was being read. Try again.", ok: false };
  }
  const capture = execution?.result ? detectPublicJob(execution.result) : undefined;
  // What was found decides which switch applies.
  const found = capture && capability(capture.sourceUrl);
  if (
    !capture ||
    !found?.allowed ||
    capture.provider !== found.provider ||
    capture.pageVariant !== found.variant
  ) {
    return {
      error: execution?.result?.postingClosed
        ? "This page says the job has closed, so it cannot be shared."
        : employerPage && capture
          ? "Jobs from this kind of website cannot be shared yet."
          : "No job was found on this page. Open one job posting (not a list of jobs or an application form), then press Read this page again.",
      ok: false,
    };
  }
  await withLocalMutation(generation, async () => {
    await chrome.storage.session.set({
      [LAST_CAPTURE_KEY]: { capture, tabId: tab.id, tabUrl: tab.url },
    });
  });
  return { capture, ok: true };
}

async function enqueue(
  intent: "contribute" | "private_save",
  approvedFields: readonly CaptureField[],
  generation: number,
) {
  const tab = await activeBrowserTab();
  const stored = await chrome.storage.session.get(LAST_CAPTURE_KEY);
  const last = stored[LAST_CAPTURE_KEY] as LastCapture | undefined;
  if (!last || !tab?.id || last.tabId !== tab.id || last.tabUrl !== tab.url) {
    throw new Error("capture_required");
  }
  if (
    intent === "private_save" &&
    (last.capture.provider === "workday" || last.capture.provider === "other")
  ) {
    throw new Error("private_save_unsupported");
  }
  if (intent === "contribute") {
    await contributionPolicyStartup;
    await contributionPolicy.refresh();
    if (!contributionPolicy.decision(last.capture, chrome.runtime.getManifest().version).allowed) {
      throw new Error(
        extensionConfiguration.developmentContributions
          ? "development_contribution_disabled"
          : "contribution_capability_disabled",
      );
    }
  }
  const session = await authenticatedApiSession();
  if (!extensionConfiguration.pendingRetentionMilliseconds) {
    throw new Error("retention_policy_required");
  }
  const created = createPendingIntent({
    approvedFields,
    capture: last.capture,
    identityFence: session.identityFence,
    intent,
    retentionMilliseconds: extensionConfiguration.pendingRetentionMilliseconds,
  });
  if (intent === "contribute") {
    // Refuse oversized selected fields before persisting an undeliverable intent or granting
    // consent. Keep the complete preview so the user can remove optional fields and try again.
    await prepareContribution(
      created,
      extensionConfiguration.ugcContributionPolicyVersion,
      chrome.runtime.getManifest().version,
    );
  }
  await updatePendingQueue(generation, (queue) => {
    if (queue.length >= MAXIMUM_QUEUE_ITEMS) throw new Error("queue_capacity_reached");
    return [...queue, created];
  });
  await dispatchPending(false, generation);
  // Report this exact add command, not aggregate queue counts or an older receipt.
  // An already-running dispatch may not have included the newly persisted intent.
  return withLocalMutation(generation, async () => {
    const queue = await readPendingQueue(generation);
    const pending = queue.find(
      (item) => item.id === created.id && item.identityFence === created.identityFence,
    );
    const acknowledged =
      intent === "contribute" &&
      (await readContributionReceipts(generation)).some(
        (receipt) =>
          receipt.contributionId === created.id && receipt.identityFence === created.identityFence,
      );
    const deliveryOutcome = acknowledged
      ? "acknowledged"
      : pending?.state === "terminal"
        ? "stopped"
        : pending?.state === "blocked"
          ? "blocked"
          : pending?.state === "pending"
            ? "pending"
            : "unconfirmed";
    return { queue: summarizeQueue(queue), deliveryOutcome };
  });
}

registerSidePanel();
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === RETRY_ALARM) void dispatchPending().catch(() => undefined);
});
chrome.runtime.onStartup.addListener(() => {
  contributionPolicyStartup = storageBoundaryStartup.then(() => contributionPolicy.start());
  void contributionPolicyStartup.then(() => dispatchPending()).catch(() => undefined);
});
chrome.runtime.onInstalled.addListener(() => {
  contributionPolicyStartup = storageBoundaryStartup.then(() => contributionPolicy.start());
  void contributionPolicyStartup.then(() => dispatchPending()).catch(() => undefined);
});

chrome.runtime.onMessage.addListener((rawMessage, sender, sendResponse) => {
  // The private executor owns this channel and verifies the exact employer document/attempt.
  if (validateApplicationExecutionProof(rawMessage)) return false;
  // The answer icon's requests belong to the answer session, which checks its own sender.
  if (isNarrativeAnswerMessage(rawMessage)) return false;
  // A run of several pages asks its own session about choice questions; same rule.
  if (isStepChoiceMessage(rawMessage)) return false;
  // Fill progress goes from the employer page to the panel only.
  if (isFillProgressMessage(rawMessage)) return false;
  const message = parseExtensionMessage(rawMessage);
  if (!message || !trustedSender(sender)) {
    sendResponse({ error: "Invalid extension request.", ok: false });
    return false;
  }
  const identityAction = message.action === "login" || message.action === "logout";
  if (identityAction || message.action === "application_native_clear") nativeTransfer?.clear();
  if (identityAction || message.action === "application_handoff_clear") clearHandoff();
  const generation = identityAction ? ++identityGeneration : identityGeneration;
  if (identityAction) identityTransition = generation;
  const logoutClearing = message.action === "logout" ? clearLocalForLogout() : undefined;
  void logoutClearing?.catch(() => undefined);
  void (async () => {
    let historyResult: SharedJobsState | undefined;
    try {
      await storageBoundaryStartup;
      if (message.action === "application_native_select") {
        if (!nativeTransfer) throw Error("NativeMaterialTransferUnavailable");
        return await nativeTransfer.select(message.reviewLink, message.reconnect === true);
      }
      if (message.action === "application_native_apply") {
        if (!nativeTransfer) throw Error("ApplicationExecutionUnavailable");
        return await nativeTransfer.apply(
          message.reviewLink,
          message.fillOnly === true,
          message.skipDraftOffer === true,
          message.skipChoices === true,
        );
      }
      if (message.action === "application_native_find_form") {
        if (!nativeTransfer) throw Error("NativeMaterialTransferUnavailable");
        return await nativeTransfer.findForm(message.reviewLink);
      }
      if (message.action === "application_native_site") {
        if (!nativeTransfer) throw Error("NativeMaterialTransferUnavailable");
        return await nativeTransfer.jobSite(message.reviewLink);
      }
      if (message.action === "application_native_follow_apply") {
        if (!nativeTransfer) throw Error("NativeMaterialTransferUnavailable");
        return await nativeTransfer.followApply(message.reviewLink, message.automatic === true);
      }
      if (message.action === "application_native_open_form") {
        if (!nativeTransfer) throw Error("NativeMaterialTransferUnavailable");
        return await nativeTransfer.openForm(message.reviewLink, message.automatic === true);
      }
      if (message.action === "application_native_draft") {
        if (!nativeTransfer) throw Error("NativeMaterialTransferUnavailable");
        return await nativeTransfer.draft(message.reviewLink);
      }
      if (message.action === "application_native_choices") {
        if (!nativeTransfer) throw Error("NativeMaterialTransferUnavailable");
        return await nativeTransfer.choices(message.reviewLink);
      }
      if (message.action === "application_native_choice_confirm") {
        if (!nativeTransfer) throw Error("NativeMaterialTransferUnavailable");
        return await nativeTransfer.confirmChoice(
          message.reviewLink,
          message.ref,
          message.accept,
          message.option,
        );
      }
      if (message.action === "application_native_save_answers") {
        if (!nativeTransfer) throw Error("NativeMaterialTransferUnavailable");
        return await nativeTransfer.saveAnswers(message.answers);
      }
      if (message.action === "application_native_show_question") {
        if (!nativeTransfer) throw Error("NativeMaterialTransferUnavailable");
        return await nativeTransfer.showStepQuestion({
          index: message.index,
          label: message.label,
        });
      }
      if (message.action === "application_native_step_choice") {
        if (!nativeTransfer) throw Error("NativeMaterialTransferUnavailable");
        return await nativeTransfer.confirmStepChoice(message.ref, message.accept);
      }
      if (message.action === "application_native_clear") return { ok: true };
      if (message.action === "application_native_cancel")
        return { ok: nativeTransfer?.cancelRun() === true };
      if (message.action === "application_native_restart")
        return { ok: (await nativeTransfer?.restartRun()) === true };
      if (message.action === "application_pending_intent")
        return nativeTransfer?.pendingIntent() ?? { ok: true };
      if (message.action === "application_form_capture")
        return await captureApplicationForm(message.reviewLink, generation);
      if (message.action === "application_handoff_clear") return { ok: true };
      if (
        message.action === "application_handoff_read" ||
        message.action === "application_handoff_copy"
      )
        return await applicationHandoff(message, generation);
      if (identityAction) {
        try {
          if (message.action === "login") await login();
          else {
            const results = await Promise.allSettled([logout(), logoutClearing]);
            for (const result of results) {
              if (result.status === "rejected") throw result.reason;
            }
          }
        } finally {
          if (identityTransition === generation) identityTransition = undefined;
        }
      } else if (message.action === "refresh") {
        assertIdentityGeneration(generation);
        await refresh();
      } else if (message.action === "shared_jobs_refresh") {
        historyResult = await refreshSharedJobs(generation);
      } else if (message.action === "clear_queue") await updatePendingQueue(generation, () => []);
      else if (message.action === "clear_stopped") {
        await updatePendingQueue(generation, (queue) =>
          queue.filter((intent) => intent.state === "pending"),
        );
      } else if (message.action === "capture") {
        const result = await captureCurrentPage(generation);
        return {
          ...result,
          delivery: await deliveryReadiness(result.ok ? result.capture : undefined),
          status: await authenticationStatus(),
        };
      } else if (message.action === "capture_clicked") {
        // The icon is also clicked to let an application use the page; nothing is shared then.
        const click = takeIconClick();
        const waiting = await nativeTransfer?.pendingIntent();
        const unasked = { ok: true };
        if (
          !click ||
          (waiting &&
            ("reviewLink" in waiting || "preparingUntilMs" in waiting || "filesHeld" in waiting))
        )
          return unasked;
        const result = await captureCurrentPage(generation, click);
        // Nothing was asked for in words, so a page with no job on it is not an error.
        if (!result.ok) return unasked;
        return {
          ...result,
          delivery: await deliveryReadiness(result.capture),
          status: await authenticationStatus(),
        };
      } else if (message.action === "enqueue") {
        const deliveryResult = await enqueue(message.intent, message.approvedFields, generation);
        const session = await authenticatedApiSession();
        return {
          delivery: await deliveryReadiness(await activeStoredCapture()),
          ok: true,
          ...deliveryResult,
          receipts: await namedReceipts(await contributionReceipts(), session.identityFence),
          status: await authenticationStatus(),
        };
      } else if (message.action === "retry") {
        return {
          delivery: await deliveryReadiness(await activeStoredCapture()),
          ok: true,
          queue: await dispatchPending(true, generation),
          status: await authenticationStatus(),
        };
      } else if (message.action === "retry_stopped") {
        await updatePendingQueue(generation, (queue) =>
          queue.map((intent) => restartStoppedIntent(intent)),
        );
        return {
          delivery: await deliveryReadiness(await activeStoredCapture()),
          ok: true,
          queue: await dispatchPending(true, generation),
          status: await authenticationStatus(),
        };
      } else if (
        [
          "contribution_refresh",
          "trust_refresh",
          "shared_job_refresh",
          "withdraw",
          "appeal",
          "cancel_contribution",
        ].includes(message.action)
      ) {
        const outcome =
          message.action === "shared_job_refresh"
            ? await refreshSharedJob(message.contributionId, generation)
            : await ownerAction(message as Parameters<typeof ownerAction>[0], generation);
        const session = await authenticatedApiSession();
        return {
          delivery: await deliveryReadiness(await activeStoredCapture()),
          ok: outcome === "ok",
          ownerAction: outcome,
          receipts: await namedReceipts(await contributionReceipts(), session.identityFence),
          status: await authenticationStatus(),
        };
      }
      const queue = await pendingQueue(generation);
      const history = await sharedJobsSnapshot(generation);
      return {
        delivery: await deliveryReadiness(await activeStoredCapture()),
        ok: historyResult === undefined || historyResult === "refreshed",
        queue: summarizeQueue(queue),
        ...history,
        sharedJobsState:
          history.sharedJobsState === "cached"
            ? (historyResult ?? "cached")
            : history.sharedJobsState,
        status: await authenticationStatus(),
      };
    } catch (error) {
      if (identityAction && identityTransition === generation) identityTransition = undefined;
      // A cancelled browser sign-in is not a history-storage failure. Resolve the
      // actual session instead of classifying browser-specific error text; keep
      // ownership fencing and genuine storage failures in the snapshot path.
      const history =
        message.action === "login" || message.action === "shared_jobs_refresh"
          ? await sharedJobsSnapshot(generation)
          : { sharedJobsState: sharedJobsFailure(error), receipts: [] };
      if (message.action === "shared_jobs_refresh" && history.sharedJobsState === "cached") {
        history.sharedJobsState = "unavailable";
      }
      return {
        delivery: await deliveryReadiness(await activeStoredCapture()),
        error: safeActionErrorMessage(error, message.action),
        cause: actionErrorCause(error, message.action),
        ok: false,
        ...((message.action === "application_native_select" ||
          message.action === "application_native_apply" ||
          message.action === "application_native_find_form" ||
          message.action === "application_native_follow_apply" ||
          message.action === "application_native_open_form" ||
          message.action === "application_native_draft" ||
          message.action === "application_native_choices" ||
          message.action === "application_native_choice_confirm") &&
        error instanceof Error &&
        "stage" in error
          ? { stage: String(error.stage) }
          : {}),
        ...(["shared_jobs_refresh", "status", "pending", "refresh", "login", "logout"].includes(
          message.action,
        )
          ? history
          : {}),
        status: await authenticationStatus(),
      };
    }
  })()
    .then((response) => {
      if (generation !== identityGeneration) {
        sendResponse({
          error: safeActionErrorMessage(new Error("identity_changed"), message.action),
          ok: false,
          ...("contributionId" in message ? { ownerAction: "rejected" as const } : {}),
        });
      } else sendResponse(response);
    })
    .catch(() => {
      sendResponse({
        ok: false,
        error:
          "Extension storage is unavailable. Close and reopen the extension, then try again. Saved data was not cleared.",
        ...(generation === identityGeneration
          ? { sharedJobsState: "storage_unavailable", receipts: [] }
          : {}),
      });
    });
  return true;
});
