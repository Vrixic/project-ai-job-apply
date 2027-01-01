import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AnswerOffer, GivenAnswer, SavedAnswer } from "../lib/saved-answers";
import {
  createStepChoicePage,
  createStepChoiceSession,
  parseStepAnswersOffer,
  parseStepChoiceResult,
} from "../lib/step-choices";

const APPLICATION = "00000000-0000-7000-8000-000000000001";
const PAGE = {
  tabId: 7,
  documentId: "A".repeat(32),
  applicationId: APPLICATION,
  employerUrl:
    "https://synthetic.wd5.myworkdayjobs.com/en-US/Careers/job/Remote/Engineer_JR-1/apply",
};
const sender = (overrides: Record<string, unknown> = {}) =>
  ({
    id: "extension-id",
    url: PAGE.employerUrl,
    tab: { id: 7, incognito: false },
    frameId: 0,
    documentId: PAGE.documentId,
    documentLifecycle: "active",
    ...overrides,
  }) as unknown as chrome.runtime.MessageSender;
const QUESTIONS = [
  { ref: "c0", question: "Do you have experience with queues?", options: ["Yes", "No"] },
  { ref: "c1", question: "Are you a veteran?", options: ["Yes", "No"] },
  { ref: "c2", question: "Which office suits you?", options: ["North", "South"] },
];
const ask = { schema: "application-step-choices.v1", questions: QUESTIONS };
const decided = (ref: string, option: string, category: string) => ({
  ref,
  status: "decided",
  option,
  probability: 0.95,
  confidence: 0.9,
  category,
});
const ANSWERS = {
  answers: [
    decided("c0", "Yes", "standard"),
    decided("c1", "No", "restricted"),
    { ref: "c2", status: "left_to_candidate", reason: "low_confidence" },
  ],
};

const toPanel = vi.fn(async (_message: unknown) => undefined);
const toPage = vi.fn(async (_tab: number, _message: unknown, _target: unknown) => ({
  applied: true,
}));
const fetchImplementation = vi.fn<typeof fetch>();
let stored: SavedAnswer[] = [];
const offers = vi.fn(async (given: readonly GivenAnswer[]): Promise<AnswerOffer[]> => [...given]);
const session = () =>
  createStepChoiceSession({
    apiOrigin: "https://api.example.test",
    identity: async () => ({ accessToken: "synthetic-token", identityFence: "f".repeat(43) }),
    fetchImplementation,
    savedAnswers: { list: async () => stored, offers },
  });

beforeEach(() => {
  stored = [];
  vi.stubGlobal("chrome", {
    runtime: { id: "extension-id", sendMessage: toPanel },
    tabs: { sendMessage: toPage },
  });
  toPanel.mockClear();
  toPage.mockClear();
  fetchImplementation.mockReset();
  fetchImplementation.mockImplementation(
    async () =>
      new Response(JSON.stringify(ANSWERS), { headers: { "content-type": "application/json" } }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("the candidate's saved answers during a run", () => {
  const saved = (question: string, answer: string): SavedAnswer => ({
    id: APPLICATION,
    version: 1,
    question,
    answer,
  });

  it("answers the same question from the Profile and asks AI only about the rest", async () => {
    stored = [
      saved("do you have experience with QUEUES", "yes"),
      saved("Are you a veteran?", "Yes"),
      saved("Which office suits you?", "North"),
    ];
    fetchImplementation.mockImplementation(async () =>
      Response.json({
        answers: [{ ref: "c1", status: "left_to_candidate", reason: "no_evidence" }],
      }),
    );
    const choices = session();
    choices.begin(PAGE);
    // The sensitive one is never taken from here, whatever is stored.
    expect(await choices.handle(ask, sender())).toEqual({
      standard: [
        { ref: "c0", option: "Yes" },
        { ref: "c2", option: "North" },
      ],
      proposed: [],
    });
    const body = JSON.parse(String(fetchImplementation.mock.calls[0]?.[1]?.body));
    expect(body.questions.map((item: { ref: string }) => item.ref)).toEqual(["c1"]);
    await choices.handle(
      { schema: "application-step-choices-applied.v1", applied: ["c0", "c2"] },
      sender(),
    );
    expect(parseStepChoiceResult(toPanel.mock.calls[0]?.[0])).toMatchObject({
      applied: [
        { option: "Yes", saved: true },
        { option: "North", saved: true },
      ],
      left: 1,
    });
  });

  it("offers what the candidate answered, from the page of the run only", async () => {
    const choices = session();
    choices.begin(PAGE);
    const message = {
      schema: "application-step-answers.v1",
      answers: [{ question: "Have you used Workday?", answer: "Yes" }],
    };
    await choices.handle(message, sender({ documentId: "B".repeat(32) }));
    expect(toPanel).not.toHaveBeenCalled();
    await choices.handle(message, sender());
    expect(parseStepAnswersOffer(toPanel.mock.calls[0]?.[0])).toEqual(message.answers);
  });
});

describe("choice answers during a run of several pages", () => {
  it("gives the page standard answers only, and a restricted one once the candidate confirms it", async () => {
    const choices = session();
    choices.begin(PAGE);
    const reply = await choices.handle(ask, sender());
    // The page learns that a restricted proposal exists, never what it is.
    expect(reply).toEqual({ standard: [{ ref: "c0", option: "Yes" }], proposed: ["c1"] });
    expect(String(fetchImplementation.mock.calls[0]?.[0])).toBe(
      `https://api.example.test/v1/applications/${APPLICATION}/choice-answers`,
    );
    await choices.handle(
      { schema: "application-step-choices-applied.v1", applied: ["c0"] },
      sender(),
    );
    expect(parseStepChoiceResult(toPanel.mock.calls[0]?.[0])).toEqual({
      asked: 3,
      applied: [{ question: QUESTIONS[0]?.question, option: "Yes" }],
      proposals: [{ ref: "c1", question: "Are you a veteran?", option: "No", probability: 0.95 }],
      left: 1,
    });
    expect(toPage).not.toHaveBeenCalled();
    expect(await choices.confirm("c1", true)).toEqual({ ok: true, applied: true });
    expect(toPage).toHaveBeenCalledWith(
      7,
      { schema: "application-step-choice-confirm.v1", ref: "c1", option: "No" },
      { documentId: PAGE.documentId, frameId: 0 },
    );
    // Once only, and only for a proposal that was made.
    expect(await choices.confirm("c1", true)).toEqual({ ok: true, applied: false });
    expect(await choices.confirm("c2", true)).toEqual({ ok: true, applied: false });
    expect(toPage).toHaveBeenCalledTimes(1);
  });

  it("keeps only the candidate's own saved statements, as proposals, on a page of sensitive questions", async () => {
    stored = [{ question: QUESTIONS[2]?.question ?? "", answer: "North" } as SavedAnswer];
    const choices = session();
    choices.begin(PAGE);
    // c0 is AI's own reading, and c2 has a saved answer: neither is chosen or suggested.
    expect(await choices.handle({ ...ask, proposeOnly: true }, sender())).toEqual({
      standard: [],
      proposed: ["c1"],
    });
    await choices.handle({ schema: "application-step-choices-applied.v1", applied: [] }, sender());
    expect(parseStepChoiceResult(toPanel.mock.calls[0]?.[0])).toMatchObject({
      applied: [],
      proposals: [{ ref: "c1", option: "No" }],
      left: 2,
    });
  });

  it("does not put forward a sensitive answer AI is not sure of", async () => {
    fetchImplementation.mockImplementation(async () =>
      Response.json({
        answers: [
          { ...decided("c0", "Yes", "standard"), probability: 0.8 },
          { ...decided("c1", "No", "restricted"), probability: 0.89 },
          ANSWERS.answers[2],
        ],
      }),
    );
    const choices = session();
    choices.begin(PAGE);
    expect(await choices.handle(ask, sender())).toEqual({
      standard: [{ ref: "c0", option: "Yes" }],
      proposed: [],
    });
    await choices.handle(
      { schema: "application-step-choices-applied.v1", applied: ["c0"] },
      sender(),
    );
    expect(parseStepChoiceResult(toPanel.mock.calls[0]?.[0])).toMatchObject({
      proposals: [],
      left: 2,
    });
    expect(await choices.confirm("c1", true)).toEqual({ ok: true, applied: false });
    expect(toPage).not.toHaveBeenCalled();
  });

  it("sends no answer to the page when the candidate skips a proposal", async () => {
    const choices = session();
    choices.begin(PAGE);
    await choices.handle(ask, sender());
    expect(await choices.confirm("c1", false)).toEqual({ ok: true, applied: false });
    expect(toPage.mock.calls[0]?.[1]).toEqual({
      schema: "application-step-choice-confirm.v1",
      ref: "c1",
    });
  });

  it("answers only the page of the run in progress", async () => {
    const choices = session();
    const refused = { error: "ApplicationStepChoicesUnavailable" };
    expect(await choices.handle(ask, sender())).toEqual(refused);
    const end = choices.begin(PAGE);
    for (const other of [
      { tab: { id: 8, incognito: false } },
      { documentId: "B".repeat(32) },
      { frameId: 1 },
      { url: "https://other.wd5.myworkdayjobs.com/x" },
      { id: "another-extension" },
    ])
      expect(await choices.handle(ask, sender(other))).toEqual(refused);
    expect(await choices.handle({ ...ask, questions: [] }, sender())).toEqual(refused);
    await choices.handle(ask, sender());
    end();
    expect(await choices.handle(ask, sender())).toEqual(refused);
    expect(await choices.confirm("c1", true)).toEqual({ ok: true, applied: false });
    expect(fetchImplementation).toHaveBeenCalledTimes(1);
    expect(choices.handle({ schema: "something-else.v1" }, sender())).toBeUndefined();
  });

  it("tells the panel why when the Gateway does not answer, and decides nothing", async () => {
    fetchImplementation.mockImplementation(async () => new Response("{}", { status: 503 }));
    const choices = session();
    choices.begin(PAGE);
    expect(await choices.handle(ask, sender())).toEqual({ standard: [], proposed: [] });
    expect(parseStepChoiceResult(toPanel.mock.calls[0]?.[0])).toMatchObject({
      left: 3,
      unavailable: "unavailable",
    });
  });

  it("acts on the page only while the run is waiting for the candidate", async () => {
    const page = createStepChoicePage();
    const message = { schema: "application-step-choice-confirm.v1", ref: "c1", option: "No" };
    expect(await page.handle(message)).toEqual({ applied: false });
    const answer = vi.fn(async () => true);
    page.onAnswer(answer);
    expect(await page.handle(message)).toEqual({ applied: true });
    expect(answer).toHaveBeenCalledWith("c1", "No");
    page.onAnswer(undefined);
    expect(await page.handle(message)).toEqual({ applied: false });
    expect(page.handle({ schema: "something-else.v1" })).toBeUndefined();
  });
});
