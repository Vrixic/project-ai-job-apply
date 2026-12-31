import {
  ADAPTER_DECLARATIONS,
  type AdapterControls,
  type FixtureEvidence,
} from "@ai-job-apply/ats-sdk/registry";

declare const __APPLICATION_EXECUTION_PROVIDERS__: unknown;
declare const __APPLICATION_EXECUTION_BUILT_AT_MS__: unknown;
declare const __WORKDAY_FIXTURE_AUTHORIZATION_ID__: unknown;

/** Providers whose execution may be switched on. The generic adapter never is. */
export const executionProviders = ["greenhouse", "ashby", "lever", "workday", "website"] as const;
/**
 * Providers whose application pages are not public, so their structure cannot be read without a
 * candidate account. Their evidence is the owner's own authorization record for a captured,
 * sanitized application (ADR-063, D4-012); without it a build's evidence is synthetic and the
 * registry refuses every page action.
 */
const ownerEvidenceProviders: readonly string[] = ["workday"];
const AUTHORIZATION_ID = /^[a-z0-9][a-z0-9._-]{7,99}$/u;
const EVIDENCE_LIFETIME_MS = 90 * 24 * 60 * 60 * 1000;

/**
 * The execution gate for one build (ADR-053). Everything is off unless the reviewed build names a
 * provider; a named provider is enabled with the owner's live-effects approval and evidence bound to
 * the exact adapter version and implementation hash. The evidence expires after 90 days, so an old
 * build stops acting instead of trusting page structure that may have changed.
 */
export function applicationExecutionControls(options: {
  providers: readonly string[];
  builtAtMs: number;
  implementationSha256: string;
  /** The owner's authorization record id per provider that needs one. */
  ownerAuthorizations?: Readonly<Record<string, string | undefined>>;
}): AdapterControls {
  const enabled: Record<string, boolean> = {};
  const fixtureEvidence: Record<string, FixtureEvidence> = {};
  for (const declaration of ADAPTER_DECLARATIONS) {
    if (
      !(executionProviders as readonly string[]).includes(declaration.provider) ||
      !options.providers.includes(declaration.provider) ||
      !Number.isFinite(options.builtAtMs) ||
      !/^[a-f0-9]{64}$/u.test(options.implementationSha256)
    )
      continue;
    enabled[declaration.id] = true;
    const needsOwner = ownerEvidenceProviders.includes(declaration.provider);
    const authorization = options.ownerAuthorizations?.[declaration.provider];
    const authorized = authorization !== undefined && AUTHORIZATION_ID.test(authorization);
    fixtureEvidence[declaration.id] = {
      kind: !needsOwner || authorized ? "provider_derived" : "synthetic",
      // Structure read from public pages on 2026-10-22 under the owner's direction (ADR-053). No
      // provider content is stored, so there is nothing to scan beyond that statement. A provider
      // that needs the owner's own record carries that record's id instead.
      authorizationRecordId: needsOwner
        ? authorized
          ? authorization
          : ""
        : declaration.provider === "website"
          ? "adr-071-owner-direction-2026-12-30"
          : "adr-053-owner-direction-2026-10-22",
      sanitizationScanPassedAt:
        needsOwner && !authorized
          ? ""
          : declaration.provider === "website"
            ? "2026-12-30T00:00:00.000Z"
            : "2026-10-22T00:00:00.000Z",
      expiresAt: new Date(options.builtAtMs + EVIDENCE_LIFETIME_MS).toISOString(),
      variantIds: declaration.variants,
      adapterVersion: declaration.version,
      implementationSha256: options.implementationSha256,
    };
  }
  return {
    enabled,
    liveEffectsApproved: Object.keys(enabled).length > 0,
    fixtureEvidence,
  };
}

export function buildExecutionControls(
  implementationSha256: string,
  providers: unknown = typeof __APPLICATION_EXECUTION_PROVIDERS__ === "undefined"
    ? undefined
    : __APPLICATION_EXECUTION_PROVIDERS__,
  builtAtMs: unknown = typeof __APPLICATION_EXECUTION_BUILT_AT_MS__ === "undefined"
    ? undefined
    : __APPLICATION_EXECUTION_BUILT_AT_MS__,
  workdayAuthorization: unknown = typeof __WORKDAY_FIXTURE_AUTHORIZATION_ID__ === "undefined"
    ? undefined
    : __WORKDAY_FIXTURE_AUTHORIZATION_ID__,
): AdapterControls {
  return applicationExecutionControls({
    providers:
      Array.isArray(providers) && providers.every((entry) => typeof entry === "string")
        ? providers
        : [],
    builtAtMs: typeof builtAtMs === "number" ? builtAtMs : Number.NaN,
    implementationSha256,
    ownerAuthorizations: {
      workday: typeof workdayAuthorization === "string" ? workdayAuthorization : undefined,
    },
  });
}
