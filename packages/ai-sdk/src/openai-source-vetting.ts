import { ModelGatewayError, type ModelProvider, type ProviderRequest } from "./gateway.js";
import { completedText, readResponse } from "./openai.js";
import { vettingConcernCodes } from "./source-vetting.js";

const ENDPOINT = "https://api.openai.com/v1/responses";

const VETTING_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["decision", "concerns", "confidence"],
  properties: {
    decision: { type: "string", enum: ["accept", "reject"] },
    concerns: { type: "array", items: { type: "string", enum: [...vettingConcernCodes] } },
    confidence: { type: "number" },
  },
};

function requestBody(request: ProviderRequest) {
  return {
    model: "gpt-6-luna",
    instructions: request.system,
    input: request.user,
    // Stops stored responses. OpenAI may still keep abuse-monitoring logs for up to 30 days, which
    // ADR-066 accepts for a public job posting.
    store: false,
    stream: false,
    background: false,
    reasoning: { effort: "low" },
    // Reasoning tokens count here too. A tight limit would cut off long postings every time; the
    // answer itself is bounded by maxOutputChars below.
    max_output_tokens: 2_048,
    text: {
      format: {
        type: "json_schema",
        name: "source_vetting_v2",
        strict: true,
        schema: VETTING_SCHEMA,
      },
    },
  };
}

/** Foreground-only provider port for source vetting. Compose it only through SourceVettingGateway. */
export class OpenAiSourceVettingProvider implements ModelProvider {
  readonly identity = Object.freeze({
    provider: "openai",
    model: "gpt-6-luna",
    version: "gpt-6-luna",
  });

  constructor(
    private readonly options: {
      /** Explicit activation, separate from having credentials. Defaults off. */
      enabled?: () => boolean;
      apiKey: () => string | undefined;
      /** Tests inject a transport; production composition uses native fetch. */
      fetch?: typeof fetch;
    },
  ) {}

  async complete(request: ProviderRequest): Promise<{ text: string }> {
    try {
      if (this.options.enabled?.() !== true) throw new ModelGatewayError("MODEL_DISABLED");
      request.signal.throwIfAborted();
      const apiKey = this.options.apiKey();
      if (!apiKey || !Number.isSafeInteger(request.maxOutputChars) || request.maxOutputChars < 1)
        throw new ModelGatewayError("PROVIDER_FAILED");
      const response = await (this.options.fetch ?? globalThis.fetch)(ENDPOINT, {
        method: "POST",
        redirect: "error",
        signal: request.signal,
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify(requestBody(request)),
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new ModelGatewayError("PROVIDER_FAILED");
      }
      const result = completedText(await readResponse(response));
      if (result.text.length > request.maxOutputChars)
        throw new ModelGatewayError("OUTPUT_TOO_LARGE");
      return result;
    } catch (error) {
      // Never expose provider bodies, prompts, credentials or transport exception messages.
      if (error instanceof ModelGatewayError) throw error;
      throw new ModelGatewayError("PROVIDER_FAILED");
    }
  }
}
