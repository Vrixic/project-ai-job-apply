import { describe, expect, it } from "vitest";
import {
  isMessagesQuestion,
  MESSAGES_QUESTION,
  splitOpenQuestions,
  withSavedAnswers,
} from "../lib/open-question-suggestions";
import { type SavedAnswer, savableQuestion } from "../lib/saved-answers";

const YES_NO = ["Yes", "No"];
const open = (question: string, options = YES_NO) => ({ ref: "f1", question, options });
const field = (fieldKey: string, value: string | boolean | string[]) => ({
  fieldKey,
  value,
  needsUserAction: false,
});
const history = (...companies: string[]) =>
  companies.map((company, index) => field(`history.work.${index + 1}.company`, company));
const saved = (question: string, answer: string): SavedAnswer => ({
  id: "00000000-0000-7000-8000-000000000001",
  version: 1,
  question,
  answer,
});

describe("have you worked here", () => {
  const ask = (question: string, companies: string[], company = "Stripe, Inc.") =>
    splitOpenQuestions([open(question)], { fields: history(...companies), company });
  const STRIPE = "Have you ever been employed by Stripe or a Stripe affiliate?";

  it("suggests the answer the work history gives, and never asks AI too", () => {
    const no = ask(STRIPE, ["Example Labs"]);
    expect(no.suggest).toMatchObject([{ ref: "f1", option: "No" }]);
    expect(no.ask).toEqual([]);
    expect(ask(STRIPE, ["Example Labs", "Stripe"]).suggest).toMatchObject([{ option: "Yes" }]);
    expect(ask("Have you previously worked for us?", ["Example Labs"]).suggest).toMatchObject([
      { option: "No" },
    ]);
  });
  it.each([
    ["no work history is saved", STRIPE, []],
    ["the name is only part of an employer's", STRIPE, ["Stripe Payments Europe"]],
    ["the history may be cut off", STRIPE, Array.from({ length: 10 }, (_, i) => `Company ${i}`)],
    ["it names no employer", "Have you ever been employed by a bank?", ["Example Labs"]],
    ["it asks about another person", "Do you know anyone who worked for Stripe?", ["Example Labs"]],
    [
      "it asks about other work too",
      "Have you ever worked for Stripe as an employee or contractor?",
      ["Example Labs"],
    ],
    ["a past job does not say it is current", "Are you currently employed by Stripe?", ["Stripe"]],
  ])("suggests nothing when %s", (_name, question, companies) => {
    expect(ask(question, companies).suggest).toEqual([]);
  });
});

describe("sponsorship for a job in more than one country", () => {
  const ask = (question: string, locations: string[], answer: boolean | undefined = false) =>
    splitOpenQuestions([open(question)], {
      fields: [
        ...(answer === undefined ? [] : [field("authorization.sponsorship_required", answer)]),
        field("job.locations", locations),
      ],
      company: "Stripe",
    });
  const STRIPE = "Will you require Stripe to sponsor you for a work permit now or in the future?";
  const BOTH = ["San Francisco, CA", "Toronto, Canada"];

  it("suggests the saved United States answer, with the reason, and keeps it from AI", () => {
    const { ask: toAi, suggest } = ask(STRIPE, BOTH);
    expect(suggest).toMatchObject([{ option: "No" }]);
    expect(suggest[0]?.note).toContain("United States");
    expect(toAi).toEqual([]);
    expect(ask(STRIPE, BOTH, true).suggest).toMatchObject([{ option: "Yes" }]);
    for (const places of [
      ["San Francisco, CA; Toronto, ON"],
      ["Toronto, Atlanta, Chicago, New York, Seattle, South San Francisco HQ"],
      ["Chicago, Toronto"],
    ])
      expect(ask(STRIPE, places).suggest).toHaveLength(1);
  });
  it.each([
    ["the question names another country", "Will you need sponsorship to work in Canada?", BOTH],
    ["no place is in the United States", STRIPE, ["Toronto, Canada", "Dublin, Ireland"]],
    ["the place may not be the United States", STRIPE, ["Austin, Ireland"]],
    ["the wording is turned around", "Can you work without sponsorship?", BOTH],
  ])("suggests nothing, and asks no AI, when %s", (_name, question, locations) => {
    expect(ask(question, locations)).toEqual({ ask: [], suggest: [] });
  });
  it("suggests nothing without a saved answer", () => {
    const { suggest } = splitOpenQuestions([open(STRIPE)], {
      fields: [field("job.locations", BOTH)],
      company: "Stripe",
    });
    expect(suggest).toEqual([]);
  });
});

describe("messages from employers", () => {
  const WHATSAPP = "Do you opt-in to receive WhatsApp messages from Stripe Recruiting?";
  const { suggest } = splitOpenQuestions([open(WHATSAPP)], { fields: [], company: "Stripe" });

  it("asks once, then suggests that choice for any employer", () => {
    expect(suggest[0]).toMatchObject({ options: YES_NO, remember: true });
    expect(suggest[0]?.option).toBeUndefined();
    expect(withSavedAnswers(suggest, [])).toEqual(suggest);
    const [known] = withSavedAnswers(suggest, [saved(MESSAGES_QUESTION, "No")]);
    expect(known).toMatchObject({ option: "No" });
    expect(known?.remember).toBeUndefined();
  });
  it("is stored under a question the Profile accepts", () => {
    expect(savableQuestion(MESSAGES_QUESTION)).toBe(true);
  });
  it.each([
    "Do you agree to receive marketing text messages?",
    "Do you want to opt-out of text messages?",
    "Do you accept the terms of our SMS program?",
    "Have you used WhatsApp?",
  ])("does not take %s for it", (question) => {
    expect(isMessagesQuestion(open(question))).toBe(false);
  });
});

it("leaves every other question to AI, and prefers a saved answer to the same question", () => {
  const other = open("Are you willing to travel?");
  expect(splitOpenQuestions([other], { fields: [], company: "Stripe" })).toEqual({
    ask: [other],
    suggest: [],
  });
  const question = "Have you ever been employed by Stripe?";
  const { suggest } = splitOpenQuestions([open(question)], {
    fields: history("Example Labs"),
    company: "Stripe",
  });
  expect(withSavedAnswers(suggest, [saved(question, "Yes")])).toMatchObject([{ option: "Yes" }]);
});
