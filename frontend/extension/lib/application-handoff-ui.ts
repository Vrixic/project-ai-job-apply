import { followActiveTab } from "./active-tab-follow";
import { type AnswerOfferView, showAnswerOffer } from "./answer-offer-view";
import type { ApprovedHandoff } from "./application-handoff";
import { FORM_CAPTURE_FAILURE, HANDOFF_FAILURE } from "./application-handoff";
import {
  type ChoiceResult,
  type ChoiceResultsView,
  choiceSummary,
  isChoiceResult,
  showChoiceResults,
} from "./choice-results";
import { extensionConfiguration } from "./config";
import { type DraftOffer, offerDrafts } from "./draft-choice";
import { STEPPED_BUDGET_MS } from "./execution-budget";
import { parseFillProgressMessage } from "./fill-progress";
import { type FillProgressView, showFillProgress } from "./fill-progress-view";
import { formFoundText, formRefusedText } from "./form-link-view";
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

/** Popup/side-panel memory only. No document content or persistent handoff queue. */
const NOTE_FIELDS: Readonly<Record<string, string>> = {
  "education.school": "School",
  "education.degree": "Degree",
  "education.field": "Discipline",
  "authorization.us_authorized": "Work authorization",
  "job.salary_expectation": "Salary",
};

const UNPLACED_FILES: Readonly<Record<string, string>> = {
  "documents.resume": "resume",
  "documents.cover_letter": "cover letter",
};

/** The pages of an application of several pages (ADR-063), by the code a note names them with. */
const PAGE_NAMES: Readonly<Record<string, string>> = {
  autofill: "the resume page",
  my_information: "My Information",
  my_experience: "My Experience",
  application_questions: "Application Questions",
  my_availability: "My Availability",
  voluntary_disclosures: "Voluntary Disclosures",
  self_identify: "Self Identify",
  sign_in: "the sign-in page",
  website: "this page",
  other: "a page ApplyDash does not fill",
};

/** Shown when this build may not act on the employer site on screen (its registry gate is closed). */
const SWITCHED_OFF =
  "Autofill is switched off for this employer site in this build of the extension, so nothing can be filled here. Fill in the page yourself. (A Workday site needs the owner's authorization record in the build.)";

/** Answers the fill gave from the owner's standing instruction, for the candidate to check. */
const ASSUMED: Record<string, string> = {
  "workday.previous_worker":
    "Autofill answered No to having worked for this employer before: change it on the page if that is wrong.",
  "workday.source":
    "Autofill answered Other (applydash.ai) to how you heard about the job: change it if you prefer.",
  "workday.source_job_alert":
    "Autofill answered Workday, Job Alert to how you heard about the job: change it if you prefer.",
  "workday.source_workday":
    "The list had no Other, so Autofill answered Workday to how you heard about the job: change it if you prefer.",
  "workday.phone_code": "Autofill set the phone country code from your address country: check it.",
};

const HISTORY_SECTIONS: Record<string, { name: string; one: string; many: string }> = {
  work: { name: "Work Experience", one: "job", many: "jobs" },
  education: { name: "Education", one: "school", many: "schools" },
};

const HISTORY_DETAILS: Record<string, string> = {
  title: "Job Title",
  company: "Company",
  location: "Location",
  start_date: "From",
  end_date: "To",
  description: "Role Description",
  current: "I currently work here",
  school: "School or University",
  degree: "Degree",
  field: "Field of Study",
};

/** Why a list answer was left, in words. */
const LIST_LEFT: Record<string, string> = {
  input: "its search box could not be used",
  open: "its list did not open or showed no results",
  options: "its list showed no options",
  match: "its list did not have your saved answer",
  several: "its list had more than one match",
  take: "the page did not keep the choice",
};

/** A `history:<section>:<what>[:<count>]` note in words (ADR-063 amendment 2026-12-14). */
export function historyNote(note: string): string[] {
  const [, part = "", what = "", count = "", details = ""] = note.split(":");
  if (part === "error")
    return ["Autofill stopped while adding your work history or education: check those sections."];
  const section = HISTORY_SECTIONS[part];
  if (!section) return [];
  const n = /^[0-9]{1,3}$/u.test(count) ? Number(count) : 0;
  if (what === "added" && n)
    return [
      `Autofill added ${n} ${n === 1 ? section.one : section.many} to ${section.name} from your profile: check ${n === 1 ? "it" : "them"}.`,
    ];
  // Said entry by entry by the "missed" notes.
  if (what === "left") return [];
  if (what === "missed" && n) {
    // A list detail may carry why it was left: "school-match".
    const left = details.split(".").map((detail) => detail.split("-"));
    const names = left.flatMap(([key = "", why = ""]) => {
      const name = HISTORY_DETAILS[key];
      return name ? [LIST_LEFT[why] ? `${name} (${LIST_LEFT[why]})` : name] : [];
    });
    if (!names.length) return [];
    const degree = left.some(([key, why]) => key === "degree" && why === "match")
      ? " If the Degree list names specific degrees, such as Bachelor of Science, choose yours under Education in your ApplyDash profile and prepare the application again."
      : "";
    return [`${section.name} ${n}: Autofill left ${names.join(", ")} for you to fill.${degree}`];
  }
  if (what === "present")
    return [
      `${section.name} already had entries on the page, so Autofill only completed the ones that match your profile and added none.`,
    ];
  if (what === "undescribed" && n)
    return [
      `${section.name} ${n}: this application carries no Role Description for this job. Add Achievements to the job under Experience in your ApplyDash profile, then prepare the application again.`,
    ];
  if (what === "unlocated" && n)
    return [
      `${section.name} ${n}: this application carries no Location for this job. Add it to the job under Experience in your ApplyDash profile, then prepare the application again.`,
    ];
  if (what === "section")
    return [
      `Autofill did not find the ${section.name} section on the page: add your entries yourself.`,
    ];
  if (what === "add")
    return [`Autofill could not add another entry to ${section.name}: add the rest yourself.`];
  return [];
}

/** What the fill left to the candidate, in words. The codes carry no page text and no value. */
function fillNotes(notes: unknown): string {
  if (!Array.isArray(notes)) return "";
  const parts: string[] = [];
  for (const note of notes) {
    if (typeof note !== "string") continue;
    const [kind, rest = "", count = ""] = note.split(":");
    const page = PAGE_NAMES[rest];
    if (kind === "review")
      parts.push(
        "Autofill went through the pages and stopped on Review. Read every page there and submit it yourself.",
      );
    else if (kind === "waits" && page && /^[0-9]{1,3}$/u.test(count))
      parts.push(
        `Autofill stopped on ${page}: ${count} required question${count === "1" ? " has" : "s have"} no answer. Answer ${count === "1" ? "it" : "them"} and continue on the page yourself.`,
      );
    else if (kind === "blocked" && page)
      parts.push(
        `Autofill stopped on ${page}: the page did not move on. Check the messages on the page, fix what it asks for and continue yourself.`,
      );
    else if (kind === "manual" && page)
      parts.push(
        `Autofill stopped on ${page} and did not press its button. Check the page and continue yourself.`,
      );
    else if (kind === "skipped" && page)
      parts.push(`${page} was not filled by ApplyDash: go back and check it before you submit.`);
    else if (kind === "halt")
      parts.push(
        `Autofill stopped part-way on a page (at ${note.slice(5)}): check the fields it did not fill.`,
      );
    else if (kind === "drafted" && /^[0-9]{1,2}$/u.test(rest))
      parts.push(
        `AI wrote ${rest} text answer${rest === "1" ? "" : "s"} from your profile: read ${rest === "1" ? "it" : "them"} before you submit.`,
      );
    else if (kind === "own_details")
      parts.push("Your name or today's date was filled in where the form asked: check it.");
    else if (kind === "step_left") parts.push("One page could not be read and was left to you.");
    else if (kind === "history") parts.push(...historyNote(note));
    else if (kind === "assumed" && ASSUMED[rest]) parts.push(ASSUMED[rest]);
    else if (kind === "other" && NOTE_FIELDS[rest])
      parts.push(
        `${NOTE_FIELDS[rest]} was not in the board's list, so Other was chosen: check it.`,
      );
    else if (kind === "empty" && NOTE_FIELDS[rest])
      parts.push(`${NOTE_FIELDS[rest]} has no saved value: add it in your ApplyDash profile.`);
    else if (kind === "near" && NOTE_FIELDS[rest])
      parts.push(
        `${NOTE_FIELDS[rest]}: none of the ranges held your salary, so the closest one was chosen: check it.`,
      );
    else if (kind === "check" && NOTE_FIELDS[rest])
      parts.push(
        `${NOTE_FIELDS[rest]}: your United States answer does not settle a question that names another country, so it is left to you.`,
      );
    else if (kind === "check" && UNPLACED_FILES[rest])
      parts.push(
        `Autofill could not confirm your ${UNPLACED_FILES[rest]} on the page: check that it is attached once.`,
      );
    else if (kind === "kept" && UNPLACED_FILES[rest])
      parts.push(
        `The page already had a file where your ${UNPLACED_FILES[rest]} goes, so Autofill kept it and did not add another. To use the ApplyDash one, delete that file on the page and run Autofill again.`,
      );
    else if (kind === "several" && UNPLACED_FILES[rest])
      parts.push(
        `The page has more than one file, or an old one Autofill could not remove, where your ${UNPLACED_FILES[rest]} goes: keep one and delete the others.`,
      );
    else if (kind === "unplaced" && UNPLACED_FILES[rest])
      parts.push(
        `Your ${UNPLACED_FILES[rest]} was not attached: the employer page has no single upload place for it. Attach it yourself if the page asks for one.`,
      );
    else if (kind === "needs" && /^[0-9]{1,3}$/u.test(rest))
      parts.push(
        `${rest} required question${rest === "1" ? "" : "s"} still need${rest === "1" ? "s" : ""} you.`,
      );
  }
  return parts.length ? ` ${parts.join(" ")}` : "";
}

/** Nothing on an unknown website is known to confirm an application (ADR-071). */
const afterSubmit = (notes: unknown) =>
  Array.isArray(notes) &&
  notes.some((note) => typeof note === "string" && /^[a-z]+:website(?::|$)/u.test(note))
    ? "ApplyDash cannot see on this site whether you submitted: if you do, say so on the ApplyDash website."
    : "If you submit it and the employer confirms it, ApplyDash records it.";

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

export function mountApplicationHandoff() {
  const section = document.querySelector<HTMLElement>("#application-handoff");
  if (!section || !extensionConfiguration.applicationHandoffWebOrigin) return;
  const privacy = document.querySelector<HTMLElement>(".privacy");
  if (privacy)
    privacy.textContent =
      "Explicit job/question capture excludes entered form values. Approved application answers are shown temporarily in extension memory; copying creates a clipboard copy under your control.";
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
    if (leaving) document.querySelector<HTMLElement>("#inspect")?.focus({ preventScroll: true });
  };
  /** The panel's one status line. An error looks like one and is announced at once. */
  const write = (text: string, tone?: "error") => {
    status.setAttribute("role", tone ? "alert" : "status");
    status.setAttribute("aria-live", tone ? "assertive" : "polite");
    if (tone) status.dataset.tone = tone;
    else delete status.dataset.tone;
    status.textContent = text;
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
  let stepConfirmed = 0;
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
    stepConfirmed = 0;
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
          if (chosen) stepConfirmed += 1;
          return chosen;
        }),
      );
    if (!press?.cancelled && !press?.ended)
      write(`Filling in your application. Nothing is submitted.${choiceSummary(result)}`);
  };
  /** What AI answered over the whole run. What is still open is said by the run's own notes. */
  const stepChoiceText = () => {
    if (!stepResults.length) return "";
    const applied = stepResults.flatMap((result) => result.applied);
    const unavailable = stepResults.find((result) => result.unavailable)?.unavailable;
    return choiceSummary(
      {
        asked: stepResults.reduce((sum, result) => sum + result.asked, 0),
        applied,
        proposals: stepConfirmed ? stepResults.flatMap((result) => result.proposals) : [],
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
    working.end();
    showCard();
  };
  /** How a press ended. Not shown over a newer press, nor after the panel stopped listening. */
  const tell = (own: Press, text: string, tone?: "error") => {
    if (own.silent || (press && press !== own)) return;
    // The result comes first; what was filled is listed below it.
    fillView?.below();
    write(text, tone);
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
      fillView = showFillProgress(
        status,
        cancelFill,
        async (index, label) => {
          const answer = await chrome.runtime.sendMessage({
            action: "application_native_show_question",
            index,
            label,
          });
          return answer?.ok === true && answer.shown === true;
        },
        async () => {
          const answer = await chrome.runtime.sendMessage({ action: "application_native_restart" });
          return answer?.ok === true;
        },
      );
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
  const nativeInstructions = section.querySelector<HTMLElement>("[data-native-instructions]");
  if (nativeInstructions && extensionConfiguration.applicationExecutionEnabled)
    nativeInstructions.hidden = false;
  // A job shared from the employer's own website: its form may be on one of the four systems, behind
  // the page on screen (ADR-070). The panel goes there by itself, once for a pending Apply.
  const openForm = section.querySelector<HTMLButtonElement>("[data-native-open-form]");
  const lookForForm = async (own: Press, reviewLink: string, waiting: Wanted | undefined) => {
    let found: { ok?: unknown; stage?: unknown } | undefined;
    // Many employer pages add the form by script a moment after they load.
    for (let look = 0; look < FORM_LOOKS; look++) {
      if (look) await new Promise((resolve) => setTimeout(resolve, FORM_LOOK_AGAIN_MS));
      if (own.silent || own.ended) break;
      found = await ask({ action: "application_native_find_form", reviewLink }, ANSWER_MS.page);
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
      if (status.textContent === said && !(await activeTabKey())?.visible) write(goOn);
      return;
    }
    if (answer.declined === true) return;
    siteView = showSiteAccess(status, site, (allowed) => {
      siteView = undefined;
      if (!allowed) {
        write(
          `${site} was not allowed. Autofill still works: click the ApplyDash icon on the page with the application form.`,
        );
        return;
      }
      write(goOn);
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
  const endOpening = (text: string, tone?: "error") => {
    if (opening === undefined) return;
    clearTimeout(opening);
    opening = undefined;
    working.end();
    write(text, tone);
  };
  /** The employer page is being opened: the view stays until it is prepared, a step of its own. */
  const awaitPage = (own: Press, late: string) => {
    if (press !== own) return;
    press = undefined;
    busy = false;
    own.button.disabled = false;
    opening = setTimeout(() => endOpening(late, "error"), OPENING_MS);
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
      tell(own, foundText);
      if (openForm) openForm.hidden = false;
      return { said: true };
    }
    if (refusedText) {
      const next = refusedTone(found?.stage) === undefined;
      if (!next) wanted = undefined;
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
        );
      }
    } catch {
      if (own.silent || own.ended) return;
      openForm.hidden = false;
      tell(
        own,
        "The application form could not be opened. Press Open the application form to try again.",
        "error",
      );
    } finally {
      if (waiting) awaitPage(own, FORM_LATE);
      else release(own);
    }
  });
  section
    .querySelector<HTMLButtonElement>("[data-native-clear]")
    ?.addEventListener("click", async ({ currentTarget }) => {
      if (!extensionConfiguration.applicationExecutionEnabled) return;
      const button = currentTarget as HTMLButtonElement;
      button.disabled = true;
      wanted = undefined;
      if (openForm) openForm.hidden = true;
      endOpening("");
      // Whatever was pressed before goes no further; a run already sent still reports how it ended.
      if (press) {
        press.ended = true;
        press.button.disabled = false;
      }
      working.end();
      withdrawQuestions();
      fillView?.dispose();
      fillView = undefined;
      clearStepChoices();
      try {
        const cleared = await ask({ action: "application_native_clear" }, ANSWER_MS.quick);
        if (!cleared.ok) throw Error();
        preparedFor = undefined;
        filesHeld = false;
        write(
          "Approved file transfer cleared. If Apply had started, review the workspace before any further submission.",
        );
      } catch {
        write(
          "The approved file transfer could not be cleared. Press Clear approved file transfer again, or close this panel.",
          "error",
        );
      } finally {
        button.disabled = false;
      }
    });
  for (const action of ["select", "clear", "fill", "apply"] as const) {
    const button = section.querySelector<HTMLButtonElement>(`[data-native-${action}]`);
    if (!button || !extensionConfiguration.applicationExecutionEnabled) continue;
    button.hidden = false;
    if (action === "clear") continue;
    button.addEventListener("click", async () => {
      const own = begin(button);
      if (!own) return;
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
        let draftNote = "";
        let choiceText = "";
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
            choiceText = choiceSummary(result);
            if (result.applied.length || result.proposals.length) {
              const confirmed = { chosen: 0, declined: 0 };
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
                if (chosen) confirmed.chosen += 1;
                else confirmed.declined += 1;
                return chosen && answer?.remembered === false ? "not_saved" : chosen;
              });
              choiceView = view;
              if (result.proposals.length) {
                working.asking(() => view.dispose());
                write("Confirm or skip the answers below. The fill starts after that.");
                if ((await view.settled) === "cancelled") own.cancelled = true;
                if (stopped(own)) return;
                // Every answer is settled now: say what was chosen, not what waited.
                choiceText = choiceSummary(result, confirmed);
              }
            }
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
              draftNote =
                drafted?.ok === true && drafted.drafted > 0
                  ? ` Answers were written for ${drafted.drafted} ${drafted.drafted === 1 ? "question" : "questions"}: read ${drafted.drafted === 1 ? "it" : "them"} before you submit.`
                  : drafted?.ok === true
                    ? " No answer could be written (the question needs your own words, or your profile has too little to go on)."
                    : ` The answers could not be written${typeof drafted?.stage === "string" && drafted.stage ? ` (stopped at: ${drafted.stage})` : ""}.`;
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
          tell(own, `${SWITCHED_OFF} Nothing was filled or submitted.`, "error");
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
            "The last Autofill used this application's approval, or it has run out. On the ApplyDash website, answer whether you submitted, then press Apply again: Autofill then starts from the page you are on. Nothing was filled or submitted.",
            "error",
          );
          return;
        }
        // Read before any attempt exists: a page no run starts on.
        if (response.stage === "page-inspect") {
          tell(
            own,
            "Autofill could not start on this page (stopped at: page-inspect). It may still be loading, or be one Autofill never fills, such as sign-in or Review. Go to the page you want filled, or reload it, then press the button again. Nothing was filled or submitted.",
            "error",
          );
          return;
        }
        // The questions the run ended on without an answer: the list below names each one.
        const last = fillView?.state.step;
        const yours =
          last?.state === "waiting" && last.names?.length
            ? " The questions under Needs your answer are yours: press one to go to it."
            : "";
        const where =
          typeof response.stage === "string" && response.stage
            ? ` (stopped at: ${response.stage})`
            : "";
        // What the page run reported and the step it reached: names only, never a value or page text.
        const pageRun =
          typeof response.result === "string"
            ? ` (page run: ${response.result}${typeof response.pageStage === "string" && response.pageStage ? `, at ${response.pageStage}` : ""})`
            : "";
        if (own.cancelled && (shown === "fill" || shown === "apply")) {
          tell(
            own,
            shown === "apply" && response.outcome === "confirmed"
              ? "The employer confirmed submission before Cancel reached the page. Return to the application workspace to view history."
              : shown === "apply"
                ? `Cancelled. Fields already filled stay on the employer page. Return to the application workspace to review this attempt before trying again.${where}`
                : "Cancelled. Nothing was submitted. Fields already filled stay on the employer page: check them, finish the form yourself, or leave it.",
          );
          return;
        }
        if (shown === "fill") {
          tell(
            own,
            response.ok && response.result === "challenge_required"
              ? `Filled for your review. Nothing was submitted. Check the employer page; submit it yourself or leave it. ${afterSubmit(response.notes)}${draftNote}${fillNotes(response.notes)}${choiceText}${stepChoiceText()}${yours}`
              : `The page could not be filled completely. Nothing was submitted. Check the employer page and try again.${where}${pageRun}`,
            response.ok && response.result === "challenge_required" ? undefined : "error",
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
          tell(
            own,
            response.ok && response.outcome === "confirmed"
              ? "The employer confirmed submission. Return to the application workspace to view history."
              : response.outcome === "unknown"
                ? `The submission outcome is uncertain. Return to the workspace to review it; do not submit again.${where}${pageRun}`
                : response.result === "precondition_failed"
                  ? // The page was not ready before anything was filled or clicked (for example a
                    // required question that only the candidate can answer is still empty).
                    `Nothing was submitted: the employer page was not ready. A required question may still need your own answer. Answer it on the page, record this attempt as not submitted in the application workspace, then try again.${where}${pageRun}`
                  : `Not submitted by the extension, or not confirmed. Check the employer page, finish by hand if needed, then record the outcome in the application workspace.${fillNotes(response.notes)}${where}${pageRun}`,
            response.ok && response.outcome === "confirmed" ? undefined : "error",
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
            ? "Employer tab selected. Your own uploaded resume is ready to attach. Transfer availability still depends on adapter acceptance."
            : "Employer tab selected for one minute. Your generated resume is sent from the application workspace tab automatically; keep that tab open. Transfer availability still depends on adapter acceptance.",
        );
      } catch (error) {
        if (action === "select") wanted = undefined;
        // Clear or sign-out already said so; only an Apply that may have started still matters.
        if (own.ended && action !== "apply") return;
        const noAnswer = (error as { stage?: unknown } | undefined)?.stage === NO_ANSWER;
        const where =
          (action === "select" || action === "fill" || action === "apply") &&
          error instanceof Error &&
          "stage" in error &&
          error.stage
            ? ` (stopped at: ${String(error.stage)})`
            : "";
        const signedOut =
          action === "select" &&
          error instanceof Error &&
          "stage" in error &&
          error.stage === "sign-in";
        // This build may not act on this employer site (kill switch off, or no accepted evidence).
        const switchedOff =
          action === "select" &&
          error instanceof Error &&
          "stage" in error &&
          error.stage === "provider-off";
        const refusedForm =
          action === "select" && error instanceof Error && "stage" in error
            ? formRefusedText(error.stage)
            : undefined;
        tell(
          own,
          noAnswer
            ? `The extension has not answered for a long time, so this panel stopped waiting. ${
                own.uncertain
                  ? "It is not known whether the application was submitted. Check the employer page and review the application workspace before trying again."
                  : action !== "select"
                    ? "Nothing was submitted. Check the employer page, reload it, then press the button again."
                    : "Nothing was filled. Reload the employer page, then press Use this employer page again."
              }`
            : action === "apply"
              ? `Apply could not complete. Review the application workspace before trying any further submission.${where}`
              : action === "fill"
                ? `The page could not be filled. Nothing was submitted. Select the employer page again and retry.${where}`
                : signedOut
                  ? "Sign in to ApplyDash in this panel first, then press Apply on the website again."
                  : refusedForm
                    ? refusedForm
                    : switchedOff
                      ? SWITCHED_OFF
                      : `The file transfer could not be selected. Check the employer tab, current approval and extension sign-in.${where}`,
          refusedForm && refusedTone((error as { stage?: unknown }).stage) === undefined
            ? undefined
            : "error",
        );
        if (
          refusedForm &&
          SITE_STAGES.includes(String((error as { stage?: unknown }).stage)) &&
          !own.ended &&
          !own.silent
        )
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
    showCard();
  };
  const heldFiles = (answer: { ok?: unknown; filesHeld?: unknown } | undefined) => {
    if (answer?.ok !== true) return;
    filesHeld = answer.filesHeld === true;
    showCard();
  };
  const offerPendingIntent = async () => {
    if (!extensionConfiguration.applicationExecutionEnabled || busy) return;
    clearTimeout(recheckTimer);
    try {
      const response = (await chrome.runtime.sendMessage({
        action: "application_pending_intent",
      })) as
        | { ok?: boolean; reviewLink?: unknown; preparingUntilMs?: unknown; filesHeld?: unknown }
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
        );
        showPreparing(waiting ? (response.preparingUntilMs as number) : undefined);
        return;
      }
      // The application is ready, so its review link is known: set it now, whatever the employer
      // page is doing, and show the panel only with the link in place. The latest Apply counts.
      takeOver(response.reviewLink);
      showPreparing(undefined);
      const page = await activeTabKey();
      if (page?.key === preparedFor) return;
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
        endOpening(next);
        write(next);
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
  if (extensionConfiguration.applicationExecutionEnabled)
    setInterval(() => {
      void Promise.resolve(chrome.runtime.sendMessage({ action: "application_pending_intent" }))
        .then((answer) => {
          heldFiles(answer);
          const link = answer?.ok === true ? answer.reviewLink : undefined;
          if (
            typeof link === "string" &&
            link !== input.value &&
            link !== dismissed &&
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
    busy = running;
    if (load) load.disabled = false;
    showCard();
    return chrome.runtime
      .sendMessage({ action: "application_handoff_clear" })
      .catch(() => undefined);
  }
  /** Ends what is shown of the application, and keeps its link: nobody can type it in again. */
  function endPreview(message = "") {
    const link = input?.value ?? "";
    const cleared = discard(message);
    if (input) input.value = link;
    showCard();
    return cleared;
  }
  function expires() {
    if (snapshot && Date.now() >= snapshot.deadline)
      endPreview("This preview expired. Press Load approved answers again.");
  }
  load.addEventListener("click", async () => {
    if (busy) return;
    const link = input.value;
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
      const heading = document.createElement("h3");
      heading.textContent = `${snapshot.title} · ${snapshot.company}`;
      content.replaceChildren(heading);
      const returnLink = document.createElement("a");
      returnLink.href = snapshot.reviewLink;
      returnLink.textContent = "Return to application review and record submission status";
      returnLink.target = "_blank";
      returnLink.rel = "noopener noreferrer";
      returnLink.referrerPolicy = "no-referrer";
      content.append(returnLink);
      for (const field of snapshot.fields) {
        const row = document.createElement("div");
        const label = document.createElement("p");
        label.textContent = field.fieldKey;
        const value = document.createElement("p");
        value.textContent = field.value;
        const copy = document.createElement("button");
        copy.type = "button";
        copy.textContent = `Copy ${field.fieldKey}`;
        row.append(label, value);
        if (field.context !== undefined) {
          const context = document.createElement("p");
          context.textContent = `Saved answer context: ${field.context || "none specified"}`;
          row.append(context);
        }
        let confirmationInput: HTMLInputElement | undefined;
        if (field.restricted) {
          const confirmation = document.createElement("label");
          const checkbox = document.createElement("input");
          checkbox.type = "checkbox";
          confirmationInput = checkbox;
          confirmation.append(
            checkbox,
            " I checked this answer and the employer question/context match.",
          );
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
              write(
                "Approved answer copied. Check it in the employer form before submitting yourself.",
              );
          } catch {
            if (current === generation) void endPreview(HANDOFF_FAILURE);
          } finally {
            if (current === generation) {
              busy = false;
              if (confirmationInput) confirmationInput.checked = false;
              copy.disabled = field.restricted;
            }
          }
        });
        row.append(copy);
        content.append(row);
      }
      timer = setTimeout(expires, snapshot.deadline - Date.now());
      write(
        "Manual completion only. No fields are filled and nothing is submitted by the extension.",
      );
    } catch {
      if (current === generation) void endPreview(HANDOFF_FAILURE);
    } finally {
      if (current === generation) {
        busy = false;
        load.disabled = false;
      }
    }
  });
  clear.addEventListener("click", async () => {
    dismissed = input.value || taken;
    void discard();
    const current = generation;
    // A run may have used the files since this panel last knew: ask before saying they are held.
    await ask({ action: "application_pending_intent" }, ANSWER_MS.quick)
      .then(heldFiles)
      .catch(() => undefined);
    if (filesHeld && current === generation && !input.value && !busy && !status.textContent)
      write(
        "The link is cleared. ApplyDash still holds the approved files for this application: press Clear approved file transfer to remove them.",
      );
  });
  section
    .querySelector<HTMLButtonElement>("[data-handoff-form]")
    ?.addEventListener("click", async () => {
      if (busy) return;
      const reviewLink = input.value;
      const clearing = endPreview();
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
            "Question structure copied without entered answers. Paste it into the matching application's question review within 60 seconds. Clipboard copies remain under your control.",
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
      void discard();
    }
  });
  window.addEventListener("pagehide", () => discard());
  window.addEventListener("focus", expires);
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
  showCard();
}
