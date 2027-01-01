// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  choiceLines,
  choiceSummary,
  isChoiceResult,
  showChoiceResults,
} from "../lib/choice-results";

const result = {
  asked: 3,
  applied: [{ question: "Office <b>days</b>?", option: "No" }],
  proposals: [{ ref: "f4", question: "Sponsorship?", option: "No", probability: 0.93 }],
  left: 1,
};

afterEach(() => {
  document.body.innerHTML = "";
});

describe("isChoiceResult", () => {
  it("accepts a well-formed result and rejects anything else", () => {
    expect(isChoiceResult(result)).toBe(true);
    expect(isChoiceResult({ ...result, asked: -1 })).toBe(false);
    expect(isChoiceResult({ ...result, proposals: [{ ...result.proposals[0], ref: "a b" }] })).toBe(
      false,
    );
    expect(
      isChoiceResult({ ...result, proposals: [{ ...result.proposals[0], probability: 2 }] }),
    ).toBe(false);
    expect(isChoiceResult(null)).toBe(false);
  });
});

describe("choiceSummary", () => {
  it("says what AI chose, what waits for confirmation and what is still the candidate's", () => {
    const text = choiceSummary(result);
    expect(text).toContain("AI chose 1 answer.");
    expect(text).toContain("1 answer needs your OK");
    expect(text).toContain("1 choice question still needs your own answer");
  });

  it("is quiet when nothing was asked, and plain when the answers were unavailable", () => {
    expect(choiceSummary({ ...result, asked: 0 })).toBe("");
    expect(
      choiceSummary({ asked: 2, applied: [], proposals: [], left: 2, unavailable: "unavailable" }),
    ).toContain("not available");
  });
});

describe("choiceLines", () => {
  it("gives each answer a line of its own, and says how many are still the candidate's", () => {
    const chosen = [{ question: "Sponsorship? *", option: "No" }];
    expect(choiceLines(result, { chosen, declined: 1 })).toEqual([
      expect.objectContaining({ kind: "check", text: "Office <b>days</b>?", answer: "No" }),
      expect.objectContaining({ kind: "check", text: "Sponsorship?", answer: "No" }),
      expect.objectContaining({ kind: "left", text: "2 choice questions: answer them yourself" }),
    ]);
  });
});

describe("showChoiceResults", () => {
  it("shows the employer's words as text, and chooses a restricted answer only when confirmed", async () => {
    document.body.innerHTML = '<p id="status"></p>';
    const status = document.getElementById("status") as HTMLElement;
    const confirm = vi.fn(async () => true);
    showChoiceResults(status, result, confirm);
    // Markup in a question is text, never elements.
    expect(document.querySelector("[data-choice-applied] b")).toBeNull();
    expect(document.querySelector("[data-choice-applied]")?.textContent).toBe(
      "Office <b>days</b>? No",
    );
    const asked = document.querySelector("[data-choice-proposal=f4]");
    expect(asked?.textContent).toContain("AI matched this to your saved answer: No. Use it here?");
    expect([...(asked?.querySelectorAll("button") ?? [])].map((one) => one.textContent)).toEqual([
      "Use No",
      "I will answer it myself",
    ]);
    expect(document.body.textContent).not.toMatch(/%|Restricted/u);
    expect(confirm).not.toHaveBeenCalled();
    document.querySelector<HTMLButtonElement>("[data-choice-use=f4]")?.click();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledWith("f4", true));
    await vi.waitFor(() =>
      expect(document.querySelector("[data-choice-proposal=f4]")?.textContent).toContain(
        "Chosen on the page",
      ),
    );
  });

  it("forgets a restricted proposal the candidate declines", async () => {
    document.body.innerHTML = '<p id="status"></p>';
    const confirm = vi.fn(async () => false);
    showChoiceResults(document.getElementById("status") as HTMLElement, result, confirm);
    document.querySelector<HTMLButtonElement>("[data-choice-skip=f4]")?.click();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledWith("f4", false));
    await vi.waitFor(() =>
      expect(document.querySelector("[data-choice-proposal=f4]")?.textContent).toBe(
        "Sponsorship?Left to you.",
      ),
    );
  });

  it("shows why an answer is suggested, and the employer's options when none is", async () => {
    document.body.innerHTML = '<p id="status"></p>';
    const mixed = {
      asked: 2,
      applied: [],
      proposals: [
        { ref: "f1", question: "Worked here?", option: "No", note: "Not in your history." },
        { ref: "f2", question: "WhatsApp?", options: ["Yes", "No"], note: "Saved for next time." },
      ],
      left: 0,
    };
    expect(isChoiceResult(mixed)).toBe(true);
    const confirm = vi.fn(async (ref: string) => (ref === "f2" ? ("not_saved" as const) : true));
    const view = showChoiceResults(
      document.getElementById("status") as HTMLElement,
      mixed,
      confirm,
    );
    const row = (ref: string) => document.querySelector(`[data-choice-proposal=${ref}]`);
    expect(row("f1")?.textContent).toBe(
      "Worked here?Not in your history.Use NoI will answer it myself",
    );
    expect(document.body.textContent).not.toContain("AI");
    // One question at a time: the second comes once the first is answered.
    expect(row("f2")).toBeNull();
    document.querySelector<HTMLButtonElement>("[data-choice-use=f1]")?.click();
    await vi.waitFor(() => expect(row("f2")).not.toBeNull());
    expect(confirm.mock.calls).toEqual([["f1", true]]);
    const picks = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-choice-use=f2]"));
    expect(picks.map((pick) => pick.textContent)).toEqual(["Yes", "No"]);
    picks[1]?.click();
    await vi.waitFor(() => expect(row("f2")?.textContent).toContain("could not be saved"));
    expect(confirm).toHaveBeenCalledWith("f2", true, "No");
    await expect(view.settled).resolves.toBe("done");
  });
});
