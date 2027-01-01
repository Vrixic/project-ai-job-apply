import { followActiveTab } from "../lib/active-tab-follow";
import { mountApplicationHandoff } from "../lib/application-handoff-ui";
import { extensionConfiguration } from "../lib/config";
import { appealEvidenceDigest } from "../lib/contribution-owner-api";
import { CAPTURE_FIELDS, type CaptureField, type SanitizedJobCapture } from "../lib/job-capture";
import { reviewStepText, shareBlockedText, sharedJobStatusText } from "../lib/review-wording";
import { resultLink } from "../lib/run-result-view";
import type { NamedContributionReceipt } from "../lib/shared-job-names";
import { isIconNotice, isReadingNotice } from "../lib/side-panel";

interface AuthStatus {
  apiConfigured: boolean;
  authenticated: boolean;
  configured: boolean;
  refreshAvailable: boolean;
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

interface DeliveryCapabilityReadiness {
  ready: boolean;
  reason: DeliveryReadinessReason;
}

interface DeliveryReadiness {
  contribution: DeliveryCapabilityReadiness;
  privateSave: DeliveryCapabilityReadiness;
}

interface QueueStatus {
  blocked: number;
  lastError?: string;
  pending: number;
  stopped: number;
}

interface ExtensionResponse {
  deliveryOutcome?: "acknowledged" | "pending" | "stopped" | "blocked" | "unconfirmed";
  capture?: SanitizedJobCapture;
  delivery?: DeliveryReadiness;
  /** The technical cause of an error, as a fixed name for support. */
  cause?: string;
  error?: string;
  ok: boolean;
  queue?: QueueStatus;
  ownerAction?: "ok" | "not_found" | "unavailable" | "version_conflict" | "rejected";
  receipts?: NamedContributionReceipt[];
  sharedJobsState?:
    | "cached"
    | "refreshed"
    | "sign_in_required"
    | "storage_unavailable"
    | "unavailable"
    | "rejected";
  status?: AuthStatus;
}

const node = <T extends Element>(selector: string): T => {
  const result = document.querySelector<T>(selector);
  if (!result) throw new Error(`Missing extension control: ${selector}`);
  return result;
};

const authStatus = node<HTMLElement>("#auth-status");
const detail = node<HTMLElement>("#detail");
const queueStatus = document.querySelector<HTMLElement>("#queue-status");
const preview = node<HTMLElement>("#preview");
const previewHeading = node<HTMLElement>("#preview-heading");
const fieldList = node<HTMLElement>("#field-list");
const selectionSummary = node<HTMLElement>("#selection-summary");
const deliveryReadiness = node<HTMLElement>("#delivery-readiness");
const sessionSupport = node<HTMLElement>("#session-support");
const loginButton = node<HTMLButtonElement>("#login");
const retrySessionButton = node<HTMLButtonElement>("#retry-session");
const logoutButton = node<HTMLButtonElement>("#logout");
const inspectButton = node<HTMLButtonElement>("#inspect");
const applyStart = node<HTMLElement>("#apply-start");
const contributeButton = node<HTMLButtonElement>("#contribute");
const contributeOutcome = node<HTMLElement>("#contribute-outcome");
const INSPECT_LABEL = inspectButton.textContent ?? "";
const readingStatus = node<HTMLElement>("#reading-status");
const CONTRIBUTE_LABEL = contributeButton.textContent ?? "";
const retryButton = document.querySelector<HTMLButtonElement>("#retry");
const retryStoppedButton = document.querySelector<HTMLButtonElement>("#retry-stopped");
const clearStoppedButton = document.querySelector<HTMLButtonElement>("#clear-stopped");
const clearQueueButton = document.querySelector<HTMLButtonElement>("#clear-queue");
const main = node<HTMLElement>("main");
const contributionsPanel = document.querySelector<HTMLDetailsElement>("#contributions-panel");
const queuePanel = document.querySelector<HTMLDetailsElement>("#queue-panel");
const contributionsStatus = document.querySelector<HTMLElement>("#contributions-status");
const contributionList = document.querySelector<HTMLElement>("#contribution-list");
const sharedJobsRefreshButton = document.querySelector<HTMLButtonElement>("#refresh-shared-jobs");
const sharedJobsStatus = document.querySelector<HTMLElement>("#shared-jobs-status");
const ownerActionStatus = document.querySelector<HTMLElement>("#owner-action-status");
const appealDialog = document.querySelector<HTMLDialogElement>("#appeal-dialog");
const appealForm = document.querySelector<HTMLFormElement>("#appeal-form");
const appealEvidence = document.querySelector<HTMLTextAreaElement>("#appeal-evidence");
const cancelAppeal = document.querySelector<HTMLButtonElement>("#cancel-appeal");

const NO_SHARING = "Sharing jobs is not available right now.";
const readinessCopy: Record<DeliveryReadinessReason, string> = {
  development_capture_disabled: "Jobs from this site cannot be shared yet.",
  api_configuration_required: NO_SHARING,
  identity_configuration_required: "Sign-in is not working right now.",
  policy_configuration_required: NO_SHARING,
  preview_required: "Read a job page first.",
  ready: "",
  retention_configuration_required: NO_SHARING,
  sign_in_required: "Sign in to share this job.",
  signed_policy_disabled: "Sharing jobs is switched off right now.",
  signed_policy_unavailable:
    "Sharing jobs is not available right now. Wait 15 seconds, then press Read this page again.",
};

const busyCopy: Record<string, string> = {
  appeal: "Sending the appeal…",
  cancel_contribution: "Cancelling the shared job…",
  clear_queue: "Removing the waiting jobs…",
  clear_stopped: "Removing the stopped jobs…",
  contribution_refresh: "Checking the shared job…",
  contribute: "Sharing the job…",
  login: "Opening sign in…",
  logout: "Signing out…",
  refresh: "Signing you in again…",
  retry: "Sharing the waiting jobs…",
  retry_stopped: "Sharing the stopped jobs again…",
  status: "Checking…",
  shared_jobs_refresh: "Loading your latest shared jobs…",
  trust_refresh: "Checking the review…",
  withdraw: "Withdrawing the shared job…",
};

let currentCapture: SanitizedJobCapture | undefined;
let currentDelivery: DeliveryReadiness | undefined;
/** The preview already handed over, so the same page is not added twice by pressing again. */
let addedCapture: SanitizedJobCapture | undefined;
let appealContributionId: string | undefined;
let appealSubmitting = false;
let appealOutcome: string | undefined;
let busy = false;
let authenticated = false;
/**
 * An ended session is renewed once by itself. Refused: only signing in helps. Not reached: nothing is
 * known, so the session is kept and can be tried again.
 */
let renewal: "tried" | "refused" | "unreached" | undefined;
/** Without an answer it is tried one more time by itself, when the browser is back online. */
let retriedByItself = false;
/** What the worker names when the session itself was turned down. */
const REFUSALS = [
  "token_request_failed",
  "invalid_token_identity",
  "identity_changed",
  "required_scope_missing",
];
let fieldSequence = 0;
let currentTabKey = "";
let previewTabKey = "";

/** A page being read for the panel, or a question whether one was clicked. */
interface PageRead {
  /** The page it is about. */
  key?: string;
  /** Ends the wait: the candidate went to another page, and whatever comes of it is not shown. */
  leave(): void;
  left: boolean;
}
let pageRead: PageRead | undefined;

/**
 * Said on the button itself, and only while a page really is being read. The button keeps the
 * keyboard focus, so it is never disabled; the change is announced apart from it.
 */
function showReading(reading: boolean): void {
  inspectButton.toggleAttribute("data-reading", reading);
  inspectButton.textContent = reading ? "Reading this page…" : INSPECT_LABEL;
  readingStatus.textContent = reading ? "Reading this page…" : "";
}

/** With a job on screen, sharing it is the next thing to do; reading again is not. */
function showPreview(shown: boolean): void {
  preview.hidden = !shown;
  applyStart.hidden = shown || !extensionConfiguration.applicationHandoffWebOrigin;
  // Applying comes first where this extension can do it; sharing is then the quiet button.
  inspectButton.classList.toggle("secondary", shown || !applyStart.hidden);
}

/** Opens a folded part, and the part it is in. */
function unfold(part: HTMLDetailsElement): void {
  part.open = true;
  const outer = part.parentElement?.closest("details");
  if (outer) outer.open = true;
}

function controls(): HTMLButtonElement[] {
  return [
    loginButton,
    retrySessionButton,
    logoutButton,
    contributeButton,
    retryButton,
    retryStoppedButton,
    clearStoppedButton,
    clearQueueButton,
    sharedJobsRefreshButton,
    ...fieldList.querySelectorAll<HTMLButtonElement>("button"),
    ...(contributionList?.querySelectorAll<HTMLButtonElement>("button") ?? []),
    ...(appealForm?.querySelectorAll<HTMLButtonElement>("button") ?? []),
  ].filter((button): button is HTMLButtonElement => button !== null);
}

function updateControlState(): void {
  for (const button of controls()) button.disabled = busy;
  // Not disabled, which would take the keyboard focus from it: a press meanwhile does nothing.
  inspectButton.setAttribute("aria-disabled", String(busy));
  if (busy) return;

  contributeButton.disabled =
    !currentCapture ||
    currentCapture === addedCapture ||
    shareBlockedText(currentCapture) !== undefined ||
    currentDelivery?.contribution.ready !== true;
  if (sharedJobsRefreshButton) sharedJobsRefreshButton.disabled = !authenticated;
}

/**
 * The answer to pressing Add, shown at the button. The session message is at the top of the panel,
 * out of sight from here. It is not a live region: the session message already announces the text.
 */
function renderContributeOutcome(text: string): void {
  contributeOutcome.textContent = text;
  contributeOutcome.hidden = text === "";
}

function setBusy(nextBusy: boolean, action?: string): void {
  busy = nextBusy;
  main.setAttribute("aria-busy", String(nextBusy));
  // Reading is said on the button. The panel also asks for a clicked page whenever it opens, and
  // mostly there is none: nothing is said then.
  if (nextBusy && action === "capture") detail.textContent = "";
  else if (nextBusy && action && action !== "capture_clicked")
    detail.textContent = busyCopy[action] ?? "Working…";
  updateControlState();
}

function renderDeliveryReadiness(): void {
  if (!currentDelivery) {
    deliveryReadiness.textContent = "Checking whether this job can be shared…";
    return;
  }
  if (currentCapture && shareBlockedText(currentCapture)) {
    deliveryReadiness.textContent = "This job cannot be shared yet.";
    return;
  }
  deliveryReadiness.textContent = currentDelivery.contribution.ready
    ? ""
    : readinessCopy[currentDelivery.contribution.reason];
}

function renderSessionStatus(status: AuthStatus): void {
  authenticated = status.authenticated;
  if (!authenticated) appealOutcome = undefined;
  if (!authenticated) renderReceipts([], "sign_in_required");
  // A session that ended and was not renewed: signing in again is the only way on.
  const expired = status.configured && !authenticated && status.refreshAvailable;
  const ended = expired && renewal === "refused";
  const unreached = expired && renewal === "unreached";
  const renewing = expired && !ended && !unreached;
  document.documentElement.toggleAttribute("data-session-ended", ended);
  authStatus.textContent = !status.configured
    ? "Sign-in is not available"
    : authenticated
      ? "Signed in"
      : ended
        ? "Sign in again"
        : renewing
          ? "Checking…"
          : unreached
            ? "Not connected"
            : "Signed out";
  loginButton.hidden = authenticated || !status.configured || renewing || unreached;
  retrySessionButton.hidden = !unreached;
  logoutButton.hidden = !authenticated && !ended && !unreached;
  logoutButton.textContent = ended ? "Sign out of this device" : "Sign out";

  // Signing in is the next step only when a job waits to be shared, or after the session ended.
  loginButton.classList.toggle("quiet", currentCapture === undefined && !ended);
  detail.textContent = !status.configured
    ? "Sign-in is not available right now, so jobs cannot be shared."
    : authenticated
      ? status.apiConfigured
        ? ""
        : NO_SHARING
      : ended
        ? "You were signed out to keep your account safe."
        : unreached
          ? "ApplyDash cannot be reached right now. Check your connection. Nothing was lost."
          : extensionConfiguration.applicationHandoffWebOrigin
            ? "Sign in to apply to jobs and to share them."
            : "Sign in to share a job.";
}

/**
 * Renews an ended session by itself, one time: the worker renews the same account only and drops
 * any other answer. Turned down, the panel asks to sign in again and tries nothing further. Without
 * an answer it says so and offers Try again.
 */
async function renewSession(status: AuthStatus): Promise<void> {
  if (status.authenticated) {
    renewal = undefined;
    retriedByItself = false;
  }
  if (status.authenticated || !status.configured || !status.refreshAvailable || renewal) return;
  renewal = "tried";
  const answer = await send({ action: "refresh" });
  const renewed = answer.status ?? status;
  if (renewed.authenticated) {
    renewal = undefined;
    retriedByItself = false;
    return;
  }
  renewal = REFUSALS.includes(answer.cause ?? "") ? "refused" : "unreached";
  renderSessionStatus(renewed);
}

/** Asks again for the state of the session, which renews it once more. */
async function retrySession(): Promise<void> {
  if (busy || renewal !== "unreached") return;
  renewal = undefined;
  await invoke({ action: "status" });
}

function renderStatus(response: ExtensionResponse): void {
  sessionSupport.hidden = !response.cause;
  const cause = sessionSupport.querySelector("p");
  if (cause)
    cause.textContent = response.cause
      ? `If you ask for help, include this: ${response.cause}.`
      : "";
  if (response.status) {
    renderSessionStatus(response.status);
  }
  if (response.delivery) currentDelivery = response.delivery;
  renderDeliveryReadiness();

  if (
    response.queue &&
    queueStatus &&
    retryButton &&
    retryStoppedButton &&
    clearStoppedButton &&
    clearQueueButton &&
    queuePanel
  ) {
    const failure = response.queue.lastError
      ? {
          contribution_capability_policy_unavailable: NO_SHARING,
          authentication_required: "Sign in again to share them.",
          http_429: "Too many were sent at once.",
          http_5xx: "ApplyDash did not answer.",
          internal_error: "Something went wrong in ApplyDash.",
          invalid_response: "ApplyDash gave an answer that could not be read.",
          identity_changed: "They wait for the account that shared them.",
          job_contribution_unavailable: NO_SHARING,
          network_error: "There is no connection.",
          request_rejected: "ApplyDash did not accept a job.",
          request_too_large: "A job is too long to share.",
          retry_exhausted: "Several tries did not work.",
          retryable: "ApplyDash did not answer.",
          ugc_contribution_consent_unavailable: NO_SHARING,
        }[response.queue.lastError]
      : undefined;
    const blocked =
      response.queue.blocked > 0 ? ` · ${response.queue.blocked} for another account` : "";
    queueStatus.textContent = `${response.queue.pending} waiting · ${response.queue.stopped} stopped${blocked}${failure ? ` · ${failure}` : ""}`;
    retryButton.hidden = response.queue.pending === 0;
    retryStoppedButton.hidden = response.queue.stopped === 0;
    clearStoppedButton.hidden = response.queue.stopped + response.queue.blocked === 0;
    clearQueueButton.hidden =
      response.queue.pending + response.queue.stopped + response.queue.blocked === 0;
    if (response.queue.stopped + response.queue.blocked > 0) unfold(queuePanel);
  }
  if (response.receipts) renderReceipts(response.receipts, response.sharedJobsState);
  if (response.ownerAction && ownerActionStatus && contributionsPanel) {
    const latestOutcome = {
      ok: "The shared job was updated.",
      not_found: "There is nothing to show for this job yet. Press Refresh status again later.",
      unavailable: "ApplyDash did not answer. Nothing was lost; try again later.",
      version_conflict: "This job changed meanwhile. Press Refresh status, then try again.",
      rejected: "ApplyDash did not accept this. Press Refresh status, then try again.",
    }[response.ownerAction];
    ownerActionStatus.textContent = appealOutcome
      ? `${appealOutcome} ${latestOutcome}`
      : latestOutcome;
    unfold(contributionsPanel);
    ownerActionStatus.focus();
  }
  if (response.error) detail.textContent = response.error;
  if (currentCapture) updateSelectionSummary();
  else updateControlState();
}

function sharedAt(submittedAt: string): string {
  return new Date(submittedAt).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function renderReceipts(
  receipts: NamedContributionReceipt[],
  state: ExtensionResponse["sharedJobsState"] = "cached",
): void {
  if (!contributionList || !contributionsStatus || !sharedJobsStatus) return;
  contributionList.replaceChildren();
  contributionsStatus.textContent =
    receipts.length > 0
      ? `${receipts.length} saved`
      : state === "refreshed"
        ? "No shared jobs"
        : state === "sign_in_required"
          ? "Sign in required"
          : state === "cached"
            ? "History not loaded"
            : "History unavailable";
  sharedJobsStatus.textContent = {
    cached:
      "This is what this device saved. Press Refresh shared jobs to load your latest 25 from your account.",
    refreshed:
      "Your latest shared jobs were loaded. Up to 25 are kept on this device. Use Refresh status on a job for its latest review.",
    sign_in_required: "Sign in to load your shared jobs. Do not share the jobs again.",
    storage_unavailable:
      "Your shared jobs could not be read on this device. Close and reopen the extension, then try again. Nothing was removed.",
    unavailable:
      "Shared jobs could not be loaded. The saved list was kept; press Refresh shared jobs again later.",
    rejected:
      "The answer about your shared jobs could not be read. The saved list was kept; try again later.",
  }[state];
  if (!receipts.length) {
    const empty = document.createElement("p");
    empty.textContent =
      state === "refreshed"
        ? "No shared jobs were returned for this account."
        : state === "cached"
          ? "No shared jobs are saved on this device. This does not mean your shared jobs were deleted."
          : "Your shared jobs cannot be shown yet.";
    contributionList.append(empty);
    return;
  }
  for (const receipt of receipts) {
    const article = document.createElement("article");
    article.className = "contribution-receipt";
    const heading = document.createElement("h3");
    heading.textContent = receipt.job?.title ?? "Shared job";
    const about = document.createElement("p");
    about.textContent = [receipt.job?.company, `Shared ${sharedAt(receipt.submittedAt)}`]
      .filter(Boolean)
      .join(" · ");
    const status = document.createElement("p");
    status.className = "shared-job-status";
    status.textContent = sharedJobStatusText(receipt);
    const actions = document.createElement("div");
    actions.className = "actions compact";
    const add = (label: string, action: string) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "quiet";
      button.textContent = label;
      button.addEventListener("click", () => {
        if (action === "appeal") {
          if (!appealDialog || !appealEvidence) return;
          appealContributionId = receipt.contributionId;
          appealEvidence.value = "";
          appealForm?.querySelector("[data-appeal-error]")?.remove();
          appealDialog.showModal();
          appealEvidence.focus();
          return;
        }
        if (
          action === "withdraw" &&
          !window.confirm("Withdraw this job? It will no longer be shared.")
        )
          return;
        if (
          action === "cancel_contribution" &&
          !window.confirm(
            "Cancel this shared job before it is checked? It will not be added to search.",
          )
        )
          return;
        void invoke({
          action,
          contributionId: receipt.contributionId,
          ...(action === "withdraw" || action === "cancel_contribution" ? { confirmed: true } : {}),
        });
      });
      actions.append(button);
    };
    add("Refresh status", "shared_job_refresh");
    if (receipt.trust) {
      add("Withdraw", "withdraw");
      add("Appeal", "appeal");
    } else if (
      ["queued", "normalized", "awaiting_independent_verification"].includes(receipt.state)
    ) {
      add("Cancel sharing", "cancel_contribution");
    }
    article.append(heading, about, status, actions);
    contributionList.append(article);
  }
}

function appendField(
  container: HTMLElement,
  label: string,
  value: string | undefined,
  options: {
    expandable?: "source-url";
    field?: CaptureField;
    kind: "required" | "system" | "display";
    translateNo?: boolean;
    unavailableMessage?: string;
  },
): void {
  const row = document.createElement("div");
  const valueId = `capture-field-${fieldSequence++}`;
  const missing = options.field !== undefined && !value;
  row.className = "field-row";
  row.dataset.fieldKind = missing ? "unavailable" : options.field ? "included" : options.kind;
  if (options.field) row.dataset.field = options.field;

  const content = document.createElement("span");
  content.className = "field-content";
  const labelLine = document.createElement("span");
  labelLine.className = "field-label-line";
  const heading = document.createElement("span");
  heading.className = "field-label";
  heading.textContent = label;
  labelLine.append(heading);
  const body = document.createElement("span");
  body.className = `field-value${missing ? " not-detected" : ""}`;
  body.id = valueId;
  body.textContent = value ?? options.unavailableMessage ?? "Not found on this page";
  if (options.translateNo) body.translate = false;
  content.append(labelLine, body);

  row.append(content);

  const expandable = !missing && options.expandable === "source-url" && (value?.length ?? 0) > 76;
  if (expandable) {
    body.classList.add("is-collapsed");
    const expandButton = document.createElement("button");
    expandButton.type = "button";
    expandButton.className = "expand-field";
    expandButton.dataset.expandField = "source-url";
    expandButton.setAttribute("aria-controls", valueId);
    expandButton.setAttribute("aria-expanded", "false");
    expandButton.textContent = "Show the full address";
    expandButton.addEventListener("click", () => {
      const expanded = expandButton.getAttribute("aria-expanded") === "true";
      expandButton.setAttribute("aria-expanded", String(!expanded));
      body.classList.toggle("is-collapsed", expanded);
      expandButton.textContent = expanded ? "Show the full address" : "Hide the full address";
    });
    row.append(expandButton);
  }
  container.append(row);
}

function selectedFields(): CaptureField[] {
  return CAPTURE_FIELDS.filter(
    (field) =>
      field !== "title" &&
      Boolean(currentCapture?.[field]) &&
      (field !== "workMode" || Boolean(displayWorkMode(currentCapture?.workMode))),
  );
}

function displayWorkMode(value: SanitizedJobCapture["workMode"]): string | undefined {
  if (value === "remote") return "Remote";
  if (value === "hybrid") return "Hybrid";
  if (value === "on_site") return "In person";
  return undefined;
}

function updateSelectionSummary(): void {
  if (!currentCapture) {
    selectionSummary.textContent = "";
    return;
  }
  const missing = CAPTURE_FIELDS.filter(
    (field) =>
      field !== "title" &&
      // Shown as in person when the page does not say it.
      field !== "workMode" &&
      // A website posting is known by its address and never shares an identifier.
      !(field === "externalJobId" && currentCapture?.provider === "other") &&
      !currentCapture?.[field],
  ).length;
  selectionSummary.textContent = shareBlockedText(currentCapture)
    ? "This job cannot be shared yet: see the message below."
    : missing > 0
      ? `${missing} ${missing === 1 ? "detail was" : "details were"} not found on this page.`
      : "";

  const sourceSummary = fieldList.querySelector<HTMLElement>("#source-summary");
  if (sourceSummary) {
    sourceSummary.textContent =
      currentCapture.provider !== "other" && !currentCapture.externalJobId
        ? "No job number found"
        : "";
  }
  updateControlState();
}

function renderCapture(capture: SanitizedJobCapture, pressed: boolean): void {
  currentCapture = capture;
  contributeButton.textContent = CONTRIBUTE_LABEL;
  renderContributeOutcome(shareBlockedText(capture) ?? "");
  const reviewStep = document.querySelector<HTMLElement>("#review-step");
  if (reviewStep) reviewStep.textContent = reviewStepText(capture.provider);
  fieldSequence = 0;
  fieldList.replaceChildren();

  previewHeading.textContent = capture.title;
  const jobGroup = document.createElement("section");
  jobGroup.className = "field-group";
  jobGroup.setAttribute("aria-label", "Job details");
  appendField(jobGroup, "Company", capture.company, { field: "company", kind: "system" });
  appendField(jobGroup, "Location", capture.location, { field: "location", kind: "system" });
  const workMode = displayWorkMode(capture.workMode);
  appendField(
    jobGroup,
    "Work type",
    workMode ?? "In person (the page does not say)",
    workMode ? { field: "workMode", kind: "system" } : { kind: "display" },
  );
  const about = {
    field: "description",
    kind: "system",
    ...(capture.descriptionUnavailableReason === "too_long"
      ? {
          unavailableMessage:
            "The description is longer than 50,000 characters. No shortened description is shared.",
        }
      : capture.descriptionUnavailableReason === "source_too_large"
        ? {
            unavailableMessage:
              "The description is too large to read safely. No shortened description is shared.",
          }
        : {}),
  } as const;
  let description: HTMLElement | undefined;
  if (capture.description) {
    // One press shows every word that is sent.
    const fold = document.createElement("details");
    fold.id = "description-details";
    fold.className = "source-details";
    const line = document.createElement("summary");
    line.textContent = "Description found";
    fold.append(line);
    appendField(fold, "Description", capture.description, about);
    description = fold;
  } else appendField(jobGroup, "Description", undefined, about);

  const sourceDetails = document.createElement("details");
  sourceDetails.id = "source-details";
  sourceDetails.className = "source-details";
  const sourceHeading = document.createElement("summary");
  const sourceTitle = document.createElement("span");
  sourceTitle.textContent = "Where it was found";
  const sourceSummary = document.createElement("span");
  sourceSummary.id = "source-summary";
  sourceSummary.className = "summary-status";
  sourceHeading.append(sourceTitle, sourceSummary);
  const sourceFields = document.createElement("div");
  sourceFields.className = "source-fields";
  appendField(sourceFields, "Site", capture.provider === "other" ? "Website" : capture.provider, {
    kind: "system",
    translateNo: true,
  });
  appendField(sourceFields, "Kind of page", capture.pageVariant, {
    kind: "system",
    translateNo: true,
  });
  appendField(
    sourceFields,
    "Sent by",
    `Browser extension ${chrome.runtime.getManifest().version}`,
    { kind: "system", translateNo: true },
  );
  appendField(sourceFields, "Address", capture.sourceUrl, {
    expandable: "source-url",
    kind: "system",
    translateNo: true,
  });
  if (capture.provider !== "other")
    appendField(sourceFields, "Job number", capture.externalJobId, {
      field: "externalJobId",
      kind: "system",
      translateNo: true,
    });
  sourceDetails.append(sourceHeading, sourceFields);
  fieldList.append(jobGroup, ...(description ? [description] : []), sourceDetails);

  showPreview(true);
  detail.textContent = authenticated ? "" : "Sign in to share this job.";
  loginButton.classList.remove("quiet");
  updateSelectionSummary();
  renderDeliveryReadiness();
  // A page read for a click on the toolbar icon leaves the keyboard where it is.
  if (pressed) previewHeading.focus();
}

function successMessage(action: string, response: ExtensionResponse): string | undefined {
  if (!response.ok) return undefined;
  if (action === "enqueue") {
    switch (response.deliveryOutcome) {
      case "acknowledged":
        return `Job received for review. ${reviewStepText(currentCapture?.provider)}`;
      case "pending":
        return "The job is saved on this device, but it is not known yet whether it was shared. ApplyDash tries again by itself; do not share it again.";
      case "stopped":
        return "Sharing stopped, and it is not known whether the job arrived. Contact support before you share it again.";
      case "blocked":
        return "This job waits for the account that shared it. Sign in with that account; do not share it again.";
      default:
        return "It is not known whether the job was shared. Do not share it again until that is clear.";
    }
  }
  if (action === "retry")
    return "The waiting jobs were tried again. See Jobs waiting to be shared.";
  if (action === "retry_stopped") {
    return "The stopped jobs are being shared again. Each is added once at most.";
  }
  if (action === "clear_stopped") return "The stopped jobs were removed from this device.";
  if (action === "clear_queue") return "All waiting jobs were removed from this device.";
  return undefined;
}

/** Which page is in front of the candidate: the tab and, once the extension may see it, its address. */
async function activeTabKey(): Promise<string> {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab?.id === undefined ? "" : `${tab.id}|${tab.url ?? ""}`;
  } catch {
    return "";
  }
}

/**
 * The browser shares a tab with the extension only when its toolbar icon is clicked there, and an
 * open panel keeps no access to the next tab. Say so before the candidate tries to inspect.
 */
const inspectHint = document.querySelector<HTMLElement>("#inspect-hint");
const INSPECT_HINT = inspectHint?.textContent ?? "";
function renderTabAccess(key: string): void {
  if (!inspectHint) return;
  inspectHint.textContent =
    key !== "" && key.endsWith("|")
      ? "ApplyDash cannot see this tab yet. Click the ApplyDash icon in the browser toolbar, and it reads the job on this page."
      : INSPECT_HINT;
}

async function invoke(message: Record<string, unknown>): Promise<ExtensionResponse> {
  const response = await send(message);
  // Signing out must never be followed by signing in again.
  if (response.status && message.action !== "logout") await renewSession(response.status);
  return response;
}

async function send(message: Record<string, unknown>): Promise<ExtensionResponse> {
  const action = String(message.action ?? "status");
  const busyAction = action === "enqueue" ? String(message.intent ?? action) : action;
  setBusy(true, busyAction);
  let read: PageRead | undefined;
  let gone: Promise<ExtensionResponse> | undefined;
  if (action.startsWith("capture")) {
    gone = new Promise((resolve) => {
      read = {
        left: false,
        leave() {
          this.left = true;
          resolve({ ok: false });
        },
      };
    });
    pageRead = read;
    if (action === "capture") showReading(true);
  }
  try {
    const inspected = read ? await activeTabKey() : undefined;
    if (read && inspected !== undefined) read.key = inspected;
    const answer = chrome.runtime.sendMessage(message) as Promise<ExtensionResponse>;
    const response = await (gone ? Promise.race([answer, gone]) : answer);
    if (read?.left) return response;
    if (inspected !== undefined && response.capture) {
      previewTabKey = inspected;
      currentTabKey = inspected;
    }
    renderStatus(response);
    if (
      action === "shared_jobs_refresh" &&
      response.sharedJobsState &&
      contributionsPanel &&
      sharedJobsStatus
    ) {
      unfold(contributionsPanel);
      sharedJobsStatus.focus();
    }
    if (response.capture) {
      renderCapture(response.capture, action === "capture");
    } else if (action === "capture" && !response.ok) {
      currentCapture = undefined;
      showPreview(false);
      updateControlState();
    }
    const confirmation = successMessage(action, response);
    if (confirmation) detail.textContent = confirmation;
    return response;
  } catch {
    const response: ExtensionResponse = {
      error: "The extension did not respond. Close and reopen it, then try again.",
      ok: false,
    };
    renderStatus(response);
    return response;
  } finally {
    // One that was left has already made way for what came after it.
    if (!read?.left) {
      if (read) endRead();
      setBusy(false);
    }
  }
}

function endRead(): void {
  pageRead = undefined;
  showReading(false);
}

/** The candidate is on another page: the panel is free again at once. */
function leaveRead(): void {
  pageRead?.leave();
  endRead();
  setBusy(false);
}

async function contribute(capture: SanitizedJobCapture): Promise<void> {
  contributeButton.textContent = "Sharing…";
  renderContributeOutcome("");
  const message = { action: "enqueue", approvedFields: selectedFields(), intent: "contribute" };
  const response = await invoke(message);
  // The candidate can move to another page while the job is sent; its preview has its own answer.
  if (currentCapture !== capture) return;
  if (response.ok) addedCapture = capture;
  const received = response.ok && response.deliveryOutcome === "acknowledged";
  contributeButton.textContent = received ? "Job shared" : CONTRIBUTE_LABEL;
  const outcome =
    successMessage("enqueue", response) ?? response.error ?? "The job was not shared. Try again.";
  renderContributeOutcome(
    received && contributionsPanel
      ? `${outcome} Check the decision under More options, Your shared jobs, in about 10 minutes.`
      : outcome,
  );
  updateControlState();
  contributeOutcome.focus();
}

loginButton.addEventListener("click", () => void invoke({ action: "login" }));
retrySessionButton.addEventListener("click", () => void retrySession());
window.addEventListener("online", () => {
  if (retriedByItself || busy || renewal !== "unreached") return;
  retriedByItself = true;
  void retrySession();
});
logoutButton.addEventListener("click", () => {
  appealOutcome = undefined;
  if (ownerActionStatus) ownerActionStatus.textContent = "";
  currentCapture = undefined;
  currentDelivery = undefined;
  showPreview(false);
  authenticated = false;
  renderReceipts([], "sign_in_required");
  void invoke({ action: "logout" });
});
sharedJobsRefreshButton?.addEventListener(
  "click",
  () => void invoke({ action: "shared_jobs_refresh" }),
);
inspectButton.addEventListener("click", () => {
  if (!busy) void invoke({ action: "capture" });
});
retryButton?.addEventListener("click", () => void invoke({ action: "retry" }));
retryStoppedButton?.addEventListener("click", () => {
  if (
    window.confirm(
      "Share the stopped jobs again now? The same details are sent, and each job is added once at most.",
    )
  ) {
    void invoke({ action: "retry_stopped" });
  }
});
clearStoppedButton?.addEventListener("click", () => void invoke({ action: "clear_stopped" }));
clearQueueButton?.addEventListener("click", () => {
  if (window.confirm("Remove every waiting and stopped job from this device?")) {
    void invoke({ action: "clear_queue" });
  }
});
contributeButton.addEventListener("click", () => {
  if (currentCapture && currentDelivery?.contribution.ready) void contribute(currentCapture);
});
cancelAppeal?.addEventListener("click", () => appealDialog?.close());
appealDialog?.addEventListener("close", () => {
  if (appealEvidence) appealEvidence.value = "";
  appealContributionId = undefined;
});
appealForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!appealEvidence || !appealDialog || appealSubmitting || busy) return;
  const evidenceText = appealEvidence.value;
  const contributionId = appealContributionId;
  if (!contributionId || !evidenceText.trim() || !window.confirm("Send this appeal now?")) return;
  appealSubmitting = true;
  setBusy(true, "appeal");
  let dispatched = false;
  try {
    const evidenceDigestSha256 = await appealEvidenceDigest(evidenceText);
    appealDialog.close();
    dispatched = true;
    const response = await invoke({
      action: "appeal",
      confirmed: true,
      contributionId,
      evidenceDigestSha256,
    });
    const confirmed =
      response.ok &&
      response.receipts?.some(
        (receipt) => receipt.contributionId === contributionId && receipt.trust?.appealed,
      );
    appealOutcome = !authenticated
      ? undefined
      : confirmed
        ? "Appeal recorded. Another reviewer will decide."
        : response.ownerAction === "version_conflict"
          ? "Appeal not recorded: this job changed meanwhile. Press Refresh status and contact support before you send it again."
          : "It is not known whether the appeal arrived. Press Refresh status and contact support before you send it again.";
    if (ownerActionStatus && authenticated && appealOutcome) {
      ownerActionStatus.textContent = appealOutcome;
      ownerActionStatus.focus();
    }
  } catch {
    const message = dispatched
      ? "It is not known whether the appeal arrived. Press Refresh status and contact support before you send it again."
      : "The appeal could not be prepared. Nothing was submitted. Your text is still available; try again.";
    detail.textContent = message;
    // Keep the failure inside the modal so it is visible while the modal remains open.
    let failure = appealForm.querySelector<HTMLElement>("[data-appeal-error]");
    if (!failure) {
      failure = document.createElement("p");
      failure.dataset.appealError = "true";
      failure.setAttribute("role", "alert");
      appealForm.append(failure);
    }
    failure.textContent = message;
  } finally {
    appealSubmitting = false;
    setBusy(false);
  }
});

/**
 * A click on the toolbar icon is the one thing besides Read this page that has a page read. The
 * worker knows which page was clicked and reads that one only; without a click it reads nothing.
 */
async function readClickedPage(): Promise<void> {
  if (busy || document.documentElement.hasAttribute("data-application-open")) return;
  if (currentCapture && (await activeTabKey()) === previewTabKey) return;
  if (!busy) await invoke({ action: "capture_clicked" });
}

renderDeliveryReadiness();
mountApplicationHandoff();
if (extensionConfiguration.applicationHandoffWebOrigin)
  resultLink(
    node<HTMLElement>("#open-applydash"),
    "Open ApplyDash",
    new URL("/jobs", extensionConfiguration.applicationHandoffWebOrigin).href,
  );
showPreview(false);
let ready = invoke({ action: "status" }).then(readClickedPage);
chrome.runtime.onMessage?.addListener((message: unknown, sender) => {
  if (isIconNotice(message, sender, chrome.runtime.id))
    ready = ready.then(readClickedPage, readClickedPage);
  if (pageRead && isReadingNotice(message, sender, chrome.runtime.id)) showReading(true);
  return false;
});

// The side panel stays open while the candidate changes tabs, so it follows the page in front of
// them: a preview belongs to the page it was made from, and readiness is read again on a new page.
void activeTabKey().then((key) => {
  currentTabKey = key;
  renderTabAccess(key);
});
followActiveTab(async () => {
  const key = await activeTabKey();
  renderTabAccess(key);
  if (pageRead?.key !== undefined && pageRead.key !== key) leaveRead();
  if (key === currentTabKey) return;
  currentTabKey = key;
  if (currentCapture && key !== previewTabKey) {
    currentCapture = undefined;
    showPreview(false);
    updateControlState();
  }
  if (!busy) void invoke({ action: "status" });
});
