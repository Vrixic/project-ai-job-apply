import type {
  IngestionSourceAdapter,
  SourceExactPollContext,
  SourceJobObservation,
  SourcePollContext,
  SourcePollResult,
} from "./contract.js";
import { parsePublicDescriptionHtml } from "./provider-description.js";
import {
  approvedCompanyConfiguration,
  canonicalProviderText,
  fetchPublicJson,
  validateAcquisitionBounds,
} from "./provider-http.js";

/**
 * Workday candidate sites (ADR-063 amendment 2026-12-01). Every employer has its own subdomain of
 * `myworkdayjobs.com` and one or more sites on it. The public site reads its job list from
 * `POST /wday/cxs/<tenant>/<site>/jobs` (pages of at most 20) and one posting from
 * `GET /wday/cxs/<tenant>/<site>/job/<posting>`. Shapes read on a public site on 2026-12-01.
 *
 * A source is one employer site, registered by a person and off by default. Whether this endpoint is
 * a permitted source is a decision for the owner and counsel; nothing here enables a source.
 */
const sourceIdPattern = /^workday-[a-z0-9][a-z0-9-]{2,56}$/;
const hostPattern = /^([a-z0-9][a-z0-9-]{0,62})(?:\.wd\d{1,3})?\.myworkdayjobs\.com$/;
const sitePattern = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
const postingPattern = /^[A-Za-z0-9][A-Za-z0-9_.~-]{0,299}$/;
const pathSegmentPattern = /^[A-Za-z0-9_.~%-]{1,300}$/;
const localePattern = /^[a-z]{2}(?:-[A-Za-z]{2,4})?$/;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const pageSize = 20;
const maximumJobs = 100;
const maximumDescriptionLength = 100_000;
const detailConcurrency = 4;

export const workdayCandidateSiteAdapterVersion = "workday-candidate-site-v1";

type Fetch = typeof globalThis.fetch;

export interface WorkdayCandidateSiteAdapterOptions {
  sourceId: string;
  /** The employer's Workday host, for example `acme.wd5.myworkdayjobs.com`. */
  host: string;
  /** The candidate site on that host, as it appears in the site's own address. */
  site: string;
  companyName: string;
  verifiedCompanyDomain: string;
  fetch?: Fetch;
  requestTimeoutMs?: number;
  maximumResponseBytes?: number;
}

/** The tenant a catalog source is keyed by: the employer's Workday name and the site on it. */
export function workdayAtsTenant(host: string, site: string): string {
  const label = hostPattern.exec(host)?.[1];
  if (!label || !sitePattern.test(site)) throw new Error("The Workday host or site is invalid");
  return `${label}/${site}`;
}

/**
 * The site and posting a Workday posting address names, or undefined. A leading language and up to
 * two location segments are not part of a posting's identity.
 */
export function workdayPostingAddress(
  value: string,
): { host: string; site: string; posting: string } | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (
    value.length > 2_048 ||
    url.protocol !== "https:" ||
    !hostPattern.test(url.hostname) ||
    url.username ||
    url.password ||
    url.port ||
    url.hash ||
    url.search
  )
    return undefined;
  const segments = url.pathname.split("/").filter(Boolean);
  if (segments[0] && localePattern.test(segments[0]) && segments[1] !== "job") segments.shift();
  const site = segments.shift();
  if (!site || !sitePattern.test(site) || segments.shift() !== "job") return undefined;
  // An application page (`<posting>/apply/<mode>`) is not a posting.
  if (segments.includes("apply")) return undefined;
  const posting = segments.pop();
  if (
    !posting ||
    !postingPattern.test(posting) ||
    segments.length > 2 ||
    !segments.every((segment) => pathSegmentPattern.test(segment))
  )
    return undefined;
  return { host: url.hostname, site, posting };
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(`${label} is invalid`);
  return value as Record<string, unknown>;
}

/** The provider's own labels vary by employer; only the plain words are understood. */
function workMode(value: unknown): SourceJobObservation["workMode"] | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim().toLowerCase();
  if (text === "remote" || text === "fully remote") return "remote";
  if (text === "hybrid") return "hybrid";
  if (text === "on-site" || text === "onsite" || text === "on site") return "on_site";
  return undefined;
}

function employmentType(value: unknown): SourceJobObservation["employmentType"] | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim().toLowerCase();
  if (text === "full time" || text === "full-time") return "full_time";
  if (text === "part time" || text === "part-time") return "part_time";
  return undefined;
}

function day(value: unknown, label: string): Date | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !datePattern.test(value)) throw new Error(`${label} is invalid`);
  const date = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value)
    throw new Error(`${label} is invalid`);
  return date;
}

/** The posting segment of a list entry's own path (`/job/<location>/<posting>`). */
function postingOfPath(value: unknown): string {
  const path = canonicalProviderText(value, "The Workday posting path", 1_000);
  const segments = path.split("/").filter(Boolean);
  const posting = segments.pop();
  if (
    !path.startsWith("/job/") ||
    segments.shift() !== "job" ||
    segments.length > 2 ||
    !posting ||
    !postingPattern.test(posting) ||
    !segments.every((segment) => pathSegmentPattern.test(segment))
  )
    throw new Error("The Workday posting path is invalid");
  return posting;
}

export class WorkdayCandidateSiteAdapter implements IngestionSourceAdapter {
  readonly sourceId: string;
  readonly adapterVersion = workdayCandidateSiteAdapterVersion;
  readonly #host: string;
  readonly #site: string;
  readonly #tenant: string;
  readonly #atsTenant: string;
  readonly #companyName: string;
  readonly #verifiedCompanyDomain: string;
  readonly #fetch: Fetch;
  readonly #requestTimeoutMs: number;
  readonly #maximumResponseBytes: number;

  constructor(options: WorkdayCandidateSiteAdapterOptions) {
    const tenant = hostPattern.exec(options.host)?.[1];
    if (!sourceIdPattern.test(options.sourceId) || !tenant || !sitePattern.test(options.site)) {
      throw new Error("A canonical Workday source, host and site are required");
    }
    const company = approvedCompanyConfiguration(
      options.companyName,
      options.verifiedCompanyDomain,
    );
    this.sourceId = options.sourceId;
    this.#host = options.host;
    this.#site = options.site;
    this.#tenant = tenant;
    this.#atsTenant = workdayAtsTenant(options.host, options.site);
    this.#companyName = company.companyName;
    this.#verifiedCompanyDomain = company.verifiedCompanyDomain;
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#requestTimeoutMs = options.requestTimeoutMs ?? 5_000;
    this.#maximumResponseBytes = options.maximumResponseBytes ?? 1_000_000;
    validateAcquisitionBounds(this.#requestTimeoutMs, this.#maximumResponseBytes, "Workday");
  }

  pagePreviewDescriptionDigests(): readonly string[] {
    return [];
  }

  #api(path: string): string {
    return `https://${this.#host}/wday/cxs/${this.#tenant}/${this.#site}${path}`;
  }

  #list(context: SourcePollContext, offset: number) {
    return fetchPublicJson({
      fetch: this.#fetch,
      url: this.#api("/jobs"),
      body: { appliedFacets: {}, limit: pageSize, offset, searchText: "" },
      signal: context.signal,
      requestTimeoutMs: this.#requestTimeoutMs,
      maximumResponseBytes: this.#maximumResponseBytes,
      provider: "Workday",
    });
  }

  #detail(context: SourcePollContext, posting: string) {
    return fetchPublicJson({
      fetch: this.#fetch,
      url: this.#api(`/job/${posting}`),
      signal: context.signal,
      requestTimeoutMs: this.#requestTimeoutMs,
      maximumResponseBytes: this.#maximumResponseBytes,
      provider: "Workday",
    });
  }

  /** One posting as the catalog sees it, or undefined when the employer no longer takes applications. */
  #observation(payload: unknown, posting: string): SourceJobObservation | undefined {
    const info = record(
      record(payload, "The Workday posting").jobPostingInfo,
      "The Workday posting",
    );
    if (info.posted === false || info.canApply === false) return undefined;
    if (info.jobPostingId !== undefined && info.jobPostingId !== posting)
      throw new Error("The Workday posting identity does not match its request");
    const rawUrl = canonicalProviderText(info.externalUrl, "The Workday posting URL", 2_048);
    const address = workdayPostingAddress(rawUrl);
    if (
      !address ||
      address.host !== this.#host ||
      address.site !== this.#site ||
      address.posting !== posting
    )
      throw new Error("The Workday posting URL does not match the approved site and posting");
    const additional = info.additionalLocations;
    if (
      additional !== undefined &&
      additional !== null &&
      (!Array.isArray(additional) || additional.length > 24)
    )
      throw new Error("The Workday posting locations are invalid");
    const locations = [info.location, ...(Array.isArray(additional) ? additional : [])].map(
      (location) => canonicalProviderText(location, "The Workday posting location", 500),
    );
    if (
      typeof info.jobDescription !== "string" ||
      info.jobDescription.length > maximumDescriptionLength
    )
      throw new Error("The Workday posting description is invalid");
    const description = canonicalProviderText(
      parsePublicDescriptionHtml(info.jobDescription).plainText,
      "The Workday posting description",
      maximumDescriptionLength,
    );
    const requisition =
      info.jobReqId === undefined || info.jobReqId === null || info.jobReqId === ""
        ? undefined
        : canonicalProviderText(info.jobReqId, "The Workday requisition identifier", 500);
    const mode = workMode(info.remoteType);
    const type = employmentType(info.timeType);
    const posted = day(info.startDate, "The Workday posting date");
    const through = day(info.endDate, "The Workday posting end date");
    return {
      companyName: this.#companyName,
      title: canonicalProviderText(info.title, "The Workday posting title", 500),
      locations,
      description,
      sourceUrl: rawUrl,
      atsTenant: this.#atsTenant,
      externalJobId: posting,
      verifiedCompanyDomain: this.#verifiedCompanyDomain,
      ...(requisition ? { employerRequisitionId: requisition } : {}),
      ...(mode ? { workMode: mode } : {}),
      ...(type ? { employmentType: type } : {}),
      ...(posted ? { datePosted: posted } : {}),
      ...(through ? { validThrough: through } : {}),
    };
  }

  async poll(context: SourcePollContext): Promise<SourcePollResult> {
    const postings: string[] = [];
    let total: number | undefined;
    for (let offset = 0; total === undefined || offset < total; offset += pageSize) {
      const page = await this.#list(context, offset);
      if (page.kind === "retry") return page;
      const body = record(page.payload, "The Workday job list");
      const count = body.total;
      // The provider repeats a page past the end, so the reported total decides when to stop.
      if (
        typeof count !== "number" ||
        !Number.isSafeInteger(count) ||
        count < 0 ||
        (total !== undefined && count !== total)
      )
        throw new Error("The Workday job total is invalid");
      if (count > maximumJobs) throw new Error("The Workday job batch exceeds its bounded size");
      total = count;
      if (!Array.isArray(body.jobPostings) || body.jobPostings.length > pageSize)
        throw new Error("The Workday job list is invalid");
      if (body.jobPostings.length !== Math.min(pageSize, total - offset))
        throw new Error("The Workday job list does not match its total");
      for (const entry of body.jobPostings)
        postings.push(postingOfPath(record(entry, "The Workday job entry").externalPath));
    }
    if (new Set(postings).size !== postings.length)
      throw new Error("The Workday job list repeats a posting");
    const observations: SourceJobObservation[] = [];
    for (let start = 0; start < postings.length; start += detailConcurrency) {
      const batch = postings.slice(start, start + detailConcurrency);
      const results = await Promise.all(batch.map((posting) => this.#detail(context, posting)));
      for (const [index, result] of results.entries()) {
        if (result.kind === "retry") return result;
        const observation = this.#observation(result.payload, batch[index] as string);
        if (observation) observations.push(observation);
      }
    }
    return { kind: "success", observations, withdrawals: [] };
  }

  async pollExact({ externalJobId, signal }: SourceExactPollContext): Promise<SourcePollResult> {
    if (!postingPattern.test(externalJobId)) {
      throw new Error("The Workday exact posting identifier is invalid");
    }
    const result = await this.#detail({ signal } as SourcePollContext, externalJobId);
    if (result.kind === "retry") return result;
    const observation = this.#observation(result.payload, externalJobId);
    return { kind: "success", observations: observation ? [observation] : [], withdrawals: [] };
  }
}
