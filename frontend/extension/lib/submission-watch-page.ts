import { fillProviderForUrl } from "./providers";
import {
  SUBMISSION_SIGNAL,
  type SubmissionSignalMessage,
  type SubmissionWatchMessage,
} from "./submission-watch-protocol";

const CHECK_MS = 500;

/**
 * Whether this click is a press of one of the submit controls. Some providers lay their own click
 * target over the button, so a click inside the button's box counts as well as one on the button.
 */
function pressed(event: MouseEvent, controls: readonly Element[]): boolean {
  return controls.some((control) => {
    if (event.composedPath().includes(control)) return true;
    const box = control.getBoundingClientRect();
    return (
      box.width > 0 &&
      box.height > 0 &&
      event.clientX >= box.left &&
      event.clientX <= box.right &&
      event.clientY >= box.top &&
      event.clientY <= box.bottom
    );
  });
}

/**
 * The page half of the submission watch. It only looks: whether submit was pressed, and whether the
 * provider shows its accepted state. It fills nothing, presses nothing, reads no entered value and
 * reports two words, never page text.
 */
export function createSubmissionWatchPage(
  document: Document,
  send: (message: SubmissionSignalMessage) => void,
) {
  const watches = new Map<string, SubmissionWatchMessage>();
  let timer: ReturnType<typeof setInterval> | undefined;
  const live = () => {
    for (const [id, watch] of watches) if (Date.now() >= watch.untilMs) watches.delete(id);
    if (watches.size === 0 && timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
    return [...watches.values()];
  };
  const onClick = (event: MouseEvent) => {
    for (const watch of live()) {
      const provider = fillProviderForUrl(watch.employerUrl);
      if (
        provider?.submission.samePosting(watch.employerUrl, document.location.href) &&
        pressed(event, provider.submission.submitControls(document))
      )
        send({
          schema: SUBMISSION_SIGNAL,
          applicationId: watch.applicationId,
          signal: "pressed",
        });
    }
  };
  const check = () => {
    for (const watch of live()) {
      const provider = fillProviderForUrl(watch.employerUrl);
      if (
        !provider?.submission.confirmationUrl(watch.employerUrl, document.location.href) ||
        !provider.submission.accepted(document)
      )
        continue;
      watches.delete(watch.applicationId);
      send({ schema: SUBMISSION_SIGNAL, applicationId: watch.applicationId, signal: "accepted" });
    }
  };
  // Before the page's own handlers, which may stop the event.
  document.addEventListener("click", onClick, true);
  return {
    watch(message: SubmissionWatchMessage) {
      watches.set(message.applicationId, message);
      timer ??= setInterval(check, CHECK_MS);
      check();
    },
    stop() {
      watches.clear();
      live();
      document.removeEventListener("click", onClick, true);
    },
  };
}
