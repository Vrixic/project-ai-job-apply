import {
  type ModelProvider,
  ProviderRefusedError,
  type ProviderRequest,
} from "@ai-job-apply/ai-sdk/gateway";

/**
 * ADR-059 decision 39: one request may make a second model call when the first returns nothing usable
 * (cut off, failed, or a draft the judge refuses). Never a third. A provider refusal proves nothing was
 * sent and is never retried. Both calls happen inside one provider step, so the caller still sees exactly
 * one completion.
 */
export function retryOnceProvider(
  first: ModelProvider,
  second: ModelProvider,
): {
  provider: ModelProvider;
  /** The judge sees the first call's text only. Without one, any returned text is kept. */
  judge(accept: ((text: string) => boolean) | undefined): void;
} {
  let accept: ((text: string) => boolean) | undefined;
  const call = (provider: ModelProvider, request: ProviderRequest) =>
    provider.completeForLifecycle
      ? provider.completeForLifecycle(request)
      : provider.complete(request);
  const run = async (request: ProviderRequest): Promise<{ text: string }> => {
    try {
      const result = await call(first, request);
      let kept = true;
      try {
        kept = accept === undefined || accept(result.text) === true;
      } catch {
        kept = false;
      }
      if (kept) return result;
      result.text = "";
    } catch (error) {
      if (error instanceof ProviderRefusedError || request.signal.aborted) throw error;
    }
    request.signal.throwIfAborted();
    return call(second, request);
  };
  return {
    provider: Object.freeze({
      identity: first.identity,
      complete: run,
      completeForLifecycle: run,
    }),
    judge(next) {
      accept = next;
    },
  };
}
