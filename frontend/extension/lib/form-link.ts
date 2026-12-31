import type { CanonicalJobDetail } from "@ai-job-apply/api-contracts";
import { isWebsiteJobUrl, websiteJobUrl } from "@ai-job-apply/api-contracts/website-job-url";
import { workdayPosting } from "@ai-job-apply/ats-sdk/workday-url";
import { providerForUrl } from "./providers";
import type { ApplicationProviderId } from "./providers/types";
import { idWords, websiteFormPage } from "./website/address";

/** A provider written for one system. The general filler has no form addresses of its own. */
export type TailoredProviderId = Exclude<ApplicationProviderId, "website">;

/**
 * The application form behind an employer's own page (ADR-070). Everything read from a page is
 * untrusted: an address counts only when one existing adapter recognizes it, and the address that
 * is opened is built here from the recognized parts, never taken from the page.
 */
export interface ApplicationForm {
  provider: TailoredProviderId;
  tenant: string;
  /** The provider's own id of the posting, as the adapter names it. */
  postingId: string;
  /** The page to open: the form itself, or for Workday the posting the application starts from. */
  formUrl: string;
}

/** Ties one approved application to one form. Identifiers and addresses only (ADR-070, decision 6). */
export interface FormLink {
  applicationId: string;
  jobId: string;
  /** The signed-in account it was found for. */
  ownerFence: string;
  /** The stored job address the form was found from. */
  sourceUrl: string;
  form: ApplicationForm;
}

export type FormSearch = { form: ApplicationForm } | { refused: "none" | "several" };

/** What the opened page says about itself. Page text, compared and never shown or kept. */
export interface FormPageNames {
  title: string;
  headings: string[];
}

type NamedJob = Pick<CanonicalJobDetail, "title" | "company">;

const MAXIMUM_ADDRESSES = 100;

/** Shorter ids appear in addresses by chance. */
const MINIMUM_ID = 5;

/** The posting an address names on one of the four systems, or undefined. */
function applicationForm(address: string): ApplicationForm | undefined {
  const workday = workdayPosting(address);
  if (workday)
    return {
      provider: "workday",
      tenant: workday.tenant,
      postingId: workday.posting,
      formUrl: `${workday.origin}/${workday.site}/job/${workday.posting}`,
    };
  // Employers link to a Lever posting as often as to its form. The form is always one step below.
  const lever = /^(https:\/\/jobs\.lever\.co\/[^/?#]+\/[^/?#]+)\/?(?:[?#].*)?$/u.exec(address);
  const recognized = lever?.[1] ? `${lever[1]}/apply` : address;
  const provider = providerForUrl(recognized);
  const identity = provider?.identity(recognized);
  if (!provider || provider.id === "website" || !identity) return undefined;
  const { tenant, jobId } = identity;
  const formUrl =
    provider.id === "greenhouse"
      ? `https://job-boards.greenhouse.io/embed/job_app?for=${tenant}&token=${jobId}`
      : provider.id === "ashby"
        ? `https://jobs.ashbyhq.com/${tenant}/${jobId}/application`
        : provider.id === "lever"
          ? `https://jobs.lever.co/${tenant}/${jobId}/apply`
          : undefined;
  // The built address must be the same posting to the same adapter, or nothing is opened.
  const built = formUrl && provider.identity(formUrl);
  return formUrl && built && built.tenant === tenant && built.jobId === jobId
    ? { provider: provider.id, tenant, postingId: jobId, formUrl }
    : undefined;
}

/** The one posting the page's addresses name. Two different ones are never chosen between. */
export function findApplicationForm(addresses: readonly string[]): FormSearch {
  if (addresses.length > MAXIMUM_ADDRESSES) return { refused: "several" };
  const found = new Map<string, ApplicationForm>();
  for (const address of addresses) {
    const form = applicationForm(address);
    if (form) found.set(form.formUrl, form);
  }
  const [form] = found.values();
  if (!form) return { refused: "none" };
  return found.size === 1 ? { form } : { refused: "several" };
}

/** The ids that stand for the posting in an employer's own address. */
function postingIds(form: ApplicationForm): string[] {
  if (form.provider !== "workday") return [form.postingId];
  // `<title>_<requisition>`, with `-<n>` added when the requisition is posted more than once.
  const at = form.postingId.lastIndexOf("_");
  const requisition = at < 0 ? "" : form.postingId.slice(at + 1);
  return [requisition, requisition.replace(/-\d{1,3}$/u, "")];
}

/** Whether the posting's id stands as a whole word in the address's path or query. */
export function addressNamesPosting(address: string, form: ApplicationForm): boolean {
  let text: string;
  try {
    const url = new URL(address);
    text = `${url.pathname}${url.search}`.toLowerCase();
  } catch {
    return false;
  }
  return postingIds(form).some((id) => {
    const wanted = id.toLowerCase();
    if (wanted.length < MINIMUM_ID) return false;
    for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + 1))
      if (!/[a-z0-9]/u.test(`${text[at - 1] ?? ""}${text[at + wanted.length] ?? ""}`)) return true;
    return false;
  });
}

/** The job's stored addresses on websites no tailored reader knows. */
export function websiteSources(job: Pick<CanonicalJobDetail, "sources">): string[] {
  return job.sources
    .filter((source) => source.provider === "other" && isWebsiteJobUrl(source.canonicalUrl))
    .map((source) => source.canonicalUrl);
}

/** Whether a page the general filler would fill is the stored job's own (ADR-071). */
export function websiteJobPage(job: Pick<CanonicalJobDetail, "sources">, pageUrl: string): boolean {
  return websiteSources(job).some((source) => websiteFormPage(source, pageUrl));
}

/**
 * Whether the page on screen is the stored job's own page, or another page of exactly the same host
 * that names the same posting (a listing and its apply page).
 */
export function employerSitePage(
  sourceUrl: string,
  pageUrl: string,
  form: ApplicationForm,
): boolean {
  const page = websiteJobUrl(pageUrl);
  return (
    page !== undefined &&
    addressNamesPosting(sourceUrl, form) &&
    (page === sourceUrl ||
      (new URL(page).host === new URL(sourceUrl).host && addressNamesPosting(page, form)))
  );
}

/**
 * The employer's own apply page for the job whose stored address is on screen, from the page's
 * "Apply" links: exactly the same host, every id of the job's address, and only one such page.
 * Anything else is left to the candidate.
 */
export function findApplyPage(sourceUrl: string, links: readonly string[]): string | undefined {
  const ids = idWords(sourceUrl);
  if (!ids.length || links.length > MAXIMUM_ADDRESSES) return undefined;
  const pages = new Set<string>();
  for (const link of links) {
    const page = websiteJobUrl(link);
    if (!page || page === sourceUrl || new URL(page).host !== new URL(sourceUrl).host) continue;
    const named = new Set(idWords(page));
    if (ids.every((id) => named.has(id))) pages.add(page);
  }
  const [page] = pages;
  return pages.size === 1 ? page : undefined;
}

/** Whether an address is a page of exactly this form's posting. */
export function sameApplicationForm(form: ApplicationForm, pageUrl: string): boolean {
  const page = applicationForm(pageUrl);
  return page !== undefined && page.provider === form.provider && page.formUrl === form.formUrl;
}

/**
 * Whether the page is the form this application is tied to, for the job as the platform has it now.
 * The page's own title and employer are a separate proof (`formPageProblem`).
 */
export function formLinkAccepts(
  link: Readonly<FormLink>,
  application: { applicationId: string; ownerFence: string },
  job: Pick<CanonicalJobDetail, "id" | "sources">,
  pageUrl: string,
): boolean {
  return (
    link.applicationId === application.applicationId &&
    link.ownerFence === application.ownerFence &&
    link.jobId === job.id &&
    websiteSources(job).includes(link.sourceUrl) &&
    addressNamesPosting(link.sourceUrl, link.form) &&
    sameApplicationForm(link.form, pageUrl)
  );
}

/** A link kept in session storage, or undefined unless every part is still one this file makes. */
export function parseFormLink(value: unknown): FormLink | undefined {
  const link = value as Partial<FormLink> | undefined;
  const text = (part: unknown): part is string => typeof part === "string" && part.length <= 2048;
  if (
    !link ||
    !text(link.applicationId) ||
    !text(link.jobId) ||
    !text(link.ownerFence) ||
    !text(link.sourceUrl) ||
    !text(link.form?.formUrl) ||
    !isWebsiteJobUrl(link.sourceUrl)
  )
    return undefined;
  const form = applicationForm(link.form.formUrl);
  return form?.formUrl === link.form.formUrl
    ? {
        applicationId: link.applicationId,
        jobId: link.jobId,
        ownerFence: link.ownerFence,
        sourceUrl: link.sourceUrl,
        form,
      }
    : undefined;
}

const words = (value: string): string =>
  value
    .normalize("NFKC")
    .toLowerCase()
    // "C", "C++" and "C#" are different jobs.
    .replace(/[^\p{L}\p{N}+#]+/gu, " ")
    .trim();
const ENDING =
  /\s(?:inc|incorporated|llc|ltd|limited|corp|corporation|co|company|plc|gmbh|ag|sa|bv|pbc|lp)$/u;
function employer(value: string): string {
  let name = words(value);
  while (ENDING.test(name)) name = name.replace(ENDING, "");
  return name.replaceAll(" ", "");
}

/** The title and employer a form page gives, in the shape each system writes its tab title. */
function pageNames(
  form: ApplicationForm,
  page: FormPageNames,
): { titles: string[]; employer?: string } {
  const text = page.title.replace(/\s+/gu, " ").trim();
  const cut = (at: number, length: number): [string, string] | undefined =>
    at > 0 ? [text.slice(0, at), text.slice(at + length)] : undefined;
  switch (form.provider) {
    case "greenhouse": {
      // "Job Application for <title> at <employer>"
      const parts = cut(text.lastIndexOf(" at "), 4);
      const title = parts && /^Job Application for (.+)$/iu.exec(parts[0])?.[1];
      return title ? { titles: [title], employer: parts[1] } : { titles: [] };
    }
    case "ashby": {
      // "<title> @ <employer>"
      const parts = cut(text.lastIndexOf(" @ "), 3);
      return parts ? { titles: [parts[0]], employer: parts[1] } : { titles: [] };
    }
    case "lever": {
      // "<employer> - <title>"
      const parts = cut(text.indexOf(" - "), 3);
      return parts ? { titles: [parts[1]], employer: parts[0] } : { titles: [] };
    }
    case "workday":
      // Workday names the title in a heading and the employer only in the address.
      return { titles: [text, ...page.headings] };
  }
}

/** Which proof the opened page fails, or undefined when it is the stored job's own form. */
export function formPageProblem(
  form: ApplicationForm,
  page: FormPageNames,
  job: NamedJob,
): "title" | "employer" | undefined {
  const names = pageNames(form, page);
  const title = words(job.title);
  if (!title || !names.titles.some((candidate) => words(candidate) === title)) return "title";
  const wanted = employer(job.company.name);
  return wanted && [names.employer ?? "", form.tenant].some((name) => employer(name) === wanted)
    ? undefined
    : "employer";
}

/**
 * The addresses of the page's own iframes and links that could be one of the four systems. It reads
 * nothing else. chrome.scripting serializes this function, so it must remain self-contained.
 */
export function readFormAddresses(): string[] {
  const addresses = new Set<string>();
  for (const element of document.querySelectorAll<HTMLIFrameElement | HTMLAnchorElement>(
    "iframe[src], a[href]",
  )) {
    const address = "href" in element ? element.href : element.src;
    if (
      typeof address === "string" &&
      address.length <= 2048 &&
      /^https:\/\/[^/]*(?:greenhouse\.io|ashbyhq\.com|lever\.co|myworkdayjobs\.com)\//iu.test(
        address,
      )
    )
      addresses.add(address);
    // One more than is ever accepted, so a page with too many is refused, not cut.
    if (addresses.size > 100) break;
  }
  return [...addresses];
}

/**
 * The addresses of the page's links whose words start with "Apply", or say "Submit Resume" and lead
 * to an application page. A button is never read: pressing one could send something. Serialized by chrome.scripting: self-contained.
 */
export function readApplyLinks(): string[] {
  const addresses = new Set<string>();
  for (const link of document.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    const says = (words: RegExp) =>
      [link.textContent, link.getAttribute("aria-label")].some((text) =>
        words.test((text ?? "").replace(/\s+/gu, " ").trim()),
      );
    // "Submit Resume" (Apple) could also send a stored resume, so its address must say "apply".
    const named =
      says(/^apply(?![a-z])/iu) ||
      (says(/^submit (?:(?:your|a) )?(?:resume|r\u00e9sum\u00e9|cv)(?![a-z])/iu) &&
        /\/(?:apply|application)(?:\/|$)/iu.test(link.pathname));
    if (named && typeof link.href === "string" && link.href.length <= 2048)
      addresses.add(link.href);
    // One more than is ever accepted, so a page with too many is refused, not cut.
    if (addresses.size > 100) break;
  }
  return [...addresses];
}

/** What the form page calls itself. Serialized by chrome.scripting: self-contained. */
export function readFormPageNames(): FormPageNames {
  const text = (value: string | null) => (value ?? "").replace(/\s+/gu, " ").trim().slice(0, 500);
  return {
    title: text(document.title),
    headings: [...document.querySelectorAll("h1, h2, h3")]
      .slice(0, 30)
      .map((heading) => text(heading.textContent)),
  };
}
