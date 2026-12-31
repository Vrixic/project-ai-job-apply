import { fillProviderForUrl } from "./providers";
import { questionLabel } from "./question-labels";
import { scrollToControl } from "./reveal";
import { parseStepQuestionPick, type StepQuestionPick } from "./step-question-pick";

/**
 * Takes the candidate from a question named in the panel to that question on the employer page. It
 * scrolls, outlines the question for a moment and puts the cursor on it; it never answers anything.
 */
const STEP_REVEAL = "application-step-reveal.v1";

/** Worker to page. Answers whether the page found the question. */
export async function askToReveal(
  page: { tabId: number; documentId: string },
  pick: StepQuestionPick,
): Promise<boolean> {
  try {
    const reply: unknown = await chrome.tabs.sendMessage(
      page.tabId,
      { schema: STEP_REVEAL, ...pick },
      { documentId: page.documentId, frameId: 0 },
    );
    if ((reply as { shown?: unknown } | undefined)?.shown !== true) return false;
    await chrome.tabs.update(page.tabId, { active: true });
    return true;
  } catch {
    return false;
  }
}

/** The page's side; undefined for any other message. */
export function revealStepQuestion(message: unknown, document: Document) {
  if (message === null || typeof message !== "object") return undefined;
  const value = message as Record<string, unknown>;
  if (value.schema !== STEP_REVEAL) return undefined;
  const pick = parseStepQuestionPick(value);
  const steps = fillProviderForUrl(document.location.href)?.steps;
  let read: ReturnType<NonNullable<NonNullable<typeof steps>["advance"]>>;
  try {
    read = pick ? steps?.advance?.(document) : undefined;
  } catch {
    read = undefined;
  }
  // The page is read again: an answer given since then moves the others up the list.
  const matches = (read?.names ?? []).flatMap((name, at) => {
    const control = read?.controls?.[at];
    return control && questionLabel(name) === pick?.label ? [{ at, control }] : [];
  });
  const control = (matches.find(({ at }) => at === pick?.index) ?? matches[0])?.control;
  if (!control) return { shown: false };
  const target = scrollToControl(control);
  if (control instanceof HTMLElement) control.focus({ preventScroll: true });
  if (typeof target.animate === "function")
    target.animate(
      [
        { outline: "3px solid #2f855a", outlineOffset: "6px" },
        { outline: "3px solid transparent", outlineOffset: "6px" },
      ],
      { duration: 2_500, easing: "ease-in" },
    );
  return { shown: true };
}
