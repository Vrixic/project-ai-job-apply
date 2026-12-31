import { applicationImplementationSha256 } from "../providers/implementation";
import type { ExecutionProfile } from "../providers/types";

export const websiteAdapterVersion = "1.0.0";
export const websiteVariantId = "website-form-v1";

/** Nothing on an unknown website is known to submit or to confirm, so no selector matches. */
const NOTHING = "[data-applydash-never]";

export function websiteExecutionProfile(
  variantId: string,
  adapterVersion: string,
): Readonly<ExecutionProfile> | undefined {
  return variantId === websiteVariantId && adapterVersion === websiteAdapterVersion
    ? {
        variantId,
        adapterVersion,
        implementationSha256: applicationImplementationSha256,
        submitSelector: NOTHING,
        confirmationSelector: NOTHING,
        confirmationReferenceAttribute: "",
      }
    : undefined;
}
