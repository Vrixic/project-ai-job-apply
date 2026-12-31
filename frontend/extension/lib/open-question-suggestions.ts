import type { ApplicationExecutionCommand } from "@ai-job-apply/api-contracts";
import { mapFormFields } from "@ai-job-apply/ats-sdk/mapping";
import { mayAskAi } from "@ai-job-apply/ats-sdk/plan";
import { unitedStatesAnswerMayApply } from "@ai-job-apply/ats-sdk/work-country";
import { type SavedAnswer, savedOption } from "./saved-answers";

/**
 * Answers the extension can suggest, but not give, to a question the approved packet does not settle
 * (ADR-061 amendment 2026-12-30). A fixed rule reads what the candidate saved and says why; AI has no
 * part in it. Nothing is chosen on the page until the candidate presses the answer. A question with
 * nothing to suggest is asked in the panel all the same, with the reason, so none is left unasked.
 */

interface Question {
  ref: string;
  question: string;
  options: readonly string[];
}
type Fields = ApplicationExecutionCommand["fields"];

export interface Suggestion {
  ref: string;
  question: string;
  /** Why this answer is suggested, or what pressing one does. Shown to the candidate as text. */
  note: string;
  /** The suggested option. Absent when the candidate has to pick one of `options`. */
  option?: string;
  /** The employer's own options. */
  options: string[];
  /** The candidate's press is also kept in their Profile for the next application. */
  remember?: true;
}

/** A question AI may be asked; `note` is what the panel says when AI does not settle it either. */
export interface AskedQuestion {
  ref: string;
  question: string;
  options: string[];
  /** Absent for a question that is answered on the employer's page only, such as a consent. */
  note?: string;
}

type Reason = Pick<Suggestion, "option" | "note">;

/** What the platform accepts in one request to AI. A longer list or a later question is asked here. */
const AI_QUESTIONS = 10;
const AI_OPTIONS = 12;

/** Saved like any answer of the candidate's own: it is listed, and can be changed, in the Profile. */
export const MESSAGES_QUESTION =
  "Do you want WhatsApp or text messages from employers about your applications?";

/** The packet carries at most this many jobs, so a full list may not be the whole history. */
const PACKET_JOBS = 10;

const yesNo = (options: readonly string[]) => {
  const find = (word: string) => options.find((option) => option.trim().toLowerCase() === word);
  const yes = find("yes");
  const no = find("no");
  return options.length === 2 && yes !== undefined && no !== undefined ? { yes, no } : undefined;
};

const LEGAL_SUFFIX =
  /[\s,]+(?:inc|incorporated|llc|ltd|limited|corp|corporation|co|company|plc|gmbh|ag|pbc|lp|llp)\.?$/iu;
const employerName = (name: string) =>
  name.normalize("NFKC").replace(/\s+/gu, " ").trim().replace(LEGAL_SUFFIX, "").toLowerCase();
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
/** The name as a whole word: "Meta" is not in "Metaphor". */
const names = (text: string, name: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}])${escaped(name)}(?![\\p{L}\\p{N}])`, "iu").test(text);

const WORKED_THERE =
  /^(?:have|has|are|were|did|do)\s+you\b.*\b(?:been\s+employed|employed\s+(?:by|at|with)|work(?:ed)?\s+(?:for|at|with)|employee\s+(?:of|at))\b/iu;
/** Another person, another kind of work or a period: the work history does not answer those. */
const NOT_ONLY_EMPLOYED =
  /\b(?:relatives?|famil\w*|friends?|spouse|partner|anyone|someone|know|refer\w*|appl(?:y|ied)|interview\w*|intern\w*|contract\w*|consult\w*|vendor|agency|temp\w*|freelance\w*|volunteer\w*|customers?|clients?|within|last|past|since|months?|years?|days?)\b/iu;

function workedThere(
  { question, options }: Question,
  company: string,
  fields: Fields,
): Reason | undefined {
  const answers = yesNo(options);
  const name = employerName(company);
  if (
    !answers ||
    name.length < 2 ||
    !WORKED_THERE.test(question) ||
    NOT_ONLY_EMPLOYED.test(question.replace(new RegExp(escaped(company), "giu"), " ")) ||
    !(names(question, name) || /\b(?:us|(?:this|our|the)\s+company)\b/u.test(question))
  )
    return undefined;
  const jobs = fields.filter((field) => /^history\.work\.\d+\.company$/u.test(field.fieldKey));
  const employers = jobs.flatMap(({ value, needsUserAction }) =>
    typeof value === "string" && value.trim() && !needsUserAction ? [value.trim()] : [],
  );
  if (!employers.length || employers.length !== jobs.length)
    return {
      note: "This application carries no work history from your Profile to check. Choose your answer.",
    };
  if (employers.some((employer) => employerName(employer) === name))
    // "Currently" is not answered by a job of the past.
    return /\bcurrent(?:ly)?\b/iu.test(question) && !/\b(?:former|previous|ever)/iu.test(question)
      ? { note: `${company} is in your Profile's work history. Choose whether you work there now.` }
      : { option: answers.yes, note: `${company} is in your Profile's work history.` };
  // A longer name that holds this one may be the same employer or not: the candidate knows.
  if (employers.some((employer) => names(employer, name)))
    return {
      note: `An employer in your work history has a name like ${company}. Choose your answer.`,
    };
  if (jobs.length >= PACKET_JOBS)
    return {
      note: `${company} is not among the ${PACKET_JOBS} jobs this application carries. An older job may be missing, so choose your answer.`,
    };
  return { option: answers.no, note: `${company} is not in your Profile's work history.` };
}

function sponsorship({ question, options }: Question, fields: Fields): Reason | undefined {
  const answers = yesNo(options);
  const values = new Map(fields.map((field) => [field.fieldKey, field]));
  const answer =
    answers && unitedStatesAnswerMayApply({ label: question, options: [...options] }, values);
  if (answers === undefined || answer === undefined) return undefined;
  return {
    option: answer ? answers.yes : answers.no,
    note: "This is your saved answer for the United States. The job may also be in other countries, so use it only if you would work from the United States.",
  };
}

const MESSAGE_KIND = /\b(?:whatsapp|sms|text\s+messag\w*|texts)\b/iu;
const WANTS_MESSAGES =
  /^(?:(?:do|would|can|may|will)\s+(?:you|we)|are\s+you)\b.*\b(?:opt[\s-]?in|receive|get|like|want|consent|agree|send|text|contact|okay|ok)\b/iu;
const OTHER_MESSAGES =
  /\b(?:marketing|promotion\w*|newsletters?|advert\w*|terms|privacy|opt[\s-]?out|not|stop)\b/iu;
export const isMessagesQuestion = ({ question, options }: Pick<Question, "question" | "options">) =>
  yesNo(options) !== undefined &&
  MESSAGE_KIND.test(question) &&
  WANTS_MESSAGES.test(question) &&
  !OTHER_MESSAGES.test(question);

/** Agreeing to something is done where its text is: on the employer's page, never in the panel. */
const CONSENT =
  /\b(?:consent\w*|agree\w*|acknowledge\w*|accept\w*|certif(?:y|ies)|attest\w*|confirm\w*|terms|privacy|signature|sign)\b/iu;
const DIRECT = /^(?:attestation|signature|challenge|captcha|mfa)\./u;

/** Why the candidate is asked. Absent when the question is not for the panel at all. */
function openNote({ ref, question, options }: Question, fields: Fields): string | undefined {
  const [mapping] = mapFormFields({
    fields: [
      { ref, name: "", label: question, type: "radio", required: true, options: [...options] },
    ],
    challengePresent: false,
  });
  const fieldKey = mapping?.fieldKey ?? "";
  if (CONSENT.test(question) || DIRECT.test(fieldKey)) return undefined;
  const topic =
    fieldKey === "authorization.sponsorship_required"
      ? "sponsorship"
      : fieldKey === "authorization.us_authorized"
        ? "work authorization"
        : undefined;
  if (!topic) return "No saved answer settles this question. Choose your answer.";
  const known = fields.some(
    (field) =>
      field.fieldKey === fieldKey &&
      !field.needsUserAction &&
      field.value !== null &&
      String(field.value).trim() !== "",
  );
  return known
    ? `Your saved answer about ${topic} is for the United States, and it is not certain that this question is. Choose your answer for this job.`
    : `This application carries no saved answer about ${topic}. Choose your answer for this job.`;
}

/**
 * Splits the open questions of a page: the ones a rule here explains to the candidate, with or
 * without an answer to suggest, and the ones AI may be asked first. Every question is in one of the
 * two, except a consent AI may not be asked either: that one stays on the employer's page.
 */
export function splitOpenQuestions(
  questions: readonly { ref: string; question: string; options: string[] }[],
  packet: { fields: Fields; company: string },
): { ask: AskedQuestion[]; suggest: Suggestion[] } {
  const ask: AskedQuestion[] = [];
  const suggest: Suggestion[] = [];
  for (const item of questions) {
    const { ref, question } = item;
    const options = [...item.options];
    const found =
      workedThere(item, packet.company, packet.fields) ?? sponsorship(item, packet.fields);
    if (found) {
      suggest.push({ ref, question, options, ...found });
      continue;
    }
    if (isMessagesQuestion(item)) {
      suggest.push({
        ref,
        question,
        options,
        remember: true,
        note: "Your choice is also saved to your Profile and suggested next time.",
      });
      continue;
    }
    const note = openNote(item, packet.fields);
    // One too many for AI is still asked in the panel; a consent goes nowhere, as before.
    const fits = options.length <= AI_OPTIONS && ask.length < AI_QUESTIONS;
    if (
      fits &&
      mayAskAi(
        { ref, name: "", label: question, type: "radio", required: true, options },
        packet.fields,
      )
    )
      ask.push({ ref, question, options, ...(note === undefined ? {} : { note }) });
    // AI may not be asked this one, so it never leaves the browser.
    else if (note !== undefined) suggest.push({ ref, question, options, note });
  }
  return { ask, suggest };
}

/** The candidate's own saved answer to the same question, or about messages, comes first. */
export function withSavedAnswers(
  suggestions: readonly Suggestion[],
  saved: readonly SavedAnswer[],
): Suggestion[] {
  return suggestions.map((suggestion) => {
    const { ref, question, options } = suggestion;
    const own = savedOption(question, options, saved);
    if (own !== undefined)
      return {
        ref,
        question,
        options,
        option: own,
        note: "This is your saved answer to this question.",
      };
    if (!suggestion.remember) return suggestion;
    const choice = savedOption(MESSAGES_QUESTION, options, saved);
    return choice === undefined
      ? suggestion
      : {
          ref,
          question,
          options,
          option: choice,
          note: "This is what you chose before for messages from employers. You can change it in your Profile.",
        };
  });
}
