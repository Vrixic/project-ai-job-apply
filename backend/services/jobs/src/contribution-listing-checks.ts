import type { CatalogObservation } from "./persistence/catalog.js";

/** Names that hide the employer. A listing under one of them names no company anyone can find. */
const placeholderCompanyNames: ReadonlySet<string> = new Set([
  "anonymous",
  "anonymous company",
  "company",
  "company confidential",
  "company name",
  "company name confidential",
  "confidential",
  "confidential company",
  "confidential employer",
  "employer",
  "hidden",
  "n a",
  "na",
  "none",
  "not disclosed",
  "not specified",
  "private company",
  "stealth",
  "stealth company",
  "stealth mode",
  "stealth mode startup",
  "stealth startup",
  "undisclosed",
  "undisclosed company",
  "unknown",
  "unknown company",
]);

function words(value: string): string {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase("en-US")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export type ListingRejectionReason = "required_details_missing" | "provider_posting_closed";

/**
 * What code can decide about a listing without a person or a model (ADR-066 decision 1): it names
 * an employer, a title, a place and a description, and it has not passed its own closing date.
 */
export function findListingRejection(
  observation: Pick<
    CatalogObservation,
    "companyName" | "title" | "locations" | "description" | "validThrough"
  >,
  now: Date,
): ListingRejectionReason | null {
  const company = words(observation.companyName);
  if (
    !company ||
    placeholderCompanyNames.has(company) ||
    !words(observation.title) ||
    !words(observation.description) ||
    !observation.locations.some((location) => words(location))
  )
    return "required_details_missing";
  if (observation.validThrough && observation.validThrough.getTime() <= now.getTime())
    return "provider_posting_closed";
  return null;
}
