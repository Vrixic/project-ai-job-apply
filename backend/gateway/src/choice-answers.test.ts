import { type ChoiceOutcome, JevUnavailableError } from "@ai-job-apply/ai-sdk";
import {
  ApplicationJobUnavailableError,
  ChoiceAnswerLimitError,
  ChoiceAnswersUnavailableError,
} from "@ai-job-apply/applications-service";
import type { GraphFact } from "@ai-job-apply/domain";
import { describe, expect, it, vi } from "vitest";
import {
  classifyChoiceQuestion,
  createChoiceAnswers,
  defaultChoiceThresholds,
} from "./choice-answers.js";
import { memoryNarrativeLimiter } from "./narrative-answers.js";

const SPONSORSHIP_PROFILE_QUESTION =
  "Will you now or in the future require visa sponsorship to work in the United States?";
const NOW = new Date("2026-11-18T12:00:00.000Z");
const OWNER = "00000000-0000-7000-8000-000000000001";
const APPLICATION = "00000000-0000-7000-8000-000000000002";
const JOB = "00000000-0000-7000-8000-000000000003";

const fact = (id: string, overrides: Partial<GraphFact> = {}): GraphFact => ({
  id,
  kind: "employment",
  key: "current_title",
  value: "Brand Designer",
  verification: "confirmed",
  sensitivity: "standard",
  source: { type: "user", reference: "direct-entry" },
  version: 1,
  ...overrides,
});

const job = {
  status: "active",
  title: "Designer",
  company: { name: "Acme" },
  description: "Design things.",
  expiresAt: new Date(NOW.getTime() + 86_400_000),
};

const inOffice = {
  ref: "office",
  question:
    "This is an in-person role. Are you willing to work in our San Francisco or NYC office?",
  options: ["Yes", "No"],
};
const sponsorship = {
  ref: "visa",
  question: "Will you now or in the future require visa sponsorship?",
  options: ["No", "Yes, H1B Transfer", "Yes, Other"],
};

function setup(
  options: {
    enabled?: boolean;
    statement?: string;
    job?: unknown;
    /** Replaces the name facts; an empty list is a candidate whose name is not known. */
    facts?: GraphFact[];
    saved?: Array<{ question: string; answer: string }>;
    decide?: (input: {
      questions: readonly { ref: string; question: string; options: readonly string[] }[];
      context: { text: string };
    }) => ChoiceOutcome[];
  } = {},
) {
  const decide = vi.fn(async (input: Parameters<NonNullable<typeof options.decide>>[0]) => {
    if (options.decide) return options.decide(input);
    return input.questions.map(
      (question): ChoiceOutcome => ({
        ref: question.ref,
        status: "decided",
        option: "No",
        probability: 0.95,
        confidence: 0.9,
      }),
    );
  });
  // The statement is the candidate's chosen answer to the Profile's sponsorship question.
  const savedAnswers = [
    { question: "Notice period?", answer: "2 weeks" },
    ...(options.saved ?? []),
    ...(options.statement === undefined
      ? []
      : [{ question: SPONSORSHIP_PROFILE_QUESTION, answer: options.statement }]),
  ];
  const report = vi.fn();
  const answers = createChoiceAnswers({
    report,
    // biome-ignore lint/suspicious/noExplicitAny: a minimal catalog double
    catalog: { getActiveJob: vi.fn(async () => options.job ?? job) } as any,
    profile: {
      listGroundingFacts: async () => [
        fact("f1"),
        fact("f2", { kind: "identity", key: "email", value: "mason@example.test" }),
        ...(options.facts ?? [
          fact("f3", { kind: "identity", key: "legal_name.first", value: "Mason" }),
          fact("f4", { kind: "identity", key: "legal_name.last", value: "Okafor" }),
        ]),
      ],
      getPreferences: async () => ({ workModes: ["remote"], locations: ["New York"] }),
      listApplicationAnswers: async () => savedAnswers,
    },
    // biome-ignore lint/suspicious/noExplicitAny: the decider is the seam under test
    decider: { decide } as any,
    enabled: () => options.enabled ?? true,
    limiter: memoryNarrativeLimiter({ perMinute: 1, perDay: 5, clock: () => NOW.getTime() }),
    thresholds: defaultChoiceThresholds,
    clock: () => NOW,
  });
  return { answers, decide, report };
}
const ask = (answers: ReturnType<typeof setup>["answers"], ...questions: (typeof inOffice)[]) =>
  answers.decide({
    ownerUserId: OWNER,
    applicationId: APPLICATION,
    canonicalJobId: JOB,
    request: { questions },
  });

describe("classifyChoiceQuestion", () => {
  it("treats work authorization, sponsorship, demographics and attestations as restricted", () => {
    expect(classifyChoiceQuestion(sponsorship)).toMatchObject({
      restricted: true,
      fieldKey: "authorization.sponsorship_required",
    });
    expect(
      classifyChoiceQuestion({
        ref: "g",
        question: "What is your gender?",
        options: ["Male", "Female", "Decline"],
      }),
    ).toMatchObject({ restricted: true, fieldKey: "demographic.gender" });
    // A sensitive wording the mapping does not know is restricted with no topic to ground it.
    expect(
      classifyChoiceQuestion({
        ref: "r",
        question: "Do you have any religious obligations?",
        options: ["Yes", "No"],
      }),
    ).toEqual({ restricted: true });
  });

  it("treats an ordinary choice as standard", () => {
    expect(classifyChoiceQuestion(inOffice)).toEqual({ restricted: false });
  });
});

describe("createChoiceAnswers", () => {
  it("decides standard questions in one call over work history and preferences, never contact details", async () => {
    const { answers, decide } = setup();
    const result = await ask(answers, inOffice);
    expect(result.answers).toEqual([
      {
        ref: "office",
        status: "decided",
        option: "No",
        probability: 0.95,
        confidence: 0.9,
        category: "standard",
      },
    ]);
    expect(decide).toHaveBeenCalledTimes(1);
    const context = decide.mock.calls[0]?.[0].context.text ?? "";
    expect(context).toContain("Brand Designer");
    expect(context).toContain("remote");
    expect(context).toContain("2 weeks");
    expect(context).not.toContain("mason@example.test");
  });

  it("replaces the candidate's own details and anything shaped like an identifier before the provider sees the text", async () => {
    const { answers, decide } = setup({
      facts: [
        fact("f3", { kind: "identity", key: "legal_name.first", value: "Mason" }),
        fact("f4", { kind: "identity", key: "legal_name.last", value: "Okafor" }),
        fact("f5", { kind: "identity", key: "phone", value: "+1 415 555 0134" }),
        fact("f6", {
          key: "summary",
          value:
            "Mason Okafor led the rebrand; reach me at mason@example.test or 415-555-0134, github.com/masonokafor",
        }),
      ],
      job: {
        ...job,
        description:
          "Design things. Questions to recruiter@acme.example or https://acme.example/jobs.",
      },
    });
    await ask(answers, inOffice);
    const context = decide.mock.calls[0]?.[0].context.text ?? "";
    expect(context).toContain("led the rebrand");
    for (const leaked of [
      "Mason",
      "Okafor",
      "example.test",
      "555",
      "masonokafor",
      "recruiter@",
      "acme.example",
    ])
      expect(context).not.toContain(leaked);
  });

  it("sends nothing when the candidate's name is not known, because it could not be recognized", async () => {
    const { answers, decide } = setup({ facts: [] });
    await expect(ask(answers, inOffice)).rejects.toBeInstanceOf(ChoiceAnswersUnavailableError);
    expect(decide).not.toHaveBeenCalled();
  });

  /** Everything handed to the provider client: context, questions and options, of every call. */
  const sentText = (decide: ReturnType<typeof setup>["decide"]) =>
    JSON.stringify(decide.mock.calls);

  it("removes the candidate's details from the employer's question and options, and answers with the employer's own option", async () => {
    const own = "mason_okafor resume: Mason Okafor.pdf";
    const { answers, decide } = setup({
      decide: (input) =>
        input.questions.map((question) => ({
          ref: question.ref,
          status: "decided",
          option: question.options[0] ?? "",
          probability: 0.95,
          confidence: 0.9,
        })),
    });
    const result = await ask(answers, {
      ref: "file",
      question:
        "Mason Okafor (mason@example.test), which resume may we use? https://acme.example/x",
      options: [own, "Another one"],
    });
    expect(result.answers[0]).toMatchObject({ status: "decided", option: own });
    for (const leaked of ["Mason", "Okafor", "example.test", "acme.example"])
      expect(sentText(decide)).not.toContain(leaked);
    expect(sentText(decide)).toContain("which resume may we use?");
  });

  it("leaves a question that still holds an identifier to the candidate and decides the others", async () => {
    const { answers, decide } = setup({
      facts: [
        fact("f3", { kind: "identity", key: "legal_name.first", value: "Mason" }),
        fact("f4", { kind: "identity", key: "phone", value: "+1 415 555 0134" }),
      ],
    });
    const result = await ask(answers, inOffice, {
      ref: "text",
      question: "May we text 415, then 555, then 0134?",
      options: ["Yes", "No"],
    });
    expect(result.answers.map((answer) => [answer.ref, answer.status])).toEqual([
      ["office", "decided"],
      ["text", "left_to_candidate"],
    ]);
    expect(sentText(decide)).not.toContain("May we text");
  });

  it("names neither the candidate nor the employer nor the role in a sensitive question", async () => {
    const { answers, decide } = setup({
      statement: "No",
      job: { ...job, title: "Senior Designer", company: { name: "Acme, Inc." } },
    });
    await ask(answers, {
      ref: "visa",
      question:
        "Mason, will you require visa sponsorship to work at Acme (ACME, INC.) as a Senior Designer?",
      options: ["No", "Yes, Acme must sponsor me"],
    });
    expect(decide).toHaveBeenCalledTimes(1);
    for (const leaked of ["Mason", "Acme", "ACME", "Senior Designer"])
      expect(sentText(decide)).not.toContain(leaked);
    expect(sentText(decide)).toContain("will you require visa sponsorship to work at the company");
  });

  it("sends no sensitive question either when the candidate's name is not known", async () => {
    const { answers, decide } = setup({ statement: "No", facts: [] });
    await expect(ask(answers, sponsorship)).rejects.toBeInstanceOf(ChoiceAnswersUnavailableError);
    expect(decide).not.toHaveBeenCalled();
  });

  it("leaves out saved answers that are personal details, whatever their shape", async () => {
    const { answers, decide } = setup({
      saved: [
        { question: "Preferred name", answer: "Mase" },
        { question: "What should we call you?", answer: "Macey" },
        { question: "Emergency contact", answer: "Jane Smith" },
        { question: "Who referred you?", answer: "Priya Patel" },
        { question: "Mailing address", answer: "77 Birch Avenue" },
        { question: "ZIP code", answer: "10001" },
        { question: "Driver's license number", answer: "D1234567" },
        { question: "Previous employee ID", answer: "448812" },
        { question: "Do you have a driver's license?", answer: "Yes" },
        { question: "Which design tools do you use?", answer: "Figma" },
      ],
    });
    await ask(answers, inOffice);
    for (const leaked of [
      "Mase",
      "Macey",
      "Jane Smith",
      "Priya Patel",
      "Birch",
      "10001",
      "D1234567",
      "448812",
    ])
      expect(sentText(decide)).not.toContain(leaked);
    expect(sentText(decide)).toContain("Figma");
    expect(sentText(decide)).toContain("driver's license");
  });

  it("finds the street address however its ending is written", async () => {
    const { answers, decide } = setup({
      facts: [
        fact("f3", { kind: "identity", key: "legal_name.first", value: "Mason" }),
        fact("f4", {
          kind: "identity",
          key: "address.line1",
          value: "1420 Maple Street, Apt 4",
        }),
        fact("f5", { key: "summary", value: "Studio at 1420 Maple St and 1420 Maple Street" }),
      ],
    });
    await ask(answers, inOffice);
    expect(sentText(decide)).toContain("Studio at");
    expect(sentText(decide)).not.toContain("Maple");
  });

  it("reports what a request left out as counts by type, never as text", async () => {
    const { answers, report } = setup({
      statement: "No",
      saved: [
        { question: "Preferred name", answer: "Mase" },
        { question: "How should we write to you?", answer: "To mason@example.test, Okafor" },
      ],
    });
    await ask(answers, inOffice, { ...sponsorship, question: `Okafor, ${sponsorship.question}` });
    expect(report.mock.calls.map(([entry]) => entry)).toEqual([
      {
        event: "choice_answers_sent",
        request: "standard",
        questions: 1,
        removed: { EMAIL: 1, NAME: 1 },
        savedAnswersLeftOut: 1,
        finalCheck: "passed",
      },
      {
        event: "choice_answers_sent",
        request: "restricted",
        questions: 1,
        removed: { NAME: 1 },
        savedAnswersLeftOut: 0,
        finalCheck: "passed",
      },
    ]);
  });

  it("reports nothing when nothing is sent", async () => {
    const { answers, report } = setup({ facts: [] });
    await expect(ask(answers, inOffice)).rejects.toBeInstanceOf(ChoiceAnswersUnavailableError);
    expect(report).not.toHaveBeenCalled();
  });

  it("still decides when the candidate's name is also the company or the city", async () => {
    const { answers, decide } = setup({
      facts: [
        fact("f3", { kind: "identity", key: "legal_name.first", value: "Austin" }),
        fact("f4", { kind: "identity", key: "legal_name.last", value: "Morgan" }),
      ],
      job: { ...job, company: { name: "Morgan Labs" }, locations: ["Austin, TX"] },
    });
    expect((await ask(answers, inOffice)).answers[0]).toMatchObject({ status: "decided" });
    expect(sentText(decide)).not.toMatch(/Austin|Morgan/u);
  });

  it("decides a restricted question only from the candidate's own saved statement, in its own call", async () => {
    const { answers, decide } = setup({ statement: "No" });
    const result = await ask(answers, inOffice, sponsorship);
    expect(
      result.answers.map((answer) => [answer.ref, answer.status === "decided" && answer.category]),
    ).toEqual([
      ["office", "standard"],
      ["visa", "restricted"],
    ]);
    expect(decide).toHaveBeenCalledTimes(2);
    const restrictedContext = decide.mock.calls[1]?.[0].context.text ?? "";
    expect(restrictedContext).toContain('"No"');
    expect(restrictedContext).not.toContain("Brand Designer");
    // Nothing that names the job: the two requests cannot be matched by it.
    expect(restrictedContext).not.toContain("Designer");
    expect(restrictedContext).not.toContain("Acme");
    // The restricted answer is used only for its own topic.
    expect(decide.mock.calls[0]?.[0].context.text ?? "").not.toContain("visa sponsorship");
    expect(restrictedContext).not.toContain("remote");
  });

  it("leaves a restricted question to the candidate, and sends nothing, when there is no saved statement", async () => {
    const { answers, decide } = setup();
    const result = await ask(answers, sponsorship);
    expect(result.answers).toEqual([
      { ref: "visa", status: "left_to_candidate", reason: "no_evidence" },
    ]);
    expect(decide).not.toHaveBeenCalled();
  });

  it("treats an answer that is not one of the question's choices as no statement", async () => {
    const { answers, decide } = setup({ statement: "It depends" });
    const result = await ask(answers, sponsorship);
    expect(result.answers[0]).toMatchObject({ status: "left_to_candidate" });
    expect(decide).not.toHaveBeenCalled();
  });

  it("passes through what the provider left to the candidate", async () => {
    const { answers } = setup({
      decide: (input) =>
        input.questions.map((question) => ({
          ref: question.ref,
          status: "left_to_candidate",
          reason: "low_confidence",
        })),
    });
    expect((await ask(answers, inOffice)).answers).toEqual([
      { ref: "office", status: "left_to_candidate", reason: "low_confidence" },
    ]);
  });

  it("is unavailable when dark or when the provider fails, and limits a runaway client", async () => {
    await expect(ask(setup({ enabled: false }).answers, inOffice)).rejects.toBeInstanceOf(
      ChoiceAnswersUnavailableError,
    );
    const failing = setup({
      decide: () => {
        throw new JevUnavailableError();
      },
    });
    await expect(ask(failing.answers, inOffice)).rejects.toBeInstanceOf(
      ChoiceAnswersUnavailableError,
    );
    // The failed call used the one request this window allows.
    await expect(ask(failing.answers, inOffice)).rejects.toBeInstanceOf(ChoiceAnswerLimitError);
  });

  it("refuses an application whose job is no longer open", async () => {
    const { answers, decide } = setup({ job: { ...job, status: "expired" } });
    await expect(ask(answers, inOffice)).rejects.toBeInstanceOf(ApplicationJobUnavailableError);
    expect(decide).not.toHaveBeenCalled();
  });
});
