import { createSubmissionWatchPage } from "../lib/submission-watch-page";
import { isSubmissionWatchMessage } from "../lib/submission-watch-protocol";

// Isolated-world lifetime only: injecting it again changes nothing.
const installed = "__applyDashSubmissionWatchV1";
if (!Object.hasOwn(globalThis, installed)) {
  Object.defineProperty(globalThis, installed, { value: true });
  const page = createSubmissionWatchPage(document, (message) => {
    try {
      void chrome.runtime.sendMessage(message).catch(() => undefined);
    } catch {
      /* The extension was reloaded: the candidate records the outcome. */
    }
  });
  chrome.runtime.onMessage.addListener((message: unknown, sender) => {
    if (sender.id === chrome.runtime.id && !sender.tab && isSubmissionWatchMessage(message))
      page.watch(message);
    return false;
  });
}
