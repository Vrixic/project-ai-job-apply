import { isDeepStrictEqual } from "node:util";
import {
  nativeResumeExecutionName,
  type PostgresNativeResumeRequestStore,
} from "@ai-job-apply/applications-service/native-resume-request-store";
import type {
  NativeResumeReservation,
  PostgresNativeResumeGenerationStore,
} from "@ai-job-apply/documents-service/native-resume-generation-store";
import { validateNativeResumePreparationControlInput } from "@ai-job-apply/documents-service/native-resume-preparation-control-contract";
import { InvokeCommand } from "@aws-sdk/client-lambda";
import type { PreparationLambdaInvoker } from "./application-preparation-dispatch-aws.js";

/** Queue delivery uses an original named durable execution. SQL capture commits before AWS.
 * Ambiguous delivery keeps its lease and original reservation for a later identical dispatch. */
export function createNativeResumeRequestDispatcher(options: {
  requests: Pick<
    PostgresNativeResumeRequestStore,
    "claim" | "started" | "withoutResume" | "refusedForCoverLetter"
  >;
  generations: Pick<PostgresNativeResumeGenerationStore, "reserveRequest" | "coverLetterActive">;
  jobContext(application: NativeResumeReservation["application"]): Promise<string>;
  deployment: NativeResumeReservation["deployment"];
  workflowArn: string;
  invoker: PreparationLambdaInvoker;
  enabled?: () => boolean;
}) {
  const enabled = options.enabled ?? (() => false);
  const deployment = structuredClone(options.deployment),
    target = options.workflowArn;
  const check = () => {
    if (!enabled()) throw Error("NativeResumeDispatchUnavailable");
  };
  type Step = "claim" | "jobContext" | "reserveRequest" | "coverLetter" | "invoke" | "started";
  const dispatch = async (
    eventId: string,
    at: { step: Step },
  ): Promise<"started" | "unavailable" | "no_resume" | "cover_letter_active"> => {
    at.step = "claim";
    check();
    const claim = await options.requests.claim(eventId, target);
    check();
    if (!claim) return "unavailable";
    at.step = "jobContext";
    const context = await options.jobContext(claim.application);
    check();
    at.step = "reserveRequest";
    let original: Awaited<ReturnType<typeof options.generations.reserveRequest>>;
    try {
      original = await options.generations.reserveRequest({
        generationId: claim.eventId,
        application: claim.application,
        jobContextSha256: context,
        deployment,
      });
    } catch (refusal) {
      // A live cover-letter task holds the application until its material expires, so retrying
      // cannot outlast it. Complete the request without a task and record why; anything else retries.
      at.step = "coverLetter";
      if (
        !(await options.generations.coverLetterActive(
          claim.application.ownerUserId,
          claim.application.applicationId,
        ))
      ) {
        at.step = "reserveRequest";
        throw refusal;
      }
      check();
      if (!(await options.requests.refusedForCoverLetter(claim)))
        throw Error("NativeResumeDispatchUnavailable");
      return "cover_letter_active";
    }
    check();
    if (!original) {
      if (!(await options.requests.withoutResume(claim)))
        throw Error("NativeResumeDispatchUnavailable");
      return "no_resume";
    }
    const payload = {
      schemaVersion: 1 as const,
      action: "start" as const,
      reservation: original.reservation,
    };
    if (
      !validateNativeResumePreparationControlInput(payload) ||
      original.reservation.identity.generationId !== claim.eventId ||
      !isDeepStrictEqual(original.reservation.application, claim.application)
    )
      throw Error("NativeResumeDispatchUnavailable");
    at.step = "invoke";
    const response = await options.invoker.send(
      new InvokeCommand({
        FunctionName: claim.workflowArn,
        InvocationType: "Event",
        DurableExecutionName: nativeResumeExecutionName(claim.eventId),
        Payload: new TextEncoder().encode(JSON.stringify(payload)),
      }),
      { abortSignal: AbortSignal.timeout(10_000) },
    );
    check();
    at.step = "started";
    if (
      response.StatusCode !== 202 ||
      !response.DurableExecutionArn ||
      !(await options.requests.started(claim, response.DurableExecutionArn))
    )
      throw Error("NativeResumeDispatchUnavailable");
    return "started";
  };
  return async (eventId: string) => {
    const at: { step: Step } = { step: "claim" };
    try {
      return await dispatch(eventId, at);
    } catch (error) {
      // Fixed step and error names only: no identifiers, candidate data or provider text.
      const name = error instanceof Error ? error.name : "NonError";
      const message =
        error instanceof Error && /^[A-Za-z]{1,64}$/u.test(error.message)
          ? error.message
          : undefined;
      const raw = error instanceof Error ? (error as { reason?: unknown }).reason : undefined;
      const reason =
        typeof raw === "string" && /^[A-Za-z0-9_:]{1,160}$/u.test(raw) ? raw : undefined;
      console.error({
        event: "native_resume_dispatch_failed",
        step: at.step,
        error: name,
        ...(message ? { code: message } : {}),
        ...(reason ? { reason } : {}),
      });
      throw error;
    }
  };
}
