import type { ResultLine } from "./run-result";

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

/**
 * What happened to the choice questions, one line for each thing. Once the candidate has answered
 * every proposal, `confirmed` says how many were chosen on the page.
 */
export function choiceLines(
  result: ChoiceResult,
  confirmed?: { chosen: number; declined: number },
): ResultLine[] {
  if (result.asked === 0) return [];
  if (result.unavailable && result.applied.length === 0 && result.proposals.length === 0)
    return [
      {
        kind: "left",
        text:
          result.unavailable === "signin"
            ? "AI could not answer the choice questions: sign in to the extension and press Fill again."
            : "AI answers for the choice questions are not available right now, so they are yours to answer.",
      },
    ];
  const lines: ResultLine[] = [];
  const saved = result.applied.filter((entry) => entry.saved).length;
  const chosen = result.applied.length - saved;
  if (saved)
    lines.push({
      kind: "check",
      text: `${saved} ${saved === 1 ? "answer was" : "answers were"} filled from your Profile.`,
    });
  if (chosen)
    lines.push({
      kind: "check",
      text: `AI chose ${chosen} ${chosen === 1 ? "answer" : "answers"}: check ${chosen === 1 ? "it" : "them"} on the page and change any that is wrong.`,
    });
  if (confirmed?.chosen)
    lines.push({
      kind: "check",
      text: `${confirmed.chosen} ${confirmed.chosen === 1 ? "answer" : "answers"} you confirmed ${confirmed.chosen === 1 ? "is" : "are"} on the page.`,
    });
  if (result.proposals.length && !confirmed)
    lines.push({
      kind: "left",
      text: `${result.proposals.length} ${result.proposals.length === 1 ? "answer waits" : "answers wait"} for your confirmation below.`,
    });
  const own = result.left + (confirmed?.declined ?? 0);
  if (own > 0)
    lines.push({
      kind: "left",
      text: `${own} choice ${own === 1 ? "question still needs" : "questions still need"} your own answer.`,
    });
  return lines;
}

/** The same as one sentence, for the status line while a run goes on. */
export function choiceSummary(
  result: ChoiceResult,
  confirmed?: { chosen: number; declined: number },
): string {
  return choiceLines(result, confirmed)
    .map(({ text }) => ` ${text}`)
    .join("");
}

export interface ChoiceResultsView {
  /** Resolves "done" when every proposal is answered, "cancelled" if the view is closed first. */
  settled: Promise<"done" | "cancelled">;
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
  let open = result.proposals.length;
  let finish: (outcome: "done" | "cancelled") => void = () => undefined;
  const settled = new Promise<"done" | "cancelled">((resolve) => {
    finish = resolve;
  });
  if (open === 0) finish("done");

  if (result.applied.length) {
    const heading = doc.createElement("p");
    heading.textContent = result.applied.every((entry) => entry.saved)
      ? "From your saved answers (check them on the page):"
      : "Chosen by AI (check them on the page):";
    const list = doc.createElement("ul");
    for (const entry of result.applied) {
      const item = doc.createElement("li");
      item.dataset.choiceApplied = "";
      item.textContent = `${shorten(entry.question, 140)}: ${shorten(entry.option, 60)}${
        entry.saved ? " (your saved answer)" : ""
      }`;
      list.append(item);
    }
    box.append(heading, list);
  }

  for (const proposal of result.proposals) {
    const row = doc.createElement("div");
    row.dataset.choiceProposal = proposal.ref;
    // Long answers get a line each; Yes and No share one.
    if ("options" in proposal && proposal.options.some((option) => option.length > 16))
      row.dataset.choiceLong = "";
    const text = doc.createElement("p");
    const asked = shorten(proposal.question, 140);
    const heading: HTMLElement[] = [];
    if ("note" in proposal) {
      const question = doc.createElement("p");
      question.className = "choice-question";
      // Without the employer's mark for a required question.
      question.textContent = asked.replace(/\s*\*$/u, "");
      heading.push(question);
      text.textContent = proposal.note;
    } else
      text.textContent = `Restricted question: ${asked} AI suggests "${shorten(proposal.option, 60)}" (${Math.round(proposal.probability * 100)}% sure, from your own saved statement). Nothing is chosen until you confirm.`;
    const long = "options" in proposal && proposal.options.length > BUTTON_OPTIONS;
    const picks = "options" in proposal && !long ? proposal.options : [undefined];
    const list = long ? doc.createElement("select") : undefined;
    if (list && "options" in proposal) {
      list.setAttribute("aria-label", asked.replace(/\s*\*$/u, ""));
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
          : "note" in proposal && "option" in proposal
            ? `Use "${shorten(proposal.option, 60)}"`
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
    row.append(...heading, text, ...(list ? [list] : []), ...uses, skip);
    const settle = (message: string) => {
      row.replaceChildren(...heading);
      const done = doc.createElement("p");
      done.textContent = message;
      row.append(done);
    };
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
      open -= 1;
      if (open <= 0) finish("done");
      settle(
        !accept
          ? "Left to you."
          : applied === "not_saved"
            ? "Chosen on the page: check it. It could not be saved for next time."
            : applied
              ? "Chosen on the page: check it."
              : "It could not be chosen: answer it yourself on the page.",
      );
    };
    skip.addEventListener("click", () => void answer(false));
    box.append(row);
  }

  after.insertAdjacentElement("afterend", box);
  return {
    settled,
    dispose: () => {
      box.remove();
      finish("cancelled");
    },
  };
}
