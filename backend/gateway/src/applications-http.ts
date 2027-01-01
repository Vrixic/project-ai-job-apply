import {
  ApplicationAlreadyExistsError,
  ApplicationIdempotencyConflictError,
  ApplicationIntegrityError,
  ApplicationJobUnavailableError,
  ApplicationLimitError,
  ApplicationNotFoundError,
  ApplicationRevisionConflictError,
  ApplicationsUnavailableError,
  ApprovalRefusedError,
  AttemptNotFoundError,
  AttemptRefusedError,
  ChoiceAnswerLimitError,
  ChoiceAnswerStateError,
  ChoiceAnswersUnavailableError,
  IllegalTransitionError,
  InvalidApplicationCursorError,
  NarrativeAnswerLimitError,
  NarrativeAnswerStateError,
  NarrativeAnswersUnavailableError,
  PacketInvariantError,
  PreparationNotFoundError,
  RestrictedPacketStoreUnavailableError,
  StalePacketError,
  UploadedResumeNotFoundError,
  UploadedResumeTooLargeError,
  VaultBindingsUnavailableError,
} from "@ai-job-apply/applications-service";
import { HttpStatus } from "@nestjs/common";

export interface ApplicationsFailure {
  status: number;
  code: string;
  title: string;
  detail: string;
}

/**
 * Projects Applications failures to stable, value-free problem details. Detail text is fixed so a
 * failure can never echo a candidate value, packet field, or provider response.
 */
export function projectApplicationsFailure(exception: unknown): ApplicationsFailure | null {
  if (
    exception instanceof ApplicationNotFoundError ||
    exception instanceof AttemptNotFoundError ||
    exception instanceof PreparationNotFoundError
  ) {
    return {
      status: HttpStatus.NOT_FOUND,
      code: "application_not_found",
      title: "Application not found",
      detail: "The application was not found",
    };
  }
  if (exception instanceof ApplicationJobUnavailableError) {
    return {
      status: HttpStatus.NOT_FOUND,
      code: "application_job_unavailable",
      title: "Job is unavailable",
      detail: "The job is not available to apply to",
    };
  }
  if (exception instanceof InvalidApplicationCursorError) {
    return {
      status: HttpStatus.BAD_REQUEST,
      code: "invalid_application_cursor",
      title: "Invalid application cursor",
      detail: "The application cursor is invalid",
    };
  }
  if (exception instanceof PacketInvariantError) {
    return {
      status: HttpStatus.BAD_REQUEST,
      code: "invalid_application_packet",
      title: "Invalid application packet",
      detail: "The application packet input is invalid",
    };
  }
  if (exception instanceof ApplicationRevisionConflictError) {
    return conflict(
      "application_revision_conflict",
      "Application changed",
      "The application changed since it was last read",
    );
  }
  if (exception instanceof ApplicationIdempotencyConflictError) {
    return conflict(
      "idempotency_conflict",
      "Idempotency key conflict",
      "The idempotency key was used for a different request",
    );
  }
  if (exception instanceof ApplicationAlreadyExistsError) {
    return conflict(
      "application_already_exists",
      "Application already exists",
      "A live application already exists for this job",
    );
  }
  if (exception instanceof ChoiceAnswerStateError) {
    return conflict(
      "application_state_conflict",
      "Application is finished",
      "The application is not open for answers",
    );
  }
  if (exception instanceof ChoiceAnswerLimitError) {
    return {
      status: HttpStatus.TOO_MANY_REQUESTS,
      code: "choice_answer_limit",
      title: "Too many requests",
      detail: "Too many choice answers were requested; try again shortly",
    };
  }
  if (exception instanceof ChoiceAnswersUnavailableError) {
    return {
      status: HttpStatus.SERVICE_UNAVAILABLE,
      code: "choice_answers_unavailable",
      title: "Choice answers are unavailable",
      detail: "Choice answers are temporarily unavailable",
    };
  }
  if (exception instanceof NarrativeAnswerStateError) {
    return conflict(
      "application_state_conflict",
      "Application is finished",
      "The application is not open for answers",
    );
  }
  if (exception instanceof NarrativeAnswerLimitError) {
    return {
      status: HttpStatus.TOO_MANY_REQUESTS,
      code: "narrative_answer_limit",
      title: "Too many drafts",
      detail: "Too many answer drafts were requested; try again shortly",
    };
  }
  if (exception instanceof NarrativeAnswersUnavailableError) {
    return {
      status: HttpStatus.SERVICE_UNAVAILABLE,
      code: "narrative_answers_unavailable",
      title: "Answer drafting is unavailable",
      detail: "Answer drafting is temporarily unavailable",
    };
  }
  if (exception instanceof ApplicationLimitError) {
    return conflict(
      "application_limit_reached",
      "Application limit reached",
      "The application limit has been reached",
    );
  }
  if (exception instanceof UploadedResumeNotFoundError) {
    return conflict(
      "application_resume_unavailable",
      "Resume is not available",
      "The chosen resume is not available; choose another resume",
    );
  }
  if (exception instanceof UploadedResumeTooLargeError) {
    return conflict(
      "application_resume_too_large",
      "Uploaded resume is too large",
      "The uploaded resume is too large to attach automatically",
    );
  }
  if (exception instanceof StalePacketError) {
    if (exception.reasons.includes("temporary_material_expired")) {
      return conflict(
        "application_packet_stale",
        "Generated material expired",
        "Prepare new application materials and review them again",
      );
    }
    if (exception.reasons.includes("temporary_material_changed")) {
      return conflict(
        "application_packet_stale",
        "Generated material unavailable",
        "Prepare new application materials and review them again",
      );
    }
    if (exception.reasons.length === 1 && exception.reasons[0] === "vault_answer_changed") {
      return conflict(
        "application_packet_stale",
        "Saved answer changed",
        "A selected saved answer changed or expired; prepare a new packet and review it again",
      );
    }
    if (exception.reasons.length === 1 && exception.reasons[0] === "approval_expired") {
      return conflict(
        "application_packet_stale",
        "Approval expired",
        "The packet approval expired; review and approve it again",
      );
    }
    return conflict(
      "application_packet_stale",
      "Packet is stale",
      "The job, form, or documents changed; prepare a new packet",
    );
  }
  if (exception instanceof ApprovalRefusedError) {
    return conflict(
      "application_approval_refused",
      "Approval refused",
      `Approval was refused: ${exception.code}`,
    );
  }
  if (exception instanceof IllegalTransitionError) {
    return conflict(
      "application_state_conflict",
      "Application state conflict",
      "That action is not allowed in the current application state",
    );
  }
  if (exception instanceof AttemptRefusedError) {
    // The candidate said "not submitted" while the page run could still press submit.
    if (exception.code === "RUN_MAY_BE_LIVE") {
      return conflict(
        "application_attempt_run_live",
        "Fill may still be running",
        "The fill on the employer page may still be running; answer again in about a minute",
      );
    }
    return conflict(
      "application_attempt_refused",
      "Attempt refused",
      `The attempt was refused: ${exception.code}`,
    );
  }
  if (exception instanceof ApplicationIntegrityError) {
    return {
      status: HttpStatus.SERVICE_UNAVAILABLE,
      code: "application_integrity_failure",
      title: "Application unavailable",
      detail: "The application cannot be served safely",
    };
  }
  if (
    exception instanceof ApplicationsUnavailableError ||
    exception instanceof VaultBindingsUnavailableError ||
    exception instanceof RestrictedPacketStoreUnavailableError
  ) {
    return {
      status: HttpStatus.SERVICE_UNAVAILABLE,
      code: "applications_unavailable",
      title: "Applications are unavailable",
      detail: "Applications are temporarily unavailable",
    };
  }
  return null;
}

function conflict(code: string, title: string, detail: string): ApplicationsFailure {
  return { status: HttpStatus.CONFLICT, code, title, detail };
}

export interface HistoryQuery {
  afterSeq?: number;
  limit?: number;
}

/** The resume file route takes exactly one `format` parameter, `docx` or `pdf`, and nothing else. */
export function parseResumeFormatQuery(query: unknown): "docx" | "pdf" | null {
  if (typeof query !== "object" || query === null || Array.isArray(query)) return null;
  const entries = Object.entries(query as Record<string, unknown>);
  const only = entries[0];
  if (entries.length !== 1 || !only || only[0] !== "format") return null;
  return only[1] === "docx" || only[1] === "pdf" ? only[1] : null;
}

/** Generated resumes are delivered only as PDF: exactly `format=pdf` and nothing else. */
export function parseGeneratedResumeFormatQuery(query: unknown): "pdf" | null {
  return parseResumeFormatQuery(query) === "pdf" ? "pdf" : null;
}

/** Strict bounded query parsing: unknown, repeated, or non-integer parameters are invalid. */
export function parseHistoryQuery(query: unknown): HistoryQuery | null {
  if (query === undefined || query === null) return {};
  if (typeof query !== "object" || Array.isArray(query)) return null;
  const result: HistoryQuery = {};
  for (const [name, value] of Object.entries(query as Record<string, unknown>)) {
    if (name !== "afterSeq" && name !== "limit") return null;
    if (typeof value !== "string" || !/^\d{1,9}$/.test(value)) return null;
    const parsed = Number(value);
    if (name === "afterSeq") result.afterSeq = parsed;
    else if (parsed >= 1 && parsed <= 200) result.limit = parsed;
    else return null;
  }
  return result;
}
