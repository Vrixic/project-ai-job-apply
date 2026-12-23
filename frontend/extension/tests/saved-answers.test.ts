// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { showAnswerOffer } from "../lib/answer-offer-view";
import {
  type AnswerToSave,
  answerOffers,
  createSavedAnswers,
  parseAnswersToSave,
  savableQuestion,
  savedOption,
} from "../lib/saved-answers";

const id = (index: number) => `00000000-0000-7000-8000-${String(index).padStart(12, "0")}`;
interface Stored {
  id: string;
  version: number;
  question: string;
  answer: string;
}

/** A synthetic Profile behind the Gateway's three routes. */
function profile(initial: [string, string][]) {
  const answers: Stored[] = initial.map(([question, answer], index) => ({
    id: id(index),
    version: 1,
    question,
    answer,
  }));
  const fetchImplementation = vi.fn(async (url: URL | RequestInfo, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (init?.method === "GET") return Response.json({ answers });
    if (init?.method === "POST") {
      answers.push({ id: id(answers.length), version: 1, ...body });
      return Response.json({}, { status: 201 });
    }
    const entry = answers.find((item) => String(url).endsWith(item.id));
    if (!entry || entry.version !== body.expectedVersion) return Response.json({}, { status: 409 });
    const { expectedVersion: _version, ...change } = body;
    Object.assign(entry, change, { version: entry.version + 1 });
    return Response.json({});
  });
  const saved = createSavedAnswers({
    apiOrigin: "https://api.example.test",
    identity: async () => ({ accessToken: "synthetic-token", identityFence: "f".repeat(43) }),
    fetchImplementation: fetchImplementation as typeof fetch,
  });
  const content = () => answers.map(({ question, answer }) => [question, answer]);
  return { saved, content, fetchImplementation };
}

const RELATED = "Are you related to a current Workday employee?";

describe("which answers may be kept", () => {
  it.each([
    RELATED,
    "In your current job, do you use or work on the Workday system?",
    "Are you a current or former employee of the United States government?",
    "Do you have experience with distributed systems?",
  ])("keeps: %s", (question) => expect(savableQuestion(question)).toBe(true));

  it.each([
    // Sensitive.
    "Are you subject to any non-compete restrictions?",
    "Do you require visa sponsorship?",
    "This information is sought for U.S. Export Control laws. Are you a citizen of a listed country?",
    // Signed each time.
    "I acknowledge that I have answered truthfully",
    // True for this employer only.
    "Have you worked for our company before?",
    "Are you related to a current employee?",
    "Why do you want to work here?",
    "x".repeat(301),
  ])("never keeps: %s", (question) => expect(savableQuestion(question)).toBe(false));
});

describe("no duplicates", () => {
  const stored = (question: string, answer: string) => [
    { id: id(0), version: 1, question, answer },
  ];

  it("offers a question once, and not at all when it is stored as it is", () => {
    expect(
      answerOffers(
        [
          { question: RELATED, answer: "No" },
          { question: "are you related to a current Workday employee", answer: "Yes" },
        ],
        [],
      ),
    ).toEqual([{ question: "are you related to a current Workday employee", answer: "Yes" }]);
    expect(
      answerOffers([{ question: RELATED, answer: "No" }], stored(RELATED.toUpperCase(), "no")),
    ).toEqual([]);
  });

  it("says when a stored answer changes, and shows a similar question", () => {
    expect(answerOffers([{ question: RELATED, answer: "Yes" }], stored(RELATED, "No"))).toEqual([
      { question: RELATED, answer: "Yes", updates: "No" },
    ]);
    const like = "Do you use the Workday system in your job?";
    expect(
      answerOffers(
        [{ question: "In your job, do you use or work on the Workday system?", answer: "Yes" }],
        stored(like, "Yes"),
      )[0]?.similar,
    ).toEqual({ id: id(0), question: like, answer: "Yes" });
  });

  it("stores one question once, however often and however worded it is saved", async () => {
    const { saved, content } = profile([[RELATED, "No"]]);
    const again: AnswerToSave = {
      question: "Are you  related to the current Workday employees? *",
      answer: "Yes",
    };
    const fresh: AnswerToSave = { question: "Are you a student?", answer: "No" };
    await Promise.all([saved.save([again, fresh]), saved.save([again, fresh])]);
    expect(content()).toEqual([
      [RELATED, "Yes"],
      ["Are you a student?", "No"],
    ]);
  });

  it("replaces a similar question only when told to, and never saves a sensitive one", async () => {
    const { saved, content } = profile([["Do you use the Workday system?", "No"]]);
    expect(
      await saved.save([
        { question: "Do you use the Workday system daily?", answer: "Yes", replaces: id(0) },
        { question: "Do you require visa sponsorship?", answer: "No" },
      ]),
    ).toEqual({ saved: 1 });
    expect(content()).toEqual([["Do you use the Workday system daily?", "Yes"]]);
  });

  it("says how many were saved when the Gateway refuses", async () => {
    const { saved, fetchImplementation } = profile([]);
    fetchImplementation.mockResolvedValue(Response.json({}, { status: 503 }));
    expect(await saved.save([{ question: RELATED, answer: "No" }])).toEqual({ saved: 0 });
  });
});

describe("using a stored answer", () => {
  const entry = (question: string, answer: string, index = 0) => ({
    id: id(index),
    version: 1,
    question,
    answer,
  });
  it("answers only the same question, with exactly one option, and no disagreement", () => {
    const options = ["Yes", "No"];
    expect(savedOption(RELATED, options, [entry(RELATED, "no")])).toBe("No");
    expect(savedOption(RELATED, ["Maybe"], [entry(RELATED, "No")])).toBeUndefined();
    expect(
      savedOption(RELATED.replace("Workday", "Acme"), options, [entry(RELATED, "No")]),
    ).toBeUndefined();
    expect(
      savedOption(RELATED, options, [entry(RELATED, "No"), entry(`${RELATED} *`, "Yes", 1)]),
    ).toBeUndefined();
  });
  it("accepts only well-formed answers to save", () => {
    const answer = { question: RELATED, answer: "No" };
    expect(parseAnswersToSave([{ ...answer, replaces: id(1) }])).toHaveLength(1);
    expect(parseAnswersToSave([{ ...answer, replaces: "../x" }])).toBeUndefined();
    expect(parseAnswersToSave([])).toBeUndefined();
  });
});

describe("the offer in the panel", () => {
  afterEach(() => document.body.replaceChildren());
  it("saves nothing before the press, and only what stays ticked", async () => {
    const status = document.createElement("p");
    document.body.append(status);
    const save = vi.fn(async (answers: AnswerToSave[]) => answers.length);
    const closed = vi.fn();
    const view = showAnswerOffer(status, save, closed);
    view.add([
      { question: RELATED, answer: "No", updates: "Yes" },
      { question: "<img src=x> Remote?", answer: "Yes" },
      {
        question: "Do you use Workday daily?",
        answer: "Yes",
        similar: { id: id(3), question: "Do you use Workday?", answer: "Yes" },
      },
    ]);
    expect(document.querySelector("img")).toBeNull();
    const press = document.querySelector("[data-answer-save]") as HTMLButtonElement;
    // The similar one already says the same, so it is left out unless they tick it.
    expect(press.textContent).toBe("Save 2 answers");
    expect(save).not.toHaveBeenCalled();
    (document.querySelector("[data-answer-replace]") as HTMLInputElement).click();
    (document.querySelector("input") as HTMLInputElement).click();
    press.click();
    await vi.waitFor(() => expect(closed).toHaveBeenCalled());
    expect(save.mock.calls[0]?.[0]).toEqual([
      { question: "<img src=x> Remote?", answer: "Yes" },
      { question: "Do you use Workday daily?", answer: "Yes", replaces: id(3) },
    ]);
    expect(document.body.textContent).toContain("2 answers saved");
  });
});
