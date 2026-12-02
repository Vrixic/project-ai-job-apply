// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://synthetic.wd5.myworkdayjobs.com/en-US/Careers/job/Remote/Platform-Engineer_JR-0000001/apply/applyManually"}
import { ADAPTER_DECLARATIONS, AdapterRegistry } from "@ai-job-apply/ats-sdk/registry";
import { describe, expect, it, vi } from "vitest";
import { providerForUrl } from "../lib/providers";
import { applicationExecutionControls } from "../lib/providers/controls";
import { applicationImplementationSha256 } from "../lib/providers/implementation";
import { executeSteppedApplication } from "../lib/stepped-run";
import {
  inspectWorkdayApplication,
  workdayApplicationIdentity,
  workdayChallengePresent,
  workdaySameApplication,
  workdayStep,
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
const shell = (active: number, step: string) => `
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
    <button type="button" data-automation-id="pageFooterNextButton">Save and Continue</button>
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

const CHOICES = {
  "phoneNumber--phoneDeviceType": ["Home", "Mobile"],
  q1: ["Yes", "No"],
  q2: ["Yes, I am", "No, I am not"],
  gender: ["Female", "Male"],
};

const mount = (active: number, step: string) => {
  window.history.replaceState(null, "", URL);
  document.body.innerHTML = shell(active, step);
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
  { fieldKey: "contact.email", value: "pat@example.invalid", needsUserAction: false },
  { fieldKey: "contact.phone", value: "+1 555 010 0000", needsUserAction: false },
  { fieldKey: "authorization.sponsorship_required", value: false, needsUserAction: false },
  { fieldKey: "authorization.us_authorized", value: true, needsUserAction: false },
  { fieldKey: "demographic.gender", value: "Female", needsUserAction: false },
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
  ])("recognizes %s", (url) => {
    expect(workdayApplicationIdentity(url)).toEqual({
      tenant: "synthetic",
      jobId: "Platform-Engineer_JR-0000001",
    });
    expect(providerForUrl(url)?.id).toBe("workday");
    expect(workdaySameApplication(URL, url)).toBe(true);
  });
  it.each([
    // The posting and the page that offers the ways to apply are not the form.
    POSTING,
    `${POSTING}/apply`,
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
    expect(() => inspectWorkdayApplication(mount(5, REVIEW), URL)).toThrow();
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
  it("stops trusting its handles once the page shows another step", () => {
    const inspected = inspectWorkdayApplication(mount(1, MY_INFORMATION), URL);
    expect(inspected.resolve("f3")).toHaveLength(1);
    mount(3, QUESTIONS);
    expect(() => inspected.resolve("f3")).toThrow();
  });
});

describe("Workday fill", () => {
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
    expect(value("phoneNumber--phoneNumber")).toBe("+1 555 010 0000");
    // Already filled from the account, and a dropdown that already has a choice.
    expect(value("emailAddress--emailAddress")).toBe("kept@example.invalid");
    expect(shownChoice("country--country")).toBe("United States of America");
    // Nothing approved answers these: untouched.
    expect(shownChoice("phoneNumber--phoneDeviceType")).toBe("Select One");
    expect(doc.querySelectorAll('input[type="radio"]:checked')).toHaveLength(0);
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
    for (let turn = 0; turn < 400 && !done(); turn++)
      await new Promise((resolve) => setTimeout(resolve, 5));
    expect(done()).toBe(true);
  };

  it("fills each step once as the candidate moves on, attaches the resume, and never presses Next", async () => {
    const uploads = fakeUploads();
    const pressed = vi.fn();
    const watch = () => {
      for (const button of Array.from(
        document.querySelectorAll('[data-automation-id^="pageFooter"] button'),
      ))
        button.addEventListener("click", pressed);
    };
    mount(1, MY_INFORMATION);
    watch();
    const { result, notes } = run({ formHash: await formHash() });
    await until(() => value("phoneNumber--phoneNumber") !== "");
    expect(value("name--legalName--firstName")).toBe("Pat");

    // The candidate presses Next: the page shows the next step.
    mount(2, MY_EXPERIENCE);
    uploads.wire();
    watch();
    await until(() => uploads.taken.length === 1);
    expect(uploads.taken).toEqual(["Pat-Candidate-Resume.pdf"]);
    expect(value("workExperience-1--jobTitle")).toBe("");

    mount(3, QUESTIONS);
    watch();
    await until(() => shownChoice("q1") === "No");

    // Sensitive questions: nothing is filled, whatever the packet holds.
    mount(4, DISCLOSURES);
    watch();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(shownChoice("gender")).toBe("Select One");
    expect((document.getElementById("terms") as HTMLInputElement).checked).toBe(false);

    // Back on a step already filled, with the candidate's correction: not written over.
    mount(1, MY_INFORMATION);
    (document.getElementById("name--legalName--firstName") as HTMLInputElement).value = "";
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(value("name--legalName--firstName")).toBe("");

    mount(5, REVIEW);
    watch();
    expect(await result).toEqual({ kind: "challenge_required" });
    expect(notes).toEqual(expect.arrayContaining(["steps:3"]));
    expect(notes.some((note) => note.startsWith("needs:"))).toBe(true);
    expect(uploads.taken).toHaveLength(1);
    expect(pressed).not.toHaveBeenCalled();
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
    await until(() => value("phoneNumber--phoneNumber") !== "");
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
    await until(() => value("phoneNumber--phoneNumber") !== "");
    window.history.replaceState(null, "", POSTING);
    expect(await result).toEqual({ kind: "challenge_required" });
  });
});
