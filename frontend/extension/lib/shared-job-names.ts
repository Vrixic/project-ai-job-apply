import type { ContributionReceipt } from "./contribution-receipts";
import type { PendingJobIntent } from "./pending-queue";

/**
 * The title and company of jobs shared from this device, for the shared-job list only. The server
 * does not send them back. They are kept apart from the receipts because an extension built before
 * this refuses a receipt with a field it does not know, and would then show no history at all.
 */
export const SHARED_JOB_NAMES_KEY = "sharedJobNamesV1";

export interface SharedJobName {
  contributionId: string;
  title: string;
  company?: string;
}

export function parseSharedJobNames(value: unknown): SharedJobName[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const { contributionId, title, company } = item as Record<string, unknown>;
    if (typeof contributionId !== "string" || typeof title !== "string" || !title) return [];
    return [
      { contributionId, title, ...(typeof company === "string" && company ? { company } : {}) },
    ];
  });
}

/** Adds a shared job's name and drops the names of jobs that no longer have a receipt. */
export function rememberSharedJobName(
  names: readonly SharedJobName[],
  intent: Pick<PendingJobIntent, "approvedFields" | "capture" | "id">,
  receipts: readonly ContributionReceipt[],
): SharedJobName[] {
  const { company, title } = intent.capture;
  const kept = new Set(receipts.map((receipt) => receipt.contributionId));
  return [
    {
      contributionId: intent.id,
      title,
      ...(company && intent.approvedFields.includes("company") ? { company } : {}),
    },
    ...names.filter((name) => name.contributionId !== intent.id),
  ].filter((name) => kept.has(name.contributionId));
}

export type NamedContributionReceipt = ContributionReceipt & {
  job?: Omit<SharedJobName, "contributionId">;
};

export function nameReceipts(
  receipts: readonly ContributionReceipt[],
  names: readonly SharedJobName[],
): NamedContributionReceipt[] {
  const byId = new Map(names.map(({ contributionId, ...job }) => [contributionId, job]));
  return receipts.map((receipt) => {
    const job = byId.get(receipt.contributionId);
    return job ? { ...receipt, job } : receipt;
  });
}
