import type { ModelProvider } from "@ai-job-apply/ai-sdk";
import { ModelGateway } from "@ai-job-apply/ai-sdk/gateway";
import type {
  CoverLetterEvidenceSource,
  CoverLetterPreparationIdentity,
} from "./cover-letter-generation.js";
import { claimNativeMaterialProcess } from "./native-material-process.js";
import { OriginalCoverLetterGenerationActor } from "./original-cover-letter-generation.js";
import { retryOnceProvider } from "./retry-once-provider.js";
import { TemporaryCoverLetterService } from "./temporary-cover-letter.js";
import {
  GENERATED_MATERIAL_LIFETIME_MS,
  type TemporaryMaterialCompletionAuthority,
  TemporaryMaterialStore,
} from "./temporary-materials.js";

/** Dedicated Linux content process only. The native module arms a kernel boot deadline on
 * load, disables core dumps/dumpability and permits only one completion binding. Never load it
 * into a shared API/worker process, Lambda, a browser, or a multi-candidate session. */
export interface KernelMemoryDeadline {
  shortenBoot(milliseconds: number): void;
  bindCompletion(completedAtMs: number, maximumLifetimeMs: number): void;
  terminate(): never;
}

export interface NativeMemorySessionOptions {
  documentVersion: number;
  identity: CoverLetterPreparationIdentity;
  source: CoverLetterEvidenceSource;
  provider: ModelProvider;
  /** When present, one request may make a second call through this provider (ADR-059 decision 39). */
  retryProvider?: ModelProvider;
  work: ConstructorParameters<typeof OriginalCoverLetterGenerationActor>[2];
  completion: TemporaryMaterialCompletionAuthority;
  kernel: KernelMemoryDeadline;
  enabled?: () => boolean;
  /** Only lower native process limits; public material metadata keeps its original max expiry. */
  maximumLifetimeMs?: number;
  /** The process ends no later than this moment: the open resume's expiry (ADR-059 decision 46). */
  endsAtMs?: number;
  bootBudgetMs?: number;
  /** Private test/render adapter; production defaults to actual PDF/DOCX verification. */
  render?: ConstructorParameters<typeof TemporaryCoverLetterService>[5];
}

/** How long the process may live after the model completes: its own limit, or less when the open resume
 * expires sooner. A resume that is already over leaves nothing, and the kernel then ends the process. */
export function nativeMaterialLifetime(
  lifetime: number,
  completedAtMs: number,
  endsAtMs: number | undefined,
): number {
  if (endsAtMs === undefined) return lifetime;
  if (!Number.isSafeInteger(endsAtMs)) return 0;
  return Math.max(0, Math.min(lifetime, endsAtMs - completedAtMs));
}

/** One native allocation and one immutable candidate/application/generation. No auth bypass,
 * issuer, database/object capability, listener, durable content or task-stop certificate.
 * Private authenticated transport/launcher must bind this allocation before activation. */
export function createNativeMemorySession(options: NativeMemorySessionOptions) {
  const enabled = options.enabled ?? (() => false);
  if (!enabled()) throw Error("NativeMemorySessionUnavailable");
  const lifetime = options.maximumLifetimeMs ?? GENERATED_MATERIAL_LIFETIME_MS;
  const documentVersion = options.documentVersion;
  const bootBudget = options.bootBudgetMs ?? 50_000;
  if (
    !Number.isSafeInteger(documentVersion) ||
    documentVersion < 1 ||
    documentVersion > 2_147_483_647 ||
    !Number.isSafeInteger(lifetime) ||
    lifetime < 1 ||
    lifetime > GENERATED_MATERIAL_LIFETIME_MS ||
    !Number.isSafeInteger(bootBudget) ||
    bootBudget < 1 ||
    bootBudget > 50_000
  )
    throw Error("NativeMemorySessionUnavailable");
  claimNativeMaterialProcess();
  // The boot deadline is already armed by native module initialization. This can only shorten it.
  options.kernel.shortenBoot(bootBudget);
  const identity = structuredClone(options.identity);
  const memory = new TemporaryMaterialStore();
  const temporary = new TemporaryCoverLetterService(
    memory,
    options.source,
    options.completion,
    enabled,
    () => new Date(),
    options.render,
  );
  const retrying = options.retryProvider
    ? retryOnceProvider(options.provider, options.retryProvider)
    : undefined;
  const gateway = new ModelGateway(retrying?.provider ?? options.provider, {
    enabled,
    originalCompletionObserver: (completedAtMs) =>
      options.kernel.bindCompletion(
        completedAtMs,
        nativeMaterialLifetime(lifetime, completedAtMs, options.endsAtMs),
      ),
  });
  const actor = new OriginalCoverLetterGenerationActor(
    options.source,
    gateway,
    options.work,
    temporary,
    enabled,
    () => new Date(),
    documentVersion,
    retrying?.judge,
  );
  const reader = temporary.reader();
  const scoped = (owner: string, application: string) => {
    if (owner !== identity.ownerUserId || application !== identity.applicationId)
      throw Error("NativeMemorySessionUnavailable");
  };
  return Object.freeze({
    /** Fixed original identity only; no caller can replace it or start another generation. */
    generate: (signal?: AbortSignal) => actor.generate(identity, signal),
    reader: Object.freeze({
      current: (...args: Parameters<typeof reader.current>) => {
        scoped(args[0], args[1]);
        return reader.current(...args);
      },
      coverLetterPreview: (...args: Parameters<typeof reader.coverLetterPreview>) => {
        scoped(args[0], args[1]);
        return reader.coverLetterPreview(...args);
      },
      coverLetterFile: (...args: Parameters<typeof reader.coverLetterFile>) => {
        scoped(args[0], args[1]);
        return reader.coverLetterFile(...args);
      },
      discardApplication: async (
        ...args: Parameters<typeof reader.discardApplication>
      ): Promise<never> => {
        scoped(args[0], args[1]);
        // A material-process reply cannot certify its own death. The private task/process
        // observer must positively observe retirement before returning an owning cleanup ack.
        try {
          await reader.discardApplication(...args);
        } finally {
          options.kernel.terminate();
        }
      },
    }),
    /** Request local process retirement. It never returns an acknowledgement; the separate
     * trusted task/process observer must positively observe termination. Remote work is unchanged. */
    terminate: () => {
      memory.dispose();
      options.kernel.terminate();
    },
  });
}
