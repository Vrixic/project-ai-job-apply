/**
 * The address of a job posting on a website none of the tailored readers know (ADR-069). The
 * extension builds the address with this rule and Jobs refuses any other form, so both sides agree
 * on what one posting is. Our server never opens the address; people do, from the job page, so only
 * an ordinary public https page is accepted.
 */

/** The catalog provider, page variant and policy switch of a posting on any other website. */
export const WEBSITE_PROVIDER = "other" as const;
export const WEBSITE_PAGE_VARIANT = "job-posting-page-v1" as const;
export const WEBSITE_POLICY_DOMAIN = "any-website" as const;

/** A public DNS name: at least two labels and a top-level label that is not a number. */
const HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])$/u;
const NOT_PUBLIC =
  /(?:^|\.)(?:localhost|local|internal|intranet|corp|home|lan|localdomain|invalid|onion|arpa)$/u;

/** Sites with a reader of their own, whose other pages are not postings, and names built to look alike. */
const TAILORED =
  /(?:^|\.)(?:greenhouse\.io|lever\.co|ashbyhq\.com|myworkdayjobs\.com|myworkday\.com)(?:$|\.)/u;

/**
 * Job boards that republish other people's postings, social networks, link shorteners and form or
 * document hosts. The page is not the employer's, its owner's terms usually forbid reuse, or the
 * address does not say who is behind it.
 */
const NOT_AN_EMPLOYER_PAGE = [
  /(?:^|\.)(?:linkedin|indeed|glassdoor|monster|ziprecruiter|simplyhired|careerbuilder|jooble|adzuna|talent)\.[a-z]{2,}(?:\.[a-z]{2})?$/u,
  /(?:^|\.)(?:dice\.com|joinhandshake\.com|jobright\.ai|craigslist\.org)$/u,
  /(?:^|\.)(?:facebook\.com|instagram\.com|twitter\.com|x\.com|t\.co|reddit\.com|tiktok\.com|t\.me|telegram\.org|whatsapp\.com|wa\.me|discord\.com|discord\.gg)$/u,
  /(?:^|\.)(?:bit\.ly|tinyurl\.com|lnkd\.in|goo\.gl|ow\.ly|rebrand\.ly|linktr\.ee)$/u,
  /(?:^|\.)(?:docs\.google\.com|drive\.google\.com|sites\.google\.com|mail\.google\.com|forms\.gle|forms\.office\.com|typeform\.com|jotform\.com|surveymonkey\.com|notion\.site|dropbox\.com|pastebin\.com)$/u,
] as const;

/** Query names that say which posting a page shows. Every other name is dropped, never shared. */
const POSTING_PARAMETER =
  /^(?:gh_jid|jid|jk|id|pid|job|jobid|job_id|jobno|jobseqno|jobreqid|career_job_req_id|posting|postingid|posting_id|position|positionid|position_id|opening|openingid|opening_id|req|reqid|req_id|reqno|requisition|requisitionid|requisition_id|vacancy|vacancyid|vacancy_id|vacancyno)$/iu;
const POSTING_VALUE = /^[A-Za-z0-9._~-]{1,100}$/u;

/** The one shareable address of the posting a page shows, or undefined for a refused page. */
export function websiteJobUrl(pageUrl: string): string | undefined {
  let url: URL;
  try {
    url = new URL(pageUrl);
  } catch {
    return undefined;
  }
  const host = url.hostname;
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    host.length > 253 ||
    !HOST.test(host) ||
    NOT_PUBLIC.test(host) ||
    TAILORED.test(host) ||
    NOT_AN_EMPLOYER_PAGE.some((pattern) => pattern.test(host))
  )
    return undefined;
  const parameters = [...url.searchParams.entries()]
    .filter(([name, value]) => POSTING_PARAMETER.test(name) && POSTING_VALUE.test(value))
    .sort(([leftName, leftValue], [rightName, rightValue]) =>
      `${leftName}=${leftValue}`.localeCompare(`${rightName}=${rightValue}`),
    );
  url.hash = "";
  url.search = "";
  // The same form the job catalog gives every address.
  url.pathname = url.pathname.replace(/\/{2,}/gu, "/").replace(/\/$/u, "") || "/";
  for (const [name, value] of parameters) url.searchParams.append(name, value);
  // A home page is not a posting unless the query names one.
  if (url.pathname === "/" && parameters.length === 0) return undefined;
  const result = url.toString();
  return result.length <= 2_048 && !/[\s<>"'\\]/u.test(result) ? result : undefined;
}

/** Whether an address is already in the one accepted form. */
export function isWebsiteJobUrl(value: string): boolean {
  return websiteJobUrl(value) === value;
}
