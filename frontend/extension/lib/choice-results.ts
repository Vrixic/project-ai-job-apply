import type { ResultLine } from "./run-result";
import { answerLine } from "./run-result-view";

/**
 * What AI did with the choice questions the fill left to the candidate (ADR-061), shown in the panel.
 * Standard answers are already chosen on the page and are listed to be checked; a restricted answer
 * is only a proposal, and is used only when the candidate confirms that one. Every question and
 * option here is the employer's own text, so it is set as text, never as markup.
 */
/** One answer that is used only when the candidate presses it. */
export type ChoiceProposal = { ref: string; question: string } & (
  | /** AI's, from the candidate's saved statement on that restricted topic. */
  { option: string; probability: number } /** A fixed rule's, with the reason; no AI. */
  | {
      option: string;
      note: string;
    } /** Nothing to suggest: the candidate picks one of the employer's options. */
  | { options: readonly string[]; note: string }
);

export interface ChoiceResult {
  asked: number;
  /** `saved`: from the candidate's own saved answer to the same question, not decided by AI. */
  applied: ReadonlyArray<{ question: string; option: string; saved?: boolean }>;
  proposals: readonly ChoiceProposal[];
  left: number;
  /** Why the Gateway could not decide: the questions simply stay the candidate's. */
  unavailable?: string;
}

const MAX_LINES = 30;
/** More options than this are shown as one list to pick from, not as buttons. */
const BUTTON_OPTIONS = 6;
const shorten = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, limit - 1)}…` : text;

export function isChoiceResult(value: unknown): value is ChoiceResult {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  const count = (entry: unknown) =>
    typeof entry === "number" && Number.isSafeInteger(entry) && entry >= 0 && entry <= 200;
  const text = (entry: unknown, limit: number) =>
    typeof entry === "string" && entry.length >= 1 && entry.length <= limit;
  return (
    count(record.asked) &&
    count(record.left) &&
    Array.isArray(record.applied) &&
    record.applied.length <= MAX_LINES &&
    record.applied.every(
      (entry) =>
        typeof entry === "object" &&
        entry !== null &&
        text((entry as Record<string, unknown>).question, 1000) &&
        text((entry as Record<string, unknown>).option, 200),
    ) &&
    Array.isArray(record.proposals) &&
    record.proposals.length <= MAX_LINES &&
    record.proposals.every((entry) => {
      const item = entry as Record<string, unknown>;
      return (
        typeof entry === "object" &&
        entry !== null &&
        typeof item.ref === "string" &&
        /^[A-Za-z0-9_-]{1,40}$/u.test(item.ref) &&
        text(item.question, 1000) &&
        (item.note === undefined
          ? text(item.option, 200) &&
            typeof item.probability === "number" &&
            item.probability >= 0 &&
            item.probability <= 1
          : text(item.note, 400) &&
            (item.options === undefined
              ? text(item.option, 200)
              : Array.isArray(item.options) &&
                item.options.length >= 2 &&
                item.options.length <= 300 &&
                item.options.every((option) => text(option, 200))))
      );
    }) &&
    (record.unavailable === undefined || typeof record.unavailable === "string")
  );
}

/** What the candidate answered to the proposals: what is now on the page, and how many are not. */
export interface ChoiceReplies {
  chosen: { question: string; option: string }[];
  declined: number;
}

const inShort = ({ question, option }: { question: string; option: string }) => ({
  // Without the employer's mark for a required question.
  text: shorten(question, 140).replace(/\s*\*$/u, ""),
  answer: shorten(option, 60),
});

const unavailableLine = (reason: string): ResultLine => ({
  kind: "left",
  text: "Choice questions: answer them yourself",
  reason:
    reason === "signin"
      ? "AI could not answer them because you are signed out. Sign in, then press Fill again."
      : "AI answers are not available right now.",
});

/** What happened to the choice questions, one line for each answer and its reason. */
export function choiceLines(result: ChoiceResult, replies?: ChoiceReplies): ResultLine[] {
  if (result.asked === 0) return [];
  if (result.unavailable && result.applied.length === 0 && result.proposals.length === 0)
    return [unavailableLine(result.unavailable)];
  const own = result.left + (replies?.declined ?? 0);
  return [
    ...result.applied.map(
      (entry): ResultLine => ({
        kind: "check",
        ...inShort(entry),
        reason: entry.saved ? "This is your saved answer." : "AI chose it from your Profile.",
      }),
    ),
    ...(replies?.chosen ?? []).map(
      (entry): ResultLine => ({ kind: "check", ...inShort(entry), reason: "You confirmed it." }),
    ),
    ...(own > 0
      ? [
          {
            kind: "left" as const,
            text: `${own} choice ${own === 1 ? "question" : "questions"}: answer ${own === 1 ? "it" : "them"} yourself`,
          },
        ]
      : []),
  ];
}

/** How many answers wait for the candidate, as the status line says it. */
export const needsOk = (count: number) =>
  `${count} ${count === 1 ? "answer needs" : "answers need"} your OK`;

/** What happened to the choice questions in a sentence or two, while a run goes on. */
export function choiceSummary(result: ChoiceResult): string {
  if (result.asked === 0) return "";
  const { applied, proposals, left, unavailable } = result;
  const saved = applied.filter((entry) => entry.saved).length;
  const chosen = applied.length - saved;
  return [
    unavailable && !applied.length && !proposals.length
      ? "AI answers are not available, so the choice questions are yours to answer."
      : "",
    saved
      ? `${saved} ${saved === 1 ? "answer was" : "answers were"} filled from your Profile.`
      : "",
    chosen ? `AI chose ${chosen} ${chosen === 1 ? "answer" : "answers"}.` : "",
    proposals.length ? `${needsOk(proposals.length)} below.` : "",
    left && !unavailable
      ? `${left} choice ${left === 1 ? "question still needs" : "questions still need"} your own answer.`
      : "",
  ]
    .filter(Boolean)
    .map((sentence) => ` ${sentence}`)
    .join("");
}

export interface ChoiceResultsView {
  /** Resolves "done" when every proposal is answered, "cancelled" if the view is closed first. */
  settled: Promise<"done" | "cancelled">;
  /** The result of the run lists the chosen answers now, so they are not listed here as well. */
  listed(): void;
  dispose(): void;
}

export function showChoiceResults(
  after: HTMLElement,
  result: ChoiceResult,
  /**
   * Resolves true when the answer is now chosen on the page, "not_saved" when it is but could not
   * also be kept in the Profile. `option` is the one pressed when none was suggested.
   */
  confirm: (ref: string, accept: boolean, option?: string) => Promise<boolean | "not_saved">,
): ChoiceResultsView {
  const doc = after.ownerDocument;
  const box = doc.createElement("div");
  box.dataset.choiceResults = "";
  box.setAttribute("role", "group");
  box.setAttribute("aria-label", "Suggested answers");
  let finish: (outcome: "done" | "cancelled") => void = () => undefined;
  const settled = new Promise<"done" | "cancelled">((resolve) => {
    finish = resolve;
  });
  const waiting = result.proposals.map((proposal) => {
    const row = doc.createElement("div");
    row.dataset.choiceProposal = proposal.ref;
    row.tabIndex = -1;
    // Long answers get a line each; Yes and No share one.
    if ("options" in proposal && proposal.options.some((option) => option.length > 16))
      row.dataset.choiceLong = "";
    const { text: asked } = inShort({ question: proposal.question, option: "" });
    const question = doc.createElement("p");
    question.className = "choice-question";
    question.textContent = asked;
    const text = doc.createElement("p");
    if ("note" in proposal) text.textContent = proposal.note;
    else {
      const option = doc.createElement("strong");
      option.textContent = shorten(proposal.option, 60);
      text.append("AI matched this to your saved answer: ", option, ". Use it here?");
    }
    const long = "options" in proposal && proposal.options.length > BUTTON_OPTIONS;
    const picks = "options" in proposal && !long ? proposal.options : [undefined];
    const list = long ? doc.createElement("select") : undefined;
    if (list && "options" in proposal) {
      list.setAttribute("aria-label", asked);
      list.add(new Option("Choose an answer", ""));
      for (const option of proposal.options) list.add(new Option(option, option));
    }
    const uses = picks.map((option) => {
      const use = doc.createElement("button");
      use.type = "button";
      use.dataset.choiceUse = proposal.ref;
      // Options with nothing suggested look alike: none is the panel's pick.
      if (option !== undefined) use.className = "secondary";
      use.textContent =
        option !== undefined
          ? shorten(option, 200)
          : "option" in proposal
            ? `Use ${shorten(proposal.option, 60)}`
            : "Use this answer";
      use.addEventListener("click", () => {
        if (!list) return void answer(true, option);
        if (list.value === "") return list.focus();
        void answer(true, list.value);
      });
      return use;
    });
    const skip = doc.createElement("button");
    skip.type = "button";
    skip.dataset.choiceSkip = proposal.ref;
    skip.className = "secondary";
    skip.textContent = "I will answer it myself";
    row.append(question, text, ...(list ? [list] : []), ...uses, skip);
    const answer = async (accept: boolean, option?: string) => {
      for (const use of uses) use.disabled = true;
      skip.disabled = true;
      if (list) list.disabled = true;
      let applied: boolean | "not_saved" = false;
      try {
        applied = await (option === undefined
          ? confirm(proposal.ref, accept)
          : confirm(proposal.ref, accept, option));
      } catch {
        applied = false;
      }
      const done = doc.createElement("p");
      done.textContent = !accept
        ? "Left to you."
        : applied === "not_saved"
          ? "Chosen on the page: check it. It could not be saved for next time."
          : applied
            ? "Chosen on the page: check it."
            : "It could not be chosen: answer it yourself on the page.";
      const focused = row.contains(doc.activeElement) || doc.activeElement === doc.body;
      row.replaceChildren(question, done);
      // One question at a time: the next one takes the place of the one just answered.
      const next = waiting[waiting.indexOf(row) + 1];
      if (!next) return finish("done");
      row.after(next);
      if (focused) next.focus({ preventScroll: true });
    };
    skip.addEventListener("click", () => void answer(false));
    return row;
  });
  if (waiting[0]) box.append(waiting[0]);
  else finish("done");

  const applied = doc.createElement("section");
  if (result.applied.length) {
    const heading = doc.createElement("p");
    heading.textContent = "Chosen for you, check on the page";
    const list = doc.createElement("ul");
    for (const entry of result.applied) {
      const item = doc.createElement("li");
      item.dataset.choiceApplied = "";
      const { text, answer } = inShort(entry);
      answerLine(item, text, `${answer}${entry.saved ? " (your saved answer)" : ""}`);
      list.append(item);
    }
    applied.append(heading, list);
    box.append(applied);
  }

  after.insertAdjacentElement("afterend", box);
  return {
    settled,
    listed: () => applied.remove(),
    dispose: () => {
      box.remove();
      finish("cancelled");
    },
  };
}
