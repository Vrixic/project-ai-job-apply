import {
  validateApplication,
  validateApplicationApplyIntent,
  validateApplicationExecutionChoicesApplyResult,
  validateApplicationExecutionDraftResult,
  validateApplicationUploadedResumeFile,
} from "@ai-job-apply/api-contracts/browser-validators";
import { websiteJobUrl } from "@ai-job-apply/api-contracts/website-job-url";
import { employerPageForSource } from "@ai-job-apply/ats-sdk/observed-form";
import type { AdapterRegistry } from "@ai-job-apply/ats-sdk/registry";
import { executeApprovedApplication } from "./application-executor";
import { parseHandoffLink, readApprovedHandoff, readJson } from "./application-handoff";
import { decideChoiceAnswers, tooUnsure } from "./choice-answer-api";
import {
  employerSitePage,
  type FormLink,
  findApplicationForm,
  findApplyPage,
  formLinkAccepts,
  formPageProblem,
  parseFormLink,
  readApplyLinks,
  readFormAddresses,
  readFormPageNames,
  websiteJobPage,
  websiteSources,
} from "./form-link";
import { createNarrativeAnswerSession } from "./narrative-answer-session";
import {
  createNativeMaterialTransfer,
  type NativeTransferSelection,
  type TransferredNativeFile,
  UPLOADED_RESUME_MAXIMUM_BYTES,
} from "./native-material-transfer";
import { sameNativeTransferBinding } from "./native-transfer-binding";
import {
  type AskedQuestion,
  MESSAGES_QUESTION,
  type Suggestion,
  withSavedAnswers,
} from "./open-question-suggestions";
import { applicationProviders, fillProviderForUrl, providerForUrl } from "./providers";
import { outcomeUnknown } from "./run-result";
import { type AnswerToSave, createSavedAnswers } from "./saved-answers";
import { isTokenRenewal } from "./session-change";
import {
  isOpenPanelRequest,
  notifyPanel,
  OPEN_PANEL_RECEIPT,
  OPEN_PANEL_REQUEST,
  openSidePanel,
} from "./side-panel";
import { siteAccessBuilt, siteDeclined, siteHeld } from "./site-access";
import { createStepChoiceSession } from "./step-choices";
import type { StepQuestionPick } from "./step-question-pick";
import { askToRestart } from "./step-restart";
import { askToReveal } from "./step-reveal";
import type { HandedOverApplication } from "./submission-watch";
import { askForWebsiteForm } from "./website/check";

const unavailable = () => Error("NativeMaterialTransferUnavailable");

/** The whole drafting step for one page: a few seconds a question, up to five questions. */
const DRAFT_BUDGET_MS = 110_000;
/** How often the job's own page is looked at for a form of its own before it counts as none. */
const WEBSITE_LOOKS = 3;
const WEBSITE_LOOK_AGAIN_MS = 700;

/** What the candidate is asked to confirm; `option` is absent when they pick one of `options`. */
type Proposal = Pick<Suggestion, "question" | "option" | "remember"> & { options?: string[] };

/** Reading the unanswered choices, asking the Gateway and choosing the decided ones for one page. */
const CHOICE_STEP_BUDGET_MS = 90_000;
/** A restricted proposal waits this long for the candidate to confirm it. */
const PROPOSAL_MS = 30 * 60_000;

/** How long the panel still says how an application ended. */
const OUTCOME_MS = 60 * 60_000;

/** How long a form found behind the employer's page may wait for the candidate to open it. */
const FORM_LINK_MS = 10 * 60_000;

/** How long the panel waits for the website to arm the extension before it stops saying so. */
const PREPARING_MS = 90_000;
/** How often a run in progress touches the extension API so Chrome keeps its worker. */
const RUN_HEARTBEAT_MS = 20_000;

/** The job's name, for the panel. */
export interface JobName {
  title: string;
  company: string;
}

/** Composition is installed only in the separate execution build. No provider or token transport. */
export function installNativeTransferBackground(options: {
  webOrigin: string;
  apiOrigin: string;
  registry: AdapterRegistry;
  identity(signal: AbortSignal): Promise<{ accessToken: string; identityFence: string }>;
  /** Watches the page for the employer's confirmation once a run left the submit to the candidate. */
  onHandedOver?(handedOver: HandedOverApplication): void;
}) {
  let generation = 0;
  let selecting: AbortController | undefined;
  // Restricted decisions (ADR-061) are only proposals until the candidate confirms each one. In
  // memory only, bound to the exact page they were made for, and gone with the selection.
  // The required choice questions the page showed before the fill (ADR-061), kept for the choice
  // step. Employer text only; in memory only, for this exact page and a few minutes.
  let pendingChoices:
    | {
        page: string;
        formHash: string;
        expiresAt: number;
        questions: AskedQuestion[];
        /** Questions a fixed rule explains, most with an answer to suggest: these questions are never sent to AI. */
        suggestions: Suggestion[];
      }
    | undefined;
  let proposals:
    | {
        page: string;
        formHash: string;
        expiresAt: number;
        items: Map<string, Proposal>;
      }
    | undefined;
  // The website asked for the panel when Apply was pressed, and has not armed the extension yet.
  // The panel shows that it is preparing instead of an empty review link. In memory only.
  let preparingUntil = 0;
  // Which step of a selection last ran, so a refusal can say where it stopped. Never any content.
  let stage = "";
  // The candidate's Cancel for the run in progress, if any. In memory only.
  let running: AbortController | undefined;
  /** The application a run in progress may submit. */
  let submitting: string | undefined;
  // Identifiers only, in memory only. The packet itself is always re-read with the extension's own
  // session; this just lets the popup find the application without a pasted link.
  let intent:
    | {
        reviewLink: string;
        applicationId: string;
        jobId: string;
        packetId: string;
        packetHash: string;
        deadline: number;
        timer: ReturnType<typeof setTimeout>;
      }
    | undefined;
  // The popup-facing part (link and deadline only) also lives in session storage so a restarted
  // service worker does not forget a pending Apply. It is cleared with the in-memory copy.
  /**
   * How the last run left its application, so a panel that is opened again never offers to send one
   * that went out or may have. `open`: it did not go out, and the candidate may still submit it.
   * Identifiers and the job's name only, also in session storage for a restarted worker.
   */
  interface Outcome {
    reviewLink: string;
    state: "open" | "unknown" | "submitted";
    deadline: number;
    job?: JobName;
  }
  let outcome: Outcome | undefined;
  /** Changes when everything is cleared, so a run that ends later remembers nothing. */
  let cleared = 0;
  /** The name of the job the candidate approved, as ApplyDash itself gave it. */
  let jobName: ({ reviewLink: string } & JobName) | undefined;
  const outcomeStorageKey = "applicationOutcome";
  const named = (reviewLink: string): { job?: JobName } =>
    jobName?.reviewLink === reviewLink
      ? { job: { title: jobName.title, company: jobName.company } }
      : {};
  function rememberOutcome(reviewLink: string, state: Outcome["state"]): Outcome {
    const next = { reviewLink, state, deadline: Date.now() + OUTCOME_MS, ...named(reviewLink) };
    outcome = next;
    try {
      void chrome.storage.session?.set({ [outcomeStorageKey]: next })?.catch(() => undefined);
    } catch {
      // The in-memory copy is enough while the worker lives.
    }
    return next;
  }
  function clearOutcome() {
    outcome = undefined;
    try {
      void chrome.storage.session?.remove(outcomeStorageKey)?.catch(() => undefined);
    } catch {
      // See above.
    }
  }
  async function currentOutcome(): Promise<Outcome | undefined> {
    if (!outcome)
      try {
        const stored = (await chrome.storage.session?.get(outcomeStorageKey))?.[
          outcomeStorageKey
        ] as Outcome | undefined;
        if (
          typeof stored?.reviewLink === "string" &&
          typeof stored.deadline === "number" &&
          ["open", "unknown", "submitted"].includes(stored.state)
        )
          outcome ??= stored;
      } catch {
        // See above.
      }
    return outcome && Date.now() < outcome.deadline ? outcome : undefined;
  }
  const intentStorageKey = "applicationApplyIntent";
  function clearIntent() {
    if (intent) clearTimeout(intent.timer);
    intent = undefined;
    try {
      void chrome.storage.session?.remove(intentStorageKey)?.catch(() => undefined);
    } catch {
      // Session storage is a convenience; the in-memory state is authoritative.
    }
  }
  function rememberIntent(reviewLink: string, deadline: number) {
    try {
      void chrome.storage.session
        ?.set({ [intentStorageKey]: { reviewLink, deadline } })
        ?.catch(() => undefined);
    } catch {
      // See above.
    }
  }
  /**
   * The form found behind the employer's own page, for one application and account (ADR-070). It
   * holds identifiers and addresses only, and is also kept in session storage so a restarted worker
   * still knows the form the candidate opened. `page` is where it was found, until it is opened.
   */
  let formLink:
    | {
        link: FormLink;
        deadline: number;
        approvalDeadline: number;
        page?: { tabId: number; url: string };
      }
    | undefined;
  const formLinkStorageKey = "applicationFormLink";
  function clearFormLink() {
    formLink = undefined;
    try {
      void chrome.storage.session?.remove(formLinkStorageKey)?.catch(() => undefined);
    } catch {
      // See above.
    }
  }
  async function currentFormLink(): Promise<FormLink | undefined> {
    if (formLink) return Date.now() < formLink.deadline ? formLink.link : undefined;
    try {
      const stored = (await chrome.storage.session?.get(formLinkStorageKey))?.[
        formLinkStorageKey
      ] as { link?: unknown; deadline?: unknown } | undefined;
      return typeof stored?.deadline === "number" && Date.now() < stored.deadline
        ? parseFormLink(stored.link)
        : undefined;
    } catch {
      return undefined;
    }
  }
  /**
   * The pages the panel opened by itself for one pending Apply. Each kind is opened once, so a
   * candidate who goes back stays there. Also in session storage, for a restarted worker.
   */
  type AutomaticStep = "apply-page" | "form";
  const automaticStorageKey = "applicationAutomaticSteps";
  type AutomaticSteps = { reviewLink: string; steps: AutomaticStep[] };
  let automatic: AutomaticSteps | undefined;
  function clearAutomatic() {
    automatic = undefined;
    try {
      void chrome.storage.session?.remove(automaticStorageKey)?.catch(() => undefined);
    } catch {
      // See above.
    }
  }
  async function automaticSteps(reviewLink: string): Promise<AutomaticStep[]> {
    if (!automatic)
      try {
        const stored = (await chrome.storage.session?.get(automaticStorageKey))?.[
          automaticStorageKey
        ] as AutomaticSteps | undefined;
        if (typeof stored?.reviewLink === "string" && Array.isArray(stored.steps))
          automatic ??= stored;
      } catch {
        // See above.
      }
    return automatic?.reviewLink === reviewLink ? automatic.steps : [];
  }
  function rememberAutomatic(reviewLink: string, steps: AutomaticStep[]) {
    automatic = { reviewLink, steps };
    try {
      void chrome.storage.session
        ?.set({ [automaticStorageKey]: automatic })
        ?.catch(() => undefined);
    } catch {
      // See above.
    }
  }
  async function restoredIntent(): Promise<{ reviewLink: string; deadline: number } | undefined> {
    try {
      const stored = (await chrome.storage.session?.get(intentStorageKey))?.[intentStorageKey] as
        | { reviewLink?: unknown; deadline?: unknown }
        | undefined;
      return typeof stored?.reviewLink === "string" &&
        typeof stored.deadline === "number" &&
        Date.now() < stored.deadline
        ? { reviewLink: stored.reviewLink, deadline: stored.deadline }
        : undefined;
    } catch {
      return undefined;
    }
  }
  const transfer = createNativeMaterialTransfer({
    webOrigin: options.webOrigin,
    registry: options.registry,
    async revalidate(selection, signal) {
      const proof = await protectedSelection(
        selection.reviewLink,
        selection.tabId,
        signal,
        selection.documentId,
        selection.formLink,
      );
      if (!sameNativeTransferBinding(proof, selection)) throw unavailable();
    },
  });

  // The answer icon (ADR-057) follows the page the candidate prepared and nothing else.
  const answers = createNarrativeAnswerSession({
    apiOrigin: options.apiOrigin,
    identity: options.identity,
    async inject({ tabId, documentId }) {
      await chrome.scripting.executeScript({
        target: { tabId, documentIds: [documentId] },
        files: ["narrative-answer.js"],
        world: "ISOLATED",
      });
    },
  });
  chrome.runtime.onMessage.addListener((message: unknown, sender, respond) => {
    const reply = answers.handle(message, sender);
    if (!reply) return false;
    void reply.then(respond, () => respond({ status: "error", reason: "failed" }));
    return true;
  });

  // Choice questions a run of several pages meets on its way (ADR-061), for that run's page only.
  const savedAnswers = createSavedAnswers({
    apiOrigin: options.apiOrigin,
    identity: options.identity,
  });
  const stepChoices = createStepChoiceSession({
    apiOrigin: options.apiOrigin,
    identity: options.identity,
    savedAnswers,
  });
  chrome.runtime.onMessage.addListener((message: unknown, sender, respond) => {
    const reply = stepChoices.handle(message, sender);
    if (!reply) return false;
    void reply.then(respond, () => respond({ error: "ApplicationStepChoicesUnavailable" }));
    return true;
  });

  /** The exact page of the latest run, so its open questions can be shown after it ended too. */
  let runPage: { tabId: number; documentId: string } | undefined;

  const hexNonce = () => {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    bytes.fill(0);
    return hex;
  };

  /** The page the candidate prepared, proven again (approval, packet, page), with the script in it. */
  async function provenPage(
    reviewLink: string,
    signal: AbortSignal,
    step: (where: string) => void,
  ) {
    const link = parseHandoffLink(reviewLink, options.webOrigin);
    const open = await chrome.tabs.query({ active: true, currentWindow: true });
    const tabId = open.length === 1 ? open[0]?.id : undefined;
    const held = link && tabId !== undefined ? transfer.holds(link.href, tabId) : undefined;
    if (!held) throw unavailable();
    step("proof");
    const proof = await protectedSelection(
      reviewLink,
      held.page.tabId,
      signal,
      held.page.documentId,
      held.formLink,
    );
    if (proof.applicationId !== held.page.applicationId) throw unavailable();
    step("script");
    await chrome.scripting.executeScript({
      target: { tabId: held.page.tabId, documentIds: [held.page.documentId] },
      files: ["application-execution.js"],
      world: "ISOLATED",
    });
    return held;
  }

  function messagePage(
    page: { tabId: number; documentId: string },
    message: unknown,
    signal: AbortSignal,
  ): Promise<unknown> {
    return Promise.race([
      chrome.tabs.sendMessage(page.tabId, message, { documentId: page.documentId, frameId: 0 }),
      new Promise<never>((_, reject) => {
        signal.addEventListener("abort", () => reject(unavailable()), { once: true });
      }),
    ]);
  }

  // Selecting the page again keeps the pending Apply: only identity changes and Clear end it.
  function clearSelection() {
    proposals = undefined;
    pendingChoices = undefined;
    generation++;
    selecting?.abort();
    selecting = undefined;
    transfer.clear();
  }
  function clear() {
    preparingUntil = 0;
    jobName = undefined;
    cleared++;
    clearOutcome();
    clearIntent();
    clearFormLink();
    clearAutomatic();
    clearSelection();
    answers.clear();
  }

  /** Pulls the candidate's own original with the extension's session and verifies it exactly. */
  async function pullUploadedResume(
    selected: NativeTransferSelection,
    signal: AbortSignal,
  ): Promise<TransferredNativeFile> {
    const uploaded = selected.uploadedResume;
    if (!uploaded) throw unavailable();
    const session = await options.identity(signal);
    if (session.identityFence !== selected.ownerFence || signal.aborted) throw unavailable();
    const value = await readJson(
      new URL(`/v1/applications/${selected.applicationId}/resume/uploaded`, options.apiOrigin),
      session.accessToken,
      signal,
      3_800_000,
    );
    if (
      !validateApplicationUploadedResumeFile(value) ||
      value.documentId !== uploaded.documentId ||
      value.sha256 !== uploaded.sha256 ||
      value.sizeBytes > UPLOADED_RESUME_MAXIMUM_BYTES ||
      value.mediaType !==
        (value.format === "pdf"
          ? "application/pdf"
          : "application/vnd.openxmlformats-officedocument.wordprocessingml.document")
    )
      throw unavailable();
    const bytes = Uint8Array.from(atob(value.contentBase64), (character) =>
      character.charCodeAt(0),
    );
    value.contentBase64 = "";
    try {
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      const hash = [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
      digest.fill(0);
      if (
        signal.aborted ||
        bytes.byteLength !== value.sizeBytes ||
        hash !== uploaded.sha256 ||
        (value.format === "pdf"
          ? new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-"
          : bytes[0] !== 0x50 || bytes[1] !== 0x4b)
      )
        throw unavailable();
    } catch {
      bytes.fill(0);
      throw unavailable();
    }
    return {
      kind: "uploaded_resume",
      format: value.format,
      mediaType: value.mediaType,
      sha256: value.sha256,
      bytes,
    };
  }

  /**
   * Whether the job's own page shows a form the general filler takes (ADR-071): the empty stage, or
   * the one to stop with. A form on one of the four systems behind the page goes first. Many pages
   * draw their form a moment after they load, so an empty page is looked at again.
   */
  async function websitePageStage(
    page: { tabId: number; documentId: string },
    signal: AbortSignal,
  ): Promise<string> {
    for (let look = 0; look < WEBSITE_LOOKS; look++) {
      if (look) await new Promise((resolve) => setTimeout(resolve, WEBSITE_LOOK_AGAIN_MS));
      if (signal.aborted) return "employer-tab";
      const read = await chrome.scripting.executeScript({
        target: { tabId: page.tabId, documentIds: [page.documentId] },
        func: readFormAddresses,
      });
      if (read.length !== 1 || !Array.isArray(read[0]?.result)) return "employer-tab";
      const behind = findApplicationForm(read[0].result);
      if (!("refused" in behind) || behind.refused !== "none") return "employer-tab";
      const kind = await askForWebsiteForm(page);
      if (kind === "form") return "";
      if (kind === "sign-in") return "form-sign-in";
    }
    return "employer-tab";
  }

  async function protectedSelection(
    reviewLink: string,
    tabId: number,
    signal: AbortSignal,
    documentId?: string,
    /** The form an existing selection is tied to; a new selection uses the one that was found. */
    boundForm?: FormLink,
  ): Promise<NativeTransferSelection> {
    stage = "employer-tab";
    const link = parseHandoffLink(reviewLink, options.webOrigin);
    const tab = await chrome.tabs.get(tabId);
    const provider = tab.url ? fillProviderForUrl(tab.url) : undefined;
    if (!link || !tab.url || tab.incognito || !provider || signal.aborted) throw unavailable();
    const tabUrl = tab.url;
    stage = "sign-in";
    const session = await options.identity(signal);
    stage = "approval";
    // The job's own address, as always; or the one form found behind it for this application.
    const candidateForm = boundForm ?? (documentId ? undefined : await currentFormLink());
    let usedForm: FormLink | undefined;
    // The general filler takes only the job's own page (ADR-071). Its address may name a section.
    const website = provider.id === "website";
    const snapshot = await readApprovedHandoff(
      link,
      (website && websiteJobUrl(tabUrl)) || tabUrl,
      options.apiOrigin,
      session.accessToken,
      signal,
      (job) => {
        if (website) {
          const ownPage = boundForm === undefined && websiteJobPage(job, tabUrl);
          // Not a page of this job: the search for a form behind it goes on as before (ADR-070).
          if (!ownPage) stage = "employer-tab";
          return ownPage;
        }
        if (job.sources.some((source) => employerPageForSource(source.canonicalUrl, tabUrl)))
          return boundForm === undefined;
        if (
          !candidateForm ||
          !formLinkAccepts(
            candidateForm,
            { applicationId: link.applicationId, ownerFence: session.identityFence },
            job,
            tabUrl,
          )
        )
          return false;
        usedForm = candidateForm;
        return true;
      },
    );
    const application = await readJson(
      new URL(`/v1/applications/${link.applicationId}`, options.apiOrigin),
      session.accessToken,
      signal,
    );
    stage = "application";
    const packet = validateApplication(application) ? application.currentPacket : undefined;
    const approval = validateApplication(application) ? application.approval : undefined;
    if (
      !validateApplication(application) ||
      !packet ||
      !approval ||
      application.id !== link.applicationId ||
      application.canonicalJobId !== link.jobId ||
      application.revision !== snapshot.revision ||
      packet.packetHash !== snapshot.packetHash ||
      approval.id !== snapshot.approvalId ||
      application.currentAction !== "ready_to_submit"
    )
      throw unavailable();
    stage = "page-access";
    const documents = await chrome.scripting.executeScript({
      target: documentId ? { tabId, documentIds: [documentId] } : { tabId, frameIds: [0] },
      func: () => ({ url: location.href, topFrame: window.top === window }),
    });
    stage = "page-match";
    const captured = documents[0];
    const identity = await options.identity(signal);
    const current = await chrome.tabs.get(tabId);
    if (
      signal.aborted ||
      documents.length !== 1 ||
      captured?.frameId !== 0 ||
      !captured.documentId ||
      (documentId && captured.documentId !== documentId) ||
      !captured.result?.topFrame ||
      captured.result.url !== tab.url ||
      current.url !== tab.url ||
      current.incognito ||
      identity.identityFence !== session.identityFence ||
      Date.now() >= snapshot.deadline
    )
      throw unavailable();
    if (website && !documentId) {
      stage = await websitePageStage({ tabId, documentId: captured.documentId }, signal);
      if (stage) throw unavailable();
    }
    if (usedForm) {
      const names = await chrome.scripting.executeScript({
        target: { tabId, documentIds: [captured.documentId] },
        func: readFormPageNames,
      });
      stage = "form-page";
      const shown = names.length === 1 ? names[0] : undefined;
      if (shown?.documentId !== captured.documentId || !shown.result || signal.aborted)
        throw unavailable();
      const problem = formPageProblem(usedForm.form, shown.result, {
        title: snapshot.title,
        company: { id: "", name: snapshot.company },
      });
      if (problem) {
        stage = `form-${problem}`;
        throw unavailable();
      }
    }
    stage = "resume";
    const materials = packet.temporaryMaterials ?? [];
    // The packet, never the website, says which resume to use: a generated file bound to its
    // original generation, otherwise the candidate's own uploaded original bound by its digest.
    const resumeField = packet.fields.find((field) => field.fieldKey === "documents.resume");
    const uploadedDocumentId = resumeField?.sourceFactIds[0];
    const uploadedResume =
      !materials.length &&
      packet.artifactHashes.resume &&
      resumeField?.origin === "confirmed_fact" &&
      resumeField.value === packet.artifactHashes.resume &&
      uploadedDocumentId
        ? { documentId: uploadedDocumentId, sha256: packet.artifactHashes.resume }
        : undefined;
    if (!materials.length && !uploadedResume) throw unavailable();
    jobName = { reviewLink: link.href, title: snapshot.title, company: snapshot.company };
    return {
      applicationId: application.id,
      packetId: packet.id,
      packetHash: packet.packetHash,
      approvalId: approval.id,
      revision: application.revision,
      approvalExpiresAtMs: Date.parse(approval.expiresAt),
      materials,
      ...(uploadedResume ? { uploadedResume } : {}),
      reviewLink: link.href,
      jobId: link.jobId,
      ownerFence: identity.identityFence,
      tabId,
      documentId: captured.documentId,
      employerUrl: tab.url,
      variantId: provider.variantId,
      ...(usedForm ? { formLink: usedForm } : {}),
    };
  }

  /**
   * The websites the approved job is stored under (ADR-071). The job says so, never the page in
   * front.
   */
  async function approvedSites(reviewLink: string, signal: AbortSignal): Promise<string[]> {
    const link = parseHandoffLink(reviewLink, options.webOrigin);
    if (!link) throw unavailable();
    const session = await options.identity(signal);
    let sites: string[] = [];
    await readApprovedHandoff(
      link,
      // No page is being matched here.
      `${options.apiOrigin}/`,
      options.apiOrigin,
      session.accessToken,
      signal,
      (job) => {
        sites = [
          ...new Set(
            websiteSources(job)
              .filter((source) => fillProviderForUrl(source)?.id === "website")
              .map((source) => new URL(source).host),
          ),
        ];
        return sites.length > 0;
      },
    );
    if ((await options.identity(signal)).identityFence !== session.identityFence)
      throw unavailable();
    return sites;
  }

  /** The site to ask about, and whether Chrome already allows it. */
  async function jobSite(reviewLink: string) {
    if (!siteAccessBuilt()) throw unavailable();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    try {
      const [site, ...others] = await approvedSites(reviewLink, controller.signal);
      // Chrome is asked about one site, so a job on several keeps the icon click.
      if (!site || others.length) throw unavailable();
      const held = await siteHeld(site);
      return { ok: true, site, held, declined: !held && (await siteDeclined(site)) };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * A site Chrome allows for good is open to the extension without a click, so none of its pages is
   * read before the application in progress is proven to be for a job on that site.
   */
  async function mayRead(reviewLink: string, url: string, signal: AbortSignal) {
    const { host } = new URL(url);
    if ((await siteHeld(host)) && !(await approvedSites(reviewLink, signal)).includes(host))
      throw unavailable();
  }

  /**
   * Finds the one application form behind the employer's own page on screen (ADR-070). It reads the
   * page's iframe and link addresses, only while the candidate has given access to it. Nothing is
   * filled or opened here.
   */
  async function findForm(reviewLink: string) {
    const fence = generation;
    let where = "form-page-access";
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    try {
      const link = parseHandoffLink(reviewLink, options.webOrigin);
      const open = await chrome.tabs.query({ active: true, currentWindow: true });
      const tab = open.length === 1 ? open[0] : undefined;
      if (!link || tab?.id === undefined || !tab.url || tab.incognito) throw unavailable();
      const { id: tabId, url } = tab;
      // Not a page an employer's own job can be stored under, such as a Workday posting on the way
      // to its form: there is nothing to look for, and a form already found stays.
      if (!websiteJobUrl(url)) {
        where = "employer-tab";
        throw unavailable();
      }
      clearFormLink();
      where = "form-job";
      await mayRead(link.href, url, controller.signal);
      where = "form-page-access";
      const read = await chrome.scripting.executeScript({
        target: { tabId, frameIds: [0] },
        func: readFormAddresses,
      });
      if (read.length !== 1 || read[0]?.frameId !== 0 || !Array.isArray(read[0].result))
        throw unavailable();
      const search = findApplicationForm(read[0].result);
      if ("refused" in search) {
        where = `form-${search.refused}`;
        throw unavailable();
      }
      const { form } = search;
      where = "sign-in";
      const session = await options.identity(controller.signal);
      where = "form-job";
      let sourceUrl: string | undefined;
      const snapshot = await readApprovedHandoff(
        link,
        url,
        options.apiOrigin,
        session.accessToken,
        controller.signal,
        (job) => {
          sourceUrl = websiteSources(job).find((source) => employerSitePage(source, url, form));
          return sourceUrl !== undefined;
        },
      );
      const provider = applicationProviders.find((candidate) => candidate.id === form.provider);
      if (
        !provider ||
        options.registry.status(provider.adapterId, provider.variantId, new Date()).mode !==
          "autofill"
      ) {
        where = "provider-off";
        throw unavailable();
      }
      where = "form-page-changed";
      const identity = await options.identity(controller.signal);
      const current = await chrome.tabs.get(tabId);
      if (
        !sourceUrl ||
        controller.signal.aborted ||
        fence !== generation ||
        current.url !== url ||
        identity.identityFence !== session.identityFence
      )
        throw unavailable();
      const deadline = Math.min(Date.now() + FORM_LINK_MS, snapshot.deadline);
      formLink = {
        link: {
          applicationId: link.applicationId,
          jobId: link.jobId,
          ownerFence: session.identityFence,
          sourceUrl,
          form,
        },
        deadline,
        approvalDeadline: snapshot.deadline,
        page: { tabId, url },
      };
      return {
        ok: true,
        provider: form.provider,
        account: form.tenant,
        title: snapshot.title,
        company: snapshot.company,
        expiresAtMs: deadline,
      };
    } catch {
      throw Object.assign(unavailable(), { stage: where });
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Follows the employer's own "Apply" link from the job's page to its apply page, in the same tab
   * (ADR-070). Only a link is followed, never a button, only from the job's stored address, and by
   * itself once for one pending Apply. Nothing is filled.
   */
  async function followApply(reviewLink: string, byItself = false) {
    const fence = generation;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    try {
      const link = parseHandoffLink(reviewLink, options.webOrigin);
      const open = await chrome.tabs.query({ active: true, currentWindow: true });
      const tab = open.length === 1 ? open[0] : undefined;
      if (!link || tab?.id === undefined || !tab.url || tab.incognito) throw unavailable();
      const { id: tabId, url } = tab;
      const page = websiteJobUrl(url);
      const steps = await automaticSteps(link.href);
      if (!page || (byItself && steps.includes("apply-page"))) throw unavailable();
      await mayRead(link.href, url, controller.signal);
      const read = await chrome.scripting.executeScript({
        target: { tabId, frameIds: [0] },
        func: readApplyLinks,
      });
      if (read.length !== 1 || read[0]?.frameId !== 0 || !Array.isArray(read[0].result))
        throw unavailable();
      const applyPage = findApplyPage(page, read[0].result);
      if (!applyPage) throw unavailable();
      const session = await options.identity(controller.signal);
      await readApprovedHandoff(
        link,
        url,
        options.apiOrigin,
        session.accessToken,
        controller.signal,
        (job) => websiteSources(job).includes(page),
      );
      const identity = await options.identity(controller.signal);
      const [current] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (
        controller.signal.aborted ||
        fence !== generation ||
        current?.id !== tabId ||
        current.url !== url ||
        identity.identityFence !== session.identityFence
      )
        throw unavailable();
      if (byItself) rememberAutomatic(link.href, [...steps, "apply-page"]);
      await chrome.tabs.update(tabId, { url: applyPage });
      return { ok: true };
    } catch {
      throw Object.assign(unavailable(), { stage: "apply-page-none" });
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * The form that was found opens as the top page of the same tab: by itself once for a pending
   * Apply, and after that on the candidate's press.
   */
  async function openForm(reviewLink: string, byItself = false) {
    const link = parseHandoffLink(reviewLink, options.webOrigin);
    const steps = link ? await automaticSteps(link.href) : [];
    if (byItself && steps.includes("form"))
      throw Object.assign(unavailable(), { stage: "form-opened-before" });
    const held = formLink;
    const page = held?.page;
    const open = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = open.length === 1 ? open[0] : undefined;
    if (
      !held ||
      !page ||
      held !== formLink ||
      Date.now() >= held.deadline ||
      link?.applicationId !== held.link.applicationId ||
      link.jobId !== held.link.jobId ||
      tab?.id !== page.tabId ||
      tab.url !== page.url
    )
      throw Object.assign(unavailable(), { stage: "form-page-changed" });
    // Opened once. From here it lasts as long as the approval, since the form may load again or
    // need the candidate to sign in first.
    formLink = {
      link: held.link,
      deadline: held.approvalDeadline,
      approvalDeadline: held.approvalDeadline,
    };
    try {
      void chrome.storage.session
        ?.set({ [formLinkStorageKey]: { link: held.link, deadline: held.approvalDeadline } })
        ?.catch(() => undefined);
    } catch {
      // The in-memory copy is enough while the worker lives.
    }
    if (byItself && link) rememberAutomatic(link.href, [...steps, "form"]);
    await chrome.tabs.update(page.tabId, { url: held.link.form.formUrl });
    return { ok: true };
  }

  chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
    if (change.url !== undefined || change.status === "loading") {
      // The new address, so a run's own move to the provider's confirmation page is not mistaken
      // for the candidate leaving the page.
      const url = change.url ?? tab?.url;
      transfer.documentChanged(tabId, url);
      // An application of several pages changes its address as it goes. The answers stay bound to
      // the same document either way: a page that really loaded again is another document.
      const page = answers.pageOf(tabId);
      const steps = page ? fillProviderForUrl(page)?.steps : undefined;
      if (!page || !url || !steps?.sameApplication(page, url)) answers.clear(tabId);
    }
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    transfer.documentChanged(tabId);
    answers.clear(tabId);
  });
  // A token refresh rewrites the session with new tokens for the same account: the candidate's
  // selection, resume and pending Apply stay. Signing in or out, or as someone else, ends them.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (
      area === "session" &&
      Object.hasOwn(changes, "auth0Session") &&
      !isTokenRenewal(changes.auth0Session)
    )
      clear();
  });
  chrome.runtime.onMessageExternal.addListener((message: unknown, sender, respond) => {
    const schema =
      message && typeof message === "object" && "schema" in message ? message.schema : undefined;
    if (schema === OPEN_PANEL_REQUEST) {
      // The website sends this in the turn of the candidate's Apply click, the only moment the
      // browser opens a panel, so it is handled before anything else. It carries no data; only the
      // website's own top document in a normal window may ask, and it can ask for nothing but this.
      const windowId = sender.tab?.windowId;
      if (
        !isOpenPanelRequest(message) ||
        sender.id ||
        sender.nativeApplication ||
        sender.origin !== options.webOrigin ||
        sender.frameId !== 0 ||
        sender.documentLifecycle !== "active" ||
        sender.tab?.incognito ||
        typeof windowId !== "number" ||
        windowId < 0
      ) {
        respond({ error: "ApplicationOpenPanelUnavailable" });
        return false;
      }
      preparingUntil = Date.now() + PREPARING_MS;
      const opened = openSidePanel(windowId);
      // A panel that is already open learns that an Apply started; a new one asks when it loads.
      notifyPanel();
      void opened.then((value) => respond({ schema: OPEN_PANEL_RECEIPT, opened: value }));
      return true;
    }
    if (schema === "application-apply-intent.v1") {
      void (async () => {
        const text = JSON.stringify(message);
        if (new TextEncoder().encode(text).byteLength > 4096) throw unavailable();
        const value: unknown = JSON.parse(text);
        // Chrome reports the address the page loaded with, not a later history.replaceState, so the
        // link comes from the validated identifiers. The verified origin and tab bind the sender.
        const link = validateApplicationApplyIntent(value)
          ? parseHandoffLink(
              `${options.webOrigin}/jobs?application=${value.applicationId}&job=${value.jobId}`,
              options.webOrigin,
            )
          : undefined;
        if (
          !validateApplicationApplyIntent(value) ||
          !link ||
          sender.id ||
          sender.nativeApplication ||
          sender.origin !== options.webOrigin ||
          sender.frameId !== 0 ||
          sender.documentLifecycle !== "active" ||
          sender.tab?.incognito ||
          !Number.isSafeInteger(sender.tab?.id)
        )
          throw unavailable();
        // A new Apply starts anew, unless a run of this very application is still on the page.
        if (!submitting || submitting !== link.href) clearOutcome();
        clearIntent();
        clearFormLink();
        clearAutomatic();
        const deadline = Date.now() + 10 * 60_000;
        intent = {
          reviewLink: link.href,
          applicationId: value.applicationId,
          jobId: value.jobId,
          packetId: value.packetId,
          packetHash: value.packetHash,
          deadline,
          timer: setTimeout(clearIntent, 10 * 60_000),
        };
        rememberIntent(link.href, deadline);
        preparingUntil = 0;
        notifyPanel();
        return { schema: "application-apply-intent-receipt.v1", expiresAtMs: deadline };
      })().then(respond, () => respond({ error: "ApplicationApplyIntentUnavailable" }));
      return true;
    }
    if (
      ![
        "application-native-transfer-begin.v1",
        "application-native-transfer-commit.v1",
        "application-native-transfer-cancel.v1",
        "application-native-transfer-discard.v1",
      ].includes(typeof schema === "string" ? schema : "")
    )
      return false;
    void (async () => {
      if (schema === "application-native-transfer-begin.v1") return transfer.begin(message, sender);
      if (schema === "application-native-transfer-commit.v1")
        return transfer.commit(message, sender);
      if (schema === "application-native-transfer-cancel.v1") transfer.cancel(message, sender);
      else transfer.discard(message, sender);
      return { ok: true };
    })().then(respond, () => respond({ error: "NativeMaterialTransferUnavailable" }));
    return true;
  });

  /**
   * The resume reaches the extension a few seconds after the page is selected. A candidate who
   * acts sooner waits for it here instead of being refused.
   */
  async function waitForResume(maximumMs = 20_000) {
    const until = Date.now() + maximumMs;
    while (
      ["selected", "admitting", "admitted", "committing"].includes(transfer.phase()) &&
      Date.now() < until
    )
      await new Promise<void>((resolve) => setTimeout(resolve, 200));
  }

  return {
    clear,
    findForm,
    jobSite,
    followApply,
    openForm,
    /** Explicit trusted extension action while the exact employer tab is active. */
    async select(reviewLink: string, reconnect = false) {
      // The same page selected again (the popup selects it each time it opens) keeps its resume.
      const link = parseHandoffLink(reviewLink, options.webOrigin);
      const open = await chrome.tabs.query({ active: true, currentWindow: true });
      const openTab = open.length === 1 ? open[0]?.id : undefined;
      const kept = link && openTab !== undefined ? transfer.holds(link.href, openTab) : undefined;
      if (kept) {
        void answers.arm(kept.page);
        return { ok: true, resume: kept.resume, ...named(link?.href ?? "") };
      }
      clearSelection();
      stage = "";
      const fence = generation;
      const controller = new AbortController();
      selecting = controller;
      const timer = setTimeout(() => controller.abort(), 30_000);
      const stopped = new Promise<never>((_, reject) => {
        controller.signal.addEventListener("abort", () => reject(unavailable()), { once: true });
      });
      try {
        const work = async () => {
          const front = await chrome.tabs.query({ active: true, currentWindow: true });
          if (front.length !== 1 || front[0]?.id === undefined) throw unavailable();
          // Selected again by the panel after the extension lost the page: the candidate may be
          // looking at another tab (ApplyDash itself) by now. The employer application tabs of
          // this window are tried in turn, and the approval check has to match one of them to this
          // application; that one is brought to the front. None: nothing is guessed, and the stage
          // says how many tabs there were.
          let tabs = front;
          if (reconnect && !(front[0].url && providerForUrl(front[0].url))) {
            tabs = (await chrome.tabs.query({ currentWindow: true })).filter(
              (tab) =>
                tab.id !== undefined && !tab.incognito && tab.url && fillProviderForUrl(tab.url),
            );
            // In a build with the general filler any website may be the employer's (ADR-071): the
            // page in front goes first, and then the tabs of the four systems.
            const known = (tab: chrome.tabs.Tab) =>
              tab.id === front[0]?.id ? 0 : tab.url && providerForUrl(tab.url) ? 1 : 2;
            tabs.sort((left, right) => known(left) - known(right));
            stage = `employer-tabs-${Math.min(tabs.length, 9)}`;
            if (tabs.length === 0) throw unavailable();
          }
          let selected: Awaited<ReturnType<typeof protectedSelection>> | undefined;
          for (const tab of tabs.slice(0, 5)) {
            if (tab.id === undefined) continue;
            // A provider this build may not act on (its kill switch is off, or it has no accepted
            // evidence) is refused here and named, before anything is read. Without this the page
            // was selected, the resume was then refused, and a fill ended twenty seconds later at
            // "selection-or-resume:selected" with no reason given.
            const provider = tab.url ? providerForUrl(tab.url) : undefined;
            if (
              provider &&
              options.registry.status(provider.adapterId, provider.variantId, new Date()).mode !==
                "autofill"
            ) {
              stage = "provider-off";
              throw unavailable();
            }
            try {
              selected = await protectedSelection(reviewLink, tab.id, controller.signal);
            } catch (error) {
              // The one tab in front, as before: its own stage says where it failed.
              if (tabs === front || controller.signal.aborted) throw error;
              continue;
            }
            if (tab !== front[0]) await chrome.tabs.update(tab.id, { active: true });
            break;
          }
          if (!selected) throw unavailable();
          stage = "transfer";
          if (fence !== generation || controller.signal.aborted) throw unavailable();
          transfer.select(selected);
          void answers.arm({
            tabId: selected.tabId,
            documentId: selected.documentId,
            applicationId: selected.applicationId,
            employerUrl: selected.employerUrl,
          });
          if (selected.uploadedResume) {
            const file = await pullUploadedResume(selected, controller.signal);
            try {
              transfer.attachUploaded(selected, file);
            } catch (error) {
              file.bytes.fill(0);
              throw error;
            }
          }
          return {
            ok: true,
            resume: selected.uploadedResume ? "uploaded" : "generated",
            ...named(selected.reviewLink),
          };
        };
        return await Promise.race([work(), stopped]);
      } catch {
        if (fence === generation) clearSelection();
        throw Object.assign(unavailable(), { stage });
      } finally {
        clearTimeout(timer);
        if (selecting === controller) selecting = undefined;
      }
    },
    /**
     * The candidate chose to have the required open questions drafted for the page they prepared. The
     * same exact tab and document are proven again (approval, packet, page), then the page script asks
     * the answer engine for each blocking question and writes the drafts into the empty boxes. Nothing
     * is submitted. Only counts come back; no question or draft text is kept here.
     */
    async draft(reviewLink: string) {
      const link = parseHandoffLink(reviewLink, options.webOrigin);
      const open = await chrome.tabs.query({ active: true, currentWindow: true });
      const tabId = open.length === 1 ? open[0]?.id : undefined;
      const held = link && tabId !== undefined ? transfer.holds(link.href, tabId) : undefined;
      if (!held) throw Object.assign(unavailable(), { stage: "draft-selection" });
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), DRAFT_BUDGET_MS);
      let where = "draft-proof";
      try {
        const proof = await protectedSelection(
          reviewLink,
          held.page.tabId,
          controller.signal,
          held.page.documentId,
          held.formLink,
        );
        if (proof.applicationId !== held.page.applicationId) throw unavailable();
        where = "draft-script";
        await chrome.scripting.executeScript({
          target: { tabId: held.page.tabId, documentIds: [held.page.documentId] },
          files: ["application-execution.js"],
          world: "ISOLATED",
        });
        where = "draft-page";
        const nonceBytes = crypto.getRandomValues(new Uint8Array(32));
        const nonce = [...nonceBytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
        nonceBytes.fill(0);
        const reply: unknown = await Promise.race([
          chrome.tabs.sendMessage(
            held.page.tabId,
            {
              schema: "application-execution-draft.v1",
              nonce,
              employerUrl: held.page.employerUrl,
              deadline: Date.now() + DRAFT_BUDGET_MS - 5_000,
            },
            { documentId: held.page.documentId, frameId: 0 },
          ),
          new Promise<never>((_, reject) => {
            controller.signal.addEventListener("abort", () => reject(unavailable()), {
              once: true,
            });
          }),
        ]);
        if (!validateApplicationExecutionDraftResult(reply) || reply.nonce !== nonce)
          throw unavailable();
        return {
          ok: true,
          drafted: reply.drafted,
          declined: reply.declined,
          failed: reply.failed,
        };
      } catch {
        throw Object.assign(unavailable(), { stage: where });
      } finally {
        clearTimeout(timer);
      }
    },
    /**
     * Choice questions the page still shows unanswered (ADR-061). The same exact page is proven again,
     * its unanswered required choices are read, the Gateway decides them, and the standard decisions
     * are chosen on the page. A restricted decision is only a proposal here: nothing restricted is
     * chosen until the candidate confirms it. Every failure is quiet: the questions stay the
     * candidate's. Question text is the employer's own and is returned for the panel to show as text.
     */
    async choices(reviewLink: string) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), CHOICE_STEP_BUDGET_MS);
      let where = "choices-selection";
      try {
        const held = await provenPage(reviewLink, controller.signal, (step) => {
          where = `choices-${step}`;
        });
        where = "choices-read";
        const pending = pendingChoices;
        pendingChoices = undefined;
        const page = `${held.page.tabId}:${held.page.documentId}`;
        if (!pending || pending.page !== page || Date.now() >= pending.expiresAt)
          return { ok: true, asked: 0, applied: [], proposals: [], left: 0 };
        const read = { formHash: pending.formHash, questions: pending.questions };
        const asked = read.questions.length + pending.suggestions.length;
        const none = { ok: true, asked, applied: [], proposals: [], left: asked };
        where = "choices-decide";
        let session: Awaited<ReturnType<typeof options.identity>>;
        try {
          session = await options.identity(controller.signal);
        } catch {
          return { ...none, unavailable: "signin" };
        }
        const [decided, saved] = await Promise.all([
          read.questions.length
            ? decideChoiceAnswers({
                apiOrigin: options.apiOrigin,
                accessToken: session.accessToken,
                applicationId: held.page.applicationId,
                questions: read.questions,
                signal: controller.signal,
              })
            : undefined,
          savedAnswers.list(session.accessToken, controller.signal).catch(() => []),
        ]);
        // What AI did not settle, or could not be asked, is put to the candidate with the reason.
        const settled = new Set(
          decided?.ok
            ? decided.answers.answers.flatMap((answer) =>
                answer.status === "decided" && !tooUnsure(answer) ? [answer.ref] : [],
              )
            : [],
        );
        const suggestions = withSavedAnswers(
          [
            ...pending.suggestions,
            ...read.questions.flatMap(({ ref, question, options: listed, note }) =>
              note === undefined || settled.has(ref)
                ? []
                : [{ ref, question, options: listed, note }],
            ),
          ],
          saved,
        );
        if (decided && !decided.ok && !suggestions.length)
          return { ...none, unavailable: decided.reason };
        const byRef = new Map(read.questions.map((question) => [question.ref, question.question]));
        const standard: { ref: string; option: string }[] = [];
        const restricted = new Map<
          string,
          { question: string; option: string; probability: number }
        >();
        for (const answer of decided?.ok ? decided.answers.answers : []) {
          if (!settled.has(answer.ref) || answer.status !== "decided") continue;
          const question = byRef.get(answer.ref) ?? "";
          if (answer.category === "standard")
            standard.push({ ref: answer.ref, option: answer.option });
          else
            restricted.set(answer.ref, {
              question,
              option: answer.option,
              probability: answer.probability,
            });
        }
        const chosen: { ref: string; option: string }[] = [];
        if (standard.length) {
          where = "choices-apply";
          const applyNonce = hexNonce();
          const reply = await messagePage(
            held.page,
            {
              schema: "application-execution-choices-apply.v1",
              nonce: applyNonce,
              employerUrl: held.page.employerUrl,
              deadline: Date.now() + 55_000,
              formHash: read.formHash,
              answers: standard,
            },
            controller.signal,
          );
          if (!validateApplicationExecutionChoicesApplyResult(reply) || reply.nonce !== applyNonce)
            throw unavailable();
          for (const ref of reply.applied) {
            const option = standard.find((entry) => entry.ref === ref)?.option;
            if (option !== undefined) chosen.push({ ref, option });
          }
        }
        proposals =
          restricted.size || suggestions.length
            ? {
                page: `${held.page.tabId}:${held.page.documentId}`,
                formHash: read.formHash,
                expiresAt: Date.now() + PROPOSAL_MS,
                items: new Map<string, Proposal>([
                  ...[...restricted].map(
                    ([ref, { question, option }]) => [ref, { question, option }] as const,
                  ),
                  ...suggestions.map((suggestion) => [suggestion.ref, suggestion] as const),
                ]),
              }
            : undefined;
        return {
          ok: true,
          asked,
          applied: chosen.map(({ ref, option }) => ({ question: byRef.get(ref) ?? "", option })),
          proposals: [
            ...[...restricted].map(([ref, entry]) => ({
              ref,
              question: entry.question,
              option: entry.option,
              probability: Math.round(entry.probability * 100) / 100,
            })),
            ...suggestions.map(({ ref, question, note, option, options: pick }) => ({
              ref,
              question,
              note,
              ...(option === undefined ? { options: pick } : { option }),
            })),
          ],
          left: asked - chosen.length - restricted.size - suggestions.length,
          ...(decided && !decided.ok ? { unavailable: decided.reason } : {}),
        };
      } catch {
        throw Object.assign(unavailable(), { stage: where });
      } finally {
        clearTimeout(timer);
      }
    },
    /**
     * The candidate's answer to one restricted proposal or one suggestion (ADR-061). Only a proposal this extension made
     * for this exact page, and has not yet had answered, can be confirmed; the page checks it against
     * its own form again before anything is chosen. Declining just forgets it.
     */
    async confirmChoice(reviewLink: string, ref: string, accept: boolean, picked?: string) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), CHOICE_STEP_BUDGET_MS);
      let where = "confirm-selection";
      try {
        const held = await provenPage(reviewLink, controller.signal, (step) => {
          where = `confirm-${step}`;
        });
        const pending = proposals;
        const item = pending?.items.get(ref);
        if (
          !pending ||
          !item ||
          pending.page !== `${held.page.tabId}:${held.page.documentId}` ||
          Date.now() >= pending.expiresAt
        )
          return { ok: true, applied: false };
        pending.items.delete(ref);
        const option = item.option ?? item.options?.find((entry) => entry === picked);
        if (!accept || option === undefined) return { ok: true, applied: false };
        where = "confirm-apply";
        const nonce = hexNonce();
        const reply = await messagePage(
          held.page,
          {
            schema: "application-execution-choices-apply.v1",
            nonce,
            employerUrl: held.page.employerUrl,
            deadline: Date.now() + 55_000,
            formHash: pending.formHash,
            answers: [{ ref, option }],
          },
          controller.signal,
        );
        if (!validateApplicationExecutionChoicesApplyResult(reply) || reply.nonce !== nonce)
          throw unavailable();
        const applied = reply.applied.includes(ref);
        if (!applied || !item.remember) return { ok: true, applied };
        // The candidate was told that this press is also kept for the next application.
        const kept = await savedAnswers
          .save([{ question: MESSAGES_QUESTION, answer: option }])
          .catch(() => ({ saved: 0 }));
        return { ok: true, applied, remembered: kept.saved === 1 };
      } catch {
        throw Object.assign(unavailable(), { stage: where });
      } finally {
        clearTimeout(timer);
      }
    },
    /** The candidate's answer to one restricted proposal made during the run in progress. */
    confirmStepChoice: stepChoices.confirm,
    /** The answers the candidate pressed Save for, into their own Profile. */
    async saveAnswers(answers: readonly AnswerToSave[]) {
      return { ok: true, ...(await savedAnswers.save(answers)) };
    },
    /** Scrolls the page of the latest run to a question the panel names. Answers nothing. */
    async showStepQuestion(pick: StepQuestionPick) {
      return { ok: true, shown: runPage !== undefined && (await askToReveal(runPage, pick)) };
    },
    /** The link the popup may offer after Apply was pressed on the website. No content. */
    async pendingIntent() {
      const pending =
        intent && Date.now() < intent.deadline
          ? { reviewLink: intent.reviewLink, deadline: intent.deadline }
          : await restoredIntent();
      // Whether a page or files are still held, so the panel keeps Clear in reach without a link.
      const held = ["none", "consumed"].includes(transfer.phase()) ? {} : { filesHeld: true };
      const last = await currentOutcome();
      if (last && last.state !== "open" && (!pending || pending.reviewLink === last.reviewLink))
        return {
          ok: true,
          reviewLink: last.reviewLink,
          expiresAtMs: pending?.deadline ?? last.deadline,
          outcome:
            last.state === "unknown" && submitting === last.reviewLink ? "running" : last.state,
          ...(last.job ? { job: last.job } : {}),
          ...held,
        };
      return pending
        ? {
            ok: true,
            reviewLink: pending.reviewLink,
            expiresAtMs: pending.deadline,
            ...named(pending.reviewLink),
            ...held,
          }
        : Date.now() < preparingUntil
          ? { ok: true, preparingUntilMs: preparingUntil, ...held }
          : { ok: true, ...held };
    },
    // Private executor composition only. No content in popup snapshots or external responses.
    consume: transfer.consume,
    consumeSelected: transfer.consumeSelected,
    waitForResume,
    /**
     * The candidate's Cancel: the run in progress writes no further field and never submits. What
     * it already filled stays on the page, and the attempt is recorded as the run reports it.
     */
    cancelRun() {
      if (!running || running.signal.aborted) return false;
      running.abort();
      return true;
    },
    /** The employer confirmed an application the candidate submitted after a run. */
    confirmed(applicationId: string) {
      void currentOutcome().then((last) => {
        if (
          last &&
          parseHandoffLink(last.reviewLink, options.webOrigin)?.applicationId === applicationId
        )
          rememberOutcome(last.reviewLink, "submitted");
      });
    },
    /** Has the run in progress start again from the page on screen; false when none is running. */
    async restartRun() {
      return (
        running !== undefined &&
        !running.signal.aborted &&
        runPage !== undefined &&
        (await askToRestart(runPage))
      );
    },
    async apply(reviewLink: string, fillOnly = false, skipDraftOffer = false, skipChoices = false) {
      await waitForResume();
      const earlier = await currentOutcome();
      let owned: ReturnType<typeof transfer.consumeSelected>;
      try {
        owned = transfer.consumeSelected(reviewLink);
      } catch {
        // No current selection or no resume received yet: the candidate selects the page again.
        throw Object.assign(unavailable(), { stage: `selection-or-resume:${transfer.phase()}` });
      }
      let unspent = false;
      const link = owned.selection.reviewLink;
      const fence = cleared;
      // Written before anything can be submitted: if the worker is lost, this is what is left.
      const marker = fillOnly ? undefined : rememberOutcome(link, "unknown");
      if (!fillOnly) submitting = link;
      let ended: Outcome["state"] = fillOnly ? "open" : "unknown";
      const cancel = new AbortController();
      running = cancel;
      runPage = { tabId: owned.selection.tabId, documentId: owned.selection.documentId };
      const endStepChoices = stepChoices.begin(owned.selection);
      // Chrome stops an idle extension worker after about 30 seconds, and a run can wait much
      // longer than that for the candidate on a stepped page. A stopped worker forgets the run, so
      // neither its result nor its recovery report would ever be sent. A harmless extension call
      // every 20 seconds counts as activity and keeps the worker until the run has reported, with
      // or without the panel open.
      const awake = setInterval(() => {
        void Promise.resolve(chrome.runtime.getPlatformInfo?.()).catch(() => undefined);
      }, RUN_HEARTBEAT_MS);
      try {
        const result = await executeApprovedApplication({
          cancel: cancel.signal,
          onHandedOver: (attempt) => {
            const { applicationId, packetHash, ownerFence, tabId, employerUrl } = owned.selection;
            options.onHandedOver?.({
              ...attempt,
              applicationId,
              packetHash,
              ownerFence,
              tabId,
              employerUrl,
            });
          },
          apiOrigin: options.apiOrigin,
          registry: options.registry,
          identity: options.identity,
          ...(fillOnly ? { fillOnly: true } : {}),
          ...(skipDraftOffer ? { skipDraftOffer: true } : {}),
          ...(skipChoices ? { skipChoices: true } : {}),
          owned,
          async preflight(selection, signal) {
            const proof = await protectedSelection(
              selection.reviewLink,
              selection.tabId,
              signal,
              selection.documentId,
              selection.formLink,
            );
            if (!sameNativeTransferBinding(proof, selection)) throw unavailable();
          },
        });
        if (!fillOnly)
          ended =
            result.ok && "outcome" in result && result.outcome === "confirmed"
              ? "submitted"
              : outcomeUnknown(result)
                ? "unknown"
                : "open";
        // Refused before any attempt existed (the page was not ready): nothing was spent.
        unspent = !result.ok && "stage" in result && result.stage === "page-not-ready";
        if (unspent) {
          // The choice questions the fill would leave to the candidate (ADR-061) stay here for the
          // choice step; the panel is told only how many there are.
          const { choices, suggestions, inspectedFormHash, ...rest } = result as typeof result & {
            choices?: AskedQuestion[];
            suggestions?: Suggestion[];
            inspectedFormHash?: string;
          };
          pendingChoices =
            (choices?.length || suggestions?.length) && inspectedFormHash
              ? {
                  page: `${owned.selection.tabId}:${owned.selection.documentId}`,
                  formHash: inspectedFormHash,
                  expiresAt: Date.now() + PROPOSAL_MS,
                  questions: choices ?? [],
                  suggestions: suggestions ?? [],
                }
              : undefined;
          return rest;
        }
        return result;
      } catch (error) {
        // Only thrown before the run began: whatever happens later is its result.
        ended = "open";
        throw Object.assign(error instanceof Error ? error : unavailable(), { stage: "run-start" });
      } finally {
        clearInterval(awake);
        endStepChoices();
        if (running === cancel) running = undefined;
        if (!fillOnly) submitting = undefined;
        // Cleared, or a new account, meanwhile: nothing is remembered for it.
        const mine = fillOnly
          ? !unspent && !(earlier?.reviewLink === link && earlier.state !== "open")
          : outcome === marker;
        if (fence === cleared && mine) rememberOutcome(link, ended);
        if (unspent) owned.release();
        else owned.dispose();
      }
    },
  };
}
