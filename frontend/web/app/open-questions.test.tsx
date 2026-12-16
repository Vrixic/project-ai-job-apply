// @vitest-environment jsdom

import type { Application } from "@ai-job-apply/api-contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OpenQuestions } from "./open-questions";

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

function type(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("OpenQuestions", () => {
  it("asks numbers and dates with their own controls and saves them with the field's type", () => {
    const onSave = vi.fn();
    act(() =>
      root.render(
        <OpenQuestions
          fields={[
            open("employment.years_experience"),
            open("job.salary_expectation"),
            open("job.available_start_date"),
          ]}
          idPrefix="q"
          disabled={false}
          onSave={onSave}
        />,
      ),
    );
    const years = container.querySelector<HTMLInputElement>("#q-q0");
    const salary = container.querySelector<HTMLInputElement>("#q-q1");
    const start = container.querySelector<HTMLInputElement>("#q-q2");
    expect(years?.type).toBe("number");
    expect(years?.step).toBe("1");
    expect(salary?.type).toBe("number");
    expect(salary?.step).toBe("any");
    expect(start?.type).toBe("date");
    if (!years || !salary || !start) throw new Error("missing inputs");
    // A whole number field does not take a fraction, so nothing is offered to save yet.
    type(years, "4.5");
    const save = () => container.querySelector<HTMLButtonElement>('button[type="submit"]');
    expect(save()?.disabled).toBe(true);
    type(years, "4");
    type(salary, "125000.50");
    type(start, "2027-01-15");
    expect(save()?.textContent).toBe("Save 3 answers");
    act(() => save()?.click());
    expect(onSave).toHaveBeenCalledWith({
      "employment.years_experience": 4,
      "job.salary_expectation": 125000.5,
      "job.available_start_date": "2027-01-15",
    });
  });
});
