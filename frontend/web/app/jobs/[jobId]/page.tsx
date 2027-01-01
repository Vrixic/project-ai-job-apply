// biome-ignore-all lint/security/noDangerouslySetInnerHtml: JobPosting is strict validated data serialized as JSON with HTML-opening characters escaped.
import type { PublicJobDetailResponse } from "@ai-job-apply/api-contracts";
import { resolveProductBrand } from "@ai-job-apply/config/brand";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getPublicJobDetail } from "../../../lib/public-job-read";
import { loadPublicWebSettings } from "../../../lib/public-web-origin";
import { applyWithAccountPath } from "../../../lib/sign-in-return";
import { PublicJobDescription } from "./public-job-description";

export const dynamic = "force-dynamic";

const productBrand = resolveProductBrand({
  name: process.env.NEXT_PUBLIC_PRODUCT_BRAND_NAME,
  candidateDomain: process.env.NEXT_PUBLIC_PRODUCT_BRAND_DOMAIN,
});

interface PublicJobPageProps {
  params: Promise<{ jobId: string }>;
}

function canonicalPath(jobId: string) {
  return `/jobs/${jobId}`;
}

function truncateMetadataText(value: string, maximumCodePoints: number) {
  return Array.from(value).slice(0, maximumCodePoints).join("");
}

export function buildPublicJobMetadata(
  detail: PublicJobDetailResponse,
  origin: URL,
  indexingEnabled: boolean,
): Metadata {
  const canonical = new URL(canonicalPath(detail.canonicalJobId), origin);
  const title = truncateMetadataText(`${detail.job.title} at ${detail.job.companyName}`, 160);
  const description = truncateMetadataText(
    `${detail.job.title} at ${detail.job.companyName}. ${detail.job.locations.join(" · ")}`,
    200,
  );
  return {
    title,
    description,
    alternates: { canonical },
    openGraph: {
      type: "website",
      url: canonical,
      title,
      description,
    },
    robots: indexingEnabled
      ? { index: true, follow: true }
      : { index: false, follow: false, noarchive: true, nosnippet: true },
  };
}

const structuredEmploymentType = {
  full_time: "FULL_TIME",
  part_time: "PART_TIME",
  contract: "CONTRACTOR",
  internship: "INTERN",
} as const;

export function buildJobPostingStructuredData(detail: PublicJobDetailResponse) {
  const { job } = detail;
  if (
    !job.datePosted ||
    !job.applicationUrl ||
    !job.structuredLocations?.length ||
    (job.workMode !== "on_site" && job.workMode !== "hybrid")
  ) {
    return undefined;
  }
  return {
    "@context": "https://schema.org",
    "@type": "JobPosting",
    title: job.title,
    description: job.description,
    datePosted: job.datePosted,
    hiringOrganization: {
      "@type": "Organization",
      name: job.companyName,
    },
    jobLocation: job.structuredLocations.map((location) => ({
      "@type": "Place",
      address: {
        "@type": "PostalAddress",
        ...location.address,
      },
    })),
    ...(job.employmentType && job.employmentType !== "unknown"
      ? { employmentType: structuredEmploymentType[job.employmentType] }
      : {}),
    ...(job.validThrough ? { validThrough: job.validThrough } : {}),
  } as const;
}

export async function generateMetadata({ params }: PublicJobPageProps): Promise<Metadata> {
  const { jobId } = await params;
  const result = await getPublicJobDetail(jobId);
  if (result.kind === "absent") {
    return { title: "Job not found", robots: { index: false, follow: false } };
  }
  const settings = loadPublicWebSettings();
  return buildPublicJobMetadata(result.detail, settings.origin, settings.indexingEnabled);
}

export default async function PublicJobPage({ params }: PublicJobPageProps) {
  const { jobId } = await params;
  const result = await getPublicJobDetail(jobId);
  if (result.kind === "absent") notFound();
  if (result.detail.isAlias) redirect(canonicalPath(result.detail.canonicalJobId));

  const { job } = result.detail;
  const structuredData = buildJobPostingStructuredData(result.detail);
  return (
    <main className="public-job-page">
      {structuredData ? (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify(structuredData).replaceAll("<", "\\u003c"),
          }}
        />
      ) : null}
      <article className="public-job-card">
        <header>
          <p className="eyebrow">Job posting</p>
          <h1>{job.title}</h1>
          <p className="public-job-company">{job.companyName}</p>
        </header>
        <dl className="public-job-facts">
          <div>
            <dt>Location</dt>
            <dd>{job.locations.join(" · ")}</dd>
          </div>
          {job.department ? (
            <div>
              <dt>Department</dt>
              <dd>{job.department}</dd>
            </div>
          ) : null}
          <div>
            <dt>Last checked</dt>
            <dd>{new Date(job.lastVerifiedAt).toLocaleDateString("en-US", { timeZone: "UTC" })}</dd>
          </div>
        </dl>
        <div className="public-job-apply">
          <a className="button-link" href={applyWithAccountPath(result.detail.canonicalJobId)}>
            Apply with {productBrand.name}
          </a>
          <p>Free. We fill in the form, you check it and submit.</p>
          {job.applicationUrl ? (
            <a className="link-action" href={job.applicationUrl} rel="external nofollow">
              Apply on the employer&apos;s site
            </a>
          ) : null}
        </div>
        <PublicJobDescription description={job.description} companyName={job.companyName} />
        <p className="public-job-notice">
          These details may have changed since they were last checked. Confirm them with the
          employer before applying.
        </p>
        <p>
          <a href="/">Go to the home page</a>
        </p>
      </article>
    </main>
  );
}
