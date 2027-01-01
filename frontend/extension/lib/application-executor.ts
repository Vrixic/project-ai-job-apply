import type {
  Application,
  ApplicationAttempt,
  ApplicationExecutionCommand,
  ApplicationSubmissionResultRequest,
} from "@ai-job-apply/api-contracts";
import {
  validateApplication,
  validateApplicationExecutionCommand,
  validateApplicationExecutionInspection,
  validateApplicationExecutionProof,
  validateApplicationExecutionResult,
  validateApplicationTemporaryMaterialAuthorization,
  validateCanonicalJobDetail,
} from "@ai-job-apply/api-contracts/browser-validators";
import { activeJobRevisionDigestInput } from "@ai-job-apply/api-contracts/job-revision-canonical";
import { employerPageForSource } from "@ai-job-apply/ats-sdk/observed-form";
import type { AdapterRegistry } from "@ai-job-apply/ats-sdk/registry";
import { applicationExecutionApi } from "./application-execution-api";
import { readJson } from "./application-handoff";
import { attachmentName } from "./attachment-name";
import { commandFieldsFromPacket } from "./command-fields";
import { sameDocumentPosting } from "./document-url";
import { RECOVERY_BUDGET_MS, runBudgetMs } from "./execution-budget";
import { formLinkAccepts, formPageProblem, readFormPageNames, websiteJobPage } from "./form-link";
import type { NativeTransferSelection, TransferredNativeFile } from "./native-material-transfer";
import { sameNativeTransferBinding } from "./native-transfer-binding";
import { splitOpenQuestions } from "./open-question-suggestions";
import { fillProviderForUrl } from "./providers";
import { SUBMIT_PRESSED } from "./submission-watch-protocol";

const unavailable = () => Error("ApplicationExecutionUnavailable");

/** Private background operation. This never exposes tokens/files/receipts to popup messages. */
export async function executeApprovedApplication(options: {
  apiOrigin: string;
  registry: AdapterRegistry;
  identity(signal: AbortSignal): Promise<{ accessToken: string; identityFence: string }>;
  preflight(selection: NativeTransferSelection, signal: AbortSignal): Promise<void>;
  /** Fill for the candidate's review without submitting. */
  fillOnly?: boolean;
  /** The candidate already chose what to do about questions the answer engine can write. */
  skipDraftOffer?: boolean;
  /** The choice questions were already decided (or declined): do not hold the fill back for them. */
  skipChoices?: boolean;
  /**
   * The candidate's Cancel. Before the page has the command the run just stops. Once it has, the
   * page run is told to stop: it writes no further field, never submits, and reports how it ended,
   * which is recorded like any other result.
   */
  cancel?: AbortSignal;
  /**
   * The run is over without a confirmation and its attempt is still open: the candidate may submit
   * on the employer page. `submitPressed`: the run itself had already pressed submit.
   */
  onHandedOver?(attempt: { attemptId: string; submitPressed: boolean }): void;
  owned: {
    files: TransferredNativeFile[];
    signal: AbortSignal;
    deadline: number;
    selection: NativeTransferSelection;
  };
}) {
  const selection = structuredClone(options.owned.selection);
  const provider = fillProviderForUrl(selection.employerUrl);
  const declaration = provider && options.registry.get(provider.adapterId);
  const profile = declaration && provider?.profile(selection.variantId, declaration.version);
  if (!provider || !profile) throw unavailable();
  const controller = new AbortController();
  const abort = () => controller.abort();
  const stepped = provider.steps !== undefined;
  let deadline = Math.min(
    Date.now() + runBudgetMs(options.fillOnly, stepped),
    options.owned.deadline,
    selection.approvalExpiresAtMs,
    ...selection.materials.map((material) => material.expiresAtMs),
  );
  options.owned.signal.addEventListener("abort", abort, { once: true });
  if (options.owned.signal.aborted) abort();
  let timer = setTimeout(abort, Math.max(0, deadline - Date.now()));
  const nonceBytes = crypto.getRandomValues(new Uint8Array(32));
  const nonce = [...nonceBytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  nonceBytes.fill(0);
  let attempt: ApplicationAttempt | undefined;
  let originalPacket: NonNullable<Application["currentPacket"]> | undefined;
  let api: ReturnType<typeof applicationExecutionApi> | undefined;
  let dispatchSent = false;
  // The step that ran last, so a refusal can say where it stopped. Never any content.
  let stage = "";
  // The check inside the step that ran last. Never any content.
  let sub = "";
  // Read from the canonical job the executor itself fetched; names the attached files.
  let jobTitle = "";
  // From the same job: where it is, for work authorization questions that name no country.
  let jobLocations: readonly string[] = [];
  let company = "";
  let commandSent = false;
  let resultSent = false;
  let command: ApplicationExecutionCommand | undefined;
  const stopped = new Promise<never>((_, reject) => {
    controller.signal.addEventListener("abort", () => reject(unavailable()), { once: true });
  });
  void stopped.catch(() => undefined);
  const bounded = <T>(work: Promise<T>): Promise<T> => Promise.race([work, stopped]);
  const stopPage = () => {
    if (!commandSent || !attempt) return;
    void chrome.tabs
      .sendMessage(
        selection.tabId,
        { schema: "application-execution-cancel.v1", nonce, attemptId: attempt.id },
        { documentId: selection.documentId, frameId: 0 },
      )
      .catch(() => undefined);
  };
  const cancelled = () => {
    if (commandSent) stopPage();
    else abort();
  };
  options.cancel?.addEventListener("abort", cancelled, { once: true });
  const current = () => {
    if (
      controller.signal.aborted ||
      Date.now() >= deadline ||
      !Number.isFinite(deadline) ||
      options.registry.executionStatus(
        provider.adapterId,
        profile.variantId,
        profile.adapterVersion,
        profile.implementationSha256,
        new Date(),
      ).mode !== "autofill"
    )
      throw unavailable();
  };
  const identity = async () => {
    current();
    const session = await bounded(options.identity(controller.signal));
    current();
    if (session.identityFence !== selection.ownerFence) throw unavailable();
    return session;
  };
  // After the one click a provider may confirm by moving the same document to its confirmation URL.
  // A stepped application may show its next step at another address of the same application.
  const urlAllowed = (url: string | undefined) =>
    url === selection.employerUrl ||
    (commandSent &&
      url !== undefined &&
      (provider.isConfirmationUrl?.(selection.employerUrl, url) === true ||
        provider.steps?.sameApplication(selection.employerUrl, url) === true));
  const documentProof = async () => {
    current();
    const tabs = await bounded(chrome.tabs.query({ active: true, currentWindow: true }));
    if (
      tabs.length !== 1 ||
      tabs[0]?.id !== selection.tabId ||
      !urlAllowed(tabs[0].url) ||
      tabs[0].incognito
    )
      throw unavailable();
    const documents = await bounded(
      chrome.scripting.executeScript({
        target: { tabId: selection.tabId, documentIds: [selection.documentId] },
        func: () => ({ url: location.href, topFrame: window.top === window }),
      }),
    );
    current();
    if (
      documents.length !== 1 ||
      documents[0]?.frameId !== 0 ||
      documents[0].documentId !== selection.documentId ||
      !urlAllowed(documents[0].result?.url) ||
      !documents[0].result?.topFrame
    )
      throw unavailable();
  };
  const approvedName = (fieldKey: string) => {
    const value = originalPacket?.fields.find((field) => field.fieldKey === fieldKey)?.value;
    return typeof value === "string" ? value : undefined;
  };
  const packetMatches = (application: Application) => {
    const packet = application.currentPacket;
    return (
      application.id === selection.applicationId &&
      application.canonicalJobId === selection.jobId &&
      packet?.id === selection.packetId &&
      packet.packetHash === selection.packetHash &&
      sameNativeTransferBinding(packet.temporaryMaterials ?? [], selection.materials)
    );
  };
  const freshAttempt = async (status: "started" | "dispatched") => {
    sub = `${status}:identity`;
    const session = await identity();
    sub = `${status}:read`;
    // These reads do not depend on each other, and this check runs several times in one fill, so
    // they go out together: each round trip to the platform is real time. What each one says is
    // still checked below, in order, and the application is read once more after all of it.
    const [application, job, ...proofs] = await Promise.all([
      bounded(
        readJson(
          new URL(`/v1/applications/${selection.applicationId}`, options.apiOrigin),
          session.accessToken,
          controller.signal,
        ),
      ),
      bounded(
        readJson(
          new URL(`/v1/jobs/${selection.jobId}`, options.apiOrigin),
          session.accessToken,
          controller.signal,
        ),
      ),
      ...selection.materials.map((material) => {
        const kind = material.kind === "tailored_resume" ? "resume" : "cover-letter";
        const url = new URL(
          `/v1/applications/${selection.applicationId}/${kind}/authorization`,
          options.apiOrigin,
        );
        url.searchParams.set("generationId", material.generationId);
        return bounded(readJson(url, session.accessToken, controller.signal));
      }),
    ]);
    sub = `${status}:application`;
    if (
      !validateApplication(application) ||
      !packetMatches(application) ||
      application.status !== "submitting" ||
      application.currentAction !== "submission_in_progress" ||
      !attempt ||
      !originalPacket
    )
      throw unavailable();
    sub = `${status}:attempt`;
    const matches = application.attempts.filter((candidate) => candidate.id === attempt?.id);
    const ownedAttempt = matches[0];
    if (
      matches.length !== 1 ||
      !ownedAttempt ||
      ownedAttempt.status !== status ||
      ownedAttempt.sequence !== attempt.sequence ||
      ownedAttempt.adapterId !== attempt.adapterId ||
      ownedAttempt.adapterVersion !== attempt.adapterVersion ||
      ownedAttempt.startedAt !== attempt.startedAt ||
      (status === "dispatched" && ownedAttempt.dispatchedAt !== attempt.dispatchedAt)
    )
      throw unavailable();
    sub = `${status}:job`;
    if (
      !validateCanonicalJobDetail(job) ||
      job.id !== selection.jobId ||
      Date.parse(job.expiresAt) <= Date.now() ||
      (job.validThrough && Date.parse(job.validThrough) <= Date.now()) ||
      !(selection.formLink
        ? formLinkAccepts(selection.formLink, selection, job, selection.employerUrl)
        : provider.id === "website"
          ? websiteJobPage(job, selection.employerUrl)
          : job.sources.some(
              (source) =>
                employerPageForSource(source.canonicalUrl, selection.employerUrl) !== undefined,
            ))
    )
      throw unavailable();
    jobTitle = job.title;
    jobLocations = job.locations;
    company = job.company.name;
    const encoded = new TextEncoder().encode(activeJobRevisionDigestInput(job));
    const digest = new Uint8Array(await bounded(crypto.subtle.digest("SHA-256", encoded)));
    encoded.fill(0);
    const hash = [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    digest.fill(0);
    if (originalPacket.jobRevision !== hash || application.currentPacket?.jobRevision !== hash)
      throw unavailable();
    sub = `${status}:material`;
    for (const [index, material] of selection.materials.entries()) {
      const proof = proofs[index];
      if (
        !validateApplicationTemporaryMaterialAuthorization(proof) ||
        proof.packetId !== selection.packetId ||
        proof.packetHash !== selection.packetHash ||
        !sameNativeTransferBinding(proof.temporaryMaterial, material)
      )
        throw unavailable();
    }
    sub = `${status}:final`;
    const finalApplication = await bounded(
      readJson(
        new URL(`/v1/applications/${selection.applicationId}`, options.apiOrigin),
        session.accessToken,
        controller.signal,
      ),
    );
    if (
      !validateApplication(finalApplication) ||
      !packetMatches(finalApplication) ||
      finalApplication.status !== "submitting" ||
      finalApplication.revision !== application.revision ||
      !finalApplication.attempts.some(
        (candidate) =>
          candidate.id === ownedAttempt.id &&
          candidate.status === status &&
          candidate.startedAt === ownedAttempt.startedAt &&
          candidate.dispatchedAt === ownedAttempt.dispatchedAt &&
          candidate.adapterId === ownedAttempt.adapterId &&
          candidate.adapterVersion === ownedAttempt.adapterVersion &&
          candidate.sequence === ownedAttempt.sequence,
      )
    )
      throw unavailable();
    sub = `${status}:document`;
    await documentProof();
    // A form found behind the job's own page must still call itself this job (ADR-070). The later
    // pages of a stepped application need not repeat the title: they are held by their address.
    if (selection.formLink && !stepped) {
      const [names] = await bounded(
        chrome.scripting.executeScript({
          target: { tabId: selection.tabId, documentIds: [selection.documentId] },
          func: readFormPageNames,
        }),
      );
      sub = `${status}:form`;
      if (
        names?.documentId !== selection.documentId ||
        !names.result ||
        formPageProblem(selection.formLink.form, names.result, job)
      )
        throw unavailable();
    }
    await identity();
    current();
    sub = "";
  };
  const proofListener: Parameters<typeof chrome.runtime.onMessage.addListener>[0] = (
    message: unknown,
    sender,
    respond,
  ) => {
    if (!validateApplicationExecutionProof(message)) return false;
    if (
      sender.id !== chrome.runtime.id ||
      sender.tab?.id !== selection.tabId ||
      sender.frameId !== 0 ||
      sender.documentId !== selection.documentId ||
      // An unknown website may have made this document at any of its addresses (ADR-071): the
      // document id and origin bind it, and its live address is read and checked on its own.
      (provider.id !== "website" &&
        !urlAllowed(sender.url) &&
        !sameDocumentPosting(selection.employerUrl, sender.url)) ||
      sender.origin !== new URL(selection.employerUrl).origin ||
      sender.documentLifecycle !== "active" ||
      sender.tab.incognito ||
      !commandSent ||
      !attempt ||
      message.nonce !== nonce ||
      message.attemptId !== attempt.id
    )
      return false;
    void freshAttempt("dispatched").then(
      () =>
        respond({
          schema: "application-execution-proof-result.v1",
          nonce,
          attemptId: message.attemptId,
          ok: true,
        }),
      () => respond({ error: "ApplicationExecutionUnavailable" }),
    );
    return true;
  };
  const record = async (
    result: ApplicationSubmissionResultRequest,
    pageStage?: string,
    notes?: readonly string[],
    own?: { api: ReturnType<typeof applicationExecutionApi>; wrap: typeof bounded },
  ) => {
    const submitPressed = notes?.includes(SUBMIT_PRESSED) === true;
    const shownNotes = notes?.filter((note) => note !== SUBMIT_PRESSED);
    const client = own ?? (api ? { api, wrap: bounded } : undefined);
    if (!client || !attempt || resultSent) throw unavailable();
    resultSent = true;
    const response = await client.wrap(client.api.result(attempt.id, result, crypto.randomUUID()));
    const resolved = response.attempts.find((candidate) => candidate.id === attempt?.id);
    if (
      response.id !== selection.applicationId ||
      response.canonicalJobId !== selection.jobId ||
      !resolved ||
      resolved.adapterId !== attempt.adapterId ||
      resolved.adapterVersion !== attempt.adapterVersion ||
      resolved.sequence !== attempt.sequence ||
      resolved.startedAt !== attempt.startedAt ||
      resolved.dispatchedAt !== attempt.dispatchedAt ||
      (result.kind === "confirmed"
        ? response.status !== "applied" ||
          resolved.status !== "confirmed" ||
          resolved.confirmation?.kind !== "provider_confirmation_page" ||
          resolved.confirmation.observedAt !== result.confirmation.observedAt
        : !["ambiguous", "taken_over", "failed_requires_review", "failed_no_effect"].includes(
            resolved.status,
          ))
    )
      throw unavailable();
    if (resolved.status === "ambiguous" || resolved.status === "taken_over")
      options.onHandedOver?.({ attemptId: attempt.id, submitPressed });
    return {
      ok: true,
      outcome: result.kind === "confirmed" ? "confirmed" : "review_required",
      // What the page run reported, with no content, so the popup can say whether it filled.
      result: result.kind,
      // Left out when the page never answered: then nobody can say it was not pressed.
      ...(own && commandSent && !options.fillOnly ? {} : { submitPressed }),
      ...(pageStage ? { pageStage } : {}),
      ...(shownNotes?.length ? { notes: shownNotes } : {}),
      reviewLink: selection.reviewLink,
    };
  };
  try {
    current();
    stage = "approval";
    await bounded(options.preflight(selection, controller.signal));
    stage = "page-proof";
    await documentProof();
    const session = await identity();
    const [application, job] = await Promise.all([
      bounded(
        readJson(
          new URL(`/v1/applications/${selection.applicationId}`, options.apiOrigin),
          session.accessToken,
          controller.signal,
        ),
      ),
      bounded(
        readJson(
          new URL(`/v1/jobs/${selection.jobId}`, options.apiOrigin),
          session.accessToken,
          controller.signal,
        ),
      ),
    ]);
    // Read here for the page's readiness answer; proved against the packet before the fill.
    if (!validateCanonicalJobDetail(job) || job.id !== selection.jobId) throw unavailable();
    jobLocations = job.locations;
    if (
      !validateApplication(application) ||
      !packetMatches(application) ||
      application.status !== "approved" ||
      application.revision !== selection.revision ||
      application.approval?.id !== selection.approvalId ||
      !application.currentPacket ||
      // A packet with no form binding is bound late (ADR-053); a bound one must match exactly.
      (application.currentPacket.form &&
        (application.currentPacket.form.adapterId !== provider.adapterId ||
          application.currentPacket.form.variantId !== selection.variantId))
    )
      throw unavailable();
    originalPacket = structuredClone(application.currentPacket);
    // The candidate's own original must be exactly the file the approved packet binds, and is
    // checked before any attempt exists: a mismatch refuses here with no employer or server effect.
    stage = "resume";
    const uploadedFiles = options.owned.files.filter((file) => file.kind === "uploaded_resume");
    if (
      uploadedFiles.length > 1 ||
      (selection.materials.length === 0 && uploadedFiles.length !== 1) ||
      uploadedFiles.some(
        (file) =>
          selection.materials.length > 0 ||
          !originalPacket?.artifactHashes.resume ||
          file.generationId !== undefined ||
          file.sha256 !== originalPacket.artifactHashes.resume ||
          file.sha256 !== selection.uploadedResume?.sha256,
      )
    )
      throw unavailable();
    for (const file of uploadedFiles) {
      const digest = new Uint8Array(
        await bounded(crypto.subtle.digest("SHA-256", file.bytes.slice())),
      );
      const hash = [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
      digest.fill(0);
      if (hash !== file.sha256) throw unavailable();
    }
    // Saved answers can expire sooner than approval/materials. Only shorten the original lease.
    for (const field of originalPacket.fields) {
      const validUntil = field.vaultReference?.validUntilEpochMs;
      if (validUntil !== undefined && validUntil !== null)
        deadline = Math.min(deadline, validUntil);
    }
    clearTimeout(timer);
    timer = setTimeout(abort, Math.max(0, deadline - Date.now()));
    current();
    stage = "page-script";
    await bounded(
      chrome.scripting.executeScript({
        target: { tabId: selection.tabId, documentIds: [selection.documentId] },
        files: ["application-execution.js"],
        world: "ISOLATED",
      }),
    );
    stage = "page-inspect";
    const inspection: unknown = await bounded(
      chrome.tabs.sendMessage(
        selection.tabId,
        {
          schema: "application-execution-inspect.v1",
          nonce,
          employerUrl: selection.employerUrl,
          deadline,
          // Before any attempt exists, the page says which required questions only the candidate can
          // answer are still empty, and which of those the answer engine can write.
          readiness: {
            variantId: profile.variantId,
            fields: commandFieldsFromPacket(originalPacket, jobLocations),
            fileKinds: options.owned.files.map((file) => file.kind),
          },
        },
        { documentId: selection.documentId, frameId: 0 },
      ),
    );
    if (
      !validateApplicationExecutionInspection(inspection) ||
      inspection.nonce !== nonce ||
      (originalPacket.form && inspection.formHash !== originalPacket.form.formHash) ||
      // The readiness answer is part of the same message: asked for, it must come back.
      inspection.needs === undefined
    )
      throw unavailable();
    // Of the choice questions left open, what a saved answer suggests and what AI may be asked.
    const open = splitOpenQuestions(inspection.choices ?? [], {
      fields: commandFieldsFromPacket(originalPacket, jobLocations),
      company,
    });
    const choosable = open.ask.length + open.suggest.length;
    // Nothing has been started: no attempt exists, so nothing is recorded and nothing needs
    // reconciling. A submit run stops while a question only the candidate can answer is empty. A fill
    // for review never needs the question answered, but offers to have the answer engine write the
    // ones it can, unless the candidate has already chosen.
    // A run of several pages asks AI on the way and never submits, so nothing holds it back here.
    if (
      !stepped &&
      (options.fillOnly
        ? !options.skipDraftOffer &&
          ((inspection.draftable ?? 0) > 0 || (!options.skipChoices && choosable > 0))
        : !inspection.challengePresent && (inspection.needs ?? 0) > 0)
    ) {
      stage = "page-not-ready";
      return {
        ok: false,
        outcome: "review_required",
        reviewLink: selection.reviewLink,
        stage,
        needs: inspection.needs,
        ...(inspection.waiting?.length ? { waiting: inspection.waiting } : {}),
        ...(inspection.draftable ? { draftable: inspection.draftable } : {}),
        ...(inspection.draftNoAi ? { draftNoAi: true } : {}),
        // The required choice questions the fill would leave to the candidate (ADR-061). The
        // background keeps them for the choice step and passes only their count on.
        ...(choosable
          ? {
              choosable,
              choices: open.ask,
              suggestions: open.suggest,
              inspectedFormHash: inspection.formHash,
            }
          : {}),
      };
    }
    stage = "approval-again";
    await bounded(options.preflight(selection, controller.signal));
    await documentProof();
    stage = "attempt-start";
    api = applicationExecutionApi({
      apiOrigin: options.apiOrigin,
      accessToken: session.accessToken,
      applicationId: selection.applicationId,
      deadline,
      maximumMs: runBudgetMs(options.fillOnly, stepped),
      signal: controller.signal,
    });
    const startedAt = Date.now();
    const start = await bounded(
      api.start(
        {
          expectedRevision: selection.revision,
          adapterId: provider.adapterId,
          adapterVersion: profile.adapterVersion,
          observedFormHash: inspection.formHash,
        },
        crypto.randomUUID(),
      ),
    );
    if (
      start.outcome !== "started" ||
      !start.attemptId ||
      !packetMatches(start.application) ||
      start.application.status !== "submitting"
    )
      throw unavailable();
    const candidates = start.application.attempts.filter(
      (candidate) => candidate.id === start.attemptId,
    );
    attempt = candidates[0];
    if (
      candidates.length !== 1 ||
      !attempt ||
      attempt.status !== "started" ||
      attempt.adapterId !== provider.adapterId ||
      attempt.adapterVersion !== profile.adapterVersion ||
      Date.parse(attempt.startedAt) < startedAt - 5000 ||
      Date.parse(attempt.startedAt) > Date.now() + 5000 ||
      attempt.dispatchedAt ||
      attempt.resolvedAt
    )
      throw unavailable();
    stage = "attempt-dispatch";
    await freshAttempt("started");
    dispatchSent = true;
    const dispatched = await bounded(api.dispatch(attempt.id));
    if (
      dispatched.id !== attempt.id ||
      dispatched.sequence !== attempt.sequence ||
      dispatched.status !== "dispatched" ||
      dispatched.adapterId !== attempt.adapterId ||
      dispatched.adapterVersion !== attempt.adapterVersion ||
      dispatched.startedAt !== attempt.startedAt ||
      !dispatched.dispatchedAt ||
      dispatched.resolvedAt ||
      Date.parse(dispatched.dispatchedAt) < Date.parse(attempt.startedAt) ||
      Date.parse(dispatched.dispatchedAt) > Date.now() + 5000
    )
      throw unavailable();
    attempt = dispatched;
    stage = "attempt-recheck";
    await freshAttempt("dispatched");
    stage = "command-build";
    command = {
      schema: "application-execution-command.v1",
      nonce,
      attemptId: attempt.id,
      documentId: selection.documentId,
      employerUrl: selection.employerUrl,
      packetHash: selection.packetHash,
      formHash: inspection.formHash,
      variantId: profile.variantId,
      adapterVersion: profile.adapterVersion,
      deadline,
      ...(options.fillOnly ? { fillOnly: true } : {}),
      fields: commandFieldsFromPacket(originalPacket, jobLocations),
      files: options.owned.files.map((file) => ({
        kind: file.kind,
        fileName: attachmentName({
          kind: file.kind,
          firstName: approvedName("identity.legal_name.first"),
          lastName: approvedName("identity.legal_name.last"),
          jobTitle,
          format: file.format,
        }),
        ...(file.generationId ? { generationId: file.generationId } : {}),
        format: file.format,
        mediaType: file.mediaType,
        sha256: file.sha256,
        contentBase64: btoa(Array.from(file.bytes, (byte) => String.fromCharCode(byte)).join("")),
      })),
    };
    // The candidate's own original (up to 2 MiB) may exceed the generated-file wire limit.
    stage = "command-check";
    if (!validateApplicationExecutionCommand(command)) throw unavailable();
    if (
      new TextEncoder().encode(JSON.stringify(command)).byteLength >
      (uploadedFiles.length ? 3_700_000 : 850_000)
    ) {
      stage = "command-size";
      throw unavailable();
    }
    stage = "page-fill";
    if (options.cancel?.aborted) throw unavailable();
    chrome.runtime.onMessage.addListener(proofListener);
    commandSent = true;
    const response: unknown = await bounded(
      chrome.tabs.sendMessage(selection.tabId, command, {
        documentId: selection.documentId,
        frameId: 0,
      }),
    );
    if (
      !validateApplicationExecutionResult(response) ||
      response.nonce !== nonce ||
      response.attemptId !== attempt.id
    )
      throw unavailable();
    stage = "record";
    current();
    await identity();
    if (response.result.kind === "confirmed") {
      const evidence = response.result.confirmation;
      const observed = Date.parse(evidence.observedAt);
      if (
        evidence.kind !== "provider_confirmation_page" ||
        observed < Date.parse(attempt.dispatchedAt ?? "") ||
        observed > Date.now() ||
        observed >= deadline ||
        (evidence.providerReference !== undefined &&
          !/^[a-zA-Z0-9_-]{1,200}$/u.test(evidence.providerReference))
      )
        throw unavailable();
    }
    return await record(response.result, response.stage, response.notes);
  } catch {
    // A sent dispatch is ambiguous even if its acknowledgement was lost. Never resend it. It is
    // reported however the run ended: its own budget ran out, it failed, or the selection it ran
    // on was cleared under it (the website withdrew the resume or left the page, the candidate
    // selected again or pressed Clear, a tab moved). An attempt left "dispatched" tells the
    // platform nothing until its sweep, and the candidate's job page cannot say what happened.
    // The page is told to stop first. The report has a short budget of its own, authorizes no page
    // action, and needs the same signed-in owner, so after a sign-out nothing is sent and the
    // attempt is left to the candidate's own answer or the sweep.
    stopPage();
    if (dispatchSent && attempt && !resultSent) {
      const own = new AbortController();
      const ownTimer = setTimeout(() => own.abort(), RECOVERY_BUDGET_MS);
      const ownStopped = new Promise<never>((_, reject) => {
        own.signal.addEventListener("abort", () => reject(unavailable()), { once: true });
      });
      void ownStopped.catch(() => undefined);
      try {
        const session = await Promise.race([options.identity(own.signal), ownStopped]);
        if (session.identityFence !== selection.ownerFence) throw unavailable();
        return await record(
          { kind: "unrecognized_response" },
          `executor:${stage}${sub ? `>${sub}` : ""}`,
          undefined,
          {
            api: applicationExecutionApi({
              apiOrigin: options.apiOrigin,
              accessToken: session.accessToken,
              applicationId: selection.applicationId,
              deadline: Date.now() + RECOVERY_BUDGET_MS,
              signal: own.signal,
            }),
            wrap: <T>(work: Promise<T>) => Promise.race([work, ownStopped]),
          },
        );
      } catch {
        // Requires reconciliation. The candidate may still submit, so the page is watched.
        if (attempt) options.onHandedOver?.({ attemptId: attempt.id, submitPressed: false });
      } finally {
        clearTimeout(ownTimer);
        own.abort();
      }
    }
    return {
      ok: false,
      outcome: dispatchSent ? "unknown" : "review_required",
      reviewLink: selection.reviewLink,
      stage: `${stage}${sub ? `>${sub}` : ""}`,
    };
  } finally {
    abort();
    clearTimeout(timer);
    options.owned.signal.removeEventListener("abort", abort);
    options.cancel?.removeEventListener("abort", cancelled);
    chrome.runtime.onMessage.removeListener(proofListener);
    for (const file of command?.files ?? []) file.contentBase64 = "";
    if (command) command.fields.length = 0;
    originalPacket = undefined;
    stopPage();
  }
}
