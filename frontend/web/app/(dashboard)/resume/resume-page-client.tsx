"use client";

import { ResumeUploadForm } from "../../resume-upload-form";
import { SetupReturnLink } from "../../setup-return-link";
import { useEntitlementSummary } from "../../use-entitlement-summary";

export function ResumePageClient({ authenticated }: { authenticated: boolean }) {
  const { view } = useEntitlementSummary(authenticated);
  const maxStoredResumes =
    view.status === "ready" ? view.summary.limits?.maxStoredResumes : undefined;

  return (
    <section aria-labelledby="resume-heading">
      <SetupReturnLink />
      <h2 id="resume-heading">Resume</h2>
      <p>
        Details found in your resume appear as suggestions in your profile. Nothing joins your
        profile until you save it.
      </p>
      <ResumeUploadForm authenticated={authenticated} maxStoredResumes={maxStoredResumes} />
    </section>
  );
}
