import { followActiveTab } from "./active-tab-follow";
import { type AnswerOfferView, showAnswerOffer } from "./answer-offer-view";
import type { ApprovedHandoff } from "./application-handoff";
import { FORM_CAPTURE_FAILURE, HANDOFF_FAILURE } from "./application-handoff";
import {
  type ChoiceReplies,
  type ChoiceResult,
  type ChoiceResultsView,
  choiceLines,
  choiceSummary,
  isChoiceResult,
  needsOk,
  showChoiceResults,
} from "./choice-results";
import { extensionConfiguration } from "./config";
import { type DraftOffer, offerDrafts } from "./draft-choice";
import { STEPPED_BUDGET_MS } from "./execution-budget";
import { fieldName, inFormOrder } from "./field-names";
import { parseFillProgressMessage } from "./fill-progress";
import { type FillProgressView, showFillProgress } from "./fill-progress-view";
import { formFoundText, formRefusedText } from "./form-link-view";
import { afterSubmit, outcomeUnknown, type ResultLine, readNotes } from "./run-result";
import { outward, resultLink, showRunResult } from "./run-result-view";
import type { AnswerOffer } from "./saved-answers";
import { isTokenRenewal } from "./session-change";
import { siteAccessBuilt } from "./site-access";
import { type SiteAccessView, showSiteAccess } from "./site-access-view";
import { parseStepAnswersOffer, parseStepChoiceResult } from "./step-choices";
import { mountWorkingView } from "./working-view";

/** How often the open panel reaches the worker so the browser does not stop it while idle. */
const WORKER_HEARTBEAT_MS = 20_000;

/** How often, and how far apart, a page is looked at before it is said to hold no form. */
const FORM_LOOKS = 3;
const FORM_LOOK_AGAIN_MS = 1_500;
/** When it is looked at again, quietly, after that: a form can open in place, at the same address. */
const LATE_LOOKS_MS = [3_000, 8_000, 20_000];

/**
 * How long the panel waits for each answer before it stops waiting and says so. Every step has its
 * own shorter budget in the extension's worker; these only matter when the worker never answers.
 */
const ANSWER_MS = {
  quick: 15_000,
  page: 45_000,
  choices: 105_000,
  draft: 125_000,
  run: STEPPED_BUDGET_MS + 60_000,
} as const;
/** How long an opened application form may take to load before the panel stops waiting for it. */
const OPENING_MS = 45_000;
/** How long an early press of Fill waits for the application form. */
const WANTED_MS = 5 * 60_000;
/** How soon Cancel asks again when the run it is meant for has not started yet. */
const CANCEL_AGAIN_MS = 250;

const NO_ANSWER = "no-answer";

/** One press of a button, from the press until the panel is back. */
interface Press {
  button: HTMLButtonElement;
  /** The candidate pressed Cancel: no further step is started. */
  cancelled: boolean;
  /** Clear, sign-out or a closing panel ended it: no further step, and only a run still reports. */
  ended: boolean;
  /** Nothing it still hears is shown. */
  silent: boolean;
  /** An answer may already have been put on the employer page. */
  wrote: boolean;
  /** A run that may submit was sent and never answered. */
  uncertain: boolean;
}

/** What works on a page where nothing can be filled: the main button is never Fill there. */
type Blocked =
  /** The answers can be copied into the form in front. */
  | "copy"
  /** The same, on a site that is switched off: looking at the page again changes nothing. */
  | "off"
  /** The page may not be the job's, so the answers stay away from it: the resume is the help. */
  | "resume"
  /** The way on is another page, or a press the message names. */
  | "elsewhere"
  /** Only a new Apply on the website helps. */
  | "apply";

const BLOCKED_STAGES: Readonly<Record<string, Blocked>> = {
  "provider-off": "off",
  "form-none": "copy",
  "form-several": "copy",
  "form-job": "resume",
  "form-title": "resume",
  "form-employer": "resume",
  "form-sign-in": "elsewhere",
  "form-page-access": "elsewhere",
  "form-page-changed": "elsewhere",
};
const blockedAt = (stage: unknown): Blocked | undefined =>
  typeof stage === "string" && Object.hasOwn(BLOCKED_STAGES, stage)
    ? BLOCKED_STAGES[stage]
    : undefined;

/** Shown when this extension may not act on the employer site on screen (its registry gate is closed). */
const SWITCHED_OFF = {
  headline: "We cannot fill in this employer's form yet.",
  rest: "Nothing was filled or sent. You can still apply: copy your answers into the form.",
};
const ANSWERS = "Your answers";

/** What must stay in reach without a link: open questions, and a fill that did not end complete. */
const UNFINISHED = [
  "[data-draft-choice]",
  "[data-choice-use]",
  "[data-answer-offer]",
  "[data-handoff-content] > *",
  '[data-fill-progress]:not([data-phase="done"])',
  '[data-fill-progress][data-step-state="waiting"]',
  '[data-fill-progress] [data-status="left"]',
].join(",");

/** How an application that could be submitted stands, once it is no longer the panel's to send. */
type Settled = "running" | "submitted" | "unknown";
const isSettled = (value: unknown): value is Settled =>
  value === "running" || value === "submitted" || value === "unknown";

/** What a status line says: one sentence, or a headline with what belongs to it. */
type Words = string | { headline: string; rest?: string };

/** Popup/side-panel memory only. No document content or persistent handoff queue. */
export function mountApplicationHandoff() {
  const section = document.querySelector<HTMLElement>("#application-handoff");
  if (!section || !extensionConfiguration.applicationHandoffWebOrigin) return;
  for (const fact of document.querySelectorAll<HTMLElement>("[data-application-fact]"))
    fact.hidden = false;
  const input = section.querySelector<HTMLInputElement>("input");
  const load = section.querySelector<HTMLButtonElement>("[data-handoff-load]");
  const clear = section.querySelector<HTMLButtonElement>("[data-handoff-clear]");
  const content = section.querySelector<HTMLElement>("[data-handoff-content]");
  const status = section.querySelector<HTMLElement>("[data-handoff-status]");
  if (!input || !load || !clear || !content || !status) throw new Error("Missing handoff controls");
  const working = mountWorkingView(status);
  /** The extension still holds this application's page or files, so Clear must stay in reach. */
  let filesHeld = false;
  /**
   * The card is there only for an application: a link, or anything of one that is not finished.
   * Otherwise the panel is for sharing a job. The link is never typed: the website hands it over.
   */
  const showCard = () => {
    const show =
      input.value !== "" ||
      busy ||
      filesHeld ||
      opening !== undefined ||
      status.textContent !== "" ||
      section.querySelector(UNFINISHED) !== null;
    const leaving = !show && section.contains(document.activeElement);
    section.hidden = !show;
    // Sharing a job is out of the way while an application is open (popup.css).
    document.documentElement.toggleAttribute("data-application-open", show);
    if (leaving) document.querySelector<HTMLElement>("#inspect")?.focus({ preventScroll: true });
  };
  const result = section.querySelector<HTMLElement>("[data-handoff-result]");
  const support = section.querySelector<HTMLElement>("[data-handoff-support]");
  const front = section.querySelector<HTMLElement>("[data-handoff-actions]");
  const tools = section.querySelector<HTMLElement>("[data-handoff-tools]");
  const heading = section.querySelector<HTMLElement>("#application-handoff-heading");
  const companyLine = section.querySelector<HTMLElement>("[data-handoff-company]");
  const promise = section.querySelector<HTMLElement>("[data-native-promise]");
  const resumeLink = document.createElement("a");
  resumeLink.className = "link-button";
  resumeLink.dataset.handoffResume = "";
  resumeLink.textContent = "Get my resume";
  resumeLink.hidden = true;
  front?.append(resumeLink);
  const back = section.querySelector<HTMLButtonElement>("[data-handoff-back]");
  const execution = extensionConfiguration.applicationExecutionEnabled;
  const control = (name: string) => section.querySelector<HTMLButtonElement>(`[data-${name}]`);
  const openForm = control("native-open-form");
  const selectButton = control("native-select");
  const applyButton = control("native-apply");
  const fillButton = control("native-fill");
  const formButton = control("handoff-form");
  const FILL_LABEL = fillButton?.textContent ?? "";
  /** In this order, in front or under More options. */
  const buttons = [openForm, selectButton, applyButton, fillButton, load, clear].filter(
    (button): button is HTMLButtonElement => button !== null,
  );

  /** The job of the application on screen, once ApplyDash has said which one it is. */
  let job: { link: string; title: string; company: string } | undefined;
  /**
   * An application that went out, or may have. No button that fills or submits is offered for it
   * again until Apply is pressed anew on the website.
   */
  let settled: { link: string; state: Settled; expires: unknown } | undefined;
  /** When the website's latest Apply runs out: another time means another Apply. */
  let lastExpires: unknown;
  /** The page was filled for the candidate, who submits it there. */
  let filled = false;
  /** Why nothing can be filled on the page in front, as the message on screen says it. */
  let blocked: Blocked | undefined;
  /** The page that was refused, for as long as that stands: `none` if it only had no form yet. */
  let refusal: { link: string; key: string | undefined; none: boolean } | undefined;
  const closed = () =>
    settled && (input.value === "" || settled.link === input.value) ? settled.state : undefined;
  /** Puts each button where it belongs now. Called after anything that changes that. */
  const arrange = () => {
    const state = closed();
    const text = status.textContent ?? "";
    const named = job?.link === input.value && input.value !== "" ? job : undefined;
    if (heading) heading.textContent = named?.title ?? "Your application";
    if (companyLine) {
      companyLine.textContent = named?.company ?? "";
      companyLine.hidden = !named?.company;
    }
    /** The approved answers are on screen, to be copied by hand. */
    const copying = snapshot !== undefined;
    const fillable = execution && state === undefined && blocked === undefined && !copying;
    for (const button of [applyButton, fillButton]) if (button) button.hidden = !fillable;
    const elsewhere = blocked === "elsewhere";
    if (selectButton) {
      selectButton.hidden =
        !execution ||
        state !== undefined ||
        copying ||
        !(
          text.includes(selectButton.textContent ?? "") ||
          blocked === "copy" ||
          blocked === "resume" ||
          (refusal !== undefined && blocked === "elsewhere")
        );
      selectButton.classList.toggle("secondary", !elsewhere);
    }
    openForm?.classList.toggle("secondary", !elsewhere);
    load.hidden = state !== undefined || copying;
    const copyFirst = blocked === "copy" || blocked === "off";
    load.classList.toggle("secondary", !copyFirst);
    resumeLink.hidden =
      state !== undefined ||
      copying ||
      input.value === "" ||
      blocked === undefined ||
      blocked === "apply";
    outward(resumeLink, input.value);
    resumeLink.classList.toggle("secondary", blocked !== "resume");
    if (back) back.hidden = !copying;
    if (formButton) formButton.hidden = state !== undefined;
    if (state && openForm) openForm.hidden = true;
    if (promise) promise.hidden = !fillable;
    if (fillButton) fillButton.textContent = filled ? "Fill again" : FILL_LABEL;
    if (!front || !tools) return;
    const inFront = new Set<HTMLButtonElement | null>([openForm, fillButton, selectButton]);
    if (!filled) inFront.add(applyButton);
    if (copyFirst || (load.textContent && text.includes(load.textContent))) inFront.add(load);
    if (state === "submitted" || state === "unknown") inFront.add(clear);
    buttons.forEach((button, index) => {
      const place = inFront.has(button) ? front : tools;
      if (button.parentElement === place) return;
      // Moving a button takes the keyboard focus from it: it waits for the next change.
      if (place === tools && (button === document.activeElement || press?.button === button))
        return;
      const focused = button === document.activeElement;
      const next =
        buttons.slice(index + 1).find((other) => other.parentElement === place) ??
        (place === front ? resumeLink : null);
      place.insertBefore(button, next ?? null);
      if (focused) button.focus({ preventScroll: true });
    });
  };
  /** The panel's one status line. An error looks like one and is announced at once. */
  const write = (
    words: Words,
    tone?: "error",
    codes: readonly string[] = [],
    nothingToFill?: Blocked,
  ) => {
    blocked = nothingToFill;
    status.setAttribute("role", tone ? "alert" : "status");
    status.setAttribute("aria-live", tone ? "assertive" : "polite");
    if (tone) status.dataset.tone = tone;
    else delete status.dataset.tone;
    if (typeof words === "string") status.textContent = words;
    else {
      const headline = document.createElement("strong");
      headline.textContent = words.headline;
      status.replaceChildren(headline);
      if (words.rest) status.append(` ${words.rest}`);
    }
    if (result) {
      result.replaceChildren();
      result.hidden = true;
    }
    if (support) {
      support.textContent = codes.length
        ? `If you ask for help, include this: ${codes.join(", ")}.`
        : "";
      support.hidden = codes.length === 0;
    }
    arrange();
  };
  /** What the card says now, to be put back after the candidate was elsewhere for a moment. */
  const standing = () => ({
    words: [...status.childNodes],
    lists: [...(result?.childNodes ?? [])],
    tone: status.dataset.tone === "error" ? ("error" as const) : undefined,
    support: support?.textContent ?? "",
    blocked,
  });
  type Standing = ReturnType<typeof standing>;
  const restore = (stood: Standing) => {
    write("", stood.tone, [], stood.blocked);
    status.append(...stood.words);
    result?.append(...stood.lists);
    if (result) result.hidden = stood.lists.length === 0;
    if (support) {
      support.textContent = stood.support;
      support.hidden = stood.support === "";
    }
    arrange();
  };
  /** What was said before the answers were shown. */
  let resting: Standing | undefined;
  /** What was said of the prepared page, while another page or no panel is in front. */
  let away: { link: string; stood: Standing } | undefined;
  /** The application went out, may have, or is being sent: what the panel shows instead. */
  const showSettled = (codes: readonly string[] = []) => {
    if (!settled) return;
    const { state, link } = settled;
    const named = job?.link === link ? job : undefined;
    if (state === "running") {
      write(
        "ApplyDash is filling in and submitting this application. Watch the employer page; this panel says how it ended.",
      );
      return;
    }
    if (state === "submitted") {
      write({
        headline: "Submitted.",
        rest: named
          ? `${named.company} confirmed your application for ${named.title}.`
          : "The employer confirmed your application.",
      });
      const applications = new URL(
        "/jobs?view=applications",
        extensionConfiguration.applicationHandoffWebOrigin,
      );
      if (result) resultLink(result, "See my applications", applications.href);
      return;
    }
    write(
      {
        headline: "It is not known whether your application was submitted.",
        rest: "Do not submit it again. Check the employer page for a confirmation, then open ApplyDash and answer whether it went through.",
      },
      "error",
      codes,
    );
    if (result) resultLink(result, "Open ApplyDash to answer", link);
  };
  const settle = (link: string, state: Settled, codes: readonly string[] = []) => {
    settled = { link, state, expires: lastExpires };
    filled = false;
    wanted = undefined;
    fillView?.dispose();
    fillView = undefined;
    clearStepChoices();
    showSettled(codes);
    showCard();
  };
  const nameJob = (link: string, answer: unknown) => {
    const named = answer as { title?: unknown; company?: unknown } | undefined;
    if (typeof named?.title !== "string" || typeof named.company !== "string") return;
    job = { link, title: named.title, company: named.company };
    arrange();
  };
  /** Asks the extension's worker, and never waits for it without end. */
  const ask = (message: object, limitMs: number) =>
    // biome-ignore lint/suspicious/noExplicitAny: each caller checks the answer it asked for.
    new Promise<any>((resolve, reject) => {
      const limit = setTimeout(() => reject(Object.assign(Error(), { stage: NO_ANSWER })), limitMs);
      Promise.resolve(chrome.runtime.sendMessage(message))
        .then(resolve, reject)
        .finally(() => clearTimeout(limit));
    });
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let snapshot: ApprovedHandoff | undefined;
  let snapshotId: string | undefined;
  let busy = false;
  let press: Press | undefined;
  /** Set while an opened application form is loading: the working view waits for its page. */
  let opening: ReturnType<typeof setTimeout> | undefined;
  /** The draft question on screen, if any, so Clear and a closing panel can withdraw it. */
  let pendingOffer: DraftOffer | undefined;
  let choiceView: ChoiceResultsView | undefined;
  /** The page the application was last prepared for: the tab, and its address once visible. */
  let preparedFor: string | undefined;
  /**
   * Fill was pressed before the application form was in front. The press is kept while the panel, or
   * the candidate, goes there, and the fill then starts by itself. A submit is never started this
   * way: the panel only says that the form is ready for it.
   */
  interface Wanted {
    action: "fill" | "apply";
    reviewLink: string;
    until: number;
    /** What this press has opened already: it opens each page once, so nothing can go in circles. */
    followed?: true;
    opened?: true;
  }
  let wanted: Wanted | undefined;
  const wantedFor = (reviewLink: string) =>
    wanted?.reviewLink === reviewLink && Date.now() < wanted.until ? wanted : undefined;
  // Live fill progress from the employer page, shown only while this panel's own run is waiting.
  let fillView: FillProgressView | undefined;
  let runWaiting = false;
  /** What AI answered on the pages of the run in progress, one list for each time it was asked. */
  const stepViews: ChoiceResultsView[] = [];
  let stepResults: ChoiceResult[] = [];
  let stepConfirmed: ChoiceReplies["chosen"] = [];
  /** The candidate's own answers from the page, offered to be saved. It outlives the run. */
  let answerOffer: AnswerOfferView | undefined;
  const showOffer = (offers: readonly AnswerOffer[]) => {
    answerOffer ??= showAnswerOffer(
      status,
      async (answers) => {
        const reply = await chrome.runtime.sendMessage({
          action: "application_native_save_answers",
          answers,
        });
        return reply?.ok === true && typeof reply.saved === "number" ? reply.saved : 0;
      },
      () => {
        answerOffer = undefined;
      },
    );
    answerOffer.add(offers);
  };
  const clearStepChoices = () => {
    for (const view of stepViews.splice(0)) view.dispose();
    stepResults = [];
    stepConfirmed = [];
  };
  const showStepChoices = (result: ChoiceResult) => {
    stepResults.push(result);
    if (result.applied.length || result.proposals.length)
      stepViews.push(
        showChoiceResults(status, result, async (ref, accept) => {
          const answer = await chrome.runtime.sendMessage({
            action: "application_native_step_choice",
            ref,
            accept,
          });
          const chosen = answer?.ok === true && answer.applied === true;
          const proposal = result.proposals.find((one) => one.ref === ref);
          if (chosen && proposal && "option" in proposal) stepConfirmed.push(proposal);
          return chosen;
        }),
      );
    if (!press?.cancelled && !press?.ended)
      write(`Filling in your application. Nothing is submitted.${choiceSummary(result)}`);
  };
  /** What AI answered over the whole run. What is still open is said by the run's own notes. */
  const stepChoiceLines = (): ResultLine[] => {
    if (!stepResults.length) return [];
    const applied = stepResults.flatMap((result) => result.applied);
    const unavailable = stepResults.find((result) => result.unavailable)?.unavailable;
    return choiceLines(
      {
        asked: stepResults.reduce((sum, result) => sum + result.asked, 0),
        applied,
        proposals: stepConfirmed.length ? stepResults.flatMap((result) => result.proposals) : [],
        left: 0,
        ...(unavailable ? { unavailable } : {}),
      },
      { chosen: stepConfirmed, declined: 0 },
    );
  };
  /** The panel is back: the press is over and every button can be pressed again. */
  const release = (own: Press) => {
    if (press !== own) return;
    press = undefined;
    busy = false;
    own.button.disabled = false;
    const focused = section.contains(document.activeElement);
    working.end();
    // The pressed button may be gone with the result: the keyboard goes to what took its place.
    if (focused && closed()) result?.querySelector("a")?.focus({ preventScroll: true });
    else if (filled && document.activeElement === applyButton)
      fillButton?.focus({ preventScroll: true });
    arrange();
    showCard();
  };
  const showQuestion = async (index: number, label: string) => {
    const answer = await chrome.runtime.sendMessage({
      action: "application_native_show_question",
      index,
      label,
    });
    return answer?.ok === true && answer.shown === true;
  };
  /** How a press ended. Not shown over a newer press, nor after the panel stopped listening. */
  const tell = (
    own: Press,
    words: Words,
    tone?: "error",
    codes: readonly string[] = [],
    nothingToFill?: Blocked,
  ) => {
    if (own.silent || (press && press !== own)) return false;
    write(words, tone, codes, nothingToFill);
    // The result comes first; what was filled is listed below it.
    fillView?.below(result ?? undefined);
    return true;
  };
  /**
   * How a run that reached the page ended: the headline, what is left for the candidate and what to
   * check. The questions and fields the run left are named in the employer's own words.
   */
  const tellRun = (
    own: Press,
    words: { headline: string; rest?: string },
    lines: readonly ResultLine[],
    tone?: "error",
    codes: readonly string[] = [],
  ) => {
    const last = fillView?.state.step;
    const names = last?.state === "waiting" ? (last.names ?? []) : [];
    const open = (fillView?.state.items ?? []).filter(
      (item) => item.status === "left" && !names.includes(item.label),
    );
    const more = last?.state === "waiting" ? last.open - names.length : 0;
    if (!tell(own, words, tone, codes) || !result) return;
    const counts = showRunResult(
      result,
      names.length && more > 0
        ? [...lines, { kind: "left", text: `And ${more} more on the page.`, intro: true }]
        : lines,
      [
        ...names.map((label, index) => ({ label, show: () => showQuestion(index, label) })),
        ...open.map(({ label, required }) => ({ label, optional: !required })),
      ],
      new URL("/profile?tab=background", extensionConfiguration.applicationHandoffWebOrigin).href,
    );
    for (const view of [...stepViews, choiceView]) view?.listed();
    const said = [
      counts.left ? `${counts.left} left for you` : "",
      counts.check ? `${counts.check} to check` : "",
    ].filter(Boolean);
    if (said.length) sayCounts(said.join(" and "));
    fillView?.below(result);
  };
  /** Read out with the headline, and not shown: the lists below say it in full. */
  const sayCounts = (counts: string) => {
    const spoken = document.createElement("span");
    spoken.className = "visually-hidden";
    spoken.textContent = ` Listed below: ${counts}.`;
    status.append(spoken);
  };
  const cancelledText = (own: Press) =>
    own.wrote
      ? "Cancelled. Nothing was submitted. Answers already put on the employer page stay there: check them."
      : "Cancelled. Nothing was filled, submitted or recorded.";
  /** Whether the press goes no further. Asked before each new step. */
  const stopped = (own: Press) => {
    if (own.cancelled) tell(own, cancelledText(own));
    return own.cancelled || own.ended || own.silent;
  };
  /** The step in progress. Clear and sign-out have already brought the panel back. */
  const step = (own: Press, text: string, onCancel?: () => void) => {
    if (own.ended || own.silent) return;
    if (!runWaiting) {
      fillView?.dispose();
      fillView = undefined;
    }
    // The line first: an empty one is not displayed and could not take the keyboard focus.
    write(text);
    working.step(onCancel);
  };
  /** Cancel for a step that only reads: the panel is back at once and the answer is ignored. */
  const cancelNow = (own: Press, page: () => { key: string } | undefined) => () => {
    wanted = undefined;
    // Not started again by itself on the same page.
    preparedFor = page()?.key ?? preparedFor;
    own.cancelled = true;
    tell(own, cancelledText(own));
    own.silent = true;
    release(own);
  };
  /** Cancel for a step that may be writing on the page: it ends, and nothing follows it. */
  const cancelAfter = (own: Press) => () => {
    own.cancelled = true;
    working.cancelling();
    write("Cancelling. Waiting for the answer being written to finish. Nothing is submitted.");
  };
  const cancelFill = () => {
    const own = press;
    if (!runWaiting || !own || own.cancelled) return;
    own.cancelled = true;
    fillView?.cancelling();
    working.cancelling();
    write("Cancelling. No further field is filled and nothing is submitted.");
    // Pressed before the run has started in the worker, Cancel would be lost: ask until it is taken.
    void (async () => {
      while (runWaiting && press === own) {
        const answer = await ask({ action: "application_native_cancel" }, ANSWER_MS.quick).catch(
          () => undefined,
        );
        if (answer?.ok === true) return;
        await new Promise((resolve) => setTimeout(resolve, CANCEL_AGAIN_MS));
      }
    })();
  };
  /** The page run needs the candidate, so silence is not a delay. */
  const followFill = () => {
    const state = fillView?.state.step?.state;
    working.progress(state === "waiting" || state === "confirming" || state === "review");
  };
  chrome.runtime.onMessage?.addListener((raw: unknown, sender) => {
    if (sender.id === chrome.runtime.id && !sender.tab) {
      const offers = parseStepAnswersOffer(raw);
      if (offers) {
        showOffer(offers);
        return false;
      }
    }
    // The extension's own worker, saying what AI answered on a page of the run in progress.
    if (runWaiting && sender.id === chrome.runtime.id && !sender.tab) {
      const result = parseStepChoiceResult(raw);
      if (result) showStepChoices(result);
      return false;
    }
    // Only the extension's own page run, from a tab, while a run this panel started is waiting.
    if (!runWaiting || sender.id !== chrome.runtime.id || sender.tab?.id === undefined)
      return false;
    const event = parseFillProgressMessage(raw);
    if (!event) return false;
    if (event.kind === "plan") {
      // A run of several pages lists each page afresh and keeps saying which page it is on.
      const page = fillView?.state.step;
      if (!fillView && !press?.cancelled && !press?.ended) write(fillingText);
      fillView?.dispose();
      fillView = showFillProgress(status, cancelFill, showQuestion, async () => {
        const answer = await chrome.runtime.sendMessage({ action: "application_native_restart" });
        return answer?.ok === true;
      });
      if (press?.cancelled) fillView.cancelling();
      fillView.apply(event);
      if (page) fillView.apply({ kind: "step", ...page });
      followFill();
      return false;
    }
    fillView?.apply(event);
    if (fillView) followFill();
    return false;
  });
  /** What the status line says once the page reports that filling has started. */
  let fillingText = "";
  /** One fill or submit run, with its live progress shown while it runs. */
  const sendRun = async (
    own: Press,
    message: { action: string; reviewLink: string; fillOnly?: boolean; [option: string]: unknown },
  ) => {
    fillingText = message.fillOnly
      ? "Filling in your application. Watch the employer page; nothing is submitted."
      : "Filling in and submitting your application. Watch the employer page.";
    step(
      own,
      message.fillOnly
        ? "Getting your application ready to fill. Nothing is submitted."
        : "Getting your application ready to fill and submit.",
      cancelFill,
    );
    runWaiting = true;
    try {
      const response = await ask(message, ANSWER_MS.run);
      // An empty answer says nothing about how the run ended, like one that never came.
      if (!response) throw Error();
      // The run's answer may come before the page's last progress message.
      fillView?.finish(
        own.cancelled
          ? "cancelled"
          : response?.ok &&
              (response.result === "challenge_required" || response.outcome === "confirmed")
            ? "done"
            : "stopped",
      );
      return response;
    } catch (error) {
      // No answer is coming: nothing may look as if it were still being filled.
      fillView?.finish(own.cancelled ? "cancelled" : "stopped");
      own.uncertain = !message.fillOnly;
      if ((error as { stage?: unknown })?.stage === NO_ANSWER)
        void ask({ action: "application_native_cancel" }, ANSWER_MS.quick).catch(() => undefined);
      throw error;
    } finally {
      runWaiting = false;
    }
  };
  const activeTabKey = async () => {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      return tab?.id === undefined
        ? undefined
        : {
            key: `${tab.id}|${tab.url ?? ""}`,
            visible: tab.url !== undefined,
            // A tab still opening (blank, or a browser page) is not an employer page yet, and a
            // page still loading may load again: the extension holds a selection to one document.
            blank: tab.url !== undefined && !/^https?:/u.test(tab.url),
            loading: tab.status !== undefined && tab.status !== "complete",
          };
    } catch {
      return undefined;
    }
  };
  // A job shared from the employer's own website: its form may be on one of the four systems, behind
  // the page on screen (ADR-070). The panel goes there by itself, once for a pending Apply.
  const lookForForm = async (own: Press, reviewLink: string, waiting: Wanted | undefined) => {
    let found: { ok?: unknown; stage?: unknown } | undefined;
    // Many employer pages add the form by script a moment after they load.
    for (let look = 0; look < FORM_LOOKS; look++) {
      if (look) await new Promise((resolve) => setTimeout(resolve, FORM_LOOK_AGAIN_MS));
      if (own.silent || own.ended) break;
      found = await ask({ action: "application_native_find_form", reviewLink }, ANSWER_MS.page);
      if (found?.ok === true) nameJob(reviewLink, found);
      if (found?.stage !== "form-none" || own.silent || own.ended) break;
      // The job's own page holds no form, but may link to the employer's apply page.
      const followed = await ask(
        {
          action: "application_native_follow_apply",
          reviewLink,
          ...(waiting && !waiting.followed ? {} : { automatic: true }),
        },
        ANSWER_MS.page,
      );
      if (followed?.ok) {
        if (waiting) waiting.followed = true;
        return { followed: true };
      }
    }
    return { found };
  };
  /** Two answers only say what to press next; the others are refusals. */
  const refusedTone = (stage: unknown) =>
    stage === "form-none" || stage === "form-page-access" || stage === "form-sign-in"
      ? undefined
      : ("error" as const);
  /**
   * Where the candidate would have to click the icon again, Chrome can be asked once for the job's
   * own site instead (ADR-071). Declined, everything goes on with the icon click.
   */
  let siteView: SiteAccessView | undefined;
  let siteAsked = 0;
  const hideSite = () => {
    siteAsked++;
    siteView?.dispose();
    siteView = undefined;
  };
  const offerSite = async (reviewLink: string) => {
    if (!siteAccessBuilt()) return;
    hideSite();
    const asked = siteAsked;
    const said = status.textContent;
    const answer = await ask(
      { action: "application_native_site", reviewLink },
      ANSWER_MS.page,
    ).catch(() => undefined);
    if (asked !== siteAsked || input.value !== reviewLink) return;
    if (answer?.ok !== true || typeof answer.site !== "string") return;
    const site: string = answer.site;
    const goOn = `ApplyDash may continue on ${site}. Go to the application form there, and this panel goes on by itself. If it does not, press Use this employer page.`;
    if (answer.held === true) {
      // The page in front is another site, so the way on is back to the job's own.
      if (status.textContent === said && !(await activeTabKey())?.visible)
        write(goOn, undefined, [], "elsewhere");
      return;
    }
    if (answer.declined === true) return;
    siteView = showSiteAccess(status, site, (allowed) => {
      siteView = undefined;
      if (!allowed) {
        write(
          `${site} was not allowed. ApplyDash can still fill in the form: click the ApplyDash icon on the page with the application form.`,
          undefined,
          [],
          "elsewhere",
        );
        return;
      }
      write(goOn, undefined, [], "elsewhere");
      preparedFor = undefined;
      void offerPendingIntent();
    });
  };
  const SITE_STAGES = ["form-none", "form-sign-in", "form-page-access"];
  /** A press takes the panel over, or says why it cannot yet. Never silently ignored. */
  const begin = (button: HTMLButtonElement): Press | undefined => {
    if (busy) {
      if (!working.active)
        write("ApplyDash is still finishing the last step. Try again in a moment.");
      return undefined;
    }
    hideSite();
    clearTimeout(opening);
    opening = undefined;
    resting = away = refusal = undefined;
    clearTimeout(lateTimer);
    // The answers on screen make way for the press.
    if (snapshot) void endPreview();
    busy = true;
    press = {
      button,
      cancelled: false,
      ended: false,
      silent: false,
      wrote: false,
      uncertain: false,
    };
    return press;
  };
  /** The opened form's page is there, or is not coming: the panel is back. */
  const endOpening = (text: string, tone?: "error", nothingToFill?: Blocked) => {
    if (opening === undefined) return;
    clearTimeout(opening);
    opening = undefined;
    working.end();
    write(text, tone, [], nothingToFill);
  };
  /** The employer page is being opened: the view stays until it is prepared, a step of its own. */
  const awaitPage = (own: Press, late: string) => {
    if (press !== own) return;
    press = undefined;
    busy = false;
    own.button.disabled = false;
    opening = setTimeout(() => endOpening(late, "error", "elsewhere"), OPENING_MS);
  };
  let lateTimer: ReturnType<typeof setTimeout> | undefined;
  /** Nothing else was started or shown since the page was refused, and the page is in front. */
  const stillRefused = async (at: typeof refusal) => {
    const idle = () =>
      at !== undefined &&
      refusal === at &&
      !busy &&
      snapshot === undefined &&
      input.value === at.link &&
      document.visibilityState !== "hidden";
    return idle() && (await activeTabKey())?.key === at?.key && idle();
  };
  /**
   * A page without a form is looked at a few more times, without a word: nothing on screen changes
   * unless there is a form now. Then the page is prepared as if the candidate had pressed it.
   */
  const lookLater = (look = 0) => {
    clearTimeout(lateTimer);
    const at = refusal;
    const wait = LATE_LOOKS_MS[look];
    if (!at?.none || wait === undefined) return;
    lateTimer = setTimeout(async () => {
      const see = (action: string) =>
        ask({ action, reviewLink: at.link }, ANSWER_MS.page).catch(() => undefined);
      if (await stillRefused(at)) {
        const selected = await see("application_native_select");
        const there =
          selected?.ok === true ||
          (selected?.stage === "employer-tab" &&
            refusal === at &&
            (await see("application_native_find_form"))?.ok === true);
        if (there && (await stillRefused(at))) {
          selectButton?.click();
          return;
        }
      }
      if (refusal === at) lookLater(look + 1);
    }, wait);
  };
  const FORM_LATE =
    "The application form has not finished opening. Check the employer tab. When the form is there, press Use this employer page.";
  /**
   * Looks for the form behind the page in front and goes to it, or says why there is none to open.
   * What was opened by itself once is offered after that. Returns the stage when there was nothing to say, or the page changed meanwhile.
   */
  const offerForm = async (
    own: Press,
    page: { key: string } | undefined,
    reviewLink: string,
  ): Promise<{ said: boolean; stage?: unknown }> => {
    const waiting = wantedFor(reviewLink);
    step(
      own,
      "Looking for the application form behind this page…",
      cancelNow(own, () => page),
    );
    const { found, followed } = await lookForForm(own, reviewLink, waiting);
    if (own.silent || own.ended) return { said: true };
    if (followed) {
      preparedFor = page?.key;
      step(own, "Opening the employer's application page…");
      awaitPage(
        own,
        "The employer's application page has not finished opening. Check the employer tab, then press Use this employer page.",
      );
      return { said: true };
    }
    const foundText = formFoundText(found);
    const refusedText = formRefusedText(found?.stage);
    if (foundText || refusedText) {
      preparedFor = page?.key;
    }
    // The candidate may have moved on while the page was being read.
    const same = page !== undefined && (await activeTabKey())?.key === page.key;
    if (foundText && same) {
      step(own, "Opening the application form…");
      const opened = await ask(
        {
          action: "application_native_open_form",
          reviewLink,
          ...(waiting && !waiting.opened ? {} : { automatic: true }),
        },
        ANSWER_MS.page,
      ).catch(() => undefined);
      if (own.silent || own.ended) return { said: true };
      if (opened?.ok) {
        if (waiting) waiting.opened = true;
        awaitPage(own, FORM_LATE);
        return { said: true };
      }
      if (openForm) openForm.hidden = false;
      tell(own, foundText, undefined, [], "elsewhere");
      return { said: true };
    }
    if (refusedText) {
      const next = refusedTone(found?.stage) === undefined;
      if (!next) wanted = undefined;
      refusal = { link: reviewLink, key: page?.key, none: found?.stage === "form-none" };
      lookLater();
      tell(
        own,
        waiting && found?.stage === "form-page-access"
          ? `One step first: open the employer page and click the ApplyDash icon in Chrome's toolbar. ${
              waiting.action === "fill"
                ? "Filling starts by itself after that."
                : "The panel then opens the application form."
            }`
          : refusedText,
        refusedTone(found?.stage),
        [],
        blockedAt(found?.stage),
      );
      if (SITE_STAGES.includes(String(found?.stage))) void offerSite(reviewLink);
      return { said: true };
    }
    return { said: false, stage: found?.stage };
  };
  openForm?.addEventListener("click", async () => {
    const own = begin(openForm);
    if (!own) return;
    step(own, "Opening the application form…");
    openForm.hidden = true;
    let waiting = false;
    try {
      const opened = await ask(
        { action: "application_native_open_form", reviewLink: input.value },
        ANSWER_MS.page,
      );
      if (own.silent || own.ended) return;
      // The form is a new page: the panel prepares it by itself once it has loaded.
      preparedFor = undefined;
      if (opened?.ok) waiting = true;
      else {
        const refused = formRefusedText(opened?.stage);
        // A refusal says what to press; anything else can be tried again from here.
        openForm.hidden = refused !== undefined;
        tell(
          own,
          refused ??
            "The application form could not be opened. Press Open the application form to try again.",
          "error",
          [],
          blockedAt(opened?.stage) ?? "elsewhere",
        );
      }
    } catch {
      if (own.silent || own.ended) return;
      openForm.hidden = false;
      tell(
        own,
        "The application form could not be opened. Press Open the application form to try again.",
        "error",
        [],
        "elsewhere",
      );
    } finally {
      if (waiting) awaitPage(own, FORM_LATE);
      else release(own);
    }
  });
  for (const action of ["select", "fill", "apply"] as const) {
    const button = section.querySelector<HTMLButtonElement>(`[data-native-${action}]`);
    if (!button || !execution) continue;
    button.addEventListener("click", async () => {
      // It went out, or may have: nothing here fills or submits it again.
      if (closed()) return;
      const own = begin(button);
      if (!own) return;
      const link = input.value;
      let fillNow = false;
      if (action !== "select") wanted = undefined;
      let preparing: Awaited<ReturnType<typeof activeTabKey>>;
      // Before anything is awaited, so the press is seen the moment it is made.
      if (action === "select" && input.value)
        step(
          own,
          "Checking the employer page…",
          cancelNow(own, () => preparing),
        );
      button.disabled = true;
      if (openForm) openForm.hidden = true;
      if (action !== "select") {
        fillView?.dispose();
        fillView = undefined;
        clearStepChoices();
        filled = false;
      }
      try {
        // Nothing to select, fill or submit until Apply has set the review link on this panel.
        if (!input.value) {
          tell(
            own,
            "Press Apply on the website first. This panel then fills in by itself.",
            "error",
          );
          return;
        }
        const reviewLink = input.value;
        if (action === "select") {
          preparing = await activeTabKey();
          if (own.silent || own.ended) return;
        }
        const message = {
          action: "application_native_apply",
          reviewLink,
          ...(action === "fill" ? { fillOnly: true } : {}),
        };
        let response =
          action === "select"
            ? await ask({ action: "application_native_select", reviewLink }, ANSWER_MS.page)
            : await sendRun(own, message);
        if (own.silent) return;
        // The extension holds the selected page and its resume in memory only. If the browser
        // stopped its worker, or the page reloaded and dropped them, nothing has started: select the
        // same page once more, as the candidate would, and carry on with their press.
        if (
          (action === "fill" || action === "apply") &&
          response?.stage === "selection-or-resume:none"
        ) {
          if (stopped(own)) return;
          step(
            own,
            "Reconnecting to the employer page…",
            cancelNow(own, () => undefined),
          );
          const again = await ask(
            { action: "application_native_select", reviewLink, reconnect: true },
            ANSWER_MS.page,
          );
          if (stopped(own)) return;
          if (again?.ok) {
            response = await sendRun(own, message);
            // Selected again and still lost: said apart, so it is not read as the first loss.
            if (
              typeof response?.stage === "string" &&
              response.stage.startsWith("selection-or-resume")
            )
              response = { ...response, stage: `reconnected>${response.stage}` };
          } else if (typeof again?.stage === "string" && again.stage)
            response = { ...response, stage: `reconnect>${again.stage}` };
        }
        // A fill or a submit that found required open questions the answer engine can write asks the
        // candidate first, before anything is filled. Nothing has started or been recorded.
        let shown: "select" | "fill" | "apply" = action;
        /** What was answered before the fill, and where that stopped. */
        const before: ResultLine[] = [];
        const codes: string[] = [];
        // The required choice questions the fill would leave to the candidate (ADR-061): AI decides
        // them before anything is filled. Standard answers are chosen on the page for the candidate
        // to check; a restricted one is only proposed and is chosen when they confirm it. Quiet when
        // AI is unavailable: the questions are theirs, as before. Whatever AI chose is reviewed by
        // the candidate, so a submit run becomes a fill for review.
        if (
          (action === "apply" || action === "fill") &&
          response?.stage === "page-not-ready" &&
          Number.isSafeInteger(response.choosable) &&
          response.choosable > 0
        ) {
          if (stopped(own)) return;
          choiceView?.dispose();
          choiceView = undefined;
          step(
            own,
            "Looking for answers to the choice questions you would otherwise answer…",
            cancelAfter(own),
          );
          let outcome: unknown;
          own.wrote = true;
          try {
            outcome = await ask(
              { action: "application_native_choices", reviewLink },
              ANSWER_MS.choices,
            );
          } catch {
            outcome = undefined;
          }
          const result =
            (outcome as { ok?: unknown } | undefined)?.ok === true && isChoiceResult(outcome)
              ? outcome
              : undefined;
          if (result && !result.applied.length) own.wrote = false;
          if (stopped(own)) return;
          if (result) {
            let settledChoices = choiceLines(result);
            if (result.applied.length || result.proposals.length) {
              const confirmed: ChoiceReplies = { chosen: [], declined: 0 };
              const askFor = (count: number) =>
                write({
                  headline: needsOk(count),
                  rest: "Filling starts after that. Nothing is submitted.",
                });
              const view = showChoiceResults(status, result, async (ref, accept, option) => {
                if (accept) own.wrote = true;
                const answer = await ask(
                  {
                    action: "application_native_choice_confirm",
                    reviewLink,
                    ref,
                    accept,
                    ...(option === undefined ? {} : { option }),
                  },
                  ANSWER_MS.choices,
                );
                const chosen = answer?.ok === true && answer.applied === true;
                const proposal = result.proposals.find((one) => one.ref === ref);
                const used = option ?? (proposal && "option" in proposal ? proposal.option : "");
                if (chosen && proposal)
                  confirmed.chosen.push({ question: proposal.question, option: used });
                else confirmed.declined += 1;
                const waiting =
                  result.proposals.length - confirmed.chosen.length - confirmed.declined;
                if (waiting > 0 && !own.cancelled && !own.ended) askFor(waiting);
                return chosen && answer?.remembered === false ? "not_saved" : chosen;
              });
              choiceView = view;
              if (result.proposals.length) {
                working.asking(() => view.dispose());
                askFor(result.proposals.length);
                if ((await view.settled) === "cancelled") own.cancelled = true;
                if (stopped(own)) return;
                // Every answer is settled now: say what was chosen, not what waited.
                settledChoices = choiceLines(result, confirmed);
              }
            }
            before.push(...settledChoices);
          }
          shown = "fill";
          response = await sendRun(own, {
            action: "application_native_apply",
            reviewLink,
            fillOnly: true,
            skipChoices: true,
            ...(action === "apply" ? { skipDraftOffer: true } : {}),
          });
        }
        if (
          (action === "apply" || action === "fill") &&
          response?.stage === "page-not-ready" &&
          Number.isSafeInteger(response.draftable) &&
          response.draftable > 0
        ) {
          if (stopped(own)) return;
          fillView?.dispose();
          fillView = undefined;
          const needs =
            Number.isSafeInteger(response.needs) && response.needs > 0 ? response.needs : 0;
          const offer = offerDrafts(status, {
            needs,
            draftable: response.draftable,
            names: Array.isArray(response.waiting)
              ? response.waiting
                  .filter(
                    (name: unknown): name is string => typeof name === "string" && name !== "",
                  )
                  .slice(0, 5)
              : [],
            noAi: response.draftNoAi === true,
            submitAfter: action === "apply",
          });
          pendingOffer = offer;
          working.asking(() => offer.cancel());
          write("Choose how to answer the open questions.");
          const choice = await offer.answer;
          pendingOffer = undefined;
          if (choice === "cancel") own.cancelled = true;
          if (stopped(own)) return;
          const everyOne = response.draftable >= needs;
          const fillForReview = {
            action: "application_native_apply",
            reviewLink,
            fillOnly: true,
            skipDraftOffer: true,
          };
          if (choice === "draft") {
            step(
              own,
              "AI is writing your answers from your profile. This takes a few seconds for each question.",
              cancelAfter(own),
            );
            own.wrote = true;
            const drafted = await ask(
              { action: "application_native_draft", reviewLink },
              ANSWER_MS.draft,
            );
            if (stopped(own)) return;
            if (
              action === "apply" &&
              drafted?.ok === true &&
              drafted.drafted > 0 &&
              everyOne &&
              drafted.drafted >= needs
            ) {
              response = await sendRun(own, message);
            } else {
              // Some answer could not be written, or the candidate must answer some themselves:
              // fill everything else and stop, so they read the drafts and submit themselves.
              const drafts = drafted?.ok === true ? drafted.drafted : 0;
              before.push(
                drafts > 0
                  ? {
                      kind: "check",
                      text: `AI wrote ${drafts} ${drafts === 1 ? "answer" : "answers"}: read ${drafts === 1 ? "it" : "them"} before you submit`,
                      reason: "Written from your Profile, in answer to the employer's questions.",
                    }
                  : {
                      kind: "left",
                      text: "Open questions: write the answers yourself",
                      reason:
                        drafted?.ok === true
                          ? "AI could not write an answer: a question needs your own words, or your Profile has too little to go on."
                          : "The answers could not be written this time.",
                    },
              );
              if (drafted?.ok !== true && typeof drafted?.stage === "string" && drafted.stage)
                codes.push(`stopped at: ${drafted.stage}`);
              shown = "fill";
              response = await sendRun(own, fillForReview);
            }
          } else {
            shown = "fill";
            response = await sendRun(own, fillForReview);
          }
        }
        // Cleared or cancelled before anything started on the page: there is no outcome to report.
        if (
          shown !== "select" &&
          (own.ended || own.cancelled) &&
          typeof response.stage === "string" &&
          /^(?:page-not-ready|page-inspect|selection-or-resume|reconnect)/u.test(response.stage)
        ) {
          stopped(own);
          return;
        }
        // The page was selected again for this press and the build may not act on it.
        if (typeof response.stage === "string" && response.stage.endsWith("provider-off")) {
          tell(own, SWITCHED_OFF, undefined, [`stopped at: ${response.stage}`], "copy");
          return;
        }
        // The extension lost the page it had selected and found no single employer tab to take.
        if (
          response.stage === "reconnect>employer-tab" ||
          response.stage === "reconnect>employer-tabs-0"
        ) {
          // Usually no form was ever open: the candidate is still on the employer's own page.
          if (action !== "select") wanted = { action, reviewLink, until: Date.now() + WANTED_MS };
          if ((await offerForm(own, await activeTabKey(), reviewLink)).said) return;
          wanted = undefined;
          tell(
            own,
            "ApplyDash lost track of the employer page and could not find it again: open the employer's application tab in this window, then press the button again. Nothing was filled or submitted.",
            "error",
          );
          return;
        }
        // The last run used the approval, or it ran out. Only the candidate can say how that ended.
        if (response.stage === "reconnect>approval" || response.stage === "reconnect>application") {
          tell(
            own,
            {
              headline: "Did the last try go through?",
              rest: "Answer in ApplyDash, then press Apply again. Nothing was filled or submitted this time.",
            },
            "error",
            [`stopped at: ${response.stage}`],
            "apply",
          );
          if (result && !own.silent) resultLink(result, "Open ApplyDash to answer", reviewLink);
          return;
        }
        // Read before any attempt exists: a page no run starts on.
        if (response.stage === "page-inspect") {
          tell(
            own,
            "Filling could not start on this page. It may still be loading, or be one ApplyDash never fills, such as sign-in or Review. Go to the page you want filled, or reload it, then press the button again. Nothing was filled or submitted.",
            "error",
            ["stopped at: page-inspect"],
          );
          return;
        }
        // Where it stopped and what the page run reported: names only, never a value or page text.
        if (typeof response.stage === "string" && response.stage)
          codes.push(`stopped at: ${response.stage}`);
        if (typeof response.result === "string" && response.result !== "challenge_required")
          codes.push(
            `page run: ${response.result}${typeof response.pageStage === "string" && response.pageStage ? `, at ${response.pageStage}` : ""}`,
          );
        const notes = readNotes(response.notes);
        codes.push(...notes.codes);
        const detail = fillView?.state.step?.detail;
        if (detail) codes.push(`page stopped at: ${detail}`);
        const lines = [...notes.lines, ...before, ...stepChoiceLines()];
        if (shown === "apply" && response.ok && response.outcome === "confirmed") {
          settle(reviewLink, "submitted");
          return;
        }
        if (shown === "apply" && outcomeUnknown(response)) {
          settle(reviewLink, "unknown", codes);
          return;
        }
        if (own.cancelled && (shown === "fill" || shown === "apply")) {
          tellRun(
            own,
            shown === "apply"
              ? {
                  headline: "Cancelled. Not submitted.",
                  rest: "Fields already filled stay on the employer page. Open ApplyDash and answer what happened before you try again.",
                }
              : {
                  headline: "Cancelled. Nothing was submitted.",
                  rest: "Fields already filled stay on the employer page: check them, finish the form yourself, or leave it.",
                },
            lines,
            undefined,
            codes,
          );
          return;
        }
        if (shown === "fill") {
          if (response.ok && response.result === "challenge_required") {
            filled = true;
            const waiting = fillView?.state.step?.state === "waiting";
            tellRun(
              own,
              {
                headline: `${notes.partly || waiting ? "Partly filled" : "Filled"}. Not submitted yet.`,
                rest: `${
                  lines.some(({ kind }) => kind === "left") || waiting
                    ? "Finish these on the page, then submit there."
                    : "Check the employer page, then submit there."
                } ${afterSubmit(response.notes)}`,
              },
              lines,
              undefined,
              codes,
            );
          } else
            tellRun(
              own,
              {
                headline: "The page could not be filled completely.",
                rest: "Nothing was submitted. Check the employer page and try again.",
              },
              lines,
              "error",
              codes,
            );
          return;
        }
        if (shown === "apply" && response.stage === "page-not-ready") {
          // Refused before an attempt was made: nothing was recorded, so there is nothing to
          // reconcile. The questions are named in the employer's own words (plain text, from the
          // page); nothing the candidate entered is ever shown or sent.
          const needs =
            Number.isSafeInteger(response.needs) && response.needs > 0 ? response.needs : 0;
          const names: string[] = Array.isArray(response.waiting)
            ? response.waiting
                .filter((name: unknown): name is string => typeof name === "string" && name !== "")
                .slice(0, 5)
            : [];
          const more = needs > names.length ? ` and ${needs - names.length} more` : "";
          const one = needs <= 1;
          tell(
            own,
            `Nothing was submitted and nothing was recorded. ${
              needs === 1
                ? "1 required question"
                : needs > 1
                  ? `${needs} required questions`
                  : "A required question"
            } on the employer page still ${one ? "needs" : "need"} your own answer.${
              names.length
                ? ` Waiting for you: ${names.map((name) => `"${name}"`).join("; ")}${more}.`
                : ""
            } Answer ${one ? "it" : "them"} on the page, then press Fill and submit again.`,
            "error",
          );
          return;
        }
        if (shown === "apply") {
          // Known not to have gone out: the page said so, or nothing was sent to it.
          tellRun(
            own,
            response.result === "precondition_failed"
              ? {
                  headline: "Nothing was submitted: the employer page was not ready.",
                  rest: "A required question may still need your own answer. Answer it on the page, open ApplyDash and record this attempt as not submitted, then try again.",
                }
              : {
                  headline: "Not submitted.",
                  rest: "Check the employer page and finish by hand if needed. Then open ApplyDash and record whether you submitted.",
                },
            lines,
            "error",
            codes,
          );
          return;
        }
        if (action === "select" && response.stage === "employer-tab") {
          const offered = await offerForm(own, preparing, reviewLink);
          if (offered.said) return;
          throw Object.assign(Error(), { stage: offered.stage ?? response.stage });
        }
        if (!response.ok) throw Object.assign(Error(), { stage: response.stage });
        if (own.ended) return;
        filesHeld = true;
        nameJob(reviewLink, response.job);
        preparedFor = preparing?.key;
        const next = wantedFor(reviewLink)?.action;
        wanted = undefined;
        fillNow = next === "fill";
        if (next === "apply") {
          tell(
            own,
            "The application form is open and ready. Press Fill and submit my application to send it.",
          );
          return;
        }
        tell(
          own,
          response.resume === "uploaded"
            ? "The employer page is ready. Your own uploaded resume is ready to attach."
            : "The employer page is ready. Your resume comes from the ApplyDash tab by itself: keep that tab open.",
        );
      } catch (error) {
        if (action === "select") wanted = undefined;
        // Clear or sign-out already said so; only an Apply that may have started still matters.
        if (own.ended && action !== "apply") return;
        const noAnswer = (error as { stage?: unknown } | undefined)?.stage === NO_ANSWER;
        const where =
          error instanceof Error && "stage" in error && error.stage && !noAnswer
            ? [`stopped at: ${String(error.stage)}`]
            : [];
        // The run may have submitted and its answer was lost. Said also when a newer press waits.
        if (own.uncertain) {
          if (!own.silent && (!press || press === own))
            settle(input.value || link, "unknown", where);
          return;
        }
        const stage = error instanceof Error && "stage" in error ? error.stage : undefined;
        const signedOut = action === "select" && stage === "sign-in";
        // This build may not act on this employer site (kill switch off, or no accepted evidence).
        const switchedOff = action === "select" && stage === "provider-off";
        const refusedForm = action === "select" ? formRefusedText(stage) : undefined;
        // The page is no longer a prepared one: coming back to it, or the icon, looks again.
        if (refusedForm) preparedFor = undefined;
        tell(
          own,
          noAnswer
            ? `The extension has not answered for a long time, so this panel stopped waiting. ${
                action !== "select"
                  ? "Nothing was submitted. Check the employer page, reload it, then press the button again."
                  : "Nothing was filled. Reload the employer page, then press Use this employer page again."
              }`
            : action === "apply"
              ? "Nothing was submitted. Open ApplyDash and check this application before you try again."
              : action === "fill"
                ? "The page could not be filled. Nothing was submitted. Go to the employer page, press Use this employer page, then try again."
                : signedOut
                  ? "Sign in to ApplyDash in this panel first, then press Apply on the website again."
                  : refusedForm
                    ? refusedForm
                    : switchedOff
                      ? SWITCHED_OFF
                      : "ApplyDash could not use this page. Nothing was filled or sent. Check that it is the employer's page for this job and that you are signed in, then press Use this employer page. If the approval has run out, press Apply on the website again.",
          switchedOff || (refusedForm && refusedTone(stage) === undefined) ? undefined : "error",
          where,
          action === "select" ? (blockedAt(stage) ?? "elsewhere") : undefined,
        );
        if (refusedForm && SITE_STAGES.includes(String(stage)) && !own.ended && !own.silent)
          void offerSite(input.value);
      } finally {
        release(own);
        // The press that was made before the form was in front goes on now.
        if (fillNow && !own.cancelled && !own.ended && !own.silent)
          section.querySelector<HTMLButtonElement>("[data-native-fill]")?.click();
      }
    });
  }
  // After Apply on the website the extension already holds the application's identifiers. Opening
  // it on the employer page selects that tab with no pasted link; the candidate then confirms. The
  // side panel stays open across tabs, so this is offered again for each page the candidate opens.
  //
  // The panel opens at the Apply click (the only moment the browser allows it), long before the
  // application is ready and the review link exists. Until then it shows only that it is preparing,
  // never an empty review link, and it fills in by itself when the link is set.
  const PREPARING = "Preparing your application. This panel fills in by itself when it is ready.";
  let preparingTimer: ReturnType<typeof setTimeout> | undefined;
  const showPreparing = (untilMs: number | undefined) => {
    clearTimeout(preparingTimer);
    const root = document.documentElement;
    if (untilMs !== undefined) {
      root.dataset.applicationState = "preparing";
      write(PREPARING);
      // If nothing arrives (the website could not finish), go back to the ordinary panel.
      preparingTimer = setTimeout(
        () => void offerPendingIntent(),
        Math.max(0, untilMs - Date.now()) + 200,
      );
    } else if (root.dataset.applicationState === "preparing") {
      delete root.dataset.applicationState;
      if (status.textContent === PREPARING) write("");
    }
  };
  const READY_WAITING =
    "Your application is ready. Waiting for the employer page to finish opening…";
  // A page that never settles is tried anyway (a reload prepares it again); a tab that stays blank
  // stops being polled, and the next tab event brings it back.
  const LOADING_WAIT_MS = 6_000;
  const BLANK_WAIT_MS = 30_000;
  let waitingSince: number | undefined;
  let recheckTimer: ReturnType<typeof setTimeout> | undefined;
  /** The application this panel last took over from the website, also after its link is cleared. */
  let taken: string | undefined;
  /** The candidate cleared this one: it does not come back while they stay on the same page. */
  let dismissed: string | undefined;
  /** Apply was pressed for another application: nothing of the one before stays under its link. */
  const takeOver = (reviewLink: string) => {
    if (taken !== undefined && taken !== reviewLink) {
      settled = undefined;
      filled = false;
      void discard();
      fillView?.dispose();
      fillView = undefined;
      clearStepChoices();
      preparedFor = undefined;
      waitingSince = undefined;
    }
    taken = reviewLink;
    dismissed = undefined;
    input.value = reviewLink;
    arrange();
    showCard();
  };
  const heldFiles = (answer: { ok?: unknown; filesHeld?: unknown } | undefined) => {
    if (answer?.ok !== true) return;
    filesHeld = answer.filesHeld === true;
    showCard();
  };
  const offerPendingIntent = async () => {
    if (!execution || busy) return;
    clearTimeout(recheckTimer);
    try {
      const response = (await chrome.runtime.sendMessage({
        action: "application_pending_intent",
      })) as
        | {
            ok?: boolean;
            reviewLink?: unknown;
            preparingUntilMs?: unknown;
            filesHeld?: unknown;
            expiresAtMs?: unknown;
            job?: unknown;
            outcome?: unknown;
          }
        | undefined;
      heldFiles(response);
      // A button was pressed meanwhile: that step goes on, and the next look takes up the rest.
      if (busy) return;
      if (!response?.ok || typeof response.reviewLink !== "string") {
        const waiting =
          response?.ok === true &&
          typeof response.preparingUntilMs === "number" &&
          response.preparingUntilMs > Date.now();
        endOpening(
          "The application form is open. When it has loaded, press Use this employer page.",
          undefined,
          "elsewhere",
        );
        showPreparing(waiting ? (response.preparingUntilMs as number) : undefined);
        return;
      }
      // The application is ready, so its review link is known: set it now, whatever the employer
      // page is doing, and show the panel only with the link in place. The latest Apply counts.
      const known = settled?.link === response.reviewLink ? settled : undefined;
      // Another Apply for the same application starts it anew, and so does a run that ended unsent.
      if (
        known &&
        !isSettled(response.outcome) &&
        (known.state === "running" || known.expires !== response.expiresAtMs)
      ) {
        settled = undefined;
        filled = false;
        preparedFor = undefined;
        write("");
      }
      // Pressed again on the website: whatever was refused before is tried anew.
      if (
        lastExpires !== response.expiresAtMs &&
        (blocked !== undefined || away?.stood.blocked !== undefined)
      ) {
        preparedFor = refusal = away = undefined;
        if (snapshot) void endPreview();
        write("");
      }
      takeOver(response.reviewLink);
      nameJob(response.reviewLink, response.job);
      lastExpires = response.expiresAtMs;
      showPreparing(undefined);
      // Sent, or perhaps sent: the page is left alone and no submit is offered.
      if (isSettled(response.outcome) || settled?.link === response.reviewLink) {
        endOpening("");
        const state =
          isSettled(response.outcome) && settled?.state !== "submitted"
            ? response.outcome
            : settled?.state;
        if (state && (settled?.state !== state || !status.textContent))
          settle(response.reviewLink, state);
        return;
      }
      const page = await activeTabKey();
      if (page?.key === preparedFor) {
        // Back on the page that was prepared: what was said of it is true again.
        if (away?.link === response.reviewLink && page) restore(away.stood);
        away = undefined;
        // A page that was refused may have its form by now: a click on the icon, or coming back to
        // it, looks again. The answers stay while they are being copied.
        if (!refusal || refusal.key !== page?.key || snapshot) return;
      }
      if (openForm) openForm.hidden = true;
      if (page?.blank || page?.loading) {
        waitingSince ??= Date.now();
        const waited = Date.now() - waitingSince;
        if (waited < (page.blank ? BLANK_WAIT_MS : LOADING_WAIT_MS)) {
          write(
            opening === undefined
              ? READY_WAITING
              : "Waiting for the application form to finish loading…",
          );
          recheckTimer = setTimeout(() => void offerPendingIntent(), 1_000);
          return;
        }
        if (page.blank) return;
      }
      waitingSince = undefined;
      // Without access to this page the extension cannot tell whether it is the employer's page.
      // The extension holds the supported employer sites; any other page is opened to it by the
      // toolbar icon. Nothing is selected or cleared yet.
      if (page && !page.visible) {
        const next =
          "Your application is ready. To continue, open the employer page and click the ApplyDash icon in Chrome's toolbar.";
        if (preparedFor !== undefined) away ??= { link: response.reviewLink, stood: standing() };
        endOpening(next);
        write(next, undefined, [], "elsewhere");
        void offerSite(response.reviewLink);
        return;
      }
      // Cleared, or replaced by a later Apply, while the page was being read.
      if (input.value !== response.reviewLink) return;
      section.querySelector<HTMLButtonElement>("[data-native-select]")?.click();
    } catch {
      // No pending application, or the extension did not answer: the candidate can still select.
    }
  };
  void offerPendingIntent();
  // A reload is a new document: the extension drops what it selected, so prepare it again once the
  // page has settled.
  followActiveTab(
    () => void offerPendingIntent(),
    undefined,
    undefined,
    () => {
      preparedFor = undefined;
      waitingSince = undefined;
    },
  );
  // Chrome stops an idle extension worker after about 30 seconds, and with it the selected page and
  // the resume, which the worker holds in memory only. While this panel is open, a quiet read every
  // 20 seconds keeps the worker (and so the selection) alive; closing the panel lets it all go.
  // The same read picks up an application the panel missed: its notice was lost, or it came while a
  // step was running.
  if (execution)
    setInterval(() => {
      void Promise.resolve(chrome.runtime.sendMessage({ action: "application_pending_intent" }))
        .then((answer) => {
          heldFiles(answer);
          const link = answer?.ok === true ? answer.reviewLink : undefined;
          if (
            typeof link === "string" &&
            (link !== input.value || (isSettled(answer.outcome) && answer.outcome !== closed())) &&
            link !== dismissed &&
            !busy &&
            opening === undefined &&
            document.visibilityState !== "hidden"
          )
            void offerPendingIntent();
        })
        .catch(() => undefined);
    }, WORKER_HEARTBEAT_MS);
  function withdrawQuestions() {
    hideSite();
    pendingOffer?.cancel();
    choiceView?.dispose();
    choiceView = undefined;
  }
  function discard(message = "", hidden = false) {
    // A run already on the page goes on when the panel is only hidden, and so does a form that is
    // opening: both stay in view. In every other case the panel is back now. A run still reports how
    // it ended; anything else is dropped.
    const running = runWaiting && press !== undefined;
    const kept = hidden && (running || opening !== undefined);
    const interrupted = hidden && !kept && press !== undefined;
    if (press) {
      press.ended = !kept;
      press.silent = !running;
      if (!kept) press.button.disabled = false;
    }
    if (!running) press = undefined;
    if (!kept) {
      clearTimeout(opening);
      opening = undefined;
      working.end();
    }
    // Only hidden: what was said of the page is put back with the panel, and never the answers.
    const stood = resting ?? standing();
    const link = input?.value ?? "";
    away = hidden && !kept && !interrupted && link ? (away ?? { link, stood }) : undefined;
    resting = undefined;
    withdrawQuestions();
    wanted = undefined;
    generation++;
    clearTimeout(timer);
    clearTimeout(preparingTimer);
    clearTimeout(recheckTimer);
    delete document.documentElement.dataset.applicationState;
    snapshot = undefined;
    snapshotId = undefined;
    content?.replaceChildren();
    if (interrupted)
      write(
        "This panel was hidden, so it stopped. Nothing was submitted. Press the button again.",
        "error",
      );
    else if (!kept) write(message, message ? "error" : undefined);
    if (input) input.value = "";
    if (openForm) openForm.hidden = true;
    filled = false;
    busy = running;
    if (load) load.disabled = false;
    arrange();
    showCard();
    return chrome.runtime
      .sendMessage({ action: "application_handoff_clear" })
      .catch(() => undefined);
  }
  /** Ends what is shown of the application, and keeps its link: nobody can type it in again. */
  function endPreview(message = "", tone: "error" | undefined = message ? "error" : undefined) {
    const link = input?.value ?? "";
    const before = resting;
    const nothingToFill = before ? before.blocked : blocked;
    const cleared = discard(message);
    if (input) input.value = link;
    write(message, tone, [], nothingToFill);
    resting = before;
    showCard();
    return cleared;
  }
  function expires() {
    if (snapshot && Date.now() >= snapshot.deadline)
      endPreview(
        "Your answers were shown for a minute and are hidden again. Press Copy my answers to see them again.",
      );
  }
  back?.addEventListener("click", () => {
    const stood = resting;
    void endPreview();
    resting = undefined;
    if (stood) restore(stood);
    load.focus({ preventScroll: true });
  });
  load.addEventListener("click", async () => {
    if (busy) return;
    const link = input.value;
    resting ??= standing();
    const pressed = document.activeElement === load;
    const clearing = endPreview();
    busy = true;
    load.disabled = true;
    const current = generation;
    try {
      await clearing;
      if (current !== generation) return;
      const response = await chrome.runtime.sendMessage({
        action: "application_handoff_read",
        reviewLink: link,
      });
      if (current !== generation) return;
      if (
        !response.ok ||
        !response.handoff ||
        typeof response.snapshotId !== "string" ||
        Date.now() >= response.handoff.deadline
      )
        throw new Error();
      snapshot = response.handoff as ApprovedHandoff;
      snapshotId = response.snapshotId;
      nameJob(link, snapshot);
      const rows = inFormOrder(snapshot.fields).map((field) => answerRow(field, current));
      const returnLink = document.createElement("a");
      returnLink.href = snapshot.reviewLink;
      returnLink.textContent = "Open ApplyDash and record whether you submitted";
      returnLink.target = "_blank";
      returnLink.rel = "noopener noreferrer";
      returnLink.referrerPolicy = "no-referrer";
      content.replaceChildren(...rows, returnLink);
      timer = setTimeout(expires, snapshot.deadline - Date.now());
      write({
        headline: ANSWERS,
        rest: "Press one to copy it, then paste it into the form. Nothing is filled or sent for you.",
      });
      if (pressed)
        content
          .querySelector<HTMLElement>("button:not(:disabled), input")
          ?.focus({ preventScroll: true });
    } catch {
      if (current === generation) noAnswers();
    } finally {
      if (current === generation) {
        busy = false;
        load.disabled = false;
      }
    }
  });
  /** The answers could not be shown or copied: the resume still helps where nothing can be filled. */
  const noAnswers = () => {
    if (resting?.blocked) resting.blocked = "resume";
    void endPreview(HANDOFF_FAILURE);
  };
  /** One approved answer with its own Copy. A sensitive one is confirmed before every copy. */
  const answerRow = (field: ApprovedHandoff["fields"][number], current: number) => {
    const name = fieldName(field.fieldKey);
    const row = document.createElement("div");
    row.className = "answer-row";
    const label = document.createElement("p");
    label.textContent = name;
    const value = document.createElement("p");
    value.textContent = field.value;
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "secondary";
    copy.textContent = "Copy";
    copy.setAttribute("aria-label", `Copy ${name}`);
    row.append(label, value);
    if (field.context !== undefined) {
      const context = document.createElement("p");
      context.textContent = `Saved for: ${field.context || "no question named"}`;
      row.append(context);
    }
    let confirmationInput: HTMLInputElement | undefined;
    if (field.restricted) {
      const confirmation = document.createElement("label");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.setAttribute("aria-label", `${name}: the employer asks the same question`);
      confirmationInput = checkbox;
      confirmation.append(checkbox, " The employer asks the same question");
      copy.disabled = true;
      checkbox.addEventListener("change", () => {
        copy.disabled = !checkbox.checked;
      });
      row.append(confirmation);
    }
    copy.addEventListener("click", async () => {
      expires();
      if (
        busy ||
        !snapshot ||
        !snapshotId ||
        current !== generation ||
        (field.restricted && !confirmationInput?.checked)
      )
        return;
      busy = true;
      copy.disabled = true;
      try {
        const result = await chrome.runtime.sendMessage({
          action: "application_handoff_copy",
          snapshotId,
          fieldKey: field.fieldKey,
          confirmed: true,
        });
        expires();
        if (current !== generation || !snapshot) return;
        if (
          !result.ok ||
          typeof result.value !== "string" ||
          result.value !== field.value ||
          (field.restricted && !confirmationInput?.checked)
        )
          throw new Error();
        await navigator.clipboard.writeText(result.value);
        if (current === generation)
          write({
            headline: ANSWERS,
            rest: `Copied: ${name}. Check it in the form before you submit it yourself.`,
          });
      } catch {
        if (current === generation) noAnswers();
      } finally {
        if (current === generation) {
          busy = false;
          if (confirmationInput) confirmationInput.checked = false;
          copy.disabled = field.restricted;
        }
      }
    });
    row.append(copy);
    return row;
  };
  clear.addEventListener("click", async () => {
    dismissed = input.value || taken;
    settled = undefined;
    const running = runWaiting;
    void discard();
    const current = generation;
    if (!running) {
      fillView?.dispose();
      fillView = undefined;
      clearStepChoices();
    }
    preparedFor = undefined;
    if (!execution) return;
    // Closed for good: the worker forgets its Apply, the page it holds and the approved files.
    const cleared = await ask({ action: "application_native_clear" }, ANSWER_MS.quick).catch(
      () => undefined,
    );
    if (cleared?.ok === true) filesHeld = false;
    if (current !== generation || input.value || status.textContent) return showCard();
    if (cleared?.ok !== true)
      write(
        "ApplyDash may still hold this application's files. Press Close this application again, or close this panel.",
        "error",
      );
    else if (running)
      write(
        "Closed. If ApplyDash had started to submit, open ApplyDash and check before you submit again.",
      );
    else showCard();
  });
  formButton?.addEventListener("click", async () => {
    if (busy) return;
    const reviewLink = input.value;
    resting ??= standing();
    const { blocked: nothingToFill } = resting;
    const clearing = endPreview();
    resting = undefined;
    busy = true;
    load.disabled = true;
    const current = generation;
    try {
      await clearing;
      if (current !== generation) return;
      const response = await chrome.runtime.sendMessage({
        action: "application_form_capture",
        reviewLink,
      });
      if (current !== generation) return;
      if (!response.ok || typeof response.observedForm !== "string") throw new Error();
      await navigator.clipboard.writeText(response.observedForm);
      if (current === generation)
        write(
          "The form's questions were copied, without any answer entered there. Paste them into this application's question review in ApplyDash within 60 seconds. Nothing was filled or submitted.",
          undefined,
          [],
          nothingToFill,
        );
    } catch {
      if (current === generation) void endPreview(FORM_CAPTURE_FAILURE);
    } finally {
      if (current === generation) {
        busy = false;
        load.disabled = false;
      }
    }
  });
  document.querySelector("#login")?.addEventListener("click", () => discard());
  document.querySelector("#logout")?.addEventListener("click", () => discard());
  // A token refresh renews the same account's session and ends nothing; anything else does.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (
      area === "session" &&
      Object.hasOwn(changes, "auth0Session") &&
      !isTokenRenewal(changes.auth0Session)
    ) {
      // Another account never gets these answers.
      answerOffer?.dispose();
      answerOffer = undefined;
      settled = undefined;
      job = undefined;
      void discard();
    }
  });
  window.addEventListener("pagehide", () => discard());
  window.addEventListener("focus", expires);
  // The candidate went from the panel to the page, perhaps to press the employer's Apply button.
  window.addEventListener("blur", () => lookLater());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") discard("", true);
    else {
      expires();
      // Hiding the panel emptied the link. An application still waiting puts it, and the card, back.
      if (!input.value) void offerPendingIntent();
    }
  });
  // Every message, question and result is put in the card: whatever appears there shows it.
  new MutationObserver(showCard).observe(section, {
    attributeFilter: ["data-phase", "data-status", "data-step-state"],
    characterData: true,
    childList: true,
    subtree: true,
  });
  arrange();
  showCard();
}
