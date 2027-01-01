import type { ResultLine } from "./run-result";

export interface LeftQuestion {
  label: string;
  /** Scrolls the employer page to it; whether it was found. Absent: it is only named. */
  show?: () => Promise<boolean>;
  optional?: boolean;
}

/** A short line with the answer that was given beside it. Both are set as text. */
export function answerLine(entry: HTMLElement, text: string, answer: string) {
  const name = entry.ownerDocument.createElement("span");
  name.textContent = text;
  const given = entry.ownerDocument.createElement("strong");
  given.textContent = answer;
  entry.className = "answer-line";
  entry.append(name, " ", given);
}

/**
 * The two lists under a finished run: what is left for the candidate, and what to check. Every line
 * is set as text, short, with its reason behind a press. Returns how many entries each list has, for
 * the line that is read out.
 */
export function showRunResult(
  box: HTMLElement,
  lines: readonly ResultLine[],
  questions: readonly LeftQuestion[],
  /** Where the candidate saves what was missing, for the next application. */
  profileHref?: string,
): { left: number; check: number } {
  const doc = box.ownerDocument;
  const element = <K extends keyof HTMLElementTagNameMap>(name: K, text = "") => {
    const created = doc.createElement(name);
    if (text) created.textContent = text;
    return created;
  };
  const counts = { left: 0, check: 0 };
  const list = (kind: "left" | "check", title: string, why: string) => {
    const mine = lines.filter((line) => line.kind === kind);
    const asked = kind === "left" ? questions : [];
    if (!mine.length && !asked.length) return;
    const section = element("section");
    section.className = "run-result";
    section.dataset.resultList = kind;
    const heading = element("h3", title);
    heading.id = `run-result-${kind}`;
    section.setAttribute("aria-labelledby", heading.id);
    section.append(
      heading,
      ...mine.filter((line) => line.intro).map(({ text }) => element("p", text)),
    );
    const entries = element("ul");
    const missing = element("p");
    missing.setAttribute("role", "status");
    for (const question of asked) {
      const entry = element("li");
      const { show } = question;
      if (show) {
        const go = element("button");
        go.type = "button";
        go.className = "fill-progress-question";
        go.dataset.resultQuestion = "";
        go.title = "Show this question on the page";
        const label = element("span", question.label);
        label.className = "fill-progress-label";
        go.append(label);
        go.addEventListener("click", () => {
          missing.textContent = "";
          void show()
            .catch(() => false)
            .then((shown) => {
              if (!shown) missing.textContent = "That question is not on the page any more.";
            });
        });
        entry.append(go);
      } else entry.textContent = `${question.label}${question.optional ? " (optional)" : ""}`;
      entries.append(entry);
    }
    for (const line of mine) {
      if (line.intro) continue;
      const entry = element("li");
      if (line.answer) answerLine(entry, line.text, line.answer);
      else entry.textContent = line.text;
      entries.append(entry);
    }
    counts[kind] = entries.childElementCount;
    if (counts[kind]) heading.textContent = `${title} (${counts[kind]})`;
    if (asked.some((question) => question.show))
      section.append(element("p", "Press a question to go to it on the page."));
    if (entries.childElementCount) section.append(entries);
    section.append(missing);
    if (profileHref && mine.some((line) => line.profile)) {
      const next = element("p", "To have these filled next time, add them in ");
      const link = element("a", "Profile, Background");
      outward(link, profileHref);
      next.append(link, ".");
      section.append(next);
    }
    const reasons = mine.filter((line) => line.reason);
    if (reasons.length) {
      const more = element("details");
      const all = element("ul");
      all.append(...reasons.map(({ text, reason }) => element("li", `${text}. ${reason}`)));
      more.append(element("summary", why), all);
      section.append(more);
    }
    box.append(section);
  };
  box.replaceChildren();
  list("left", "Left for you", "Why these are left");
  list("check", "Check these answers", "Why to check these");
  box.hidden = box.childElementCount === 0;
  return counts;
}

/** Opens in a tab of its own, and tells it nothing about the panel. */
export function outward(link: HTMLAnchorElement, href: string) {
  link.href = href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.referrerPolicy = "no-referrer";
}

/** A link out of the panel, as a button: the website opens in its own tab. */
export function resultLink(box: HTMLElement, text: string, href: string) {
  const link = box.ownerDocument.createElement("a");
  link.className = "link-button";
  link.dataset.resultLink = "";
  link.textContent = text;
  outward(link, href);
  box.replaceChildren(link);
  box.hidden = false;
}
