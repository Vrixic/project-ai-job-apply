import type { TailoredProviderId } from "./form-link";

/** What the panel says about the form behind an employer's own page (ADR-070). */
const SYSTEMS: Readonly<Record<TailoredProviderId, string>> = {
  greenhouse: "Greenhouse",
  ashby: "Ashby",
  lever: "Lever",
  workday: "Workday",
};

const YOURSELF = "Nothing was opened or filled.";

const REFUSED: Readonly<Record<string, string>> = {
  "form-none": `Autofill found no application form it can use on this page. If this is the job's listing, press the employer's own Apply button and this panel looks again. If it does not, click the ApplyDash icon on the page with the form. A form Autofill cannot read is yours to fill in. ${YOURSELF}`,
  "form-sign-in":
    "This page asks you to sign in or create an account, which only you can do. Do that on the page, then go to the application form. If this panel does not find it there, click the ApplyDash icon on that page and press Use this employer page. Nothing was filled.",
  "form-several": `This page leads to more than one application form, so Autofill cannot tell which one is this job's. Open the job's own page, or fill in the form yourself. ${YOURSELF}`,
  "form-job": `Autofill could not prove that the form on this page belongs to the job you approved, so it does not offer it. Check that this is the job's own page and your approval is still current, or fill in the form yourself. ${YOURSELF}`,
  "form-title": `This form names another job title than the job you approved, so Autofill does not fill it. Check it, and fill it in yourself if it is the right one. ${YOURSELF}`,
  "form-employer": `This form names another employer than the job you approved, so Autofill does not fill it. Check it, and fill it in yourself if it is the right one. ${YOURSELF}`,
  "form-page-access":
    "Click the ApplyDash icon on the employer page, so this panel can look for the application form.",
  "form-page-changed": `The employer page changed while it was being read. Press Use this employer page again. ${YOURSELF}`,
};

/** The reason a form was not offered or not accepted, in words; undefined for any other stage. */
export function formRefusedText(stage: unknown): string | undefined {
  return typeof stage === "string" && Object.hasOwn(REFUSED, stage) ? REFUSED[stage] : undefined;
}

/** The form that was found, for the candidate to open. Undefined unless the answer is complete. */
export function formFoundText(value: unknown): string | undefined {
  const found = value as Record<string, unknown> | undefined;
  const provider = found?.provider;
  if (
    found?.ok !== true ||
    typeof provider !== "string" ||
    !Object.hasOwn(SYSTEMS, provider) ||
    typeof found.account !== "string" ||
    typeof found.title !== "string" ||
    typeof found.company !== "string"
  )
    return undefined;
  const system = SYSTEMS[provider as TailoredProviderId];
  const next =
    provider === "workday"
      ? " Then press Apply there and sign in; Autofill takes over after that."
      : "";
  return `The application form for ${found.title} at ${found.company} is on ${system} (account ${found.account}). Open it to use Autofill.${next}`;
}
