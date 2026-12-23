import {
  applyFillProgress,
  type FillEndOutcome,
  type FillItemStatus,
  type FillProgressEvent,
  type FillProgressItem,
  type FillProgressState,
  type FillProgressStep,
  INITIAL_FILL_PROGRESS,
  summarizeFillProgress,
} from "./fill-progress";

const STATUS_NAMES: Readonly<Record<FillItemStatus, string>> = {
  waiting: "Waiting",
  filling: "Filling now",
  filled: "Filled",
  left: "Not filled, check it",
};

const TITLES: Readonly<Record<FillProgressState["phase"], string>> = {
  idle: "Getting ready",
  filling: "Autofilling",
  done: "Filled",
  stopped: "Stopped",
  cancelled: "Cancelled",
};

/** Where a run of several pages is, in one sentence. The page name is the employer's own wording. */
export function stepSentence(step: FillProgressStep): string {
  const place = step.index > 0 && step.total > 0 ? `Page ${step.index} of ${step.total}` : "Page";
  const page = step.name ? `${place}: ${step.name}.` : `${place}.`;
  if (step.state === "review")
    return `${page} Autofill stopped here. Read the page and submit it yourself.`;
  if (step.state === "moving") return `${page} Going to the next page.`;
  if (step.state === "confirming")
    return `${page} AI suggests ${
      step.open === 1 ? "an answer to 1 question" : `answers to ${step.open} questions`
    } only you can approve. Confirm or skip ${step.open === 1 ? "it" : "each one"} below; Autofill then carries on.`;
  if (step.state === "waiting")
    return `${page} Waiting for you: ${
      step.open === 1
        ? "1 required question has no answer. Answer it"
        : step.open > 1
          ? `${step.open} required questions have no answer. Answer them`
          : "check the page"
    }${
      step.names?.length
        ? `: ${step.names.map((name) => `"${name}"`).join("; ")}${step.open > step.names.length ? ` and ${step.open - step.names.length} more` : ""}`
        : ""
    }. ${
      step.resumes
        ? "Autofill carries on by itself once they are answered and you click outside the last one."
        : "Then press the page's own button to continue. Autofill carries on from the next page."
    }${step.detail ? ` (Autofill stopped part-way on this page, at ${step.detail}.)` : ""}`;
  return `${page} Filling.`;
}

export interface FillProgressView {
  /** Applies one progress event from the page run. */
  apply(event: FillProgressEvent): void;
  /** Ends the view when the run's answer came first. Does nothing once the page said how it ended. */
  finish(outcome: FillEndOutcome): void;
  /** The candidate pressed Cancel: the view says so until the run ends. */
  cancelling(): void;
  readonly state: FillProgressState;
  dispose(): void;
}

/**
 * The live fill panel: what is being filled now and what is left, split into required and
 * optional, with an overall percent and Cancel. Labels are the employer's own wording, set as
 * text only; no value is ever shown.
 */
export function showFillProgress(before: HTMLElement, onCancel: () => void): FillProgressView {
  const doc = before.ownerDocument;
  const box = doc.createElement("section");
  box.className = "fill-progress";
  box.dataset.fillProgress = "";
  box.dataset.phase = "idle";
  box.setAttribute("aria-label", "Autofill progress");

  const header = doc.createElement("div");
  header.className = "fill-progress-header";
  const title = doc.createElement("span");
  title.className = "fill-progress-title";
  const dots = doc.createElement("span");
  dots.className = "fill-progress-dots";
  dots.setAttribute("aria-hidden", "true");
  const titleText = doc.createElement("span");
  title.append(titleText, dots);
  const percent = doc.createElement("span");
  percent.className = "fill-progress-percent";
  const cancel = doc.createElement("button");
  cancel.type = "button";
  cancel.className = "fill-progress-cancel";
  cancel.dataset.fillCancel = "";
  cancel.textContent = "Cancel";
  cancel.addEventListener("click", () => {
    if (cancel.disabled) return;
    onCancel();
  });
  header.append(title, percent, cancel);

  const bar = doc.createElement("div");
  bar.className = "fill-progress-bar";
  bar.setAttribute("role", "progressbar");
  bar.setAttribute("aria-label", "Fields filled");
  bar.setAttribute("aria-valuemin", "0");
  bar.setAttribute("aria-valuemax", "100");
  const barFill = doc.createElement("div");
  barFill.className = "fill-progress-bar-fill";
  bar.append(barFill);

  // One short sentence when the field being filled changes or the run ends, not every repaint.
  const announce = doc.createElement("p");
  announce.className = "visually-hidden";
  announce.setAttribute("aria-live", "polite");
  announce.dataset.fillAnnounce = "";

  // Only a run of several pages names its page.
  const stepLine = doc.createElement("p");
  stepLine.className = "fill-progress-step";
  stepLine.dataset.fillStep = "";
  stepLine.hidden = true;

  const required = section("Required", "required");
  const divider = doc.createElement("hr");
  divider.className = "fill-progress-divider";
  const optional = section("Optional", "optional");
  box.append(header, bar, stepLine, announce, required.wrap, divider, optional.wrap);
  before.before(box);

  let state: FillProgressState = INITIAL_FILL_PROGRESS;
  let cancelRequested = false;
  let announced = "";

  function section(label: string, key: string) {
    const wrap = doc.createElement("div");
    wrap.className = "fill-progress-section";
    wrap.dataset.fillSection = key;
    const heading = doc.createElement("h3");
    heading.id = `fill-progress-${key}`;
    heading.textContent = label;
    const list = doc.createElement("ul");
    list.setAttribute("aria-labelledby", heading.id);
    wrap.append(heading, list);
    return { wrap, list };
  }

  function row(item: FillProgressItem) {
    const entry = doc.createElement("li");
    entry.dataset.status = item.status;
    entry.dataset.ref = item.ref;
    if (item.status === "filling") entry.setAttribute("aria-current", "step");
    const icon = doc.createElement("span");
    icon.className = "fill-progress-icon";
    icon.setAttribute("role", "img");
    icon.setAttribute("aria-label", STATUS_NAMES[item.status]);
    const text = doc.createElement("span");
    text.className = "fill-progress-label";
    text.textContent = item.label;
    entry.append(icon, text);
    return entry;
  }

  function render() {
    const summary = summarizeFillProgress(state);
    box.dataset.phase = state.phase;
    titleText.textContent =
      cancelRequested && state.phase === "filling" ? "Cancelling" : TITLES[state.phase];
    dots.hidden = state.phase !== "filling" && state.phase !== "idle";
    percent.textContent = `${summary.percent}%`;
    bar.setAttribute("aria-valuenow", String(summary.percent));
    bar.setAttribute("aria-valuetext", `${summary.filled} of ${summary.total} fields filled`);
    barFill.style.width = `${summary.percent}%`;
    const running = state.phase === "filling" || state.phase === "idle";
    stepLine.hidden = !state.step;
    stepLine.textContent = state.step ? stepSentence(state.step) : "";
    if (state.step) box.dataset.stepState = state.step.state;
    else delete box.dataset.stepState;
    cancel.hidden = !running;
    cancel.disabled = cancelRequested;
    required.list.replaceChildren(...summary.required.map(row));
    optional.list.replaceChildren(...summary.optional.map(row));
    required.wrap.hidden = summary.required.length === 0;
    optional.wrap.hidden = summary.optional.length === 0;
    divider.hidden = required.wrap.hidden || optional.wrap.hidden;
    const sentence = running
      ? summary.active
        ? `Filling ${summary.active.label}.`
        : state.step && state.step.state !== "filling"
          ? stepSentence(state.step)
          : ""
      : state.phase === "cancelled"
        ? `Cancelled. ${summary.filled} of ${summary.total} fields filled. Nothing was submitted.`
        : state.phase === "done"
          ? `Done. ${summary.filled} of ${summary.total} fields filled.`
          : `Stopped. ${summary.filled} of ${summary.total} fields filled.`;
    if (sentence !== announced) {
      announced = sentence;
      announce.textContent = sentence;
    }
  }

  render();
  return {
    apply(event) {
      state = applyFillProgress(state, event);
      render();
    },
    finish(outcome) {
      if (state.phase === "idle") state = { phase: "filling", items: [] };
      state = applyFillProgress(state, { kind: "end", outcome });
      render();
    },
    cancelling() {
      cancelRequested = true;
      render();
    },
    get state() {
      return state;
    },
    dispose() {
      box.remove();
    },
  };
}
