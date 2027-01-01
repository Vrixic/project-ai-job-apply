// @vitest-environment jsdom

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEGREE_OPTIONS, FIELD_OF_STUDY_OPTIONS } from "../../lib/education-options";
import { EntryForm } from "./entry-form";
import {
  createBody,
  dateFrom,
  emptyValues,
  PROFILE_SECTIONS,
  patchBody,
  validateValues,
  valuesFrom,
} from "./sections";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const education = PROFILE_SECTIONS.education;
let root: Root;
let container: HTMLElement;

beforeEach(() => {
  vi.stubGlobal("React", React);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const work = PROFILE_SECTIONS.workExperience;

function render(initial: Record<string, string>, onSubmit = vi.fn(), section = education) {
  act(() =>
    root.render(
      <EntryForm
        section={section}
        title="Edit this entry"
        heading="h4"
        initialValues={{ ...emptyValues(section), ...initial }}
        submitLabel="Add"
        busy={false}
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />,
    ),
  );
  return onSubmit;
}
const select = (name: string) =>
  container.querySelector(`select[name="${name}"]`) as HTMLSelectElement;
const optionTexts = (name: string) => Array.from(select(name).options).map((o) => o.textContent);

describe("the education form", () => {
  it("offers Degree and Field of study as dropdowns of the lists employer forms use", () => {
    render({ school: "Synthetic University" });
    expect(container.querySelector('input[name="degree"]')).toBeNull();
    expect(container.querySelector('input[name="fieldOfStudy"]')).toBeNull();
    expect(optionTexts("degree")).toEqual(["Choose…", ...DEGREE_OPTIONS]);
    expect(optionTexts("fieldOfStudy")).toEqual(["Choose…", ...FIELD_OF_STUDY_OPTIONS]);
    expect(DEGREE_OPTIONS).toContain("Bachelor of Science");
    for (const level of ["Associate's Degree", "Bachelor's Degree", "Master's Degree"])
      expect(DEGREE_OPTIONS).not.toContain(level);
    expect(FIELD_OF_STUDY_OPTIONS).toContain("Computer Science");
  });
  it("saves the chosen options exactly as listed", () => {
    const onSubmit = render({ school: "Synthetic University" });
    for (const [name, value] of [
      ["degree", "Bachelor of Science"],
      ["fieldOfStudy", "Computer Science"],
    ] as const)
      act(() => {
        select(name).value = value;
        select(name).dispatchEvent(new Event("change", { bubbles: true }));
      });
    act(() => {
      (container.querySelector("form") as HTMLFormElement).requestSubmit();
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(createBody(education, onSubmit.mock.calls[0]?.[0])).toMatchObject({
      school: "Synthetic University",
      degree: "Bachelor of Science",
      fieldOfStudy: "Computer Science",
    });
  });
  it("keeps a value saved before the lists existed selectable, and marks it", () => {
    render({
      school: "Synthetic University",
      degree: "Bachelor's Degree",
      fieldOfStudy: "Computer Science",
    });
    expect(select("degree").value).toBe("Bachelor's Degree");
    expect(optionTexts("degree")).toContain("Bachelor's Degree (saved)");
    expect(select("fieldOfStudy").value).toBe("Computer Science");
    expect(optionTexts("fieldOfStudy").some((text) => text?.endsWith("(saved)"))).toBe(false);
  });
  it("lists no option twice", () => {
    expect(new Set(DEGREE_OPTIONS).size).toBe(DEGREE_OPTIONS.length);
    expect(new Set(FIELD_OF_STUDY_OPTIONS).size).toBe(FIELD_OF_STUDY_OPTIONS.length);
  });
});

describe("the dates of an entry", () => {
  const job = { company: "Tallow Press", title: "Web Developer", startDate: "2019-02-11" };
  const pick = (name: string, value: string) =>
    act(() => {
      select(name).value = value;
      select(name).dispatchEvent(new Event("change", { bubbles: true }));
    });
  const tick = () => container.querySelector('input[name="current"]') as HTMLInputElement;
  const submit = () =>
    act(() => (container.querySelector("form") as HTMLFormElement).requestSubmit());
  const sent = (onSubmit: ReturnType<typeof vi.fn>, record: Record<string, unknown>) =>
    patchBody(work, record, onSubmit.mock.calls.at(-1)?.[0]);

  it("stores the first day of a start, the last day of an end, and keeps a saved day", () => {
    const march = { month: "03", year: "2022" };
    expect(dateFrom(march, "start", "")).toBe("2022-03-01");
    expect(dateFrom({ month: "02", year: "2024" }, "end", "2024-03-31")).toBe("2024-02-29");
    expect(dateFrom(march, "start", "2022-03-17")).toBe("2022-03-17");
    expect(dateFrom({ month: "", year: "2022" }, "end", "")).toBe("2022-");
  });

  it("changes nothing when it is opened and saved, also after choosing the same month again", () => {
    const record = { ...job, endDate: "2021-06-15" };
    const onSubmit = render(valuesFrom(work, record), vi.fn(), work);
    expect(select("startDate-month").value).toBe("02");
    pick("startDate-month", "05");
    pick("startDate-month", "02");
    submit();
    expect(sent(onSubmit, record)).toEqual({});
  });

  it("ticks the box for a job without an end, and asks for an end when it is unticked", () => {
    const onSubmit = render(valuesFrom(work, job), vi.fn(), work);
    expect(tick().checked).toBe(true);
    expect(select("endDate-month")).toBeNull();
    act(() => tick().click());
    submit();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Choose an end date, or tick "I work here now".');
    pick("endDate-month", "02");
    submit();
    expect(container.textContent).toContain("Choose both the month and the year of the end date.");
    expect(onSubmit).not.toHaveBeenCalled();
    // The same month is fine, whatever day the start was saved with.
    pick("endDate-year", "2019");
    submit();
    expect(sent(onSubmit, job)).toEqual({ endDate: "2019-02-28" });
  });

  it("clears the end when the box is ticked", () => {
    const record = { ...job, endDate: "2021-06-15" };
    const onSubmit = render(valuesFrom(work, record), vi.fn(), work);
    act(() => tick().click());
    submit();
    expect(sent(onSubmit, record)).toEqual({ endDate: null });
  });

  it("never claims a new job or school is the current one", () => {
    expect(validateValues(work, { ...emptyValues(work), ...job })).toContain("I work here now");
    render({ school: "Synthetic University" });
    expect(tick().checked).toBe(false);
    expect(validateValues(education, { school: "Synthetic University" })).toBeUndefined();
  });

  it("always offers the year that is saved, and refuses an end before the start", () => {
    render(valuesFrom(work, { ...job, startDate: "1948-01-01" }), vi.fn(), work);
    expect(select("startDate-year").value).toBe("1948");
    expect(validateValues(work, { ...job, endDate: "2018-01-31" })).toBe(
      "The end date cannot be before the start date.",
    );
  });
});
