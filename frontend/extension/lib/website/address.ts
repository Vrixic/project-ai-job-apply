import { isWebsiteJobUrl, websiteJobUrl } from "@ai-job-apply/api-contracts/website-job-url";

/**
 * Which pages of a website belong to one job (ADR-071). Addresses are compared in the one form
 * ADR-069 stores them in, which also refuses job boards, social networks, form hosts, addresses
 * that are not public, and the sites a tailored reader knows.
 */

/** Shorter ids appear in addresses by chance. */
const MINIMUM_ID = 5;
/** What an employer's site may add below a posting's own address for its application form. */
const APPLICATION_SEGMENT =
  /^(?:apply|apply-now|application|applications|application-form|form|new|start|c|candidate|candidates)$/iu;

/** The words of an address that look like an id: five characters or more, with a digit. */
export function idWords(address: string): string[] {
  const url = new URL(address);
  return `${url.pathname}${url.search}`
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((word) => word.length >= MINIMUM_ID && /\d/u.test(word));
}

const segments = (url: URL) => url.pathname.split("/").filter(Boolean);

/**
 * Whether the page on screen is the stored job's own page or its application page: exactly the
 * same host, and either every id of the job's address, or, for an address that names the job in
 * words only, that same address followed by nothing but application words.
 */
export function websiteFormPage(sourceUrl: string, pageUrl: string): boolean {
  const cleaned = websiteJobUrl(pageUrl);
  if (!cleaned || !isWebsiteJobUrl(sourceUrl)) return false;
  const source = new URL(sourceUrl);
  const page = new URL(cleaned);
  if (source.host !== page.host) return false;
  if (cleaned === sourceUrl) return true;
  const ids = idWords(sourceUrl);
  if (ids.length) {
    const named = new Set(idWords(cleaned));
    return ids.every((id) => named.has(id));
  }
  const posting = segments(source);
  const shown = segments(page);
  // "/careers" names no job, so nothing under it is proved to be this one's.
  return (
    !source.search &&
    (posting.at(-1) ?? "").split("-").filter(Boolean).length >= 2 &&
    posting.every((segment, index) => segment === shown[index]) &&
    shown.slice(posting.length).every((segment) => APPLICATION_SEGMENT.test(segment))
  );
}

/** Whether `currentUrl` is still a page of the application at `employerUrl`. */
export function sameWebsiteApplication(employerUrl: string, currentUrl: string): boolean {
  const employer = websiteJobUrl(employerUrl);
  const current = websiteJobUrl(currentUrl);
  return (
    employer !== undefined &&
    current !== undefined &&
    (websiteFormPage(employer, current) || websiteFormPage(current, employer))
  );
}

/** Whether the address itself says that this is an application page. */
export function applicationAddress(address: string): boolean {
  try {
    return new URL(address).pathname
      .split(/[^a-z]+/iu)
      .some((word) => /^(?:apply|application|applications)$/iu.test(word));
  } catch {
    return false;
  }
}

export function websiteIdentity(value: string): { tenant: string; jobId: string } | undefined {
  const cleaned = value.length <= 2048 ? websiteJobUrl(value) : undefined;
  if (!cleaned) return undefined;
  const url = new URL(cleaned);
  return { tenant: url.host, jobId: `${url.pathname}${url.search}` };
}
