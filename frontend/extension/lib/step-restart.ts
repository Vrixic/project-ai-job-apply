/**
 * The candidate moved to another page of the application while a run follows it, and pressed
 * Autofill there: the run in progress starts again from the page on screen (ADR-063 amendment
 * 2026-12-23). The message carries nothing else.
 */
const STEP_RESTART = "application-step-restart.v1";

/** Worker to page. Answers whether a run there took it. */
export async function askToRestart(page: { tabId: number; documentId: string }): Promise<boolean> {
  try {
    const reply: unknown = await chrome.tabs.sendMessage(
      page.tabId,
      { schema: STEP_RESTART },
      { documentId: page.documentId, frameId: 0 },
    );
    return (reply as { restarting?: unknown } | undefined)?.restarting === true;
  } catch {
    return false;
  }
}

export const isStepRestart = (message: unknown): boolean =>
  message !== null &&
  typeof message === "object" &&
  (message as { schema?: unknown }).schema === STEP_RESTART;
