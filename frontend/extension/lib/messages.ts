import { CAPTURE_FIELDS, type CaptureField } from "./job-capture";
import type { JobIntentKind } from "./pending-queue";
import { type AnswerToSave, parseAnswersToSave } from "./saved-answers";
import { parseStepQuestionPick, type StepQuestionPick } from "./step-question-pick";

export type ExtensionMessage =
  | { action: "application_native_select"; reviewLink: string; reconnect?: true }
  | {
      action: "application_native_apply";
      reviewLink: string;
      fillOnly?: true;
      skipDraftOffer?: true;
      skipChoices?: true;
    }
  /** Looks for the one application form behind the employer's own page on screen (ADR-070). */
  | { action: "application_native_find_form"; reviewLink: string }
  /** Which one site Chrome may be asked for, from the approved job itself (ADR-071). */
  | { action: "application_native_site"; reviewLink: string }
  /** Follows the employer's own Apply link from the job's page: on a press, or by itself once. */
  | { action: "application_native_follow_apply"; reviewLink: string; automatic?: true }
  /** Opens the form that was found: on the candidate's press, or by itself once. */
  | { action: "application_native_open_form"; reviewLink: string; automatic?: true }
  | { action: "application_native_draft"; reviewLink: string }
  | { action: "application_native_choices"; reviewLink: string }
  | {
      action: "application_native_choice_confirm";
      reviewLink: string;
      ref: string;
      accept: boolean;
      /** The option the candidate pressed, for a question that suggests none. */
      option?: string;
    }
  /** The candidate's answer to one restricted proposal made during a run of several pages. */
  | { action: "application_native_step_choice"; ref: string; accept: boolean }
  /** Scrolls the employer page to a question the panel names. */
  | ({ action: "application_native_show_question" } & StepQuestionPick)
  /** Saves answers the candidate gave on the employer page to their Profile, on their press. */
  | { action: "application_native_save_answers"; answers: AnswerToSave[] }
  | { action: "application_native_clear" }
  /** Stops the fill running now; the page keeps what was already filled. */
  | { action: "application_native_cancel" }
  /** Has the fill running now start again from the page of the application on screen. */
  | { action: "application_native_restart" }
  | { action: "application_pending_intent" }
  | { action: "application_form_capture"; reviewLink: string }
  | { action: "application_handoff_read"; reviewLink: string }
  | { action: "application_handoff_copy"; snapshotId: string; fieldKey: string; confirmed: true }
  | { action: "application_handoff_clear" }
  | {
      action:
        | "capture"
        /** Reads the page the toolbar icon was just clicked on, and no other. */
        | "capture_clicked"
        | "clear_queue"
        | "clear_stopped"
        | "login"
        | "logout"
        | "pending"
        | "refresh"
        | "shared_jobs_refresh"
        | "retry"
        | "retry_stopped"
        | "status";
    }
  | { action: "enqueue"; approvedFields: readonly CaptureField[]; intent: JobIntentKind }
  | {
      action:
        | "contribution_refresh"
        | "trust_refresh"
        /** Both reads above, for the one status the shared-job list shows. */
        | "shared_job_refresh"
        | "withdraw"
        | "cancel_contribution";
      confirmed?: true;
      contributionId: string;
    }
  | { action: "appeal"; confirmed: true; contributionId: string; evidenceDigestSha256: string };

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

export function parseExtensionMessage(value: unknown): ExtensionMessage | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.action !== "string") return undefined;
  if (
    record.action === "application_native_apply" &&
    record.fillOnly === true &&
    typeof record.reviewLink === "string" &&
    record.reviewLink.length <= 1024 &&
    Object.keys(record).every((key) =>
      ["action", "reviewLink", "fillOnly", "skipDraftOffer", "skipChoices"].includes(key),
    ) &&
    (record.skipDraftOffer === undefined || record.skipDraftOffer === true) &&
    (record.skipChoices === undefined || record.skipChoices === true)
  )
    return {
      action: record.action,
      reviewLink: record.reviewLink,
      fillOnly: true,
      ...(record.skipDraftOffer === true ? { skipDraftOffer: true as const } : {}),
      ...(record.skipChoices === true ? { skipChoices: true as const } : {}),
    };
  // A select the panel sends again by itself, after the extension lost the page it had selected.
  if (record.action === "application_native_select" && record.reconnect === true)
    return Object.keys(record).length === 3 &&
      typeof record.reviewLink === "string" &&
      record.reviewLink.length <= 1024
      ? { action: record.action, reviewLink: record.reviewLink, reconnect: true }
      : undefined;
  if (
    (record.action === "application_native_open_form" ||
      record.action === "application_native_follow_apply") &&
    record.automatic === true
  )
    return Object.keys(record).length === 3 &&
      typeof record.reviewLink === "string" &&
      record.reviewLink.length <= 1024
      ? { action: record.action, reviewLink: record.reviewLink, automatic: true }
      : undefined;
  if (
    record.action === "application_handoff_read" ||
    record.action === "application_native_select" ||
    record.action === "application_native_apply" ||
    record.action === "application_native_find_form" ||
    record.action === "application_native_site" ||
    record.action === "application_native_follow_apply" ||
    record.action === "application_native_open_form" ||
    record.action === "application_native_draft" ||
    record.action === "application_native_choices" ||
    record.action === "application_form_capture"
  ) {
    return Object.keys(record).length === 2 &&
      typeof record.reviewLink === "string" &&
      record.reviewLink.length <= 1024
      ? { action: record.action, reviewLink: record.reviewLink }
      : undefined;
  }
  if (record.action === "application_native_save_answers") {
    const answers = Object.keys(record).length === 2 && parseAnswersToSave(record.answers);
    return answers ? { action: record.action, answers } : undefined;
  }
  if (record.action === "application_native_show_question") {
    const pick = Object.keys(record).length === 3 ? parseStepQuestionPick(record) : undefined;
    return pick ? { action: record.action, ...pick } : undefined;
  }
  if (record.action === "application_native_step_choice")
    return Object.keys(record).length === 3 &&
      typeof record.ref === "string" &&
      /^[A-Za-z0-9_-]{1,40}$/u.test(record.ref) &&
      typeof record.accept === "boolean"
      ? { action: record.action, ref: record.ref, accept: record.accept }
      : undefined;
  if (record.action === "application_native_choice_confirm") {
    const option = record.option;
    return Object.keys(record).length === (option === undefined ? 4 : 5) &&
      (option === undefined ||
        (typeof option === "string" && option.length >= 1 && option.length <= 200)) &&
      typeof record.reviewLink === "string" &&
      record.reviewLink.length <= 1024 &&
      typeof record.ref === "string" &&
      /^[A-Za-z0-9_-]{1,40}$/u.test(record.ref) &&
      typeof record.accept === "boolean"
      ? {
          action: record.action,
          reviewLink: record.reviewLink,
          ref: record.ref,
          accept: record.accept,
          ...(option === undefined ? {} : { option }),
        }
      : undefined;
  }
  if (record.action === "application_handoff_copy") {
    return Object.keys(record).length === 4 &&
      typeof record.snapshotId === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
        record.snapshotId,
      ) &&
      typeof record.fieldKey === "string" &&
      /^[a-z][a-z0-9_.-]{1,159}$/u.test(record.fieldKey) &&
      record.confirmed === true
      ? {
          action: "application_handoff_copy",
          snapshotId: record.snapshotId,
          fieldKey: record.fieldKey,
          confirmed: true,
        }
      : undefined;
  }
  if (
    [
      "capture",
      "capture_clicked",
      "application_handoff_clear",
      "application_native_clear",
      "application_native_cancel",
      "application_native_restart",
      "application_pending_intent",
      "clear_queue",
      "clear_stopped",
      "login",
      "logout",
      "pending",
      "refresh",
      "shared_jobs_refresh",
      "retry",
      "retry_stopped",
      "status",
    ].includes(record.action)
  ) {
    return Object.keys(record).length === 1
      ? ({ action: record.action } as ExtensionMessage)
      : undefined;
  }
  if (
    [
      "contribution_refresh",
      "trust_refresh",
      "shared_job_refresh",
      "withdraw",
      "cancel_contribution",
    ].includes(record.action)
  ) {
    const mutation = record.action === "withdraw" || record.action === "cancel_contribution";
    const allowed = mutation
      ? ["action", "confirmed", "contributionId"]
      : ["action", "contributionId"];
    if (
      Object.keys(record).some((key) => !allowed.includes(key)) ||
      typeof record.contributionId !== "string" ||
      !UUID_V7.test(record.contributionId) ||
      (mutation && record.confirmed !== true)
    )
      return undefined;
    return {
      action: record.action,
      contributionId: record.contributionId,
      ...(mutation ? { confirmed: true as const } : {}),
    } as ExtensionMessage;
  }
  if (record.action === "appeal") {
    if (
      Object.keys(record).some(
        (key) => !["action", "confirmed", "contributionId", "evidenceDigestSha256"].includes(key),
      ) ||
      record.confirmed !== true ||
      typeof record.contributionId !== "string" ||
      !UUID_V7.test(record.contributionId) ||
      typeof record.evidenceDigestSha256 !== "string" ||
      !/^[a-f0-9]{64}$/u.test(record.evidenceDigestSha256)
    )
      return undefined;
    return {
      action: "appeal",
      confirmed: true,
      contributionId: record.contributionId,
      evidenceDigestSha256: record.evidenceDigestSha256,
    };
  }
  if (
    record.action !== "enqueue" ||
    (record.intent !== "private_save" && record.intent !== "contribute") ||
    !Array.isArray(record.approvedFields) ||
    record.approvedFields.some(
      (field) => typeof field !== "string" || !CAPTURE_FIELDS.includes(field as CaptureField),
    ) ||
    Object.keys(record).some((key) => !["action", "approvedFields", "intent"].includes(key))
  ) {
    return undefined;
  }
  return {
    action: "enqueue",
    approvedFields: [...new Set(record.approvedFields as CaptureField[])],
    intent: record.intent,
  };
}
