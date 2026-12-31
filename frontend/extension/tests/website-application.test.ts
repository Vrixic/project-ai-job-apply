// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://careers.synthetic.example/jobs/4711234/apply"}
import { ADAPTER_DECLARATIONS, AdapterRegistry } from "@ai-job-apply/ats-sdk/registry";
import { afterEach, describe, expect, it, vi } from "vitest";
import { websiteJobPage } from "../lib/form-link";
import { fillProviderForUrl, providerForUrl } from "../lib/providers";
import { applicationExecutionControls } from "../lib/providers/controls";
import { applicationImplementationSha256 } from "../lib/providers/implementation";
import { executeSteppedApplication } from "../lib/stepped-run";
import { sameWebsiteApplication, websiteFormPage, websiteIdentity } from "../lib/website/address";
import { answerWebsiteFormCheck } from "../lib/website/check";
import { guardSubmit } from "../lib/website/fill";
import { inspectWebsiteApplication, readWebsiteForm } from "../lib/website/inspect";
import { websiteProvider } from "../lib/website/provider";

// SYNTHETIC pages and a made-up person. No employer's page or name is here.
const URL = "https://careers.synthetic.example/jobs/4711234/apply";
const registry = (providers = ["website"]) =>
  new AdapterRegistry(
    ADAPTER_DECLARATIONS,
    applicationExecutionControls({
      providers,
      builtAtMs: Date.now(),
      implementationSha256: applicationImplementationSha256,
    }),
  );
const entry = (fieldKey: string, value: unknown) =>
  ({ fieldKey, value, needsUserAction: false }) as never;
const PACKET = [
  entry("identity.legal_name.first", "Testina"),
  entry("identity.legal_name.last", "Example"),
  entry("contact.email", "testina@example.invalid"),
  entry("contact.phone", "+14155550123"),
  entry("links.linkedin", "https://www.linkedin.com/in/testina-example"),
  entry("job.relocation", true),
  entry("job.remote_willingness", true),
  entry("attestation.truthful", true),
  entry("signature.electronic", "Testina Example"),
];
const text = (id: string, label: string, extra = "") =>
  `<div><label for="${id}">${label}</label><input id="${id}" name="${id}" ${extra}></div>`;
const BASICS = `${text("a1", "First name *")}${text("a2", "Last name *")}${text("a3", "Email *", 'type="email"')}`;
const RESUME = '<div><label for="cv">Resume</label><input id="cv" name="cv" type="file"></div>';
const mount = (html: string, button = '<button type="submit">Submit application</button>') => {
  document.body.innerHTML = `<main><form>${html}${button}</form></main>`;
};
const value = (id: string) => (document.getElementById(id) as HTMLInputElement).value;
const box = (id: string) => (document.getElementById(id) as HTMLInputElement).checked;
const questions = () => readWebsiteForm(document)?.questions.map(({ field }) => field.label);

afterEach(() => {
  document.body.replaceChildren();
  history.replaceState({}, "", URL);
  vi.restoreAllMocks();
});

type Options = Parameters<typeof executeSteppedApplication>[0];
/** Runs the real filler on the page in the document, and counts everything that would send it. */
async function run(overrides: Partial<Options> = {}) {
  const taken: string[] = [];
  Object.defineProperty(window, "DataTransfer", {
    configurable: true,
    value: class {
      files: File[] = [];
      items = { add: (file: File) => this.files.push(file) };
    },
  });
  for (const input of document.querySelectorAll('input[type="file"]')) {
    let files: File[] = [];
    Object.defineProperty(input, "files", {
      configurable: true,
      get: () => files,
      set: (list: File[]) => {
        files = list;
        taken.push(`${input.id}:${list[0]?.name}`);
      },
    });
  }
  let sent = 0;
  const pressed: string[] = [];
  const submit = (event: Event) => {
    sent++;
    event.preventDefault();
  };
  const click = (event: Event) => {
    const button = (event.target as Element).closest("button, a, input[type=submit]");
    if (button) pressed.push(button.textContent ?? "");
  };
  document.addEventListener("submit", submit);
  document.addEventListener("click", click, true);
  const inspection = websiteProvider.inspect(document, location.href);
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(inspection.structure)),
  );
  inspection.dispose();
  const notes: string[] = [];
  const open: string[] = [];
  const profile = websiteProvider.profile("website-form-v1", "1.0.0");
  if (!profile) throw new Error("profile");
  const result = await executeSteppedApplication({
    provider: websiteProvider,
    document,
    employerUrl: location.href,
    formHash: [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join(""),
    packet: PACKET,
    files: [
      {
        kind: "tailored_resume",
        format: "pdf",
        mediaType: "application/pdf",
        sha256: "0".repeat(64),
        fileName: "Testina-Example-Resume.pdf",
        bytes: new TextEncoder().encode("%PDF-1.7 synthetic"),
      } as never,
    ],
    profile,
    registry: registry(),
    deadline: Date.now() + 30_000,
    signal: new AbortController().signal,
    claim: () => true,
    revalidateDispatched: async () => undefined,
    onNotes: (list) => notes.push(...list),
    onProgress: (event) => {
      if (event.kind === "step" && event.names) open.splice(0, open.length, ...event.names);
    },
    pollMs: 5,
    ...overrides,
  });
  document.removeEventListener("submit", submit);
  document.removeEventListener("click", click, true);
  return { result, notes, open, taken, sent, pressed };
}

describe("which provider fills a page (ADR-071)", () => {
  it("is off in a build that does not name it, and never replaces a tailored reader", () => {
    expect(fillProviderForUrl(URL)).toBeUndefined();
    expect(
      registry(["greenhouse"]).status("website-application-v1", "website-form-v1", new Date()).mode,
    ).toBe("off");
    expect(registry().status("website-application-v1", "website-form-v1", new Date()).mode).toBe(
      "autofill",
    );
    for (const address of [
      "https://job-boards.greenhouse.io/synthetic/jobs/1234567",
      "https://jobs.ashbyhq.com/synthetic/00000000-0000-4000-8000-000000000001/application",
      "https://jobs.lever.co/synthetic/00000000-0000-4000-8000-000000000001/apply",
      "https://synthetic.wd5.myworkdayjobs.com/en-US/Careers/job/Remote/Engineer_JR-1/apply",
    ]) {
      expect(websiteIdentity(address)).toBeUndefined();
      expect(fillProviderForUrl(address)).toBe(providerForUrl(address));
      expect(providerForUrl(address)).toBeDefined();
    }
  });

  it.each([
    "http://careers.synthetic.example/jobs/4711234",
    "https://www.linkedin.com/jobs/view/4711234",
    "https://docs.google.com/forms/d/4711234/viewform",
    "https://127.0.0.1/jobs/4711234",
  ])("refuses %s", (address) => expect(websiteIdentity(address)).toBeUndefined());
});

describe("whether a page is the approved job's own (ADR-071)", () => {
  const job = "https://careers.synthetic.example/en/details/4711234/specialist";
  it.each([
    [job, true],
    ["https://careers.synthetic.example/app/apply/4711234", true],
    ["https://careers.synthetic.example/app/apply/4711235", false],
    ["https://careers.synthetic.example/app/apply", false],
    ["https://jobs.synthetic.example/app/apply/4711234", false],
    ["https://careers.synthetic.example.evil.example/apply/4711234", false],
  ])("%s: %s", (page, expected) => {
    expect(websiteFormPage(job, page)).toBe(expected);
    expect(
      websiteJobPage({ sources: [{ provider: "other", canonicalUrl: job }] } as never, page),
    ).toBe(expected);
  });
  it("takes an address in words only with application words behind it", () => {
    const words = "https://careers.synthetic.example/jobs/platform-engineer";
    expect(websiteFormPage(words, `${words}/apply`)).toBe(true);
    expect(websiteFormPage(words, `${words}/senior`)).toBe(false);
    expect(websiteFormPage("https://careers.synthetic.example/jobs", `${words}`)).toBe(false);
  });
  it("ends the run's proof on another job's page", () => {
    expect(
      sameWebsiteApplication(URL, "https://careers.synthetic.example/jobs/9999999/apply"),
    ).toBe(false);
  });
});

describe("which form is an application (ADR-071)", () => {
  it("refuses a sign-in, a newsletter, a search and two equal forms", () => {
    mount(`${BASICS}${RESUME}${text("pw", "Password", 'type="password"')}`);
    expect(readWebsiteForm(document)).toBeUndefined();
    expect(websiteProvider.steps?.current(document)).toMatchObject({
      kind: "candidate",
      code: "sign_in",
    });
    expect(answerWebsiteFormCheck({ schema: "website-form-check.v1" }, document)).toEqual({
      kind: "sign-in",
    });
    history.replaceState({}, "", "/jobs/4711234");
    mount(text("news", "Email", 'type="email"'), "<button>Sign up</button>");
    expect(readWebsiteForm(document)).toBeUndefined();
    mount(text("q", "Search jobs", 'type="search"'), "<button>Search</button>");
    expect(readWebsiteForm(document)).toBeUndefined();
    const form = (n: number) =>
      `<form>${BASICS.replaceAll('"a', `"b${n}`)}<input type="file" aria-label="Resume" name="r${n}"><button>Apply</button></form>`;
    document.body.innerHTML = form(1);
    expect(readWebsiteForm(document)).toBeDefined();
    document.body.innerHTML = form(1) + form(2);
    expect(readWebsiteForm(document)).toBeUndefined();
  });

  it("never lists a field a person cannot see", () => {
    mount(
      `${BASICS}${RESUME}
       <div style="display:none">${text("h1", "Phone")}</div>
       <div aria-hidden="true">${text("h2", "LinkedIn")}</div>
       <div hidden>${text("h3", "Website")}</div>
       <div style="opacity:0">${text("h4", "GitHub")}</div>`,
    );
    expect(questions()).toEqual(["First name", "Last name", "Email", "Resume"]);
  });

  it("reads labels, groups, ARIA and open shadow roots, and never a field's name", () => {
    mount(`${BASICS}${RESUME}
      <div role="group" aria-label="Which shifts suit you? *">
        <label><input type="checkbox" name="s" value="1">Day</label>
        <label><input type="checkbox" name="s" value="2">Night</label></div>
      <fieldset><legend>Are you willing to relocate? *</legend>
        <label><input type="radio" name="r" value="1">Yes</label>
        <label><input type="radio" name="r" value="0">No</label></fieldset>
      <input name="linkedin" id="bare"><div id="host"></div>`);
    const root = document.getElementById("host")?.attachShadow({ mode: "open" });
    if (root) root.innerHTML = text("deep", "Phone");
    const form = readWebsiteForm(document);
    expect(form?.questions.map(({ field }) => [field.label, field.type, field.required])).toEqual([
      ["First name", "text", true],
      ["Last name", "text", true],
      ["Email", "text", true],
      ["Resume", "file", false],
      ["Which shifts suit you?", "unknown", true],
      ["Are you willing to relocate?", "radio", true],
      ["", "text", false],
      ["Phone", "text", false],
    ]);
  });
});

describe("a run on an unknown website (ADR-071)", () => {
  it("fills what is certain, names the rest, and never submits", async () => {
    mount(`${BASICS}${RESUME}
      <fieldset><legend>Are you willing to relocate? *</legend>
        <label><input type="radio" id="r1" name="r">Yes</label>
        <label><input type="radio" id="r0" name="r">No</label></fieldset>
      ${text("li", "LinkedIn profile URL")}
      ${text("mgr", "Manager's email", "")}
      ${text("own", "What did you build last? *", "required")}`);
    const outcome = await run();
    expect(outcome.result).toEqual({ kind: "challenge_required" });
    expect([value("a1"), value("a2"), value("a3")]).toEqual([
      "Testina",
      "Example",
      "testina@example.invalid",
    ]);
    expect(box("r1")).toBe(true);
    expect(value("li")).toBe("https://www.linkedin.com/in/testina-example");
    expect([value("mgr"), value("own")]).toEqual(["", ""]);
    expect(outcome.taken).toEqual(["cv:Testina-Example-Resume.pdf"]);
    expect(outcome.open).toEqual(["What did you build last?"]);
    expect(outcome.notes).toContain("waits:website:1");
    expect([outcome.sent, outcome.pressed]).toEqual([0, []]);
  });

  it("attaches to a hidden upload by the form's one resume button, never by a guess", async () => {
    const button =
      '<div><a href="#" id="up">Upload Resume<span style="display:none">*</span></a></div>';
    const hidden = '<div><input id="file" name="cResume" type="file" style="display:none"></div>';
    mount(`${BASICS}${button}${hidden}`);
    const outcome = await run();
    expect(outcome.taken).toEqual(["file:Testina-Example-Resume.pdf"]);
    expect(outcome.pressed).toEqual([]);
    // A second upload: which one the button belongs to is not known.
    mount(`${BASICS}${button}${hidden}${hidden.replace("file", "other")}`);
    const unsure = await run();
    expect(unsure.taken).toEqual([]);
    expect(unsure.notes).toContain("unplaced:documents.resume");
  });

  it("leaves consents, signatures, payment and identity numbers alone", async () => {
    mount(`${BASICS}${RESUME}
      <label><input type="checkbox" id="c1" required>I certify that my answers are true</label>
      <label><input type="checkbox" id="c2" required>I agree to the terms of use</label>
      ${text("sig", "Signature *", "required")}
      ${text("ssn", "Social security number")}
      ${text("card", "Card number", 'autocomplete="cc-number"')}`);
    const outcome = await run({
      choices: {
        decide: async (asked) => {
          // None of them may reach AI either.
          expect(asked).toEqual([]);
          return { standard: [], proposed: [] };
        },
        applied: async () => undefined,
        onAnswer: () => undefined,
      },
    });
    expect(value("a1")).toBe("Testina");
    expect([box("c1"), box("c2")]).toEqual([false, false]);
    expect([value("sig"), value("ssn"), value("card")]).toEqual(["", "", ""]);
    expect(outcome.sent).toBe(0);
  });

  it("stops a page that sends its form because it was filled, and keeps what was there", async () => {
    mount(`${BASICS}${RESUME}`);
    (document.getElementById("a1") as HTMLInputElement).value = "Already";
    const form = document.querySelector("form") as HTMLFormElement;
    document.getElementById("a3")?.addEventListener("change", () => form.requestSubmit());
    const outcome = await run();
    expect(value("a1")).toBe("Already");
    expect(value("a3")).toBe("testina@example.invalid");
    expect(outcome.sent).toBe(0);
  });

  it("does not press the button to the next page: the candidate does, and the run goes on", async () => {
    mount(`${BASICS}${RESUME}`, '<button type="button" id="next">Continue</button>');
    document
      .getElementById("next")
      ?.addEventListener("click", () =>
        mount(
          `${text("p", "Phone number *")}${text("l", "LinkedIn *")}${text("z", "Email address *")}`,
        ),
      );
    const running = run();
    await vi.waitFor(() => expect(value("a3")).toBe("testina@example.invalid"));
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(document.getElementById("next")).not.toBeNull();
    document.getElementById("next")?.click();
    const outcome = await running;
    expect([value("p"), value("l"), value("z")]).toEqual([
      "+14155550123",
      "https://www.linkedin.com/in/testina-example",
      "testina@example.invalid",
    ]);
    // Only this test's own press.
    expect([outcome.sent, outcome.pressed]).toEqual([0, ["Continue"]]);
  });

  it("chooses in an ARIA dropdown, and leaves one whose options submit", async () => {
    const dropdown = (id: string, label: string, type: string) =>
      `<div><span id="${id}-l">${label} *</span><button type="button" id="${id}" role="combobox" aria-labelledby="${id}-l" aria-haspopup="listbox" aria-controls="${id}-o" aria-required="true">Select…</button>
       <div id="${id}-o" role="listbox" hidden><button type="${type}" role="option">Yes</button><button type="${type}" role="option">No</button></div></div>`;
    mount(
      `${BASICS}${RESUME}${dropdown("d1", "Are you willing to relocate?", "button")}${dropdown("d2", "Are you open to working remotely?", "submit")}`,
    );
    for (const id of ["d1", "d2"]) {
      const control = document.getElementById(id) as HTMLElement;
      const list = document.getElementById(`${id}-o`) as HTMLElement;
      control.addEventListener("click", () => {
        list.hidden = false;
      });
      list.addEventListener("click", (event) => {
        control.textContent = (event.target as Element).textContent;
        list.hidden = true;
      });
    }
    const outcome = await run();
    expect(document.getElementById("d1")?.textContent).toBe("Yes");
    expect(document.getElementById("d2")?.textContent).toBe("Select…");
    expect(outcome.sent).toBe(0);
  });

  it("does nothing at another job's address, or without the build's switch", async () => {
    mount(`${BASICS}${RESUME}`);
    expect(() =>
      inspectWebsiteApplication(document, "https://careers.synthetic.example/jobs/9999999/apply"),
    ).toThrow();
    await run({ registry: registry([]) }).catch(() => undefined);
    expect([value("a1"), value("a2"), value("a3")]).toEqual(["", "", ""]);
  });
});

it("a form's own sending is stopped while the filler works, and not after", () => {
  mount(BASICS);
  const form = document.querySelector("form") as HTMLFormElement;
  const sent = vi.fn((event: Event) => event.preventDefault());
  form.addEventListener("submit", sent);
  const release = guardSubmit(document);
  form.requestSubmit();
  // A press made by a script is not the candidate's.
  (form.querySelector("button") as HTMLElement).click();
  expect(sent).not.toHaveBeenCalled();
  release();
  form.requestSubmit();
  expect(sent).toHaveBeenCalledOnce();
});
