import type { D2LambdaGatewayTrustConfiguration } from "@ai-job-apply/config";
import { PostgresContributionReviewEvidenceReader } from "@ai-job-apply/jobs-service";
import {
  PostgresTrustStore,
  TrustApplicationService,
  type TrustEvidencePurpose,
  type TrustReviewerRole,
} from "@ai-job-apply/trust-service";
import type postgres from "postgres";
import { type TrustReviewerAssignment, trustReviewerId } from "./trust-reviewer-authority.js";

type ConfiguredEvidencePurpose =
  | TrustEvidencePurpose
  | "verified_requester_takedown"
  | "development_test_takedown";

function evidenceKey(
  contributionId: string,
  evidenceDigestSha256: string,
  purpose: ConfiguredEvidencePurpose,
): string {
  return `${contributionId}\0${evidenceDigestSha256}\0${purpose}`;
}

export interface ConfiguredD2TrustRuntime {
  service: TrustApplicationService;
  reviewerAssignments: readonly TrustReviewerAssignment[];
}

/**
 * Composes Trust only from explicit reviewed configuration and authoritative Profile/Jobs rows.
 * No caller identity, evidence digest, policy duration, or reviewer authority is inferred.
 */
export function createConfiguredD2TrustRuntime(
  client: postgres.Sql,
  configuration: D2LambdaGatewayTrustConfiguration,
): ConfiguredD2TrustRuntime {
  const reviewerAssignments = Object.freeze(
    configuration.reviewerAssignments.map(({ issuer, subject, roles }) =>
      Object.freeze({ issuer, subject, roles: Object.freeze([...roles]) }),
    ),
  );
  const reviewerRoles = new Map<string, ReadonlySet<TrustReviewerRole>>();
  const reviewerIdentities = new Map<string, { issuer: string; subject: string }>();
  const verifiedRequesterReviewers = new Set<string>();
  for (const assignment of configuration.reviewerAssignments) {
    const reviewerId = trustReviewerId(assignment.issuer, assignment.subject);
    reviewerRoles.set(reviewerId, new Set(assignment.roles));
    reviewerIdentities.set(reviewerId, { issuer: assignment.issuer, subject: assignment.subject });
    if (assignment.verifiedRequesterTakedown) verifiedRequesterReviewers.add(reviewerId);
  }
  const evidence = new Set(
    configuration.evidenceAllowlist.flatMap((item) =>
      item.purposes.map((purpose) =>
        evidenceKey(item.contributionId, item.evidenceDigestSha256, purpose),
      ),
    ),
  );

  const service = new TrustApplicationService({
    store: new PostgresTrustStore(client),
    // Configuration refuses this switch outside explicit development (ADR-064).
    allowContributorSelfCheck: () => configuration.contributorSelfCheckEnabled === true,
    contributorAccountAuthority: {
      async authorize({ contributorUserId }) {
        const [row] = await client<{ active: boolean }[]>`
          SELECT EXISTS (
            SELECT 1 FROM identity.users
            WHERE id = ${contributorUserId}::uuid AND account_state = 'active'
          ) AS active
        `;
        return row?.active === true;
      },
    },
    reviewerAuthority: {
      async authorize({ reviewerId, role }) {
        return reviewerRoles.get(reviewerId)?.has(role) === true;
      },
    },
    // A reviewer id is derived from the reviewer's sign-in and is never an account id. Whether a
    // reviewer is the contributor (ADR-064) is read from the account that same sign-in belongs to.
    reviewerAccount: {
      async userId({ reviewerId }) {
        const identity = reviewerIdentities.get(reviewerId);
        // Only an assigned reviewer can decide, so an unknown id is a broken composition.
        if (!identity) throw new Error("Unknown Trust reviewer identity");
        const [row] = await client<{ userId: string }[]>`
          SELECT user_id AS "userId" FROM identity.external_identities
          WHERE issuer = ${identity.issuer} AND subject = ${identity.subject}
        `;
        return row?.userId ?? null;
      },
    },
    verifiedRequesterTakedownAuthority: {
      async authorize({ reviewerId, contributionId, evidenceDigestSha256 }) {
        return (
          verifiedRequesterReviewers.has(reviewerId) &&
          evidence.has(
            evidenceKey(contributionId, evidenceDigestSha256, "verified_requester_takedown"),
          )
        );
      },
    },
    developmentTestTakedownAuthority: {
      async authorize({ reviewerId, contributionId, evidenceDigestSha256 }) {
        return (
          configuration.developmentTestTakedownEnabled === true &&
          reviewerRoles.get(reviewerId)?.has("takedown_reviewer") === true &&
          evidence.has(
            evidenceKey(contributionId, evidenceDigestSha256, "development_test_takedown"),
          )
        );
      },
    },
    contributionEvidence: {
      readReviewEvidence: (input) =>
        new PostgresContributionReviewEvidenceReader(client).read(input),
      async readEligibility(contributionId) {
        const [row] = await client<
          { contributionId: string; contributorUserId: string; independentlyVerified: boolean }[]
        >`
          SELECT contribution.id AS "contributionId",
            contribution.owner_user_id AS "contributorUserId",
            EXISTS (
              SELECT 1 FROM jobs.job_contribution_independent_verifications AS verification
              WHERE verification.contribution_id = contribution.id
            ) AS "independentlyVerified"
          FROM jobs.job_contributions AS contribution
          WHERE contribution.id = ${contributionId}
        `;
        return row
          ? Object.freeze({
              contributionId: row.contributionId,
              contributorUserId: row.contributorUserId,
              eligibleForTrustReview: row.independentlyVerified,
            })
          : null;
      },
      async verifyEvidence({ contributionId, evidenceDigestSha256, purpose, freshAt }) {
        if (
          purpose === "initial_review" &&
          evidence.has(evidenceKey(contributionId, evidenceDigestSha256, purpose))
        )
          return true;
        if (purpose !== "independent_verification" && purpose !== "initial_review") {
          return evidence.has(evidenceKey(contributionId, evidenceDigestSha256, purpose));
        }
        const [row] = await client<{ verified: boolean }[]>`
          SELECT EXISTS (
            SELECT 1 FROM jobs.job_contribution_independent_verifications AS verification
            WHERE contribution_id = ${contributionId}
              AND evidence_digest_sha256 = ${evidenceDigestSha256}
              AND (${freshAt ?? null}::timestamptz IS NULL OR (
                verification.verified_at <= ${freshAt ?? null}::timestamptz
                AND verification.verified_at >= ${freshAt ?? null}::timestamptz - interval '24 hours'
                AND NOT EXISTS (SELECT 1 FROM jobs.job_contribution_independent_verifications AS newer
                  WHERE newer.contribution_id = verification.contribution_id
                    AND (newer.verified_at, newer.id) > (verification.verified_at, verification.id))
              ))
          ) AS verified
        `;
        return row?.verified === true;
      },
    },
    approvedPolicy: {
      async readApprovedPolicy() {
        return Object.freeze({
          version: configuration.policyVersion,
          appealWindowMilliseconds: configuration.appealWindowMilliseconds,
        });
      },
    },
    systemActorId: configuration.systemActorId,
  });
  return Object.freeze({ service, reviewerAssignments });
}
