import { applicationImplementationSha256 } from "../providers/implementation";
import type { ExecutionProfile } from "../providers/types";

export const workdayAdapterVersion = "1.0.0";
export const workdayVariantId = "workday-apply-flow-v1";

// The footer's Next button is named so a run can prove the page is the application it read. The
// stepped run presses it only through the adapter's own guarded lookup (`workdayNextControl`), and
// never on the last step, where the same button submits (ADR-063 amendment 2026-12-11). The
// candidate submits on the Review step, and the confirmation is theirs to record. Names come from
// the public page script read on 2026-12-01, not from an observed application.
const acceptedProfiles: readonly Readonly<ExecutionProfile>[] = [
  {
    variantId: workdayVariantId,
    adapterVersion: workdayAdapterVersion,
    implementationSha256: applicationImplementationSha256,
    submitSelector: 'button[data-automation-id="pageFooterNextButton"]',
    confirmationSelector: "h1, h2, h3",
    confirmationText: "application submitted|thank(?:s| you) for (?:applying|your application)",
    confirmationLeafOnly: true,
    confirmationReferenceAttribute: "",
  },
];

export function workdayExecutionProfile(variantId: string, adapterVersion: string) {
  return acceptedProfiles.find(
    (profile) => profile.variantId === variantId && profile.adapterVersion === adapterVersion,
  );
}
