import type { BasicsSection, MissingBasic } from "./application-basics";
import { SCREENING_QUESTIONS } from "./screening-questions";

export type SetupStepKey = "resume" | "details" | "questions" | "extension";

export interface SetupStep {
  key: SetupStepKey;
  title: string;
  detail: string;
  /** The words of the button that opens the step. */
  action: string;
  done: boolean;
  /** It helps, but nobody needs it to apply, so it is listed apart and not counted. */
  optional?: true;
  /** What is still missing in this step, in the order it is asked. */
  missing: readonly MissingBasic[];
}

const STEP_OF: Readonly<Record<BasicsSection, SetupStepKey>> = {
  resume: "resume",
  personal: "details",
  education: "details",
  workExperience: "details",
  screening: "questions",
  salary: "questions",
  preferences: "questions",
};

/** Short names for a list on one line; the full question stands beside its field. */
const SHORT: Readonly<Record<string, string>> = {
  name: "first and last name",
  email: "email",
  phone: "phone",
  country: "country",
  education: "education",
  workExperience: "work experience",
  "authorization.us_authorized": "permission to work in the United States",
  "authorization.sponsorship_required": "visa sponsorship",
  "authorization.work_countries": "countries you can work in",
  salary: "salary",
  preferences: "moving and start date",
  relocation: "moving for a job",
  start: "start date",
};

const DETAILS_ASKED = 6;
/** The required questions about permission to work, and salary, moving and start date. */
const QUESTIONS_ASKED = SCREENING_QUESTIONS.filter((item) => item.required).length + 3;

/** Unsaved job preferences are one missing item that holds two of the questions. */
const asked = (items: readonly MissingBasic[]) =>
  items.reduce((total, item) => total + (item.key === "preferences" ? 2 : 1), 0);

const stillNeeded = (items: readonly MissingBasic[]) =>
  `Still needed: ${items.map((item) => SHORT[item.key] ?? item.label).join(", ")}`;

/**
 * What a candidate does once before applying, as steps in the order that saves the most typing: the
 * resume fills in much of the rest. `extension` is undefined where the website has no extension to
 * offer, and the step is then left out. It never decides whether the candidate can apply.
 */
export function setupSteps(
  missing: readonly MissingBasic[],
  extension: "installed" | "missing" | undefined,
): SetupStep[] {
  const of = (key: SetupStepKey) => missing.filter((item) => STEP_OF[item.section] === key);
  const resume = of("resume");
  const details = of("details");
  const questions = of("questions");
  const steps: SetupStep[] = [
    {
      key: "resume",
      title: "Add your resume",
      detail: "We fill in what we can from it",
      action: "Add",
      done: resume.length === 0,
      missing: resume,
    },
    {
      key: "details",
      title: "Check your details",
      detail:
        details.length === 0 || asked(details) === DETAILS_ASKED
          ? "Name, email, phone, country, education and work"
          : stillNeeded(details),
      action: "Check",
      done: details.length === 0,
      missing: details,
    },
    {
      key: "questions",
      title: `Answer ${QUESTIONS_ASKED} common questions`,
      detail:
        questions.length === 0 || asked(questions) === QUESTIONS_ASKED
          ? "Permission to work, salary, moving and start date"
          : stillNeeded(questions),
      action: "Answer",
      done: questions.length === 0,
      missing: questions,
    },
  ];
  if (extension)
    steps.push({
      key: "extension",
      title: "Add the browser extension",
      detail: "It fills in the employer's form, in Chrome on a computer",
      action: "Get it",
      done: extension === "installed",
      optional: true,
      missing: [],
    });
  return steps;
}

/**
 * Says that this account chose to look at jobs first, or has everything it needs, so that opening
 * the site goes straight to the jobs. It holds a one-way key of the account and nothing about it.
 */
export const SETUP_SETTLED_COOKIE = "applydash_setup_settled";
const A_YEAR_IN_SECONDS = 31_536_000;

export function settleSetup(accountKey: string): void {
  if (!/^[0-9a-f]{1,64}$/u.test(accountKey)) return;
  // biome-ignore lint/suspicious/noDocumentCookie: the Cookie Store API is not in every browser
  document.cookie = `${SETUP_SETTLED_COOKIE}=${accountKey}; Max-Age=${A_YEAR_IN_SECONDS}; Path=/; SameSite=Lax`;
}

const COMPLETE_KEY = "applydash-setup-complete";

/**
 * Whether this account was seen with everything an application needs, so the line above the jobs
 * does not read the whole profile on every visit. Only a hint: Apply always checks by itself.
 */
export function setupWasComplete(accountKey: string): boolean {
  try {
    return accountKey !== "" && window.localStorage.getItem(COMPLETE_KEY) === accountKey;
  } catch {
    return false;
  }
}

export function rememberSetupComplete(accountKey: string): void {
  try {
    if (accountKey) window.localStorage.setItem(COMPLETE_KEY, accountKey);
  } catch {
    // Without storage the profile is only read again on the next visit.
  }
}

const RETURN_KEY = "applydash-setup-return";

/** Remembers the job someone pressed Apply on, so a finished step can lead back to it. */
export function rememberReturn(): void {
  try {
    window.sessionStorage.setItem(
      RETURN_KEY,
      `${window.location.pathname}${window.location.search}`,
    );
  } catch {
    // Without storage the way back leads to the steps instead.
  }
}

/** The way back from a step opened with `from=setup` or `from=apply`, if it was opened that way. */
export function setupReturn(): { href: string; label: string } | undefined {
  const from = new URLSearchParams(window.location.search).get("from");
  if (from === "apply") {
    let saved: string | null = null;
    try {
      saved = window.sessionStorage.getItem(RETURN_KEY);
    } catch {
      // Same as never saved.
    }
    if (saved && /^\/jobs(?:\/[^/\\?#]+)?(?:\?[^\\#]*)?$/u.test(saved))
      return { href: saved, label: "Back to the job" };
  }
  return from === "apply" || from === "setup"
    ? { href: "/get-ready", label: "Back to Get ready to apply" }
    : undefined;
}
