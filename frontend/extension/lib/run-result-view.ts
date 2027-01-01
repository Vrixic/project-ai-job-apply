import type { ResultLine } from "./run-result";

export interface LeftQuestion {
  label: string;
  /** Scrolls the employer page to it; whether it was found. Absent: it is only named. */
  show?: () => Promise<boolean>;
  optional?: boolean;
}

/**
 * The two lists under a finished run: what is left for the candidate, and what to check. Every line
 * is set as text. Returns how many entries each list has, for the line that is read out.
 */
export function showRunResult(
  box: HTMLElement,
  lines: readonly ResultLine[],
  questions: readonly LeftQuestion[],
): { left: number; check: number } {
  const doc = box.ownerDocument;
  const element = <K extends keyof HTMLElementTagNameMap>(name: K, text = "") => {
    const created = doc.createElement(name);
    if (text) created.textContent = text;
    return created;
  };
  const counts = { left: 0, check: 0 };
  const list = (kind: "left" | "check", title: string) => {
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
    for (const line of mine) if (!line.intro) entries.append(element("li", line.text));
    counts[kind] = entries.childElementCount;
    if (asked.some((question) => question.show))
      section.append(element("p", "Press a question to go to it on the page."));
    if (entries.childElementCount) section.append(entries);
    section.append(missing);
    box.append(section);
  };
  box.replaceChildren();
  list("left", "Left for you");
  list("check", "Please check");
  box.hidden = box.childElementCount === 0;
  return counts;
}

/** A link out of the panel, as a button: the website opens in its own tab. */
export function resultLink(box: HTMLElement, text: string, href: string) {
  const link = box.ownerDocument.createElement("a");
  link.className = "link-button";
  link.dataset.resultLink = "";
  link.href = href;
  link.textContent = text;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.referrerPolicy = "no-referrer";
  box.replaceChildren(link);
  box.hidden = false;
}
