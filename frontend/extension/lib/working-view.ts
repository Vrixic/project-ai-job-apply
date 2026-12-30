/**
 * What the panel shows from the moment a button is pressed until its answer is back: a loading ring,
 * the panel's own status line saying the step in progress, and Cancel where the step can be
 * cancelled. The rest of the panel is out of the way (popup.css, `data-application-working`).
 * It never shows a percentage: only the page's own fill progress knows how far a run is.
 */

/** Nothing new for this long while a loading ring or a running fill is on screen: say so. */
export const SLOW_MS = 25_000;

export interface WorkingView {
  readonly active: boolean;
  /** A step that waits for an answer. Without `onCancel` the step cannot be cancelled. */
  step(onCancel?: () => void): void;
  /** A question for the candidate is on screen: nothing is loading, and nothing is late. */
  asking(onCancel: () => void): void;
  /** The page's live progress takes the ring's place, with its own Cancel. */
  progress(waitsForCandidate: boolean): void;
  /** The candidate pressed Cancel and the step is being ended. */
  cancelling(): void;
  end(): void;
}

export function mountWorkingView(status: HTMLElement): WorkingView {
  const doc = status.ownerDocument;
  const ring = doc.createElement("div");
  ring.className = "working-ring";
  ring.dataset.workingRing = "";
  ring.setAttribute("aria-hidden", "true");
  const slow = doc.createElement("p");
  slow.className = "working-slow";
  slow.dataset.workingSlow = "";
  slow.setAttribute("role", "status");
  const cancel = doc.createElement("button");
  cancel.type = "button";
  cancel.className = "secondary";
  cancel.dataset.workingCancel = "";
  cancel.textContent = "Cancel";
  ring.hidden = slow.hidden = cancel.hidden = true;
  status.before(ring);
  status.after(slow, cancel);

  let active = false;
  let cancelStep: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** What had the keyboard focus before the panel changed, to be given back. */
  let previous: HTMLElement | undefined;
  cancel.addEventListener("click", () => cancelStep?.());

  const watch = (late: boolean) => {
    clearTimeout(timer);
    slow.hidden = true;
    slow.textContent = "";
    if (!late) return;
    timer = setTimeout(() => {
      slow.hidden = false;
      slow.textContent =
        "This is taking longer than usual. Keep the employer page open; this panel says when it is done.";
    }, SLOW_MS);
  };
  const show = (loading: boolean, onCancel: (() => void) | undefined) => {
    if (!active) {
      active = true;
      const focused = doc.activeElement;
      previous = focused instanceof HTMLElement && focused !== doc.body ? focused : undefined;
      doc.documentElement.dataset.applicationWorking = "";
      // The pressed button is out of sight now; the keyboard stays with what replaced it.
      if (previous) {
        status.tabIndex = -1;
        status.focus({ preventScroll: true });
      }
    }
    ring.hidden = !loading;
    status.dataset.working = loading ? "loading" : "asking";
    cancelStep = onCancel;
    cancel.hidden = !onCancel;
    cancel.disabled = false;
  };
  return {
    get active() {
      return active;
    },
    step(onCancel) {
      show(true, onCancel);
      watch(true);
    },
    asking(onCancel) {
      show(false, onCancel);
      watch(false);
    },
    progress(waitsForCandidate) {
      if (!active) return;
      show(false, undefined);
      watch(!waitsForCandidate);
    },
    cancelling() {
      cancel.disabled = true;
      if (active) watch(true);
    },
    end() {
      if (!active) return;
      active = false;
      watch(false);
      cancelStep = undefined;
      ring.hidden = cancel.hidden = true;
      delete status.dataset.working;
      delete doc.documentElement.dataset.applicationWorking;
      const focused = doc.activeElement;
      if (!focused || focused === doc.body || focused === status || focused === cancel)
        previous?.focus({ preventScroll: true });
      status.removeAttribute("tabindex");
      previous = undefined;
      // The result is what the candidate waited for: never leave it out of sight.
      status.scrollIntoView?.({ block: "nearest" });
    },
  };
}
