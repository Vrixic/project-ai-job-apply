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

/** Where a run of several pages is. The page name is the employer's own wording. */
function stepPlace(step: FillProgressStep): string {
  const place = step.index > 0 && step.total > 0 ? `Page ${step.index} of ${step.total}` : "Page";
  return step.name ? `${place}: ${step.name}` : place;
}

/** What the run is doing on that page, in a sentence or two. */
function stepAction(step: FillProgressStep): string {
  if (step.state === "review")
    return `Autofill stopped here. Read the page and submit it yourself.`;
  if (step.state === "moving") return `Going to the next page.`;
  if (step.state === "confirming")
    return `AI suggests ${
      step.open === 1 ? "an answer to 1 question" : `answers to ${step.open} questions`
    } only you can approve. Confirm or skip ${step.open === 1 ? "it" : "each one"} below; Autofill then carries on.`;
  if (step.state === "waiting") {
    const one = step.open === 1;
    if (step.resumes)
      return step.open === 0
        ? "Everything is answered. Autofill carries on in a moment; if it does not, click outside your last answer."
        : `${one ? "1 question needs" : `${step.open} questions need`} your answer: your profile does not answer ${
            one ? "it" : "them"
          }, or only you may. Autofill carries on by itself afterwards.`;
    const go = "then press the page's own button. Autofill carries on from the next page.";
    if (step.names?.length || step.open > 0)
      return `${one ? "1 question needs" : step.open > 1 ? `${step.open} questions need` : "Some answers need"} you. Answer ${
        one ? "it" : "them"
      }, ${go}`;
    return `Check the page, ${go}${step.detail ? " (Autofill stopped part-way.)" : ""}`;
  }
  return "Filling.";
}

export const stepSentence = (step: FillProgressStep) => `${stepPlace(step)}. ${stepAction(step)}`;

export interface FillProgressView {
  /** Applies one progress event from the page run. */
  apply(event: FillProgressEvent): void;
  /** Ends the view when the run's answer came first. Does nothing once the page said how it ended. */
  finish(outcome: FillEndOutcome): void;
  /** The candidate pressed Cancel: the view says so until the run ends. */
  cancelling(): void;
  readonly state: FillProgressState;
  /** Once the run is over its result comes first, and this list folds to one line below it. */
  below(after?: HTMLElement): void;
  dispose(): void;
}

/**
 * The live fill panel: what is being filled now and what is left, split into required and
 * optional, with an overall percent and Cancel. Labels are the employer's own wording, set as
 * text only; no value is ever shown.
 */
export function showFillProgress(
  before: HTMLElement,
  onCancel: () => void,
  /** Shows a question named by the run on the employer page; whether it was found. */
  onShowQuestion?: (index: number, label: string) => Promise<boolean>,
  /** Starts the run again from the page on screen; whether it took it. */
  onRestart?: () => Promise<boolean>,
): FillProgressView {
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
  const stepLine = doc.createElement("div");
  stepLine.className = "fill-progress-step";
  stepLine.dataset.fillStep = "";
  stepLine.hidden = true;
  const stepTitle = doc.createElement("strong");
  const stepText = doc.createElement("span");
  // The candidate may have gone to another page of the application: Autofill starts from there.
  const again = doc.createElement("button");
  again.type = "button";
  again.className = "fill-progress-again";
  again.dataset.fillAgain = "";
  again.textContent = "Autofill from this page";
  again.addEventListener("click", () => {
    again.disabled = true;
    void Promise.resolve(onRestart?.())
      .catch(() => false)
      .then(() => {
        again.disabled = false;
      });
  });
  stepLine.append(stepTitle, stepText, again);

  // The questions the run leaves to the candidate. Each one leads to itself on the page.
  const yours = section("Needs your answer", "yours");
  const missing = doc.createElement("p");
  missing.className = "fill-progress-note";
  missing.setAttribute("role", "status");
  yours.wrap.append(missing);

  const required = section("Required", "required");
  const divider = doc.createElement("hr");
  divider.className = "fill-progress-divider";
  const optional = section("Optional", "optional");
  box.append(header, bar, stepLine, announce, yours.wrap, required.wrap, divider, optional.wrap);
  before.before(box);

  let state: FillProgressState = INITIAL_FILL_PROGRESS;
  let fold: HTMLDetailsElement | undefined;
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

  function question(label: string, index: number) {
    const entry = doc.createElement("li");
    entry.dataset.status = "left";
    const go = doc.createElement("button");
    go.type = "button";
    go.className = "fill-progress-question";
    go.dataset.fillQuestion = String(index);
    go.title = "Show this question on the page";
    const icon = doc.createElement("span");
    icon.className = "fill-progress-icon";
    icon.setAttribute("aria-hidden", "true");
    const text = doc.createElement("span");
    text.className = "fill-progress-label";
    text.textContent = label;
    go.append(icon, text);
    go.addEventListener("click", () => {
      missing.textContent = "";
      void Promise.resolve(onShowQuestion?.(index, label))
        .catch(() => false)
        .then((shown) => {
          if (!shown) missing.textContent = "That question is not on the page any more.";
        });
    });
    entry.append(go);
    return entry;
  }

  let listed = "";
  function renderYours() {
    const step = state.step?.state === "waiting" ? state.step : undefined;
    const names = step?.names ?? [];
    yours.wrap.hidden = names.length === 0 || fold !== undefined;
    // Drawn again only when the list changes, so a question keeps the keyboard focus.
    const key = JSON.stringify([names, step?.open]);
    if (key === listed) return names;
    listed = key;
    missing.textContent = "";
    yours.list.replaceChildren(...names.map(question));
    const more = (step?.open ?? 0) - names.length;
    if (more > 0) missing.textContent = `And ${more} more on the page.`;
    return names;
  }

  function render() {
    const names = renderYours();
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
    stepTitle.textContent = state.step ? stepPlace(state.step) : "";
    stepText.textContent = !state.step
      ? ""
      : !running && state.step.state === "waiting"
        ? // Nothing carries on any more: the page is the candidate's from here.
          names.length
          ? "Autofill has ended on this page. Answer what is left, then continue on the page yourself."
          : "Autofill has ended on this page. Check it, then continue on the page yourself."
        : stepAction(state.step);
    again.hidden = !onRestart || !running || cancelRequested || state.step?.state !== "waiting";
    if (state.step) box.dataset.stepState = state.step.state;
    else delete box.dataset.stepState;
    cancel.hidden = !running;
    cancel.disabled = cancelRequested;
    // A question listed as the candidate's is not listed twice.
    const others = summary.required.filter((item) => !names.includes(item.label));
    required.list.replaceChildren(...others.map(row));
    optional.list.replaceChildren(...summary.optional.map(row));
    required.wrap.hidden = others.length === 0;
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
    below(after = before) {
      const { filled, total } = summarizeFillProgress(state);
      // The result above names what is left, so it is not listed twice.
      yours.wrap.hidden = true;
      if (!fold) {
        fold = doc.createElement("details");
        fold.className = "more-options fill-progress-fold";
        fold.dataset.fillFold = "";
        fold.append(doc.createElement("summary"), box);
      }
      const line = fold.querySelector("summary");
      if (line)
        line.textContent = total ? `${filled} of ${total} fields filled` : "What was filled";
      after.after(fold);
    },
    dispose() {
      fold?.remove();
      box.remove();
    },
  };
}
