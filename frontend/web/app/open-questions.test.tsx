// @vitest-environment jsdom

import type { Application } from "@ai-job-apply/api-contracts";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OpenQuestions, type QuestionAnswers } from "./open-questions";

type PacketField = NonNullable<Application["currentPacket"]>["fields"][number];

function open(fieldKey: string): PacketField {
  return {
    fieldKey,
    value: null,
    origin: "confirmed_fact",
    sourceFactIds: [],
    confidence: 1,
    disposition: "user_action",
    reasons: ["unsupported_value"],
    requiresReview: true,
  } as PacketField;
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function type(input: Element | null, value: string) {
  if (!input) throw new Error("missing field");
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function Caller({
  fieldKeys,
  onSubmit,
}: {
  fieldKeys: string[];
  onSubmit(answers: QuestionAnswers): void;
}) {
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
  return (
    <OpenQuestions
      fields={fieldKeys.map(open)}
      idPrefix="q"
      disabled={false}
      drafts={drafts}
      onDraftsChange={setDrafts}
      onSubmit={onSubmit}
    />
  );
}

function show(fieldKeys: string[], onSubmit: (answers: QuestionAnswers) => void = vi.fn()) {
  act(() => root.render(<Caller fieldKeys={fieldKeys} onSubmit={onSubmit} />));
}

const save = () => container.querySelector<HTMLButtonElement>('button[type="submit"]');

describe("OpenQuestions", () => {
  it("asks numbers and dates with their own controls and saves them with the field's type", () => {
    const onSubmit = vi.fn();
    show(
      ["employment.years_experience", "job.salary_expectation", "job.available_start_date"],
      onSubmit,
    );
    const years = container.querySelector<HTMLInputElement>("#q-q0");
    const salary = container.querySelector<HTMLInputElement>("#q-q1");
    const start = container.querySelector<HTMLInputElement>("#q-q2");
    expect(years?.type).toBe("number");
    expect(years?.step).toBe("1");
    expect(salary?.type).toBe("number");
    expect(salary?.step).toBe("any");
    expect(start?.type).toBe("date");
    type(years, "4.5");
    type(salary, "125000.50");
    type(start, "2027-01-15");
    // A whole number field does not take a fraction, so nothing is saved and it says why.
    act(() => save()?.click());
    expect(onSubmit).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Enter a whole number.");
    expect(document.activeElement).toBe(years);
    type(years, "4");
    act(() => save()?.click());
    expect(onSubmit).toHaveBeenCalledWith({
      "employment.years_experience": 4,
      "job.salary_expectation": 125000.5,
      "job.available_start_date": "2027-01-15",
    });
  });

  it("has one heading and one button, and room to write for a written answer", () => {
    show(["questions.why_company", "questions.relevant_experience"]);
    expect(container.querySelectorAll("h4")).toHaveLength(1);
    expect(container.querySelector("h4")?.textContent).toBe("2 questions before you apply");
    expect(container.querySelectorAll("textarea")).toHaveLength(2);
    expect(container.querySelectorAll("button")).toHaveLength(1);
    expect(save()?.textContent).toBe("Save and apply");
  });

  it("offers Yes and No only where those are the only two answers", () => {
    const onSubmit = vi.fn();
    show(["disclosure.non_compete", "demographic.hispanic_latino"], onSubmit);
    const options = Array.from(container.querySelectorAll(".yes-no label"));
    expect(options.map((label) => label.textContent)).toEqual(["Yes", "No"]);
    // A question with its own list keeps the list.
    const list = container.querySelector("select");
    expect(list?.querySelectorAll("option").length).toBeGreaterThan(3);
    act(() => options[1]?.querySelector("input")?.click());
    const choice = list?.querySelectorAll("option")[1]?.value ?? "";
    act(() => {
      if (list) list.value = choice;
      list?.dispatchEvent(new Event("change", { bubbles: true }));
    });
    act(() => save()?.click());
    expect(onSubmit).toHaveBeenCalledWith({
      "disclosure.non_compete": false,
      "demographic.hispanic_latino": choice,
    });
  });
});
