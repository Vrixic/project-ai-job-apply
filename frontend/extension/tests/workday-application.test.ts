// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://synthetic.wd5.myworkdayjobs.com/en-US/Careers/job/Remote/Platform-Engineer_JR-0000001/apply/applyManually"}
import { ADAPTER_DECLARATIONS, AdapterRegistry } from "@ai-job-apply/ats-sdk/registry";
import { describe, expect, it, vi } from "vitest";
import { providerForUrl } from "../lib/providers";
import { applicationExecutionControls } from "../lib/providers/controls";
import { applicationImplementationSha256 } from "../lib/providers/implementation";
import { revealStepQuestion } from "../lib/step-reveal";
import { executeSteppedApplication } from "../lib/stepped-run";
import { workdayLinkedInUrl, workdayPhoneNumber } from "../lib/workday/fill";
import {
  inspectWorkdayApplication,
  startWorkdayApplication,
  workdayApplicationIdentity,
  workdayChallengePresent,
  workdayNextControl,
  workdaySameApplication,
  workdayStep,
  workdayStepRefused,
} from "../lib/workday/inspect";
import { workdayExecutionProfile, workdayVariantId } from "../lib/workday/profiles";
import { workdayProvider } from "../lib/workday/provider";

const POSTING =
  "https://synthetic.wd5.myworkdayjobs.com/en-US/Careers/job/Remote/Platform-Engineer_JR-0000001";
const URL = `${POSTING}/apply/applyManually`;

// SYNTHETIC pages, not provider evidence. The shell, the progress bar and the sign-in step follow a
// public Workday posting read without signing in on 2026-12-01; the step containers, the field
// wrapper, the dropdown and the upload control follow the names and shapes in that site's public
// page script (ADR-063). No step after sign-in was observed.
// The last step's button is the same footer button, reading "Submit": the reason the adapter never
// presses it there.
const shell = (active: number, step: string, next = "Save and Continue") => `
<main><div data-automation-id="applyFlowPage">
  <div><button type="button" data-automation-id="backToJobPosting" role="link">Back to Job Posting</button>
    <h2 data-automation-id="jobTitleHeading">Platform Engineer</h2></div>
  <div aria-label="Application Progress"><ol data-automation-id="progressBar">${[
    "Create Account/Sign In",
    "My Information",
    "My Experience",
    "Application Questions",
    "Voluntary Disclosures",
    "Review",
  ]
    .map(
      (name, index) =>
        `<li data-automation-id="${index === active ? "progressBarActiveStep" : index < active ? "progressBarCompletedStep" : "progressBarInactiveStep"}"><label>step ${index + 1} of 6</label><label>${name}</label></li>`,
    )
    .join("")}</ol></div>
  ${step}
  <div data-automation-id="pageFooter">
    <button type="button" data-automation-id="pageFooterBackButton">Back</button>
    <button type="button" data-automation-id="pageFooterNextButton">${next}</button>
  </div>
</div></main>`;

const field = (id: string, label: string, control: string, required = false) =>
  `<div data-automation-id="formField-${id}"><label for="${id}">${
    required ? `<span>${label}<abbr aria-hidden="true">*</abbr></span>` : label
  }</label><div>${control}</div></div>`;
const dropdown = (id: string, value = "", shown = "Select One") =>
  `<div><button type="button" id="${id}" aria-haspopup="listbox" value="${value}">${shown}</button><input type="text" style="display:none" value="${value}"></div>`;

const SIGN_IN = `<div data-automation-id="signInContent"><h2 id="authViewTitle">Sign In</h2>
  <button type="button" data-automation-id="GoogleSignInButton">Sign in with Google</button>
  <button data-automation-id="SignInWithEmailButton">Sign in with email</button></div>`;

const MY_INFORMATION = `<div data-automation-id="applyFlowMyInfoPage">
  ${field("source--source", "How Did You Hear About Us?", '<div data-automation-id="multiselectInputContainer"><input type="text" id="source--source"></div>', true)}
  <div data-automation-id="formField-candidateIsPreviousWorker"><fieldset><legend><span>Have you previously worked here?<abbr aria-hidden="true">*</abbr></span></legend><div>
    <input type="radio" name="candidateIsPreviousWorker" id="pw-yes"><label for="pw-yes">Yes</label>
    <input type="radio" name="candidateIsPreviousWorker" id="pw-no"><label for="pw-no">No</label></div></fieldset></div>
  ${field("country--country", "Country", dropdown("country--country", "us", "United States of America"), true)}
  ${field("name--legalName--firstName", "First Name", '<input type="text" id="name--legalName--firstName" required>', true)}
  ${field("name--legalName--lastName", "Last Name", '<input type="text" id="name--legalName--lastName" required>', true)}
  ${field("emailAddress--emailAddress", "Email Address", '<input type="text" id="emailAddress--emailAddress" value="kept@example.invalid">')}
  ${field("phoneNumber--phoneDeviceType", "Phone Device Type", dropdown("phoneNumber--phoneDeviceType"), true)}
  ${field("phoneNumber--phoneNumber", "Phone Number", '<input type="text" id="phoneNumber--phoneNumber" required>', true)}
</div>`;

const MY_EXPERIENCE = `<div data-automation-id="applyFlowMyExpPage">
  ${field("workExperience-1--jobTitle", "Job Title", '<input type="text" id="workExperience-1--jobTitle">', true)}
  <div data-automation-id="resumeUpload"><h3>Resume/CV</h3>
    <div data-automation-id="file-upload-drop-zone"><button type="button" data-automation-id="select-files">Select files</button></div>
    <input type="file" multiple data-automation-id="file-upload-input-ref" style="display:none">
  </div>
</div>`;

// My Experience as the owner's structure-only dump showed it on 2026-12-16 (no values): each part a
// group labelled by "<name>-section", the Resume/CV upload in a question whose property name is
// empty (`formField-`), and Skills a search box. Nothing in the sections yet.
const sectionGroup = (name: string, heading: string, body: string, add = true) =>
  `<div role="group" aria-labelledby="${name}-section"><h3 id="${name}-section">${heading}</h3>${body}${
    add ? '<button type="button" data-automation-id="add-button">Add</button>' : ""
  }</div>`;
const MY_EXPERIENCE_OBSERVED = `<div data-automation-id="applyFlowMyExpPage">
  ${sectionGroup("Work-Experience", "Work Experience", "")}
  ${sectionGroup("Education", "Education", "")}
  ${sectionGroup("Certifications", "Certifications", "")}
  ${sectionGroup("Skills", "Skills", field("skills", "Type to Add Skills", '<input type="text" data-uxi-widget-type="selectinput">'), false)}
  ${sectionGroup(
    "Resume/CV",
    "Resume/CV",
    `<div data-automation-id="formField-"><label><span>Upload a file (5MB max)<abbr aria-hidden="true">*</abbr></span></label>
      <div data-automation-id="file-upload-drop-zone"><button type="button" data-automation-id="select-files">Select files</button>
      <input type="file" data-automation-id="file-upload-input-ref" style="display:none"></div></div>`,
    false,
  )}
  ${sectionGroup("Websites", "Websites", "")}
  ${sectionGroup(
    "Social-Network-URLs",
    "Social Network URLs",
    `${field("linkedInAccount", "LinkedIn", '<input type="text">')}${field("twitterAccount", "Twitter", '<input type="text">')}`,
    false,
  )}
</div>`;

const QUESTIONS = `<div data-automation-id="applyFlowPrimaryQuestionsPage">
  ${field("q1", "Will you now or in the future require sponsorship for employment visa status?", dropdown("q1"), true)}
  ${field("q2", "Are you legally authorized to work in the United States?", dropdown("q2"), true)}
  ${field("q3", "Why do you want to join us?", '<textarea id="q3"></textarea>', true)}
</div>`;

const DISCLOSURES = `<div data-automation-id="applyFlowVoluntaryDisclosuresPage">
  ${field("gender", "Gender", dropdown("gender"))}
  ${field("terms", "I certify that this is true and correct", '<input type="checkbox" id="terms">', true)}
</div>`;

const REVIEW = `<div data-automation-id="applyFlowReviewPage"><h3>Review</h3></div>`;

// Pages on which nothing the extension can read is left open once it has filled them.
const INFORMATION_ANSWERABLE = `<div data-automation-id="applyFlowMyInfoPage">
  ${field("source--source", "How Did You Hear About Us?", '<div data-automation-id="multiselectInputContainer"><input type="text" id="source--source"></div>', true)}
  ${field("name--legalName--firstName", "First Name", '<input type="text" id="name--legalName--firstName" required>', true)}
  ${field("name--legalName--lastName", "Last Name", '<input type="text" id="name--legalName--lastName" required>', true)}
  ${field("phoneNumber--phoneNumber", "Phone Number", '<input type="text" id="phoneNumber--phoneNumber" required>', true)}
</div>`;
const QUESTION_ANSWERABLE = `<div data-automation-id="applyFlowPrimaryQuestionsPage">
  ${field("q1", "Will you now or in the future require sponsorship for employment visa status?", dropdown("q1"), true)}
</div>`;
const DISCLOSURES_OPTIONAL = `<div data-automation-id="applyFlowVoluntaryDisclosuresPage">
  ${field("gender", "Gender", dropdown("gender"))}
</div>`;
// A step container this adapter was not written for.
const TENANT_STEP = `<div data-automation-id="applyFlowTenantAgreementPage">
  ${field("agreement", "Agreement", '<input type="text" id="agreement">')}
</div>`;

/** Makes the synthetic dropdowns behave as the page script describes: options exist only while open. */
function wireDropdowns(doc: Document, options: Record<string, string[]>) {
  for (const button of Array.from(
    doc.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="listbox"]'),
  )) {
    button.addEventListener("click", () => {
      if (button.getAttribute("aria-expanded") === "true") return;
      const list = doc.createElement("ul");
      list.id = `list-${button.id}`;
      list.setAttribute("role", "listbox");
      for (const label of ["Select One", ...(options[button.id] ?? [])]) {
        const item = doc.createElement("li");
        item.setAttribute("role", "option");
        item.setAttribute("data-value", label === "Select One" ? "" : label.toLowerCase());
        item.textContent = label;
        item.addEventListener("click", () => {
          button.setAttribute("value", item.getAttribute("data-value") ?? "");
          button.textContent = label;
          button.removeAttribute("aria-expanded");
          button.removeAttribute("aria-controls");
          list.remove();
        });
        list.append(item);
      }
      list.addEventListener("keydown", (event) => {
        if ((event as KeyboardEvent).key !== "Escape") return;
        button.removeAttribute("aria-expanded");
        button.removeAttribute("aria-controls");
        list.remove();
      });
      doc.body.append(list);
      button.setAttribute("aria-controls", list.id);
      button.setAttribute("aria-expanded", "true");
    });
  }
}

/** The rows each search-and-pick widget lists, by its question's name. Synthetic. */
const PROMPTS: Record<string, string[]> = {
  "source--source": ["Job Board", "Other"],
  countryPhoneCode: ["Canada (+1)", "United States of America (+1)"],
};
/** Rows that open a further list instead of being picked. Synthetic. */
const GROUPS: Record<string, string[] | undefined> = {
  Workday: ["I'm a Current Active Contractor", "I was referred by someone at Workday", "Job Alert"],
};
/** A search-and-pick widget: its box opens a list; a row becomes a pick shown beside the box. */
document.addEventListener("click", (event) => {
  const target = event.target as Element;
  const entry = target.closest?.('[data-automation-id^="formField-"]');
  const name = (entry?.getAttribute("data-automation-id") ?? "").slice("formField-".length);
  const labels = PROMPTS[name];
  if (!entry || !labels || target.tagName !== "INPUT") return;
  if (document.querySelector('[data-automation-id="activeListContainer"]')) return;
  const list = document.createElement("div");
  list.setAttribute("data-automation-id", "activeListContainer");
  for (const label of labels) {
    const row = document.createElement("div");
    row.setAttribute("data-automation-id", "promptOption");
    row.textContent = label;
    row.addEventListener("click", () => {
      const inside = GROUPS[label];
      if (inside) {
        // A group: its rows take the list's place, under a header that goes back.
        list.replaceChildren();
        for (const child of inside) {
          const item = document.createElement("div");
          item.setAttribute("data-automation-id", "promptOption");
          item.textContent = child;
          item.addEventListener("click", () => {
            const pick = document.createElement("div");
            pick.setAttribute("data-automation-id", "selectedItem");
            pick.textContent = child;
            target.parentElement?.append(pick);
            list.remove();
          });
          list.append(item);
        }
        return;
      }
      const pick = document.createElement("div");
      pick.setAttribute("data-automation-id", "selectedItem");
      pick.textContent = label;
      target.parentElement?.append(pick);
      list.remove();
      if (name === "source--source" && label === "Other")
        entry.insertAdjacentHTML(
          "afterend",
          field("source--sourceOther", "Please specify", '<input type="text" id="source-other">'),
        );
    });
    list.append(row);
  }
  document.body.append(list);
});

const CHOICES = {
  "phoneNumber--phoneDeviceType": ["Home", "Mobile"],
  q1: ["Yes", "No"],
  q2: ["Yes, I am", "No, I am not"],
  gender: ["Female", "Male"],
};

const mount = (active: number, step: string, next?: string) => {
  window.history.replaceState(null, "", URL);
  document.body.innerHTML = shell(active, step, next);
  wireDropdowns(document, CHOICES);
  return document;
};

const sha = applicationImplementationSha256;
const registry = (authorization?: string) =>
  new AdapterRegistry(
    ADAPTER_DECLARATIONS,
    applicationExecutionControls({
      providers: ["workday"],
      builtAtMs: Date.now(),
      implementationSha256: sha,
      ownerAuthorizations: { workday: authorization },
    }),
  );
const AUTHORIZED = "d4-012-simulated-not-provider-evidence";
const authority = () => ({
  registry: registry(AUTHORIZED),
  variantId: workdayVariantId,
  deadline: Date.now() + 30_000,
  signal: new AbortController().signal,
  revalidateApproval: vi.fn(async () => undefined),
});
const PACKET = [
  { fieldKey: "identity.legal_name.first", value: "Pat", needsUserAction: false },
  { fieldKey: "identity.legal_name.last", value: "Candidate", needsUserAction: false },
  { fieldKey: "identity.legal_name.full", value: "Pat Candidate", needsUserAction: false },
  { fieldKey: "contact.email", value: "pat@example.invalid", needsUserAction: false },
  { fieldKey: "contact.phone", value: "+1 555 010 0000", needsUserAction: false },
  { fieldKey: "authorization.sponsorship_required", value: false, needsUserAction: false },
  { fieldKey: "authorization.us_authorized", value: true, needsUserAction: false },
  { fieldKey: "demographic.gender", value: "Female", needsUserAction: false },
  { fieldKey: "job.locations", value: ["Austin, TX"], needsUserAction: false },
];
const value = (id: string) => (document.getElementById(id) as HTMLInputElement).value;
const shownChoice = (id: string) => document.getElementById(id)?.textContent;

describe("Workday identity", () => {
  it.each([
    URL,
    `${POSTING}/apply/autofillWithResume`,
    `${POSTING}/apply/useMyLastApplication`,
    "https://synthetic.wd5.myworkdayjobs.com/Careers/job/Platform-Engineer_JR-0000001/apply/applyManually",
    `${URL}?source=x`,
    // An application under way, as Workday shows it after its first page.
    `${POSTING}/apply`,
    `${POSTING}/apply?Job_Application_ID=x`,
  ])("recognizes %s", (url) => {
    expect(workdayApplicationIdentity(url)).toEqual({
      tenant: "synthetic",
      jobId: "Platform-Engineer_JR-0000001",
    });
    expect(providerForUrl(url)?.id).toBe("workday");
    expect(workdaySameApplication(URL, url)).toBe(true);
  });
  it.each([
    // The posting is not the form.
    POSTING,
    `${POSTING}/apply/applyManually/more`,
    `${POSTING}/apply/somethingElse`,
    "http://synthetic.wd5.myworkdayjobs.com/en-US/Careers/job/Remote/Platform-Engineer_JR-0000001/apply/applyManually",
    "https://synthetic.wd5.myworkdayjobs.com.evil.invalid/en-US/Careers/job/Remote/Platform-Engineer_JR-0000001/apply/applyManually",
    "https://myworkdayjobs.com/en-US/Careers/job/Remote/Platform-Engineer_JR-0000001/apply/applyManually",
    "https://user@synthetic.wd5.myworkdayjobs.com/en-US/Careers/job/Remote/Platform-Engineer_JR-0000001/apply/applyManually",
    "https://synthetic.wd5.myworkdayjobs.com:444/en-US/Careers/job/Remote/Platform-Engineer_JR-0000001/apply/applyManually",
  ])("refuses %s", (url) => {
    expect(workdayApplicationIdentity(url)).toBeUndefined();
    expect(providerForUrl(url)).toBeUndefined();
  });
  it("does not take another posting, site or tenant for the same application", () => {
    for (const other of [
      URL.replace("JR-0000001", "JR-0000002"),
      URL.replace("/Careers/", "/Interns/"),
      URL.replace("synthetic.", "other."),
    ])
      expect(workdaySameApplication(URL, other)).toBe(false);
  });
});

describe("Workday steps", () => {
  it("leaves the sign-in step to the candidate and reads nothing on it", () => {
    const doc = mount(0, SIGN_IN);
    expect(workdayStep(doc)).toMatchObject({ kind: "candidate", key: "signInContent#0" });
    expect(workdayChallengePresent(doc)).toBe(true);
    expect(() => inspectWorkdayApplication(doc, URL)).toThrow();
  });
  it("names each step and what the extension does on it", () => {
    expect(workdayStep(mount(1, MY_INFORMATION))).toMatchObject({ kind: "fill" });
    expect(workdayStep(mount(2, MY_EXPERIENCE))).toMatchObject({ kind: "fill" });
    expect(workdayStep(mount(3, QUESTIONS))).toMatchObject({ kind: "fill" });
    expect(workdayStep(mount(4, DISCLOSURES))).toMatchObject({ kind: "candidate" });
    expect(workdayStep(mount(5, REVIEW))).toMatchObject({ kind: "end" });
    // No step it knows, two steps, or two shells: nothing is acted on.
    expect(workdayStep(mount(1, "<div>Loading</div>"))).toBeUndefined();
    expect(workdayStep(mount(1, MY_INFORMATION + QUESTIONS))).toBeUndefined();
    mount(1, MY_INFORMATION);
    document.body.innerHTML += shell(1, MY_INFORMATION);
    expect(workdayStep(document)).toBeUndefined();
  });
  it("never reads a step that asks sensitive questions, or the review", () => {
    expect(() => inspectWorkdayApplication(mount(4, DISCLOSURES), URL)).toThrow();
    expect(() => workdayProvider.inspect(mount(4, DISCLOSURES), URL)).toThrow();
    expect(() => inspectWorkdayApplication(mount(5, REVIEW), URL)).toThrow();
    // Voluntary Disclosures may be read to propose answers; the other two still may not.
    const read = workdayProvider.steps?.choices?.proposed?.inspect;
    expect(read?.(mount(4, DISCLOSURES), URL).form.fields).toHaveLength(2);
    expect(() => read?.(mount(5, REVIEW), URL)).toThrow();
    const SELF = DISCLOSURES.replace(
      "applyFlowVoluntaryDisclosuresPage",
      "applyFlowSelfIdentifyPage",
    );
    expect(() => read?.(mount(4, SELF), URL)).toThrow();
  });
});

describe("Workday next button", () => {
  const NEXT = '[data-automation-id="pageFooterNextButton"]';
  it("is named on a step that is not the last one", () => {
    for (const [active, page] of [
      [1, MY_INFORMATION],
      [3, QUESTIONS],
      [4, DISCLOSURES],
      [2, TENANT_STEP],
    ] as const) {
      const doc = mount(active, page);
      expect(workdayNextControl(doc)).toBe(doc.querySelector(NEXT));
    }
    expect(workdayNextControl(mount(1, MY_INFORMATION, "Next"))).toBeDefined();
    expect(workdayNextControl(mount(1, MY_INFORMATION, " Continue "))).toBeDefined();
  });
  it("is never named where pressing it could submit or is not the candidate's to skip", () => {
    // Review, where the same button submits; and the sign-in step.
    expect(workdayNextControl(mount(5, REVIEW, "Submit"))).toBeUndefined();
    expect(workdayNextControl(mount(5, REVIEW))).toBeUndefined();
    expect(workdayNextControl(mount(0, SIGN_IN))).toBeUndefined();
    // The last step of the progress bar, whatever the step is and whatever the button says.
    expect(workdayNextControl(mount(5, QUESTIONS))).toBeUndefined();
    expect(workdayNextControl(mount(5, TENANT_STEP))).toBeUndefined();
    // A button that says anything but the known words for moving on.
    for (const wording of [
      "Submit",
      "Submit Application",
      "Weiter",
      "Save and Continue to Submit",
      "",
    ])
      expect(workdayNextControl(mount(3, QUESTIONS, wording))).toBeUndefined();
    // No step marked in the progress bar, or two.
    mount(3, QUESTIONS);
    document
      .querySelector('[data-automation-id="progressBarActiveStep"]')
      ?.setAttribute("data-automation-id", "progressBarInactiveStep");
    expect(workdayNextControl(document)).toBeUndefined();
    mount(3, QUESTIONS);
    document
      .querySelector('[data-automation-id="progressBarInactiveStep"]')
      ?.setAttribute("data-automation-id", "progressBarActiveStep");
    expect(workdayNextControl(document)).toBeUndefined();
    // Two such buttons, a disabled one, a password prompt on the page.
    mount(3, QUESTIONS);
    document
      .querySelector(NEXT)
      ?.insertAdjacentHTML("afterend", document.querySelector(NEXT)?.outerHTML ?? "");
    expect(workdayNextControl(document)).toBeUndefined();
    mount(3, QUESTIONS);
    document.querySelector(NEXT)?.setAttribute("disabled", "");
    expect(workdayNextControl(document)).toBeUndefined();
    mount(3, QUESTIONS);
    document.querySelector(NEXT)?.setAttribute("aria-disabled", "true");
    expect(workdayNextControl(document)).toBeUndefined();
    mount(3, QUESTIONS);
    document.body.insertAdjacentHTML("beforeend", '<input type="password">');
    expect(workdayNextControl(document)).toBeUndefined();
    // No step on screen.
    expect(workdayNextControl(mount(3, "<div>Loading</div>"))).toBeUndefined();
  });
  it("says how many required questions it can read have no answer, and never offers Review", () => {
    expect(workdayProvider.steps?.advance?.(mount(1, MY_INFORMATION))).toMatchObject({ open: 5 });
    // A search widget it cannot read is not counted: Workday says whether it is answered.
    expect(workdayProvider.steps?.advance?.(mount(1, INFORMATION_ANSWERABLE))).toMatchObject({
      open: 3,
    });
    expect(workdayProvider.steps?.advance?.(mount(4, DISCLOSURES))).toMatchObject({ open: 1 });
    expect(workdayProvider.steps?.advance?.(mount(4, DISCLOSURES_OPTIONAL))?.open).toBe(0);
    expect(workdayProvider.steps?.advance?.(mount(5, REVIEW, "Submit"))).toBeUndefined();
    expect(workdayProvider.steps?.advance?.(mount(0, SIGN_IN))).toBeUndefined();
    // On the last step there is a count but no button to press.
    expect(workdayProvider.steps?.advance?.(mount(5, DISCLOSURES_OPTIONAL))).toEqual({
      open: 0,
      names: [],
      controls: [],
    });
  });
  it("reads a step it was not written for as the candidate's, and a refusal the page shows", () => {
    expect(workdayStep(mount(2, TENANT_STEP))).toMatchObject({
      kind: "candidate",
      code: "other",
      name: "My Experience",
      index: 2,
      total: 6,
    });
    expect(() => inspectWorkdayApplication(document, URL)).toThrow();
    mount(3, QUESTIONS);
    expect(workdayStepRefused(document)).toBe(false);
    document
      .querySelector('[data-automation-id="applyFlowPrimaryQuestionsPage"]')
      ?.insertAdjacentHTML("afterbegin", '<div data-automation-id="errorMessage">Error</div>');
    expect(workdayStepRefused(document)).toBe(true);
  });
});

describe("Workday inspection", () => {
  it("reads each question of the step, with search widgets left to the candidate", () => {
    const inspected = inspectWorkdayApplication(mount(1, MY_INFORMATION), URL);
    expect(
      inspected.form.fields.map((entry) => [entry.name, entry.type, entry.required, entry.label]),
    ).toEqual([
      ["source--source", "unknown", true, "How Did You Hear About Us?"],
      ["candidateIsPreviousWorker", "radio", true, "Have you previously worked here?"],
      ["country--country", "select", true, "Country"],
      ["name--legalName--firstName", "text", true, "First Name"],
      ["name--legalName--lastName", "text", true, "Last Name"],
      ["emailAddress--emailAddress", "text", false, "Email Address"],
      ["phoneNumber--phoneDeviceType", "select", true, "Phone Device Type"],
      ["phoneNumber--phoneNumber", "text", true, "Phone Number"],
    ]);
    expect(inspected.form.fields[1]?.options).toEqual(["Yes", "No"]);
    expect(inspected.form.challengePresent).toBe(false);
    inspected.dispose();
  });
  it("reads the upload control by the heading above it and leaves repeating sections alone", () => {
    const inspected = inspectWorkdayApplication(mount(2, MY_EXPERIENCE), URL);
    expect(inspected.form.fields.map((entry) => [entry.name, entry.type, entry.label])).toEqual([
      ["workExperience-1--jobTitle", "unknown", "Job Title"],
      ["file-upload-0", "file", "Resume/CV"],
    ]);
    inspected.dispose();
  });
  it("reads My Experience as Workday shows it, with the Resume/CV upload's empty property name", () => {
    const inspected = inspectWorkdayApplication(mount(2, MY_EXPERIENCE_OBSERVED), URL);
    expect(
      inspected.form.fields.map((entry) => [entry.name, entry.type, entry.required, entry.label]),
    ).toEqual([
      ["skills", "unknown", false, "Type to Add Skills"],
      ["file-upload-input-ref", "file", true, "Resume/CV: Upload a file (5MB max)"],
      ["linkedInAccount", "text", false, "LinkedIn"],
      ["twitterAccount", "text", false, "Twitter"],
    ]);
    inspected.dispose();
  });
  it("stops trusting its handles once the page shows another step", () => {
    const inspected = inspectWorkdayApplication(mount(1, MY_INFORMATION), URL);
    expect(inspected.resolve("f3")).toHaveLength(1);
    mount(3, QUESTIONS);
    expect(() => inspected.resolve("f3")).toThrow();
  });
});

describe("Workday LinkedIn address", () => {
  it("writes a LinkedIn address in the full form Workday's box accepts", () => {
    expect(workdayLinkedInUrl("linkedin.com/in/synthetic")).toBe(
      "https://www.linkedin.com/in/synthetic",
    );
    expect(workdayLinkedInUrl("https://linkedin.com/in/synthetic/")).toBe(
      "https://www.linkedin.com/in/synthetic/",
    );
    expect(workdayLinkedInUrl("http://uk.linkedin.com/in/synthetic")).toBe(
      "https://www.linkedin.com/in/synthetic",
    );
    expect(workdayLinkedInUrl("https://www.linkedin.com/in/synthetic")).toBe(
      "https://www.linkedin.com/in/synthetic",
    );
    expect(workdayLinkedInUrl("example.invalid/profile")).toBe("example.invalid/profile");
  });
});

describe("Workday fill", () => {
  it("shows a standing question the page already answered as done, and leaves it as it is", async () => {
    const page = `<div data-automation-id="applyFlowMyInfoPage">
      ${field("countryPhoneCode", "Country / Territory Phone Code", '<div data-automation-id="multiselectInputContainer"><input type="text" id="phone-code"><div data-automation-id="selectedItem">Kept (+1)</div></div>', true)}
    </div>`;
    const inspected = inspectWorkdayApplication(mount(1, page), URL);
    const done: string[] = [];
    const result = await workdayProvider.fill(
      inspected,
      [{ fieldKey: "contact.address.country", value: "US", needsUserAction: false }],
      { ...authority(), onFilled: (ref) => done.push(ref) },
    );
    inspected.dispose();
    expect(done).toHaveLength(1);
    expect(result.notes).toEqual([]);
    expect(document.querySelectorAll('[data-automation-id="selectedItem"]')).toHaveLength(1);
  });
  it("answers how the candidate heard with Workday, then Job Alert, before Other", async () => {
    const before = PROMPTS["source--source"];
    PROMPTS["source--source"] = ["Job Board", "Other", "Workday"];
    try {
      const page = `<div data-automation-id="applyFlowMyInfoPage">
        ${field("source--source", "How Did You Hear About Us?", '<div data-automation-id="multiselectInputContainer"><input type="text" id="source--source"></div>', true)}
        <div data-automation-id="formField-candidateIsPreviousWorker"><fieldset><legend>Worked here before?</legend><div>
          <input type="radio" name="candidateIsPreviousWorker" id="pw-yes"><label for="pw-yes">Yes</label>
          <input type="radio" name="candidateIsPreviousWorker" id="pw-no"><label for="pw-no">No</label></div></fieldset></div>
      </div>`;
      const inspected = inspectWorkdayApplication(mount(1, page), URL);
      const result = await workdayProvider.fill(inspected, [], authority());
      inspected.dispose();
      expect(
        Array.from(document.querySelectorAll('[data-automation-id="selectedItem"]')).map(
          (pick) => pick.textContent,
        ),
      ).toEqual(["Job Alert"]);
      expect((document.getElementById("pw-no") as HTMLInputElement).checked).toBe(true);
      // The radio is answered first.
      expect(result.notes).toEqual([
        "assumed:workday.previous_worker",
        "assumed:workday.source_job_alert",
      ]);
    } finally {
      PROMPTS["source--source"] = before ?? [];
    }
  });
  it("answers how the candidate heard with the Workday row when the list has no Other", async () => {
    const before = PROMPTS["source--source"];
    PROMPTS["source--source"] = ["Job Board", "Workday Careers Website", "Referral"];
    try {
      const page = `<div data-automation-id="applyFlowMyInfoPage">
        ${field("source--source", "How Did You Hear About Us?", '<div data-automation-id="multiselectInputContainer"><input type="text" id="source--source"></div>', true)}
      </div>`;
      const inspected = inspectWorkdayApplication(mount(1, page), URL);
      const result = await workdayProvider.fill(inspected, [], authority());
      inspected.dispose();
      expect(
        Array.from(document.querySelectorAll('[data-automation-id="selectedItem"]')).map(
          (pick) => pick.textContent,
        ),
      ).toEqual(["Workday Careers Website"]);
      expect(result.notes).toEqual(["assumed:workday.source_workday"]);
    } finally {
      PROMPTS["source--source"] = before ?? [];
    }
  });
  it("writes the phone number without its country code, which Workday asks for apart", () => {
    expect(workdayPhoneNumber("+1 555-010-0000")).toBe("555-010-0000");
    expect(workdayPhoneNumber("+1 (555) 010-0000")).toBe("(555) 010-0000");
    expect(workdayPhoneNumber("+15550100000")).toBe("5550100000");
    expect(workdayPhoneNumber("+44 20 7946 0000")).toBe("20 7946 0000");
    expect(workdayPhoneNumber("555-010-0000")).toBe("555-010-0000");
    // A code that is not plainly marked is not guessed at.
    expect(workdayPhoneNumber("+442079460000")).toBe("+442079460000");
  });
  it("fills empty text boxes and sets a dropdown only on one exact option", async () => {
    const doc = mount(3, QUESTIONS);
    const next = vi.fn();
    doc
      .querySelector('[data-automation-id="pageFooterNextButton"]')
      ?.addEventListener("click", next);
    const inspected = inspectWorkdayApplication(doc, URL);
    const result = await workdayProvider.fill(inspected, PACKET, authority());
    // "No" is exactly one option of the first dropdown.
    expect(shownChoice("q1")).toBe("No");
    expect(workdayProvider.selectionWritten?.(inspected.resolve("f0"), "No")).toBe(true);
    // The second lists "Yes, I am", which is not the approved "Yes": closed again, left empty.
    expect(shownChoice("q2")).toBe("Select One");
    expect(document.getElementById("q2")?.getAttribute("aria-expanded")).toBeNull();
    expect(doc.querySelector('[role="listbox"]')).toBeNull();
    expect(result.selected).toEqual(["f0"]);
    expect(value("q3")).toBe("");
    expect(next).not.toHaveBeenCalled();
    inspected.dispose();
  });
  it("never changes what the candidate or their account already entered", async () => {
    const doc = mount(1, MY_INFORMATION);
    const inspected = inspectWorkdayApplication(doc, URL);
    await workdayProvider.fill(inspected, PACKET, authority());
    expect(value("name--legalName--firstName")).toBe("Pat");
    expect(value("name--legalName--lastName")).toBe("Candidate");
    expect(value("phoneNumber--phoneNumber")).toBe("555 010 0000");
    // Already filled from the account, and a dropdown that already has a choice.
    expect(value("emailAddress--emailAddress")).toBe("kept@example.invalid");
    expect(shownChoice("country--country")).toBe("United States of America");
    // Nothing approved answers this: untouched. The radio takes the owner's standing No.
    expect(shownChoice("phoneNumber--phoneDeviceType")).toBe("Select One");
    expect(
      Array.from(doc.querySelectorAll('input[type="radio"]:checked')).map((radio) => radio.id),
    ).toEqual(["pw-no"]);
    inspected.dispose();
  });
  it("shows an answer the page already holds as done, and says why a dropdown was left", async () => {
    const doc = mount(3, QUESTIONS);
    (doc.getElementById("q3") as HTMLInputElement | null)?.setAttribute("value", "kept");
    const inspected = inspectWorkdayApplication(doc, URL);
    const done: string[] = [];
    const left: string[] = [];
    const labels = (refs: string[]) =>
      refs.map((ref) => inspected.form.fields.find((field) => field.ref === ref)?.name);
    const result = await workdayProvider.fill(
      inspected,
      [...PACKET, { fieldKey: "custom.cover_note", value: "x", needsUserAction: false }],
      { ...authority(), onFilled: (ref) => done.push(ref), onLeft: (ref) => left.push(ref) },
    );
    expect(labels(done)).toContain("q1");
    expect(labels(left)).toEqual(["q2"]);
    expect(result.notes).toEqual(["halt:dropdown-match:authorization.us_authorized"]);
    inspected.dispose();
  });
  it("takes a state by its code or its name, and finds a list the button does not name", async () => {
    window.history.replaceState(null, "", URL);
    document.body.innerHTML = shell(
      1,
      `<div data-automation-id="applyFlowMyInfoPage">${field("address--countryRegion", "State", dropdown("address--countryRegion"), true)}</div>`,
    );
    const button = document.getElementById("address--countryRegion") as HTMLButtonElement;
    // As a real page may: the list is not named by the button.
    button.addEventListener("click", () => {
      if (button.getAttribute("aria-expanded") === "true") return;
      const list = document.createElement("ul");
      list.setAttribute("role", "listbox");
      for (const label of ["Select One", "Tennessee", "Texas", "Utah"]) {
        const item = document.createElement("li");
        item.setAttribute("role", "option");
        item.textContent = label;
        item.addEventListener("click", () => {
          button.setAttribute("value", label);
          button.textContent = label;
          button.removeAttribute("aria-expanded");
          list.remove();
        });
        list.append(item);
      }
      document.body.append(list);
      button.setAttribute("aria-expanded", "true");
    });
    const inspected = inspectWorkdayApplication(document, URL);
    const result = await workdayProvider.fill(
      inspected,
      [{ fieldKey: "contact.address.region", value: "TX", needsUserAction: false }],
      authority(),
    );
    expect(shownChoice("address--countryRegion")).toBe("Texas");
    expect(result.notes).toEqual([]);
    inspected.dispose();
  });
  it("gives the owner's three standing answers where the page holds none, and names each", async () => {
    const page = (source = "", checked = "") =>
      `<div data-automation-id="applyFlowMyInfoPage">
        ${field("source--source", "How Did You Hear About Us?", `<div data-automation-id="multiselectInputContainer"><input type="text" id="source--source">${source}</div>`, true)}
        <div data-automation-id="formField-candidateIsPreviousWorker"><fieldset><legend>Worked here before?</legend><div>
          <input type="radio" name="candidateIsPreviousWorker" id="pw-yes" ${checked}><label for="pw-yes">Yes</label>
          <input type="radio" name="candidateIsPreviousWorker" id="pw-no"><label for="pw-no">No</label></div></fieldset></div>
        ${field("countryPhoneCode", "Country / Territory Phone Code", '<div data-automation-id="multiselectInputContainer"><input type="text" id="phone-code"></div>', true)}
      </div>`;
    const picks = () =>
      Array.from(document.querySelectorAll('[data-automation-id="selectedItem"]')).map(
        (pick) => pick.textContent,
      );
    const packet = [{ fieldKey: "contact.address.country", value: "US", needsUserAction: false }];
    let inspected = inspectWorkdayApplication(mount(1, page()), URL);
    let result = await workdayProvider.fill(inspected, packet, authority());
    inspected.dispose();
    // Choosing Other showed one more box, so the page is read again, as the run does.
    inspected = inspectWorkdayApplication(document, URL);
    const again = await workdayProvider.fill(inspected, packet, authority());
    inspected.dispose();
    expect(picks()).toEqual(["Other", "United States of America (+1)"]);
    expect(value("source-other")).toBe("applydash.ai");
    expect((document.getElementById("pw-no") as HTMLInputElement).checked).toBe(true);
    expect(
      [...(result.notes ?? []), ...(again.notes ?? [])]
        .filter((note) => note.startsWith("assumed:"))
        .sort(),
    ).toEqual([
      "assumed:workday.phone_code",
      "assumed:workday.previous_worker",
      "assumed:workday.source",
    ]);
    // What the candidate already answered is kept, and no country means no phone code.
    const kept = '<div data-automation-id="selectedItem">Job Board</div>';
    inspected = inspectWorkdayApplication(mount(1, page(kept, "checked")), URL);
    result = await workdayProvider.fill(inspected, [], authority());
    inspected.dispose();
    expect(picks()).toEqual(["Job Board"]);
    expect((document.getElementById("pw-yes") as HTMLInputElement).checked).toBe(true);
    expect(result.notes).toEqual([]);
  });
  it("goes on to the next field when one cannot be filled, and says where it stopped", async () => {
    const doc = mount(1, MY_INFORMATION);
    // A box the candidate could not type in either.
    doc.getElementById("name--legalName--lastName")?.setAttribute("readonly", "");
    const inspected = inspectWorkdayApplication(doc, URL);
    const result = await workdayProvider.fill(inspected, PACKET, authority());
    expect(value("name--legalName--firstName")).toBe("Pat");
    expect(value("name--legalName--lastName")).toBe("");
    expect(value("phoneNumber--phoneNumber")).toBe("555 010 0000");
    expect(result.notes).toEqual([
      "halt:control:identity.legal_name.last",
      "assumed:workday.previous_worker",
      "assumed:workday.source",
    ]);
    inspected.dispose();
  });
  it("does nothing without the owner's evidence for Workday", async () => {
    const doc = mount(1, MY_INFORMATION);
    const inspected = inspectWorkdayApplication(doc, URL);
    for (const authorization of [undefined, "", "Not A Record"]) {
      const result = await workdayProvider.fill(inspected, PACKET, {
        ...authority(),
        registry: registry(authorization),
      });
      expect(result).toMatchObject({ filled: [], reviewRequired: true });
    }
    expect(value("name--legalName--firstName")).toBe("");
    inspected.dispose();
  });
});

describe("Workday stepped run", () => {
  const profile = workdayExecutionProfile(workdayVariantId, "1.0.0");
  if (!profile) throw new Error("profile");
  const digest = async (text: string) =>
    [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  const formHash = async () => {
    const inspected = inspectWorkdayApplication(document, URL);
    const hash = await digest(inspected.structure);
    inspected.dispose();
    return hash;
  };
  /** jsdom has no DataTransfer and only takes a real FileList: stand in for both. */
  const fakeUploads = () => {
    const taken: string[] = [];
    Object.defineProperty(window, "DataTransfer", {
      configurable: true,
      value: class {
        files: File[] = [];
        items = { add: (file: File) => this.files.push(file) };
      },
    });
    const wire = () => {
      const input = document.querySelector<HTMLInputElement>('input[type="file"]');
      if (!input || Object.hasOwn(input, "files")) return;
      let files: File[] = [];
      Object.defineProperty(input, "files", {
        configurable: true,
        get: () => files,
        set: (list: File[]) => {
          files = list;
        },
      });
      // The page takes the file, lists it by name and clears the input, as its script does.
      input.addEventListener("change", () => {
        for (const file of files) {
          taken.push(file.name);
          const item = document.createElement("div");
          item.setAttribute("data-automation-id", "file-upload-item");
          item.textContent = file.name;
          input.parentElement?.append(item);
        }
        files = [];
      });
    };
    return { taken, wire };
  };
  const run = (overrides: Partial<Parameters<typeof executeSteppedApplication>[0]> = {}) => {
    const notes: string[] = [];
    const stages: string[] = [];
    const result = executeSteppedApplication({
      provider: workdayProvider,
      document,
      employerUrl: URL,
      formHash: "",
      packet: PACKET,
      files: [
        {
          kind: "tailored_resume",
          format: "pdf",
          mediaType: "application/pdf",
          sha256: "0".repeat(64),
          fileName: "Pat-Candidate-Resume.pdf",
          bytes: new TextEncoder().encode("%PDF-1.7 synthetic"),
        },
      ],
      profile,
      registry: registry(AUTHORIZED),
      deadline: Date.now() + 60_000,
      signal: new AbortController().signal,
      claim: () => true,
      revalidateDispatched: async () => undefined,
      onNotes: (list) => notes.push(...list),
      onStage: (stage) => stages.push(stage),
      pollMs: 5,
      ...overrides,
    });
    return { result, notes, stages };
  };
  const until = async (done: () => boolean) => {
    for (let turn = 0; turn < 800 && !done(); turn++)
      await new Promise((resolve) => setTimeout(resolve, 5));
    expect(done()).toBe(true);
  };

  const NEXT = '[data-automation-id="pageFooterNextButton"]';
  /**
   * A synthetic application: pressing the footer button shows the next page, unless the page
   * refuses, in which case it shows an error as the real page would. Review's button reads Submit.
   */
  const application = (
    pages: readonly { active: number; html: string; refuses?: () => boolean }[],
    onShow?: () => void,
  ) => {
    const pressed: string[] = [];
    const show = (at: number) => {
      const page = pages[at];
      if (!page) return;
      const last = page.active === 5;
      mount(page.active, page.html, last ? "Submit" : "Save and Continue");
      onShow?.();
      document.querySelector(NEXT)?.addEventListener("click", () => {
        pressed.push(last ? "submit" : `next:${page.active}`);
        if (last) return;
        if (page.refuses?.()) {
          if (!document.querySelector('[data-automation-id="errorMessage"]'))
            document
              .querySelector('[data-automation-id="pageFooter"]')
              ?.insertAdjacentHTML(
                "beforebegin",
                '<div data-automation-id="errorMessage">Errors found</div>',
              );
          return;
        }
        show(at + 1);
      });
    };
    show(0);
    return { pressed, show };
  };

  it("fills each page, moves on by itself, and stops on Review without submitting", async () => {
    const uploads = fakeUploads();
    const events: { kind: string; state?: string; index?: number; name?: string }[] = [];
    const app = application(
      [
        { active: 1, html: INFORMATION_ANSWERABLE },
        { active: 2, html: MY_EXPERIENCE },
        { active: 3, html: QUESTION_ANSWERABLE },
        { active: 4, html: DISCLOSURES_OPTIONAL },
        { active: 5, html: REVIEW },
      ],
      uploads.wire,
    );
    const filledOnPage: Record<string, string | null | undefined> = {};
    const { result, notes } = run({
      formHash: await formHash(),
      advanceWaitMs: 500,
      onProgress: (event) => {
        events.push(event);
        // What each page held at the moment the run left it.
        if (event.kind !== "step" || event.state !== "moving") return;
        if (event.index === 2) filledOnPage.first = value("name--legalName--firstName");
        if (event.index === 4) filledOnPage.q1 = shownChoice("q1");
        if (event.index === 5) filledOnPage.gender = shownChoice("gender");
      },
    });
    expect(await result).toEqual({ kind: "challenge_required" });
    // Every page but Review was moved on from once, in order, and Review's button was never pressed.
    expect(app.pressed).toEqual(["next:1", "next:2", "next:3", "next:4"]);
    expect(workdayStep(document)).toMatchObject({ kind: "end" });
    expect(filledOnPage).toEqual({ first: "Pat", q1: "No", gender: "Select One" });
    expect(uploads.taken).toEqual(["Pat-Candidate-Resume.pdf"]);
    // Three pages filled; the sensitive page was passed unfilled and is named for the candidate.
    expect(notes).toEqual([
      "steps:3",
      "review",
      "assumed:workday.source",
      "skipped:voluntary_disclosures",
    ]);
    const steps = events.filter((event) => event.kind === "step");
    expect(steps.at(-1)).toMatchObject({ state: "review", index: 6, name: "Review" });
    // The questions of each page leave the panel before the next page is shown.
    const firstOnPage2 = events.findIndex(
      (event) =>
        event.kind === "step" && event.name === "My Experience" && event.state !== "moving",
    );
    const leftPage1 = events.findIndex(
      (event) =>
        event.kind === "step" && event.name === "My Information" && event.state === "moving",
    );
    expect(events.slice(leftPage1 + 1, firstOnPage2)[0]).toMatchObject({ kind: "plan", items: [] });
    expect(steps.some((event) => event.state === "filling" && event.name === "My Experience")).toBe(
      true,
    );
  });

  it("attaches the resume on My Experience as Workday shows it, and moves on", async () => {
    const uploads = fakeUploads();
    const app = application(
      [
        { active: 1, html: INFORMATION_ANSWERABLE },
        { active: 2, html: MY_EXPERIENCE_OBSERVED },
        { active: 5, html: REVIEW },
      ],
      uploads.wire,
    );
    const { result, notes } = run({ formHash: await formHash(), advanceWaitMs: 500 });
    expect(await result).toEqual({ kind: "challenge_required" });
    expect(app.pressed).toEqual(["next:1", "next:2"]);
    expect(uploads.taken).toEqual(["Pat-Candidate-Resume.pdf"]);
    expect(notes).not.toContain("step_left");
    expect(notes.some((note) => note.startsWith("manual:"))).toBe(false);
  });

  /** My Experience as an earlier run left it: files listed as Workday lists them. */
  const listed = (names: readonly string[], options: { stuck?: boolean } = {}) => {
    const uploads = fakeUploads();
    const app = application(
      [
        { active: 1, html: INFORMATION_ANSWERABLE },
        { active: 2, html: MY_EXPERIENCE_OBSERVED },
        { active: 5, html: REVIEW },
      ],
      () => {
        uploads.wire();
        const input = document.querySelector('input[type="file"]');
        if (!input) return;
        for (const name of names) {
          const item = document.createElement("div");
          item.setAttribute("data-automation-id", "file-upload-item");
          item.innerHTML = `<div data-automation-id="file-upload-item-name"></div><button type="button" data-automation-id="delete-file"></button>`;
          (item.firstElementChild as Element).textContent = name;
          item.querySelector("button")?.addEventListener("click", () => {
            if (!options.stuck) item.remove();
          });
          input.parentElement?.append(item);
        }
      },
    );
    let left: (string | null)[] = [];
    const files = () =>
      Array.from(document.querySelectorAll('[data-automation-id="file-upload-item"]')).map(
        (item) => item.textContent,
      );
    const onProgress = (event: { kind: string; state?: string; index?: number }) => {
      if (event.kind === "step" && event.state === "moving" && event.index === 3) left = files();
    };
    return { uploads, app, files, onProgress, left: () => left };
  };

  it("replaces the copies an earlier run attached, so the page holds one resume", async () => {
    const page = listed(["Pat-Candidate-Resume.pdf", "Pat-Candidate-Resume.pdf"]);
    const { result, notes } = run({
      formHash: await formHash(),
      advanceWaitMs: 500,
      onProgress: page.onProgress,
    });
    await result;
    expect(page.uploads.taken).toEqual(["Pat-Candidate-Resume.pdf"]);
    expect(page.left()).toEqual(["Pat-Candidate-Resume.pdf"]);
    expect(page.app.pressed).toEqual(["next:1", "next:2"]);
    expect(notes.some((note) => note.includes("documents.resume"))).toBe(false);
  });

  it("keeps a file that is not from ApplyDash and adds no second one", async () => {
    const page = listed(["Own.pdf"]);
    const { result, notes } = run({
      formHash: await formHash(),
      advanceWaitMs: 500,
      onProgress: page.onProgress,
    });
    await result;
    expect(page.uploads.taken).toEqual([]);
    expect(page.left()).toEqual(["Own.pdf"]);
    expect(notes).toContain("kept:documents.resume");
  });

  it("adds nothing and stays on the page when it cannot get to one resume", async () => {
    for (const [names, stuck] of [
      [["Own.pdf", "Pat-Candidate-Resume.pdf"], false],
      [["Pat-Candidate-Resume.pdf"], true],
    ] as const) {
      const page = listed(names, { stuck });
      const { result, notes } = run({
        formHash: await formHash(),
        advanceWaitMs: 500,
        deadline: Date.now() + 24_000,
      });
      await result;
      expect(page.uploads.taken).toEqual([]);
      expect(page.files()).toEqual([...names]);
      expect(page.app.pressed).toEqual(["next:1"]);
      expect(notes).toContain("several:documents.resume");
    }
  }, 20_000);

  it("still fills work history on a later page whose questions cannot be read", async () => {
    // A frame inside the step makes the page's questions unreadable.
    const unreadable = `<div data-automation-id="applyFlowMyExpPage">
      ${field("framed", "Framed", '<input type="text">')}<iframe></iframe>
    </div>`;
    application([
      { active: 1, html: INFORMATION_ANSWERABLE },
      { active: 2, html: unreadable },
    ]);
    const { result, notes } = run({
      formHash: await formHash(),
      advanceWaitMs: 500,
      // The run waits on the page it left until the deadline; keep that short.
      deadline: Date.now() + 21_500,
      packet: [
        ...PACKET,
        {
          fieldKey: "history.work.1.title",
          value: "Synthetic Engineer",
          needsUserAction: false,
          sourceFactIds: [],
        } as unknown as (typeof PACKET)[number],
      ],
    });
    expect(await result).toEqual({ kind: "challenge_required" });
    expect(notes).toContain("step_left");
    // The history pass ran: it looked for the Work Experience section and named its absence.
    expect(notes).toContain("history:work:section");
    expect(notes).toContain("manual:my_experience");
  });

  it("reads the page again and fills the rest when the page redraws under the fill", async () => {
    const app = application([
      { active: 1, html: INFORMATION_ANSWERABLE },
      { active: 5, html: REVIEW },
    ]);
    // As a real page may: once the first name has a value, the page draws the next box anew.
    document.getElementById("name--legalName--firstName")?.addEventListener("input", () => {
      const last = document.getElementById("name--legalName--lastName");
      last?.replaceWith(last.cloneNode(true));
    });
    const hash = await formHash();
    const left: Record<string, string> = {};
    const { result, notes } = run({
      formHash: hash,
      advanceWaitMs: 500,
      onProgress: (event) => {
        if (event.kind !== "step" || event.state !== "moving") return;
        left.first = value("name--legalName--firstName");
        left.last = value("name--legalName--lastName");
        left.phone = value("phoneNumber--phoneNumber");
      },
    });
    expect(await result).toEqual({ kind: "challenge_required" });
    expect(left).toEqual({ first: "Pat", last: "Candidate", phone: "555 010 0000" });
    expect(app.pressed).toEqual(["next:1"]);
    expect(notes).toEqual(["steps:1", "review", "assumed:workday.source"]);
  });

  it("does not leave a page whose fill stopped part-way, and names where", async () => {
    const app = application([
      { active: 1, html: INFORMATION_ANSWERABLE },
      { active: 5, html: REVIEW },
    ]);
    // A box the run cannot use: it fills the rest, and does not press the page's button.
    const last = document.getElementById("name--legalName--lastName") as HTMLInputElement;
    last.setAttribute("readonly", "");
    const events: { kind: string; state?: string; detail?: string }[] = [];
    const { result, notes } = run({
      formHash: await formHash(),
      advanceWaitMs: 100,
      onProgress: (event) => events.push(event),
    });
    await until(() => events.some((event) => event.state === "waiting"));
    expect(value("phoneNumber--phoneNumber")).toBe("555 010 0000");
    expect(events.find((event) => event.state === "waiting")).toMatchObject({
      detail: "halt:control:identity.legal_name.last",
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(app.pressed).toEqual([]);
    window.history.replaceState(null, "", POSTING);
    expect(await result).toEqual({ kind: "challenge_required" });
    expect(notes).toEqual([
      "steps:1",
      "waits:my_information:1",
      "assumed:workday.source",
      "halt:control:identity.legal_name.last",
    ]);
  });

  it("stops on a page with a required question it cannot answer and carries on after the candidate", async () => {
    const uploads = fakeUploads();
    const events: { kind: string; state?: string; open?: number }[] = [];
    const app = application(
      [
        { active: 1, html: MY_INFORMATION },
        { active: 2, html: MY_EXPERIENCE },
        { active: 3, html: QUESTIONS },
        { active: 5, html: REVIEW },
      ],
      uploads.wire,
    );
    const { result, notes } = run({
      formHash: await formHash(),
      advanceWaitMs: 500,
      onProgress: (event) => events.push(event),
    });
    // My Information: one dropdown has no approved answer (the radio gets the standing No).
    await until(() => events.some((event) => event.state === "waiting"));
    expect(events.find((event) => event.state === "waiting")).toMatchObject({ open: 1 });
    expect(value("phoneNumber--phoneNumber")).toBe("555 010 0000");
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(app.pressed).toEqual([]);

    // The candidate answers and presses the button: the run takes the next pages by itself and
    // stops again on Application Questions (one dropdown without an exact option, one essay).
    (document.getElementById("pw-no") as HTMLInputElement).checked = true;
    document.getElementById("phoneNumber--phoneDeviceType")?.setAttribute("value", "mobile");
    (document.querySelector(NEXT) as HTMLButtonElement).click();
    await until(() => shownChoice("q1") === "No");
    await until(() => events.filter((event) => event.state === "waiting").length === 2);
    expect(app.pressed).toEqual(["next:1", "next:2"]);
    expect(uploads.taken).toHaveLength(1);

    // Back on a page already filled, with the candidate's correction: not written over, not left.
    app.show(0);
    (document.getElementById("name--legalName--firstName") as HTMLInputElement).value = "";
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(value("name--legalName--firstName")).toBe("");
    expect(app.pressed).toEqual(["next:1", "next:2"]);

    // The run ends while it waits on Application Questions: the note names the page and what the
    // page shows open now (the synthetic page comes back empty, so all three; nothing is refilled).
    app.show(2);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(shownChoice("q1")).toBe("Select One");
    window.history.replaceState(null, "", POSTING);
    expect(await result).toEqual({ kind: "challenge_required" });
    expect(notes).toEqual([
      "steps:3",
      "waits:application_questions:3",
      "assumed:workday.previous_worker",
      "assumed:workday.source",
      // The dropdown with no exact option says at which point it was left.
      "halt:dropdown-match:authorization.us_authorized",
    ]);
    expect(app.pressed).not.toContain("submit");
  });

  describe("employer questions answered by AI", () => {
    const LONG = `${"This role works with customers across several regions. ".repeat(8)}Can you travel?`;
    const EMPLOYER_QUESTIONS = `<div data-automation-id="applyFlowPrimaryQuestionsPage">
      ${field("q1", "Will you now or in the future require sponsorship for employment visa status?", dropdown("q1"), true)}
      ${field("e1", "Do you have experience with distributed systems?", dropdown("e1"), true)}
      <div data-automation-id="formField-e2"><fieldset><legend><span>${LONG}<abbr aria-hidden="true">*</abbr></span></legend><div>
        <input type="radio" name="e2" id="e2-yes"><label for="e2-yes">Yes</label>
        <input type="radio" name="e2" id="e2-no"><label for="e2-no">No</label></div></fieldset></div>
      ${field("e3", "Are you subject to a non-compete agreement?", dropdown("e3"), true)}
      ${field("e4", "Which office do you prefer?", dropdown("e4"))}
    </div>`;
    type Decide = NonNullable<
      NonNullable<Parameters<typeof executeSteppedApplication>[0]["choices"]>["decide"]
    >;
    type Answer = (ref: string, option: string | undefined) => Promise<boolean>;
    const begin = async (decide: Decide, html = EMPLOYER_QUESTIONS) => {
      const uploads = fakeUploads();
      Object.assign(CHOICES, { e1: ["Yes", "No"], e3: ["Yes", "No"], e4: ["Remote", "Office"] });
      const app = application(
        [
          { active: 1, html: INFORMATION_ANSWERABLE },
          { active: 2, html: MY_EXPERIENCE },
          { active: 3, html },
          { active: 4, html: DISCLOSURES_OPTIONAL },
          { active: 5, html: REVIEW },
        ],
        uploads.wire,
      );
      const state: { answer: Answer | undefined; applied: string[][] } = {
        answer: undefined,
        applied: [],
      };
      const events: { kind: string; state?: string; open?: number }[] = [];
      const left: Record<string, string | boolean | null | undefined> = {};
      const started = run({
        formHash: await formHash(),
        advanceWaitMs: 500,
        choices: {
          decide,
          applied: async (refs) => void state.applied.push([...refs]),
          onAnswer: (handler) => {
            state.answer = handler;
          },
        },
        onProgress: (event) => {
          events.push(event);
          if (event.kind !== "step" || event.state !== "moving" || event.index !== 4) return;
          for (const id of ["q1", "e1", "e3", "e4"]) left[id] = shownChoice(id);
          left.e2 = (document.getElementById("e2-yes") as HTMLInputElement | null)?.checked;
        },
      });
      return { ...started, app, state, events, left };
    };

    it("asks only about open required questions, chooses the answers and moves on", async () => {
      const decide = vi.fn<Decide>(async (questions) => ({
        standard: questions.map(({ ref, question }) => ({
          ref,
          option: question.startsWith("Are you subject") ? "No" : "Yes",
        })),
        proposed: [],
      }));
      const { result, notes, app, state, left } = await begin(decide);
      expect(await result).toEqual({ kind: "challenge_required" });
      expect(decide).toHaveBeenCalledTimes(1);
      // Not the one the packet answers, nor the optional one; a list is read by opening it.
      expect(decide.mock.calls[0]?.[0].map(({ question, options }) => [question, options])).toEqual(
        [
          ["Do you have experience with distributed systems?", ["Yes", "No"]],
          [LONG, ["Yes", "No"]],
          ["Are you subject to a non-compete agreement?", ["Yes", "No"]],
        ],
      );
      expect(left).toEqual({ q1: "No", e1: "Yes", e2: true, e3: "No", e4: "Select One" });
      expect(state.applied).toEqual([["c0", "c1", "c2"]]);
      expect(app.pressed).toEqual(["next:1", "next:2", "next:3", "next:4"]);
      expect(notes).toContain("review");
    });

    it("chooses a restricted answer only once the candidate confirms it, then carries on", async () => {
      const { result, app, state, events, left } = await begin(async (questions) => ({
        standard: questions.slice(0, 2).map(({ ref }) => ({ ref, option: "Yes" })),
        proposed: questions.slice(2).map(({ ref }) => ref),
      }));
      await until(() => events.some((event) => event.state === "confirming" && event.open === 1));
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(shownChoice("e1")).toBe("Yes");
      expect(shownChoice("e3")).toBe("Select One");
      expect(app.pressed).toEqual(["next:1", "next:2"]);
      expect(await state.answer?.("c2", "No")).toBe(true);
      expect(await result).toEqual({ kind: "challenge_required" });
      expect(left.e3).toBe("No");
      expect(app.pressed).not.toContain("submit");
    });

    it("leaves the page to the candidate when they skip one or AI does not answer", async () => {
      const { result, app, state, events, notes } = await begin(async (questions) => ({
        standard: [],
        proposed: questions.slice(2).map(({ ref }) => ref),
      }));
      await until(() => events.some((event) => event.state === "confirming"));
      expect(await state.answer?.("c2", undefined)).toBe(false);
      await until(() => events.some((event) => event.state === "waiting"));
      expect(shownChoice("e3")).toBe("Select One");
      expect(events.findLast((event) => event.state === "waiting")?.open).toBe(3);
      expect(app.pressed).toEqual(["next:1", "next:2"]);
      window.history.replaceState(null, "", POSTING);
      await result;
      expect(notes).toContain("waits:application_questions:3");
    });

    it("never changes an answer the candidate gave while AI was deciding", async () => {
      const { result, left } = await begin(async (questions) => {
        document.getElementById("e1")?.setAttribute("value", "no");
        (document.getElementById("e1") as HTMLElement).textContent = "No";
        (document.getElementById("e2-no") as HTMLInputElement).checked = true;
        return { standard: questions.map(({ ref }) => ({ ref, option: "Yes" })), proposed: [] };
      });
      await result;
      expect(left).toMatchObject({ e1: "No", e2: false, e3: "Yes" });
    });

    it("moves on once AI answers a dropdown the saved answer did not fit", async () => {
      const { result, app, notes } = await begin(
        async (questions) => ({
          standard: questions.map(({ ref }) => ({ ref, option: "Yes, I am" })),
          proposed: [],
        }),
        `<div data-automation-id="applyFlowPrimaryQuestionsPage">
          ${field("q2", "Are you legally authorized to work in the United States?", dropdown("q2"), true)}
        </div>`,
      );
      await result;
      expect(app.pressed).toEqual(["next:1", "next:2", "next:3", "next:4"]);
      expect(notes.some((note) => note.startsWith("halt:"))).toBe(false);
    });

    it("does not fill a paragraph-long question from a saved answer matched inside it", async () => {
      const decide = vi.fn<Decide>(async () => ({ standard: [], proposed: [] }));
      const { result, events } = await begin(
        decide,
        `<div data-automation-id="applyFlowPrimaryQuestionsPage">
          ${field("q1", `${"Some of our work is subject to export rules. ".repeat(8)}Do you require sponsorship?`, dropdown("q1"), true)}
        </div>`,
      );
      await until(() => events.some((event) => event.state === "waiting"));
      expect(shownChoice("q1")).toBe("Select One");
      expect(decide).toHaveBeenCalledTimes(1);
      window.history.replaceState(null, "", POSTING);
      await result;
    });
  });

  describe("Workday's own question page, as its script draws it", () => {
    // Structure read from Workday's public page script on 2026-12-22; every word is synthetic. The
    // star is an abbr inside the rich text, no label points at a control, and a text answer is
    // kept only when its box loses focus.
    const question = (id: string, label: string, control: string, required = true) =>
      `<div data-automation-id="formField-${id}"><fieldset><legend><div><div data-automation-id="richText"><p><b>${label
        .split(" ")
        .map((word) => `<span>${word} </span>`)
        .join(
          "",
        )}</b>${required ? '<abbr title="required" class="requiredAsterisk">*</abbr>' : ""}</p></div></div></legend><div>${control}</div></fieldset></div>`;
    const group = (id: string, labels: string[]) =>
      `<fieldset data-automation-id="${id}-CheckboxGroup">${labels
        .map(
          (label, at) =>
            `<div><input type="checkbox" id="${id}-${at}"><label for="${id}-${at}">${label}</label></div>`,
        )
        .join("")}</fieldset>`;
    const PAGE = `<div data-automation-id="applyFlowPrimaryQuestionsPage">
      ${question("w1", "Do you have experience with distributed systems?", dropdown("w1"))}
      ${question("w2", "Which of these have you used?", group("w2", ["Go", "Rust", "None of these"]))}
      ${question("w3", "How many years of experience do you have?", '<input type="text" id="w3" aria-required="true">')}
      ${question("w4", "Why do you want to work on this team?", '<textarea id="w4" aria-required="true"></textarea>')}
      ${question("w5", "What is your favorite project?", '<textarea id="w5"></textarea>', false)}
    </div>`;
    const begin = async (
      answer: (question: string) => string | undefined,
      draft: (control: Element) => Promise<"written" | "left" | "limit">,
      html = PAGE,
    ) => {
      const uploads = fakeUploads();
      Object.assign(CHOICES, { w1: ["Select One", "Select One", "Yes", "No"] });
      const app = application(
        [
          { active: 1, html: INFORMATION_ANSWERABLE },
          { active: 2, html: MY_EXPERIENCE },
          { active: 3, html },
          { active: 5, html: REVIEW },
        ],
        uploads.wire,
      );
      const asked: string[] = [];
      const answered: { question: string; answer: string }[] = [];
      const events: {
        kind: string;
        state?: string;
        open?: number;
        names?: string[];
        resumes?: true;
      }[] = [];
      const left: Record<string, unknown> = {};
      const started = run({
        formHash: await formHash(),
        advanceWaitMs: 500,
        settleMs: 40,
        onAnswered: (answers) => answered.push(...answers),
        draft,
        choices: {
          decide: async (questions) => {
            asked.push(...questions.map((item) => item.question));
            return {
              standard: questions.flatMap((item) => {
                const option = answer(item.question);
                return option ? [{ ref: item.ref, option }] : [];
              }),
              proposed: [],
            };
          },
          applied: async () => undefined,
          onAnswer: () => undefined,
        },
        onProgress: (event) => {
          events.push(event);
          if (event.kind !== "step" || event.state !== "moving" || event.index !== 4) return;
          left.w1 = shownChoice("w1");
          left.w2 = Array.from(document.querySelectorAll<HTMLInputElement>('[id^="w2-"]'))
            .filter((box) => box.checked)
            .map((box) => box.id);
          for (const id of ["w3", "w4", "w5"])
            left[id] = (document.getElementById(id) as HTMLInputElement | null)?.value;
        },
      });
      return { ...started, app, asked, answered, events, left };
    };
    const decided = (text: string) =>
      text.includes('"Go"') || text.includes('"Rust"')
        ? "Yes"
        : text.includes('"None of these"')
          ? "No"
          : text.startsWith("How many")
            ? "6"
            : "Yes";
    const written = async (control: Element) => {
      (control as HTMLTextAreaElement).value = "A synthetic answer.";
      return "written" as const;
    };

    it("answers every required question it can and moves on", async () => {
      const { result, notes, app, asked, left } = await begin(decided, written);
      expect(await result).toEqual({ kind: "challenge_required" });
      expect(asked).toHaveLength(5);
      expect(asked[0]).toBe("Do you have experience with distributed systems?");
      expect(left).toEqual({
        w1: "Yes",
        w2: ["w2-0", "w2-1"],
        w3: "6",
        w4: "A synthetic answer.",
        w5: "",
      });
      expect(app.pressed).toEqual(["next:1", "next:2", "next:3"]);
      expect(notes).toEqual(expect.arrayContaining(["review", "drafted:1"]));
    });

    it("answers the rest, names what is left, and goes on once the candidate answers it", async () => {
      const { result, app, events, left, answered } = await begin(
        (text) => (text.startsWith("Do you have") ? undefined : decided(text)),
        async () => "left",
      );
      await until(() => events.some((event) => event.state === "waiting"));
      expect(events.findLast((event) => event.state === "waiting")).toMatchObject({
        open: 2,
        names: [
          "Do you have experience with distributed systems?",
          "Why do you want to work on this team?",
        ],
        resumes: true,
      });
      expect(value("w3")).toBe("6");
      expect(app.pressed).toEqual(["next:1", "next:2"]);

      const own = document.getElementById("w4") as HTMLTextAreaElement;
      own.focus();
      own.value = "The candidate's own words.";
      const list = document.getElementById("w1") as HTMLButtonElement;
      list.value = "no";
      list.textContent = "No";
      // Not while they are still in the box.
      await new Promise((resolve) => setTimeout(resolve, 120));
      expect(app.pressed).toEqual(["next:1", "next:2"]);
      own.blur();
      expect(await result).toEqual({ kind: "challenge_required" });
      expect(left).toMatchObject({ w1: "No", w4: "The candidate's own words." });
      // Their own choice is handed on to be offered; what AI answered and free text are not.
      expect(answered).toEqual([
        { question: "Do you have experience with distributed systems?", answer: "No" },
      ]);
      expect(app.pressed).toEqual(["next:1", "next:2", "next:3"]);
    });

    it("takes the candidate to the question they press, and changes nothing", () => {
      mount(3, PAGE);
      const box = document.getElementById("w4") as HTMLTextAreaElement;
      const scrolled = vi.fn();
      Object.assign(box.closest("body") as HTMLElement, { scrollIntoView: scrolled });
      Object.assign(box, { scrollIntoView: scrolled });
      const press = (index: number, label: string) =>
        revealStepQuestion({ schema: "application-step-reveal.v1", index, label }, document);
      const before = document.body.innerHTML;
      // The list has moved up since the panel drew it: the words decide, not the place.
      expect(press(9, "Why do you want to work on this team?")).toEqual({ shown: true });
      expect(document.activeElement).toBe(box);
      expect(scrolled).toHaveBeenCalledTimes(1);
      expect(document.body.innerHTML).toBe(before);
      expect(press(0, "A question that is not there")).toEqual({ shown: false });
      expect(revealStepQuestion({ schema: "something-else" }, document)).toBeUndefined();
    });

    const DATE = `<div data-automation-id="dateInputWrapper">${["Month", "Day", "Year"]
      .map((part) => `<input role="spinbutton" data-automation-id="dateSection${part}-input">`)
      .join("")}</div>`;
    const SIGN_OFF = `<div data-automation-id="applyFlowSecondaryQuestionsPage">
      ${question("n1", "Please enter your name:", '<textarea id="n1"></textarea>')}
      ${question("n2", "Please enter today's date:", DATE)}
      SIGNED</div>`;
    const dateShown = () =>
      Array.from(document.querySelectorAll<HTMLInputElement>('[role="spinbutton"]')).map(
        (box) => box.value,
      );

    it("fills the candidate's own name and today's date, and never a signature", async () => {
      const draft = vi.fn(async () => "left" as const);
      const { result, app, events, notes } = await begin(
        () => undefined,
        draft,
        SIGN_OFF.replace(
          "SIGNED",
          question("n3", "Signature", '<textarea id="n3"></textarea>') +
            question("n4", "When did you graduate?", DATE),
        ),
      );
      await until(() => events.some((event) => event.state === "waiting"));
      const now = new Date();
      const two = (part: number) => String(part).padStart(2, "0");
      expect(value("n1")).toBe("Pat Candidate");
      expect(dateShown()).toEqual([
        two(now.getMonth() + 1),
        two(now.getDate()),
        String(now.getFullYear()),
        "",
        "",
        "",
      ]);
      expect(value("n3")).toBe("");
      // An empty required date is named too.
      expect(events.findLast((event) => event.state === "waiting")?.names).toEqual([
        "Signature",
        "When did you graduate?",
      ]);
      expect(draft).toHaveBeenCalledTimes(1);
      expect(app.pressed).toEqual(["next:1", "next:2"]);
      window.history.replaceState(null, "", POSTING);
      await result;
      expect(notes).toContain("own_details");
    });

    it("moves on by itself once name and date were all that was asked", async () => {
      const { result, app } = await begin(
        () => undefined,
        async () => "left",
        SIGN_OFF.replace("SIGNED", ""),
      );
      expect(await result).toEqual({ kind: "challenge_required" });
      expect(app.pressed).toEqual(["next:1", "next:2", "next:3"]);
    });

    it("never ticks a box that stands alone: that is a statement to sign", async () => {
      const { result, asked, events } = await begin(
        () => "Yes",
        written,
        `<div data-automation-id="applyFlowPrimaryQuestionsPage">
          ${question("w2", "I certify that my answers are true", group("w2", ["I agree"]))}
        </div>`,
      );
      await until(() => events.some((event) => event.state === "waiting"));
      expect(asked).toEqual([]);
      expect((document.getElementById("w2-0") as HTMLInputElement).checked).toBe(false);
      window.history.replaceState(null, "", POSTING);
      await result;
    });
  });

  describe("Voluntary Disclosures", () => {
    // Structure from Workday's public page script (2026-12-22): dropdowns, ethnicity as a group of
    // boxes, and the terms as one box. Every word is synthetic.
    const boxes = (id: string, labels: string[]) =>
      labels
        .map(
          (label, at) =>
            `<div><input type="checkbox" id="${id}-${at}"><label for="${id}-${at}">${label}</label></div>`,
        )
        .join("");
    const PAGE = `<div data-automation-id="applyFlowVoluntaryDisclosuresPage">
      ${field("gender", "Gender", dropdown("gender"), true)}
      <div data-automation-id="formField-ethnicityMulti"><fieldset><legend><span>Ethnicity<abbr aria-hidden="true">*</abbr></span></legend>${boxes("eth", ["Group A", "Group B", "Group C"])}</fieldset></div>
      ${field("veteranStatus", "Veteran Status", dropdown("veteranStatus"), true)}
      ${field("acceptTermsAndAgreements", "I have read and agree to the terms", '<input type="checkbox" id="terms">', true)}
    </div>`;
    type Choices = NonNullable<Parameters<typeof executeSteppedApplication>[0]["choices"]>;
    const begin = async (decide: Choices["decide"]) => {
      Object.assign(CHOICES, { veteranStatus: ["I am", "I am not"] });
      const app = application([
        { active: 1, html: INFORMATION_ANSWERABLE },
        { active: 4, html: PAGE },
        { active: 5, html: REVIEW },
      ]);
      const state: { answer?: Parameters<Choices["onAnswer"]>[0] } = {};
      const events: { kind: string; state?: string; open?: number; names?: string[] }[] = [];
      const onAnswered = vi.fn();
      const draft = vi.fn(async () => "left" as const);
      const started = run({
        formHash: await formHash(),
        advanceWaitMs: 500,
        settleMs: 40,
        onAnswered,
        draft,
        choices: {
          decide,
          applied: async () => undefined,
          onAnswer: (handler) => {
            state.answer = handler;
          },
        },
        onProgress: (event) => events.push(event),
      });
      return { ...started, app, state, events, onAnswered, draft };
    };
    const tick = (id: string) => (document.getElementById(id) as HTMLInputElement).click();
    const ticked = (id: string) => (document.getElementById(id) as HTMLInputElement).checked;

    it("chooses only what the candidate confirms, leaves the terms to them, then goes on", async () => {
      const decide = vi.fn<Choices["decide"]>(async (questions) => ({
        // An answer that is not a proposal is never chosen here, whoever sends it.
        standard: questions.slice(2).map(({ ref, options }) => ({ ref, option: options[0] ?? "" })),
        proposed: questions.slice(0, 2).map(({ ref }) => ref),
      }));
      const { result, app, state, events, onAnswered, draft } = await begin(decide);
      await until(() => events.some((event) => event.state === "confirming" && event.open === 2));
      expect(decide).toHaveBeenCalledTimes(1);
      expect(decide.mock.calls[0]?.[1]).toBe(true);
      // The terms are never asked about.
      expect(decide.mock.calls[0]?.[0].map(({ question, options }) => [question, options])).toEqual(
        [
          ["Gender", ["Female", "Male"]],
          ["Ethnicity", ["Group A", "Group B", "Group C"]],
          ["Veteran Status", ["I am", "I am not"]],
        ],
      );
      expect(shownChoice("gender")).toBe("Select One");
      expect(ticked("eth-1")).toBe(false);
      const [gender, ethnicity] = decide.mock.calls[0]?.[0] ?? [];
      expect(await state.answer?.(gender?.ref ?? "", "Female")).toBe(true);
      expect(await state.answer?.(ethnicity?.ref ?? "", "Group B")).toBe(true);
      expect(shownChoice("gender")).toBe("Female");
      expect([0, 1, 2].map((at) => ticked(`eth-${at}`))).toEqual([false, true, false]);
      await until(() => events.at(-1)?.state === "waiting");
      expect(events.at(-1)).toMatchObject({
        open: 2,
        names: ["Veteran Status", "I have read and agree to the terms"],
        resumes: true,
      });
      expect(shownChoice("veteranStatus")).toBe("Select One");
      expect(ticked("terms")).toBe(false);
      expect(app.pressed).toEqual(["next:1"]);

      const status = document.getElementById("veteranStatus") as HTMLElement;
      status.setAttribute("value", "i am not");
      status.textContent = "I am not";
      tick("terms");
      expect(await result).toEqual({ kind: "challenge_required" });
      expect(app.pressed).toEqual(["next:1", "next:4"]);
      // Nothing the candidate answered here is offered for saving, and nothing is drafted.
      expect(onAnswered).not.toHaveBeenCalled();
      expect(draft).not.toHaveBeenCalled();
    });

    it("goes on when the candidate answers on the page instead of the panel", async () => {
      const { result, app, events } = await begin(async (questions) => ({
        standard: [],
        proposed: questions.map(({ ref }) => ref),
      }));
      await until(() => events.some((event) => event.state === "confirming"));
      for (const id of ["gender", "veteranStatus"])
        document.getElementById(id)?.setAttribute("value", "own");
      tick("eth-2");
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(app.pressed).toEqual(["next:1"]);
      tick("terms");
      expect(await result).toEqual({ kind: "challenge_required" });
      expect(app.pressed).toEqual(["next:1", "next:4"]);
    });
  });

  it("stops on a page Workday does not accept, and on a sensitive page that needs the candidate", async () => {
    // The search widget is required and unreadable: the run presses, and the page refuses.
    let answered = false;
    const app = application([
      { active: 1, html: INFORMATION_ANSWERABLE, refuses: () => !answered },
      { active: 4, html: DISCLOSURES },
      { active: 5, html: REVIEW },
    ]);
    const { result, notes } = run({ formHash: await formHash(), advanceWaitMs: 500 });
    await until(() => workdayStepRefused(document));
    await new Promise((resolve) => setTimeout(resolve, 60));
    // Pressed once, never again on the same page.
    expect(app.pressed).toEqual(["next:1"]);

    // The candidate fixes it and moves on to Voluntary Disclosures, which has a required box.
    answered = true;
    (document.querySelector(NEXT) as HTMLButtonElement).click();
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(workdayStep(document)).toMatchObject({ code: "voluntary_disclosures" });
    // Nothing on it is filled, whatever the packet holds, and it is not left.
    expect(shownChoice("gender")).toBe("Select One");
    expect((document.getElementById("terms") as HTMLInputElement).checked).toBe(false);
    expect(app.pressed).toEqual(["next:1", "next:1"]);

    window.history.replaceState(null, "", POSTING);
    expect(await result).toEqual({ kind: "challenge_required" });
    expect(notes).toEqual(["steps:1", "waits:voluntary_disclosures:1", "assumed:workday.source"]);
  });

  it("names the page it could not leave when the run ends there", async () => {
    const app = application([
      { active: 1, html: INFORMATION_ANSWERABLE, refuses: () => true },
      { active: 5, html: REVIEW },
    ]);
    const { result, notes } = run({ formHash: await formHash(), advanceWaitMs: 500 });
    await until(() => workdayStepRefused(document));
    await new Promise((resolve) => setTimeout(resolve, 30));
    window.history.replaceState(null, "", POSTING);
    expect(await result).toEqual({ kind: "challenge_required" });
    expect(notes).toEqual(["steps:1", "blocked:my_information", "assumed:workday.source"]);
    expect(app.pressed).toEqual(["next:1"]);
  });

  it("never presses a button it cannot prove moves on, even when nothing is left open", async () => {
    // The page before Review in another language, and a tenant whose last page is not Review.
    for (const [wording, active] of [
      ["Weiter", 3],
      ["Save and Continue", 5],
      ["Submit", 3],
    ] as const) {
      mount(active, QUESTION_ANSWERABLE, wording);
      const pressed = vi.fn();
      document.querySelector(NEXT)?.addEventListener("click", pressed);
      const { result, notes } = run({ formHash: await formHash(), advanceWaitMs: 100 });
      await until(() => shownChoice("q1") === "No");
      await new Promise((resolve) => setTimeout(resolve, 80));
      window.history.replaceState(null, "", POSTING);
      expect(await result).toEqual({ kind: "challenge_required" });
      expect(pressed).not.toHaveBeenCalled();
      expect(notes).toEqual(["steps:1", "manual:application_questions"]);
    }
  });

  describe("starting from the page on screen", () => {
    const startHash = async () => digest(startWorkdayApplication(document, URL).structure);
    const PAGES = [
      { active: 1, html: INFORMATION_ANSWERABLE },
      { active: 2, html: MY_EXPERIENCE },
      { active: 3, html: QUESTION_ANSWERABLE },
      { active: 4, html: DISCLOSURES_OPTIONAL },
      { active: 5, html: REVIEW },
    ];

    it.each([
      { from: 2, pressed: ["next:3", "next:4"], steps: "steps:1" },
      { from: 3, pressed: ["next:4"], steps: "steps:0" },
    ])("starts a run on page $from and goes on from there", async ({ from, pressed, steps }) => {
      const app = application(PAGES);
      app.show(from);
      const { result, notes } = run({ formHash: await startHash(), advanceWaitMs: 500 });
      expect(await result).toEqual({ kind: "challenge_required" });
      expect(app.pressed).toEqual(pressed);
      expect(notes).toEqual(expect.arrayContaining([steps, "review"]));
    });

    it("never starts on sign-in or Review", () => {
      mount(0, SIGN_IN);
      expect(() => startWorkdayApplication(document, URL)).toThrow();
      mount(5, REVIEW, "Submit");
      expect(() => startWorkdayApplication(document, URL)).toThrow();
    });

    it("starts again from the page the candidate went back to, keeping what it holds", async () => {
      const uploads = fakeUploads();
      let asked = false;
      const left: string[][] = [];
      const events: { kind: string; state?: string; index?: number }[] = [];
      const app = application(
        [
          { active: 1, html: INFORMATION_ANSWERABLE },
          { active: 2, html: MY_EXPERIENCE },
          { active: 3, html: QUESTIONS },
        ],
        uploads.wire,
      );
      const { result } = run({
        formHash: await formHash(),
        advanceWaitMs: 500,
        restarted: () => {
          const now = asked;
          asked = false;
          return now;
        },
        onProgress: (event) => {
          events.push(event);
          if (event.kind === "step" && event.state === "moving" && event.index === 2)
            left.push([value("name--legalName--firstName"), value("name--legalName--lastName")]);
        },
      });
      const waiting = (index: number) => {
        const last = events.filter((event) => event.kind === "step").at(-1);
        return last?.state === "waiting" && last.index === index;
      };
      await until(() => waiting(4));
      app.show(0);
      (document.getElementById("name--legalName--firstName") as HTMLInputElement).value = "Own";
      // Going back alone fills nothing; the panel shows the page the candidate is on.
      await until(() => waiting(2));
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(value("name--legalName--lastName")).toBe("");
      expect(app.pressed).toEqual(["next:1", "next:2"]);
      asked = true;
      await until(() => app.pressed.length === 4 && waiting(4));
      expect(app.pressed).toEqual(["next:1", "next:2", "next:1", "next:2"]);
      expect(left).toEqual([
        ["Pat", "Candidate"],
        ["Own", "Candidate"],
      ]);
      window.history.replaceState(null, "", POSTING);
      expect(await result).toEqual({ kind: "challenge_required" });
    });

    it("carries on when the candidate leaves the first page while it is being filled", async () => {
      const app = application(PAGES);
      let moved = false;
      const { result } = run({
        formHash: await formHash(),
        advanceWaitMs: 500,
        onProgress: (event) => {
          if (moved || event.kind !== "field") return;
          moved = true;
          app.show(2);
        },
      });
      expect(await result).toEqual({ kind: "challenge_required" });
      expect(app.pressed).toEqual(["next:3", "next:4"]);
    });
  });

  it("refuses to start on a form other than the one that was read, before any effect", async () => {
    mount(1, MY_INFORMATION);
    const claim = vi.fn(() => true);
    const { result } = run({ formHash: "f".repeat(64), claim });
    expect(await result).toEqual({ kind: "precondition_failed" });
    expect(claim).not.toHaveBeenCalled();
    expect(value("name--legalName--firstName")).toBe("");
  });

  it("does not start on the sign-in step or without the owner's evidence", async () => {
    mount(0, SIGN_IN);
    expect(await run().result).toEqual({ kind: "precondition_failed" });
    mount(1, MY_INFORMATION);
    const hash = await formHash();
    expect(await run({ formHash: hash, registry: registry(undefined) }).result).toEqual({
      kind: "precondition_failed",
    });
    expect(value("name--legalName--firstName")).toBe("");
  });

  it("stops when the approval can no longer be proved, leaving what it filled to the candidate", async () => {
    mount(1, MY_INFORMATION);
    let valid = true;
    const { result, notes } = run({
      formHash: await formHash(),
      revalidateDispatched: async () => {
        if (!valid) throw new Error("revoked");
      },
    });
    // The last thing the fill of this page does: the detail for the search-and-pick answer.
    await until(
      () =>
        (document.getElementById("source-other") as HTMLInputElement | null)?.value ===
        "applydash.ai",
    );
    valid = false;
    mount(3, QUESTIONS);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(shownChoice("q1")).toBe("Select One");
    mount(5, REVIEW);
    expect(await result).toEqual({ kind: "challenge_required" });
    expect(notes).toEqual(expect.arrayContaining(["steps:1", "step_left"]));
  });

  it("ends when the page leaves the application", async () => {
    mount(1, MY_INFORMATION);
    const { result } = run({ formHash: await formHash() });
    // The last thing the fill of this page does: the detail for the search-and-pick answer.
    await until(
      () =>
        (document.getElementById("source-other") as HTMLInputElement | null)?.value ===
        "applydash.ai",
    );
    window.history.replaceState(null, "", POSTING);
    expect(await result).toEqual({ kind: "challenge_required" });
  });
});
