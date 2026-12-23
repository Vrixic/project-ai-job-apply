import { OpenAiSourceVettingProvider, SourceVettingGateway } from "@ai-job-apply/ai-sdk";
import { AutomatedSourceVetting } from "@ai-job-apply/trust-service";

type TrustPort = ConstructorParameters<typeof AutomatedSourceVetting>[0]["application"];

/** The OpenAI key, read once per pass from the Lambda secrets extension, which caches it. */
export function openAiKeyReader(
  input: { secretId: string | undefined; sessionToken: string | undefined },
  transport: typeof fetch = globalThis.fetch,
): () => Promise<string> {
  const { secretId, sessionToken } = input;
  if (
    !secretId ||
    !/^arn:aws:secretsmanager:us-east-2:[0-9]{12}:secret:[A-Za-z0-9/_+=.@-]{1,512}$/u.test(secretId)
  )
    throw new Error("SourceVettingKeyRejected");
  return async () => {
    try {
      const endpoint = new URL("http://localhost:2773/secretsmanager/get");
      endpoint.searchParams.set("secretId", secretId);
      const response = await transport(endpoint, {
        redirect: "error",
        headers: { "X-Aws-Parameters-Secrets-Token": sessionToken ?? "" },
        signal: AbortSignal.timeout(3_000),
      });
      if (!response.ok) throw new Error();
      const key = ((await response.json()) as { SecretString?: unknown } | null)?.SecretString;
      if (typeof key !== "string" || !/^[\x21-\x7e]{16,512}$/u.test(key)) throw new Error();
      return key;
    } catch {
      // The original error can carry the response, so it goes no further.
      throw new Error("SourceVettingKeyUnavailable");
    }
  };
}

/**
 * Composition for AI review of shared jobs (ADR-066). Everything is off unless the exact value
 * `true` is set; the Trust authority and the key are injected. It runs nothing by itself: a
 * scheduled host calls `vetPending`.
 */
export function createAutomatedSourceVetting(options: {
  application: TrustPort;
  /** The same identity the Trust application was given as its automated reviewer. */
  reviewerId: string;
  environment: Readonly<Record<string, string | undefined>>;
  apiKey: () => string | undefined;
  fetch?: typeof fetch;
  now?: () => Date;
}): AutomatedSourceVetting {
  const enabled = () => options.environment.SOURCE_VETTING_ENABLED === "true";
  const provider = new OpenAiSourceVettingProvider({
    enabled,
    apiKey: options.apiKey,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  const gateway = new SourceVettingGateway(provider, { enabled });
  return new AutomatedSourceVetting({
    application: options.application,
    assessor: {
      async assess(posting) {
        const assessment = await gateway.assess(posting);
        return {
          decision: assessment.decision,
          concerns: assessment.concerns,
          confidence: assessment.confidence,
          provider: assessment.model.provider,
          model: assessment.model.model,
          modelVersion: assessment.model.version,
          promptId: assessment.promptId,
          promptVersion: assessment.promptVersion,
        };
      },
    },
    reviewerId: options.reviewerId,
    enabled,
    ...(options.now ? { now: options.now } : {}),
  });
}
