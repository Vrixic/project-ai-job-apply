import { OpenAiSourceVettingProvider, SourceVettingGateway } from "@ai-job-apply/ai-sdk";
import { AutomatedSourceVetting } from "@ai-job-apply/trust-service";

type TrustPort = ConstructorParameters<typeof AutomatedSourceVetting>[0]["application"];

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
