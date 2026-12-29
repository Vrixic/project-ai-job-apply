import { createHash } from "node:crypto";
import { isWebsiteJobUrl } from "@ai-job-apply/api-contracts/website-job-url";
import { v7 as uuidv7 } from "uuid";
import type {
  IndependentProviderVerificationPort,
  IndependentProviderVerificationResult,
} from "./contribution-processing.js";
import { canonicalizeObservation } from "./domain/canonical-job.js";
import type { CatalogObservation } from "./persistence/catalog.js";
import { workdayContributionPosting } from "./workday-posting.js";

/**
 * Providers whose public job data the server cannot read. Workday refuses requests from our
 * addresses (ADR-064), and the server never opens an address on any other website (ADR-069). Their
 * shared jobs are recorded from the contributed page and published only when Trust accepts them.
 */
export const contributedPageProviders = ["workday", "other"] as const;
export type ContributedPageProvider = (typeof contributedPageProviders)[number];
export const CONTRIBUTED_PAGE_SOURCE_POLICY_VERSION = "contributed-page-v1";

export function isContributedPageProvider(provider: string): provider is ContributedPageProvider {
  return (contributedPageProviders as readonly string[]).includes(provider);
}

type VerifyInput = Parameters<IndependentProviderVerificationPort["verify"]>[0];

/** Read-only exact lookup of the catalog job a posting already is, if any. */
export interface ContributedPageCatalogIdentityPort {
  findExact(input: {
    provider: ContributedPageProvider;
    atsTenant: string;
    externalJobId: string;
    canonicalSourceUrl: string;
  }): Promise<readonly { jobId: string; sourceId: string }[]>;
}

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

interface ContributedPosting {
  atsTenant: string;
  externalJobId: string;
}

/** The posting an address names. On any other website the address itself is the identity. */
function contributedPosting(
  provider: ContributedPageProvider,
  sourceUrl: string,
): ContributedPosting | undefined {
  if (provider === "other")
    return isWebsiteJobUrl(sourceUrl)
      ? { atsTenant: new URL(sourceUrl).hostname, externalJobId: sha256(sourceUrl) }
      : undefined;
  const posting = workdayContributionPosting(sourceUrl);
  return posting && { atsTenant: posting.atsTenant, externalJobId: posting.posting };
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function normalizeText(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLocaleLowerCase("en-US");
}

/**
 * Records what the contributor's page said, as evidence that still needs a person. It reads nothing
 * from the provider and is not independent: `origin` says so, and Trust accepts it only on a human
 * reviewer's own check of the address.
 */
export class ContributedPageVerifier implements IndependentProviderVerificationPort {
  readonly #clock: () => Date;
  readonly #createId: () => string;

  constructor(
    private readonly catalogIdentities: ContributedPageCatalogIdentityPort,
    options: { clock?: () => Date; createId?: () => string } = {},
  ) {
    this.#clock = options.clock ?? (() => new Date());
    this.#createId = options.createId ?? uuidv7;
  }

  async verify(input: VerifyInput): Promise<IndependentProviderVerificationResult> {
    const { proposal, contribution } = input;
    const base = {
      contributionId: input.contributionId,
      provider: proposal.provenance.provider,
      pageVariant: proposal.provenance.pageVariant,
      canonicalSourceUrlSha256: proposal.provenance.canonicalSourceUrlSha256,
    };
    const provider = proposal.provenance.provider;
    if (
      !contribution ||
      !isContributedPageProvider(provider) ||
      contribution.source.provider !== provider ||
      contribution.source.sourceUrl !== proposal.provenance.canonicalSourceUrl ||
      !UUID_V7.test(input.contributionId) ||
      !UUID_V7.test(input.normalizationId)
    )
      return { status: "unavailable", ...base };
    const posting = contributedPosting(provider, contribution.source.sourceUrl);
    const { companyName, title, description } = contribution.posting;
    const locations = contribution.posting.locations ?? [];
    if (
      !posting ||
      normalizeText(posting.atsTenant) !== proposal.provenance.atsTenant ||
      // The posting's identity is its own address segment; a different claimed id is refused.
      (contribution.source.externalJobId !== undefined &&
        contribution.source.externalJobId !== posting.externalJobId)
    )
      return { status: "mismatch", ...base };
    // A catalog job needs an employer, a description and a location; a page without them is
    // left for the contributor to share again, never filled in.
    if (!companyName || !description || locations.length === 0)
      return { status: "incomplete", ...base };
    try {
      const observedAt = this.#clock();
      if (!Number.isFinite(observedAt.getTime())) throw new TypeError("Invalid verification clock");
      const identities = await this.catalogIdentities.findExact({
        provider,
        atsTenant: proposal.provenance.atsTenant,
        externalJobId: normalizeText(posting.externalJobId),
        canonicalSourceUrl: proposal.provenance.canonicalSourceUrl,
      });
      const identity = identities[0];
      const verificationId = this.#createId();
      if (
        !Array.isArray(identities) ||
        identities.length > 1 ||
        !UUID_V7.test(verificationId) ||
        (identity && ![identity.jobId, identity.sourceId].every((id) => UUID_V7.test(id)))
      )
        return { status: "unavailable", ...base };
      const providerObservation: CatalogObservation = Object.freeze({
        provider,
        provenance: "explicit_ugc" as const,
        companyName,
        title,
        locations: [...locations],
        description,
        sourceUrl: contribution.source.sourceUrl,
        observedAt,
        atsTenant: posting.atsTenant,
        externalJobId: posting.externalJobId,
        ...(contribution.posting.department ? { department: contribution.posting.department } : {}),
        ...(contribution.posting.workMode ? { workMode: contribution.posting.workMode } : {}),
        ...(contribution.posting.employmentType
          ? { employmentType: contribution.posting.employmentType }
          : {}),
        adapterVersion: contribution.source.adapterVersion,
      });
      const verifiedContentSha256 = canonicalizeObservation(providerObservation).contentHash;
      const verifiedAt = observedAt.toISOString();
      const evidenceDigestSha256 = sha256(
        JSON.stringify({
          origin: "contributed_page",
          contributionId: input.contributionId,
          normalizationId: input.normalizationId,
          verificationId,
          jobId: identity?.jobId ?? null,
          sourceId: identity?.sourceId ?? null,
          provider,
          pageVariant: proposal.provenance.pageVariant,
          canonicalSourceUrlSha256: proposal.provenance.canonicalSourceUrlSha256,
          contributedContentSha256: proposal.provenance.contributedContentSha256,
          verifiedContentSha256,
          // The content hash covers the description alone. A reviewer accepts everything shown,
          // so the digest their decision is bound to covers every contributed field.
          contributedFields: {
            companyName,
            title,
            locations: [...locations],
            department: contribution.posting.department ?? null,
            workMode: contribution.posting.workMode ?? null,
            employmentType: contribution.posting.employmentType ?? null,
          },
          sourcePolicyVersion: CONTRIBUTED_PAGE_SOURCE_POLICY_VERSION,
          verifiedAt,
        }),
      );
      return {
        status: "verified",
        origin: "contributed_page",
        ...base,
        verificationId,
        ...(identity ? { jobId: identity.jobId, sourceId: identity.sourceId } : {}),
        providerObservation,
        evidenceDigestSha256,
        verifiedContentSha256,
        sourcePolicyVersion: CONTRIBUTED_PAGE_SOURCE_POLICY_VERSION,
        verifiedAt,
      };
    } catch {
      return { status: "unavailable", ...base };
    }
  }
}

/**
 * Sends a contribution to the check its provider allows: the server's own fetch, or the
 * contributed page for a provider the server cannot read. The provider is never called for the
 * second kind.
 */
export class RoutedContributionVerifier implements IndependentProviderVerificationPort {
  constructor(
    private readonly providerFetch: IndependentProviderVerificationPort,
    private readonly contributedPage: IndependentProviderVerificationPort,
  ) {}

  verify(input: VerifyInput): Promise<IndependentProviderVerificationResult> {
    return isContributedPageProvider(input.proposal.provenance.provider)
      ? this.contributedPage.verify(input)
      : this.providerFetch.verify(input);
  }
}
