import { websiteJobUrl } from "@ai-job-apply/api-contracts/website-job-url";

export const CAPTURE_FIELDS = [
  "title",
  "company",
  "location",
  "workMode",
  "description",
  "externalJobId",
] as const;

export type CaptureField = (typeof CAPTURE_FIELDS)[number];
export type AtsProvider = "ashby" | "greenhouse" | "lever" | "other" | "workday";
export type JobPageVariant =
  | "ashby-job-board-v1"
  | "greenhouse-board-v1"
  | "job-posting-page-v1"
  | "lever-posting-v1"
  | "workday-job-posting-v1";
export type WorkMode = "hybrid" | "on_site" | "remote" | "unknown";
export type DescriptionUnavailableReason = "too_long" | "source_too_large";

export interface RawPageSnapshot {
  canonicalUrl: string;
  company?: string;
  description?: string;
  descriptionUnavailableReason?: DescriptionUnavailableReason;
  externalJobId?: string;
  location?: string;
  /** Each place, when a posting names several. `location` is then all of them, for display. */
  locations?: string[];
  title?: string;
  workMode?: string;
  /** Workday addresses an employer's own careers page gives for its posting; untrusted page text. */
  workdayPostingUrls?: string[];
  /** The page itself says the posting has closed. */
  postingClosed?: boolean;
}

export interface SanitizedJobCapture {
  adapterVersion: "d2-job-page-v1";
  capturedAt: string;
  company?: string;
  description?: string;
  /** Local preview diagnostic only; never a selected contribution field. */
  descriptionUnavailableReason?: DescriptionUnavailableReason;
  externalJobId?: string;
  /** What is shown. `locations` holds the same places one by one when there are several. */
  location?: string;
  locations?: string[];
  pageVariant: JobPageVariant;
  provider: AtsProvider;
  sourceUrl: string;
  title: string;
  workMode?: WorkMode;
}

const LIMITS: Record<CaptureField, number> = {
  company: 200,
  description: 50_000,
  externalJobId: 200,
  location: 240,
  title: 240,
  workMode: 20,
};

/** The most places one job can have, in the API and in the catalog. */
const MAXIMUM_LOCATIONS = 20;

/**
 * Several places, each within the limit for one. Beyond the number a job can have, neighbors share
 * an entry, so none is left out. If one cannot be shared, none is: part of a list is not the list.
 */
function sanitizeLocations(
  values: readonly unknown[],
): Pick<SanitizedJobCapture, "location" | "locations"> {
  const places = new Map<string, string>();
  for (const value of values) {
    const place = sanitizeText(value, LIMITS.location, false);
    if (!place) return {};
    if (!places.has(place.toLowerCase())) places.set(place.toLowerCase(), place);
  }
  const all = [...places.values()];
  const together = Math.ceil(all.length / MAXIMUM_LOCATIONS);
  const locations: string[] = [];
  for (let at = 0; at < all.length; at += together)
    locations.push(all.slice(at, at + together).join("; "));
  if (locations.length === 0 || locations.some((place) => place.length > LIMITS.location))
    return {};
  return { location: all.join("; "), ...(locations.length > 1 ? { locations } : {}) };
}

function sanitizeWorkMode(value: unknown): WorkMode | undefined {
  return value === "remote" || value === "hybrid" || value === "on_site" || value === "unknown"
    ? value
    : undefined;
}

function withoutPageControls(value: string): string {
  return [...value]
    .map((character) => {
      const code = character.codePointAt(0) ?? 0;
      return (code >= 0 && code <= 8) ||
        code === 11 ||
        code === 12 ||
        (code >= 14 && code <= 31) ||
        (code >= 127 && code <= 159) ||
        (code >= 0x200b && code <= 0x200f) ||
        (code >= 0x202a && code <= 0x202e) ||
        (code >= 0x2060 && code <= 0x206f) ||
        code === 0xfeff
        ? " "
        : character;
    })
    .join("");
}

export function sanitizeText(value: unknown, maximum: number, truncate = true): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const normalized = withoutPageControls(value)
    .replace(/<[^>]*>/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  // Do not remove or reinterpret a comparator in public text. Unsupported optional fields
  // remain visibly unavailable before approval; an unsupported required title refuses capture.
  if (/[<>]/u.test(normalized)) return undefined;
  if (!truncate && normalized.length > maximum) return undefined;
  const bounded = normalized.slice(0, maximum).trim();
  return bounded.length > 0 ? bounded : undefined;
}

function sanitizeDescription(value: unknown): {
  description?: string;
  descriptionUnavailableReason?: DescriptionUnavailableReason;
} {
  if (typeof value !== "string") return {};
  // Page inspection already extracts inert DOM textContent. Reject markup at this boundary,
  // but never interpret paired comparisons ("< 10 and > 5") as an HTML element to remove.
  // Match Jobs intake/normalization, including tag starts exposed by NFKC normalization.
  const markupStart = /<(?:\/?[a-z]|[!?])/iu;
  const withoutControls = withoutPageControls(value);
  if (
    [value, withoutControls].some(
      (text) => markupStart.test(text) || markupStart.test(text.normalize("NFKC")),
    )
  ) {
    return {};
  }
  // The page readers write one line for each line of the posting. Nothing else here keeps them.
  const normalized = withoutControls
    .split("\n")
    .map((line) => line.replace(/\s+/gu, " ").trim())
    .filter(Boolean)
    .join("\n");
  if (normalized.length > LIMITS.description) {
    return { descriptionUnavailableReason: "too_long" };
  }
  return normalized ? { description: normalized } : {};
}

export function canonicalizePublicJobUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 2_048) {
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" || url.username || url.password) {
    return undefined;
  }
  const hostname = url.hostname.toLowerCase();
  if (
    hostname === "localhost" ||
    hostname === "[::1]" ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    /^(?:10|127)\./u.test(hostname) ||
    /^169\.254\./u.test(hostname) ||
    /^192\.168\./u.test(hostname) ||
    /^172\.(?:1[6-9]|2\d|3[01])\./u.test(hostname)
  ) {
    return undefined;
  }
  url.hash = "";
  url.search = "";
  url.hostname = hostname;
  return url.href;
}

export function sanitizeSnapshot(
  snapshot: RawPageSnapshot,
  provider: AtsProvider,
  pageVariant: JobPageVariant,
  capturedAt = new Date().toISOString(),
): SanitizedJobCapture | undefined {
  // On other websites the query can say which posting a page shows (ADR-069).
  const sourceUrl =
    provider === "other"
      ? websiteJobUrl(snapshot.canonicalUrl)
      : canonicalizePublicJobUrl(snapshot.canonicalUrl);
  const title = sanitizeText(snapshot.title, LIMITS.title);
  if (!sourceUrl || !title || !Number.isFinite(Date.parse(capturedAt))) {
    return undefined;
  }
  const optional = Object.fromEntries(
    CAPTURE_FIELDS.filter(
      (field) => field !== "title" && field !== "workMode" && field !== "description",
    )
      .map((field) => [
        field,
        // Provider verification requires the complete company/location identity, not a prefix.
        field === "location" && snapshot.locations
          ? undefined
          : sanitizeText(
              snapshot[field],
              LIMITS[field],
              field !== "company" && field !== "location",
            ),
      ])
      .filter((entry): entry is [CaptureField, string] => typeof entry[1] === "string"),
  );
  // Inspector overflow diagnostics never turn an incomplete prefix into a selectable value.
  const description =
    snapshot.descriptionUnavailableReason === "too_long" ||
    snapshot.descriptionUnavailableReason === "source_too_large"
      ? { descriptionUnavailableReason: snapshot.descriptionUnavailableReason }
      : sanitizeDescription(snapshot.description);
  const workMode = sanitizeWorkMode(snapshot.workMode);
  return {
    adapterVersion: "d2-job-page-v1",
    capturedAt,
    pageVariant,
    provider,
    sourceUrl,
    title,
    ...optional,
    ...(snapshot.locations ? sanitizeLocations(snapshot.locations) : {}),
    ...description,
    ...(workMode ? { workMode } : {}),
  };
}

export function selectContributionFields(
  capture: SanitizedJobCapture,
  selectedFields: readonly CaptureField[],
): SanitizedJobCapture {
  const selected = new Set(selectedFields);
  const result: SanitizedJobCapture = {
    adapterVersion: capture.adapterVersion,
    capturedAt: capture.capturedAt,
    pageVariant: capture.pageVariant,
    provider: capture.provider,
    sourceUrl: capture.sourceUrl,
    title: capture.title,
  };
  for (const field of CAPTURE_FIELDS) {
    if (field === "title" || !selected.has(field)) {
      continue;
    }
    if (field === "workMode") {
      if (capture.workMode) {
        result.workMode = capture.workMode;
      }
      continue;
    }
    const value = capture[field];
    if (value) {
      result[field] = value;
      if (field === "location" && capture.locations) result.locations = [...capture.locations];
    }
  }
  return result;
}
