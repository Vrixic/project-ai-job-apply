import {
  WEBSITE_POLICY_DOMAIN,
  WEBSITE_PROVIDER,
  websiteJobUrl,
} from "@ai-job-apply/api-contracts/website-job-url";
import { workdayPosting } from "@ai-job-apply/ats-sdk/workday-url";

/**
 * A Workday job page as the share route names it (ADR-064). Every employer has its own host under
 * `myworkdayjobs.com`, so the host is matched by rule and a policy carries one switch for the rule.
 *
 * A browser shows `https://<host>/[<language>/]<site>/job/[<location>/]<posting>`. The language and
 * the location are not part of a posting's identity, so the address that is shared is always
 * `https://<host>/<site>/job/<posting>`, the only form Jobs accepts. The job search's split view
 * shows the same posting at `.../<site>/details/<posting>`.
 */
const HOST = /^[a-z0-9][a-z0-9-]{0,62}(?:\.wd[0-9]{1,3})?\.myworkdayjobs\.com$/u;
const SITE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/u;
const POSTING = /^[A-Za-z0-9][A-Za-z0-9_.~-]{0,299}$/u;

const SPLIT_VIEW = /^((?:\/[a-z]{2}(?:-[A-Za-z]{2,4})?)?\/[^/]+)\/details\/([^/]+)$/u;

/** The key a policy uses for every Workday host. */
export const WORKDAY_POLICY_DOMAIN = "*.myworkdayjobs.com";

export function isWorkdayHost(hostname: string): boolean {
  return HOST.test(hostname);
}

/**
 * The domain a policy is asked about: one switch for every Workday host, one for every other public
 * website (ADR-069), else the host.
 */
export function policyDomainForHost(provider: string, hostname: string): string {
  if (provider === WEBSITE_PROVIDER)
    return websiteJobUrl(`https://${hostname}/job`) ? WEBSITE_POLICY_DOMAIN : hostname;
  return provider === "workday" && isWorkdayHost(hostname) ? WORKDAY_POLICY_DOMAIN : hostname;
}

/**
 * The one Workday posting an employer's own careers page names for its requisition, or undefined.
 * Workday ends a posting's address with `_<requisition>`, and adds `-<n>` when the requisition is
 * posted more than once. Addresses that name different postings are refused, never guessed between.
 */
export function workdayPostingForRequisition(
  urls: readonly string[],
  requisition: string,
): { posting: string; sourceUrl: string } | undefined {
  const wanted = `_${requisition.trim().toLowerCase()}`;
  if (wanted.length < 4) return undefined;
  const found = new Map<string, { posting: string; sourceUrl: string }>();
  for (const url of urls) {
    // The page links to Workday's application page; the posting is the address before it.
    const page = workdayJobPage(url.replace(/\/apply(?:\/[A-Za-z]*)?\/?$/u, ""));
    const posting = page?.posting.toLowerCase();
    if (
      page &&
      posting &&
      (posting.endsWith(wanted) || posting.replace(/-\d{1,3}$/u, "").endsWith(wanted))
    )
      found.set(page.sourceUrl, page);
  }
  return found.size === 1 ? [...found.values()][0] : undefined;
}

/** The shareable address and posting of a Workday job page, or undefined for any other page. */
export function workdayJobPage(
  pageUrl: string,
): { posting: string; sourceUrl: string } | undefined {
  let url: URL;
  try {
    url = new URL(pageUrl);
  } catch {
    return undefined;
  }
  // The tracking query and the fragment a browser carries are not part of the address.
  url.search = "";
  url.hash = "";
  url.pathname = url.pathname.replace(/\/$/u, "");
  // Workday's job search shows a posting beside the list at `<site>/details/<posting>`. It is the
  // same posting as `<site>/job/<posting>`, and that is the address that is shared.
  url.pathname = url.pathname.replace(SPLIT_VIEW, "$1/job/$2");
  const named = workdayPosting(url.href);
  // An application page of the same posting is not a job page.
  if (!named || named.mode || !isWorkdayHost(url.hostname)) return undefined;
  if (!SITE.test(named.site) || !POSTING.test(named.posting)) return undefined;
  return {
    posting: named.posting,
    sourceUrl: `${named.origin}/${named.site}/job/${named.posting}`,
  };
}
