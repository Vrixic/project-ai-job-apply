import { compareQuestions } from "@ai-job-apply/domain/application-answer";
import type { AnswerOffer, AnswerToSave } from "./saved-answers";

export interface AnswerOfferView {
  add(offers: readonly AnswerOffer[]): void;
  dispose(): void;
}

/**
 * Asks whether the answers the candidate just gave are kept for the next application. Each can be
 * left out, a similar stored question is shown next to it, and nothing is saved before the press.
 * Every question and answer is set as text only.
 */
export function showAnswerOffer(
  after: HTMLElement,
  save: (answers: AnswerToSave[]) => Promise<number>,
  onClose: () => void,
): AnswerOfferView {
  const doc = after.ownerDocument;
  const box = doc.createElement("section");
  box.className = "answer-offer";
  box.dataset.answerOffer = "";
  box.setAttribute("aria-label", "Save your answers");
  const heading = doc.createElement("h3");
  heading.textContent = "Save your answers for next time?";
  const about = doc.createElement("p");
  about.textContent =
    "ApplyDash fills these in when another employer asks the same question. You can change them in your Profile under Application answers.";
  const list = doc.createElement("ul");
  const buttons = doc.createElement("div");
  buttons.className = "answer-offer-actions";
  const yes = doc.createElement("button");
  yes.type = "button";
  yes.dataset.answerSave = "";
  const no = doc.createElement("button");
  no.type = "button";
  no.className = "secondary";
  no.dataset.answerSkip = "";
  no.textContent = "Not now";
  buttons.append(yes, no);
  const note = doc.createElement("p");
  note.setAttribute("role", "status");
  box.append(heading, about, list, buttons, note);
  after.insertAdjacentElement("afterend", box);

  const rows = new Map<string, () => AnswerToSave | undefined>();
  let busy = false;
  const count = () => {
    const chosen = [...rows.values()].filter((row) => row()).length;
    yes.disabled = busy || chosen === 0;
    yes.textContent = chosen === 1 ? "Save 1 answer" : `Save ${chosen} answers`;
  };
  const line = (content: string, name = "") => {
    const element = doc.createElement("span");
    element.textContent = content;
    if (name) element.className = name;
    return element;
  };

  function row(offer: AnswerOffer) {
    const item = doc.createElement("li");
    const label = doc.createElement("label");
    const keep = doc.createElement("input");
    keep.type = "checkbox";
    const { similar } = offer;
    // The stored answer to a similar question already says this: leaving it out is the default.
    keep.checked = !(similar && similar.answer.toLowerCase() === offer.answer.toLowerCase());
    keep.addEventListener("change", count);
    const words = doc.createElement("span");
    words.append(line(offer.question), line(`Your answer: ${offer.answer}`, "answer-offer-answer"));
    if (offer.updates)
      words.append(line(`Replaces your saved answer: ${offer.updates}`, "answer-offer-note"));
    label.append(keep, words);
    item.append(label);
    let over: HTMLInputElement | undefined;
    if (similar) {
      const same = doc.createElement("label");
      same.className = "answer-offer-similar";
      over = doc.createElement("input");
      over.type = "checkbox";
      over.dataset.answerReplace = "";
      same.append(
        over,
        line(
          `Looks like a question you saved: "${similar.question}" (${similar.answer}). Replace it instead of keeping both.`,
        ),
      );
      const replace = over;
      over.addEventListener("change", () => {
        if (replace.checked) keep.checked = true;
        count();
      });
      item.append(same);
    }
    list.append(item);
    rows.set(offer.question, () =>
      keep.checked
        ? {
            question: offer.question,
            answer: offer.answer,
            ...(over?.checked && similar ? { replaces: similar.id } : {}),
          }
        : undefined,
    );
    return item;
  }
  const items = new Map<string, HTMLElement>();
  const close = () => {
    box.remove();
    onClose();
  };
  no.addEventListener("click", close);
  yes.addEventListener("click", () => {
    const chosen = [...rows.values()].flatMap((read) => read() ?? []);
    if (busy || !chosen.length) return;
    busy = true;
    count();
    note.textContent = "Saving…";
    void save(chosen)
      .catch(() => 0)
      .then((saved) => {
        busy = false;
        if (saved < chosen.length) {
          note.textContent = saved
            ? `${saved} of ${chosen.length} saved. Press Save to try the rest again.`
            : "Could not save. Check that you are signed in, then try again.";
          count();
          return;
        }
        rows.clear();
        items.clear();
        list.replaceChildren();
        about.remove();
        buttons.remove();
        heading.textContent = saved === 1 ? "1 answer saved" : `${saved} answers saved`;
        note.textContent = "Find them in your Profile under Application answers.";
        // Answers from a later page open a new offer.
        onClose();
      });
  });
  count();
  return {
    add(offers) {
      for (const offer of offers) {
        // The same question from a later page replaces its row.
        for (const [question, item] of items)
          if (compareQuestions(question, offer.question) === "same") {
            item.remove();
            items.delete(question);
            rows.delete(question);
          }
        items.set(offer.question, row(offer));
      }
      count();
    },
    dispose: () => box.remove(),
  };
}
