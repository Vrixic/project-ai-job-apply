// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://boards.greenhouse.io/synthetic/jobs/123"}
import type { PacketValue } from "@ai-job-apply/ats-sdk/plan";
import type { AdapterRegistry } from "@ai-job-apply/ats-sdk/registry";
// @ts-expect-error jsdom ships no types; only its documents are used.
import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";
import { fillAshbyFields } from "../lib/ashby/fill";
import { inspectAshbyApplication } from "../lib/ashby/inspect";
import { fillGreenhouseFields } from "../lib/greenhouse/fill";
import { inspectGreenhouseApplication } from "../lib/greenhouse/inspect";
import { fillLeverFields } from "../lib/lever/fill";
import { inspectLeverApplication } from "../lib/lever/inspect";
import type { ApplicationInspection, FillAuthority } from "../lib/providers/types";
import { fillWorkdayFields } from "../lib/workday/fill";
import { inspectWorkdayApplication } from "../lib/workday/inspect";

// SYNTHETIC pages shaped like the ones in each provider's own test, holding one question each.

interface Site {
  adapterId: string;
  url: string;
  page(question: string): string;
  /** Makes the page's custom widget work, where it has one. */
  wire?(document: Document): void;
  inspect(document: Document, url: string): ApplicationInspection;
  fill(
    inspection: ApplicationInspection,
    packet: readonly PacketValue[],
    authority: FillAuthority,
  ): Promise<unknown>;
  chosen(document: Document): string | undefined;
}

const checkedRadio = (document: Document) =>
  document.querySelector<HTMLInputElement>("input:checked")?.value;
const POSTING = "00000000-0000-4000-8000-000000000001";

const SITES: Record<string, Site> = {
  "Greenhouse list": {
    adapterId: "greenhouse-application-v1",
    url: "https://boards.greenhouse.io/synthetic/jobs/123",
    page: (question) => `<form id="application_form"><label for="q">${question}</label>
      <select id="q" name="q" required><option value="">Select</option><option>Yes</option><option>No</option></select></form>`,
    inspect: inspectGreenhouseApplication,
    fill: fillGreenhouseFields,
    chosen: (document) => document.querySelector<HTMLSelectElement>("#q")?.value || undefined,
  },
  "Greenhouse dropdown": {
    adapterId: "greenhouse-application-v1",
    url: "https://job-boards.greenhouse.io/synthetic/jobs/123",
    page: (question) => `<form id="application_form"><label for="q">${question}</label>
      <div class="select__control"><div class="select__value-container">
      <input id="q" type="text" role="combobox" aria-expanded="false" aria-haspopup="true"></div></div></form>`,
    wire(document) {
      const input = document.querySelector("#q") as HTMLInputElement;
      const control = document.querySelector(".select__control") as HTMLElement;
      control.addEventListener("mouseup", () => {
        input.setAttribute("aria-expanded", "true");
        input.setAttribute("aria-controls", "react-select-q-listbox");
        const list = document.createElement("div");
        list.id = "react-select-q-listbox";
        for (const label of ["Yes", "No"]) {
          const option = document.createElement("div");
          option.setAttribute("role", "option");
          option.textContent = label;
          option.addEventListener("click", () => {
            list.remove();
            input.setAttribute("aria-expanded", "false");
            const shown = document.createElement("div");
            shown.className = "select__single-value";
            shown.textContent = label;
            control.querySelector(".select__value-container")?.prepend(shown);
          });
          list.append(option);
        }
        document.body.append(list);
      });
    },
    inspect: inspectGreenhouseApplication,
    fill: fillGreenhouseFields,
    chosen: (document) => document.querySelector(".select__single-value")?.textContent ?? undefined,
  },
  Lever: {
    adapterId: "lever-application-v1",
    url: `https://jobs.lever.co/synthetic/${POSTING}/apply`,
    page: (question) => `<form id="application-form"><ul>
      <li class="application-question custom-question"><div>
      <div class="application-label"><div class="text">${question}<span class="required">✱</span></div></div>
      <div class="application-field"><ul>
        <li><label><input type="radio" name="cards[c1][field0]" value="Yes"><span>Yes</span></label></li>
        <li><label><input type="radio" name="cards[c1][field0]" value="No"><span>No</span></label></li>
      </ul></div></div></li></ul></form>`,
    inspect: inspectLeverApplication,
    fill: fillLeverFields,
    chosen: checkedRadio,
  },
  Ashby: {
    adapterId: "ashby-application-v1",
    url: `https://jobs.ashbyhq.com/synthetic/${POSTING}/application`,
    page: (
      question,
    ) => `<div class="ashby-job-posting-right-pane"><div class="ashby-application-form-container">
      <fieldset class="ashby-application-form-field-entry" data-field-path="q">
        <label class="_required_x">${question}</label>
        <div><input type="radio" id="q-0" name="q" value="Yes"><label for="q-0">Yes</label></div>
        <div><input type="radio" id="q-1" name="q" value="No"><label for="q-1">No</label></div>
      </fieldset></div></div>`,
    inspect: inspectAshbyApplication,
    fill: fillAshbyFields,
    chosen: checkedRadio,
  },
  "Workday radio": {
    adapterId: "workday-application-v1",
    url: "https://synthetic.wd5.myworkdayjobs.com/en-US/Careers/job/Remote/Engineer_JR-0000001/apply/applyManually",
    page: (question) =>
      workday(`<div data-automation-id="formField-q"><fieldset><legend><span>${question}<abbr aria-hidden="true">*</abbr></span></legend><div>
        <input type="radio" name="q" id="q-0" value="Yes"><label for="q-0">Yes</label>
        <input type="radio" name="q" id="q-1" value="No"><label for="q-1">No</label></div></fieldset></div>`),
    inspect: inspectWorkdayApplication,
    fill: fillWorkdayFields,
    chosen: checkedRadio,
  },
  "Workday dropdown": {
    adapterId: "workday-application-v1",
    url: "https://synthetic.wd5.myworkdayjobs.com/en-US/Careers/job/Remote/Engineer_JR-0000001/apply/applyManually",
    page: (question) =>
      workday(`<div data-automation-id="formField-q"><label for="q"><span>${question}<abbr aria-hidden="true">*</abbr></span></label>
        <div><button type="button" id="q" aria-haspopup="listbox" value="">Select One</button><input type="text" style="display:none" value=""></div></div>`),
    wire(document) {
      const button = document.querySelector("#q") as HTMLButtonElement;
      button.addEventListener("click", () => {
        const list = document.createElement("ul");
        list.id = "q-list";
        list.setAttribute("role", "listbox");
        for (const label of ["Select One", "Yes", "No"]) {
          const item = document.createElement("li");
          item.setAttribute("role", "option");
          item.setAttribute("data-value", label === "Select One" ? "" : label);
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
        document.body.append(list);
        button.setAttribute("aria-controls", list.id);
        button.setAttribute("aria-expanded", "true");
      });
    },
    inspect: inspectWorkdayApplication,
    fill: fillWorkdayFields,
    chosen: (document) => document.querySelector("#q")?.getAttribute("value") || undefined,
  },
};

function workday(question: string) {
  return `<main><div data-automation-id="applyFlowPage">
    <div aria-label="Application Progress"><ol data-automation-id="progressBar">
      <li data-automation-id="progressBarCompletedStep"><label>step 1 of 3</label><label>My Information</label></li>
      <li data-automation-id="progressBarActiveStep"><label>step 2 of 3</label><label>Application Questions</label></li>
      <li data-automation-id="progressBarInactiveStep"><label>step 3 of 3</label><label>Review</label></li></ol></div>
    <div data-automation-id="applyFlowPrimaryQuestionsPage">${question}</div>
    <div data-automation-id="pageFooter"><button type="button" data-automation-id="pageFooterNextButton">Save and Continue</button></div>
  </div></main>`;
}

const ready: Pick<AdapterRegistry, "status"> = {
  status: () => ({ mode: "autofill", reasons: [] }),
};

async function answer(site: Site, question: string, packet: readonly PacketValue[]) {
  const { window } = new JSDOM(`<body>${site.page(question)}</body>`, {
    url: site.url,
    pretendToBeVisual: true,
  });
  const { document } = window;
  site.wire?.(document);
  const inspection = site.inspect(document, site.url);
  expect(inspection.form.fields).toHaveLength(1);
  await site.fill(inspection, packet, {
    registry: ready as AdapterRegistry,
    variantId: "synthetic-unit-only",
    deadline: Date.now() + 30_000,
    signal: new AbortController().signal,
    revalidateApproval: vi.fn(async () => undefined),
  });
  return site.chosen(document);
}

const AUTHORIZED = "authorization.us_authorized";
const SPONSORSHIP = "authorization.sponsorship_required";
const packet = (
  values: { us?: boolean; sponsorship?: boolean; countries?: string },
  ...locations: string[]
): PacketValue[] =>
  [
    { fieldKey: AUTHORIZED, value: values.us ?? true },
    { fieldKey: SPONSORSHIP, value: values.sponsorship ?? false },
    { fieldKey: "authorization.work_countries", value: values.countries ?? "US" },
    ...(locations.length ? [{ fieldKey: "job.locations", value: locations }] : []),
  ].map((entry) => ({ ...entry, needsUserAction: false }));

const US_JOB = "San Francisco, CA";
const HERE = "Are you authorized to work in the country where this job is located?";

describe.each(Object.entries(SITES))("%s: work authorization by country", (_name, site) => {
  it.each([
    ["Are you legally authorized to work in the United States?", { us: true }, "Yes"],
    ["Are you legally authorized to work in the United States?", { us: false }, "No"],
    ["Will you require visa sponsorship to work in the U.S.?", { sponsorship: false }, "No"],
    ["Will you require visa sponsorship to work in the U.S.?", { sponsorship: true }, "Yes"],
  ])("answers a United States question: %s %o", async (question, values, expected) => {
    expect(await answer(site, question, packet(values))).toBe(expected);
  });

  it.each([true, false])("never gives another country the US answer (%s)", async (us) => {
    for (const question of [
      "Are you authorized to work in Germany?",
      "Are you eligible to work in the UK?",
      "Are you authorized to work in the European Union?",
      "Will you require visa sponsorship to work in Canada?",
    ])
      for (const location of [US_JOB, "Berlin, Germany"])
        expect(
          await answer(site, question, packet({ us, sponsorship: us }, location)),
          question,
        ).toBeUndefined();
  });

  it("uses the saved work countries where they settle it", async () => {
    const values = { us: false, sponsorship: true, countries: "DE, FR" };
    expect(await answer(site, "Are you authorized to work in Germany?", packet(values))).toBe(
      "Yes",
    );
    expect(
      await answer(site, "Do you require sponsorship to work in France?", packet(values)),
    ).toBe("No");
    expect(await answer(site, HERE, packet(values, "Berlin, Germany"))).toBe("Yes");
  });

  it("answers a question that names no country only for a job clearly in the US", async () => {
    const sponsorship = "Will you now or in the future require sponsorship?";
    expect(await answer(site, HERE, packet({}, US_JOB))).toBe("Yes");
    expect(await answer(site, sponsorship, packet({}, US_JOB))).toBe("No");
    for (const locations of [[], ["Remote"], ["Berlin, Germany"], [US_JOB, "Toronto, Canada"]]) {
      expect(await answer(site, HERE, packet({}, ...locations)), `${locations}`).toBeUndefined();
      expect(
        await answer(site, sponsorship, packet({}, ...locations)),
        `${locations}`,
      ).toBeUndefined();
    }
  });
});
