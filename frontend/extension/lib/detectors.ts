import {
  WEBSITE_PAGE_VARIANT,
  WEBSITE_POLICY_DOMAIN,
  WEBSITE_PROVIDER,
  websiteJobUrl,
} from "@ai-job-apply/api-contracts/website-job-url";
import {
  type AtsProvider,
  type JobPageVariant,
  type RawPageSnapshot,
  type SanitizedJobCapture,
  sanitizeSnapshot,
} from "./job-capture";
import {
  isWorkdayHost,
  WORKDAY_POLICY_DOMAIN,
  workdayJobPage,
  workdayPostingForRequisition,
} from "./workday-job-page";

export interface ProviderDetector {
  /** The keys a policy uses for this provider's hosts. */
  domains: readonly string[];
  provider: AtsProvider;
  variant: JobPageVariant;
  /** Whether a page on this host belongs to the provider. */
  matchesHost(hostname: string): boolean;
  /** The policy key for a host that matched. */
  policyDomain(hostname: string): string;
  detect(snapshot: RawPageSnapshot, capturedAt?: string): SanitizedJobCapture | undefined;
}

function exactProviderPage(
  urlValue: string,
  provider: AtsProvider,
  domains: readonly string[],
): boolean {
  try {
    const url = new URL(urlValue);
    const pathMatches =
      provider === "greenhouse"
        ? /^\/[A-Za-z0-9._~-]+\/jobs\/[A-Za-z0-9._~-]+\/?$/u.test(url.pathname)
        : /^\/[A-Za-z0-9._~-]+\/[A-Za-z0-9._~-]+\/?$/u.test(url.pathname);
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      domains.includes(url.hostname.toLowerCase()) &&
      pathMatches
    );
  } catch {
    return false;
  }
}

function detector(
  provider: AtsProvider,
  variant: JobPageVariant,
  domains: readonly string[],
): ProviderDetector {
  return {
    domains,
    provider,
    variant,
    matchesHost: (hostname) => domains.includes(hostname),
    policyDomain: (hostname) => hostname,
    detect(snapshot, capturedAt) {
      if (!exactProviderPage(snapshot.canonicalUrl, provider, domains)) {
        return undefined;
      }
      // A page-owned identifier can be an employer requisition number, not the provider's
      // posting identity. The exact validated active-tab path is authoritative for this field.
      const url = new URL(snapshot.canonicalUrl);
      // Supported provider APIs identify the posting without a trailing slash. Normalize only
      // this already-validated provider path; arbitrary URL canonicalization stays unchanged.
      url.pathname = url.pathname.replace(/\/$/u, "");
      const segments = url.pathname.split("/").filter(Boolean);
      const externalJobId = segments.at(-1);
      return sanitizeSnapshot(
        { ...snapshot, canonicalUrl: url.href, ...(externalJobId ? { externalJobId } : {}) },
        provider,
        variant,
        capturedAt,
      );
    },
  };
}

/**
 * Workday (ADR-064). The host is matched by rule, and the address that is shared is the posting's
 * canonical one: the language and location segments a browser shows are dropped.
 */
const workdayDetector: ProviderDetector = {
  domains: [WORKDAY_POLICY_DOMAIN],
  provider: "workday",
  variant: "workday-job-posting-v1",
  matchesHost: isWorkdayHost,
  policyDomain: () => WORKDAY_POLICY_DOMAIN,
  detect(snapshot, capturedAt) {
    const page = workdayJobPage(snapshot.canonicalUrl);
    if (!page) return undefined;
    // The page's own identifier is the employer's requisition number; the posting segment of the
    // address is the identity Jobs checks.
    return sanitizeSnapshot(
      { ...snapshot, canonicalUrl: page.sourceUrl, externalJobId: page.posting },
      "workday",
      "workday-job-posting-v1",
      capturedAt,
    );
  },
};

/** Whether jobs can be shared from this website at all. Job boards and social networks are refused. */
export function isShareableWebsite(hostname: string): boolean {
  return websiteJobUrl(`https://${hostname}/job`) !== undefined;
}

/**
 * Any other public website (ADR-069). The address itself is the posting's identity, so an identifier
 * the page gives is not shared.
 */
const websiteDetector: ProviderDetector = {
  domains: [WEBSITE_POLICY_DOMAIN],
  provider: WEBSITE_PROVIDER,
  variant: WEBSITE_PAGE_VARIANT,
  matchesHost: isShareableWebsite,
  policyDomain: () => WEBSITE_POLICY_DOMAIN,
  detect(snapshot, capturedAt) {
    const { externalJobId: _externalJobId, ...fields } = snapshot;
    return sanitizeSnapshot(fields, WEBSITE_PROVIDER, WEBSITE_PAGE_VARIANT, capturedAt);
  },
};

/** The providers with a reader of their own. */
const TAILORED_DETECTORS: readonly ProviderDetector[] = [
  detector("greenhouse", "greenhouse-board-v1", [
    "boards.greenhouse.io",
    "job-boards.greenhouse.io",
  ]),
  detector("lever", "lever-posting-v1", ["jobs.lever.co", "jobs.eu.lever.co"]),
  detector("ashby", "ashby-job-board-v1", ["jobs.ashbyhq.com"]),
  workdayDetector,
];

export const PROVIDER_DETECTORS: readonly ProviderDetector[] = [
  ...TAILORED_DETECTORS,
  websiteDetector,
];

/**
 * An employer's own careers page that is a front for its Workday site (ADR-064 amendment). It is
 * shared as that Workday posting, so it is the same job however it is found. The posting's address
 * must end with the requisition the page's own data names.
 */
function detectWorkdayFront(
  snapshot: RawPageSnapshot,
  capturedAt?: string,
): SanitizedJobCapture | undefined {
  const { externalJobId, workdayPostingUrls, ...fields } = snapshot;
  if (!externalJobId || !workdayPostingUrls) return undefined;
  const posting = workdayPostingForRequisition(workdayPostingUrls, externalJobId);
  return (
    posting && workdayDetector.detect({ ...fields, canonicalUrl: posting.sourceUrl }, capturedAt)
  );
}

/** Whether a page is on a host none of the tailored readers own. */
export function isEmployerPage(pageUrl: string): boolean {
  try {
    const { hostname, protocol } = new URL(pageUrl);
    return (
      protocol === "https:" && !TAILORED_DETECTORS.some((adapter) => adapter.matchesHost(hostname))
    );
  } catch {
    return false;
  }
}

export function detectPublicJob(
  snapshot: RawPageSnapshot,
  capturedAt?: string,
): SanitizedJobCapture | undefined {
  if (snapshot.postingClosed) return undefined;
  if (isEmployerPage(snapshot.canonicalUrl))
    return detectWorkdayFront(snapshot, capturedAt) ?? websiteDetector.detect(snapshot, capturedAt);
  for (const adapter of TAILORED_DETECTORS) {
    const result = adapter.detect(snapshot, capturedAt);
    if (result) {
      return result;
    }
  }
  return undefined;
}
