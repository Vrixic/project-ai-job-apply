import { WEBSITE_POLICY_DOMAIN } from "@ai-job-apply/api-contracts/website-job-url";

/**
 * A Workday posting as a contribution names it (ADR-064). Every employer has its own host under
 * `myworkdayjobs.com`, so the host is matched by rule and capability policies carry one switch for
 * the rule instead of a host per employer.
 *
 * The canonical address is `https://<host>/<site>/job/<posting>`: the language prefix and the
 * location segments a browser shows are not part of a posting's identity and are not accepted here.
 * The tenant and posting are the ones the ingestion adapter and the Apply link use.
 */
const HOST = /^([a-z0-9][a-z0-9-]{0,62})(?:\.wd[0-9]{1,3})?\.myworkdayjobs\.com$/u;
const SITE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/u;
const POSTING = /^[A-Za-z0-9][A-Za-z0-9_.~-]{0,299}$/u;

/** The key a capability policy uses for every Workday host. */
export const WORKDAY_POLICY_DOMAIN = "*.myworkdayjobs.com";

export interface WorkdayContributionPosting {
  host: string;
  /** The employer's Workday name: the first label of the host. */
  tenant: string;
  site: string;
  posting: string;
  /** The catalog tenant, `<tenant>/<site>`. */
  atsTenant: string;
}

export function isWorkdayHost(hostname: string): boolean {
  return HOST.test(hostname);
}

/** The posting a canonical Workday contribution address names, or undefined. */
export function workdayContributionPosting(
  sourceUrl: string,
): WorkdayContributionPosting | undefined {
  let url: URL;
  try {
    url = new URL(sourceUrl);
  } catch {
    return undefined;
  }
  const tenant = HOST.exec(url.hostname)?.[1];
  const parts = url.pathname.split("/");
  const [empty, site, job, posting] = parts;
  if (
    sourceUrl.length > 2_048 ||
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.port !== "" ||
    url.search !== "" ||
    url.hash !== "" ||
    url.toString() !== sourceUrl ||
    !tenant ||
    parts.length !== 4 ||
    empty !== "" ||
    !site ||
    !SITE.test(site) ||
    job !== "job" ||
    !posting ||
    !POSTING.test(posting)
  )
    return undefined;
  return { host: url.hostname, tenant, site, posting, atsTenant: `${tenant}/${site}` };
}

/**
 * The domain a capability policy is asked about. An exact-host provider is asked about its host; a
 * Workday host is asked about the one Workday rule, and any other website about one switch (ADR-069).
 */
export function contributionPolicyDomain(provider: string, hostname: string): string {
  if (provider === "other") return WEBSITE_POLICY_DOMAIN;
  return provider === "workday" && isWorkdayHost(hostname) ? WORKDAY_POLICY_DOMAIN : hostname;
}
