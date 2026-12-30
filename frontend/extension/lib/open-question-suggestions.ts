import type { ApplicationExecutionCommand } from "@ai-job-apply/api-contracts";
import { mayAskAi } from "@ai-job-apply/ats-sdk/plan";
import { unitedStatesAnswerMayApply } from "@ai-job-apply/ats-sdk/work-country";
import { type SavedAnswer, savedOption } from "./saved-answers";

/**
 * Answers the extension can suggest, but not give, to a question the approved packet does not settle
 * (ADR-061 amendment 2026-12-30). A fixed rule reads what the candidate saved and says why; AI has no
 * part in it. Nothing is chosen on the page until the candidate presses the answer.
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
): Pick<Suggestion, "option" | "note"> | undefined {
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
  if (!employers.length || employers.length !== jobs.length) return undefined;
  if (employers.some((employer) => employerName(employer) === name))
    // "Currently" is not answered by a job of the past.
    return /\bcurrent(?:ly)?\b/iu.test(question) && !/\b(?:former|previous|ever)/iu.test(question)
      ? undefined
      : { option: answers.yes, note: `${company} is in your Profile's work history.` };
  // A longer name that holds this one may be the same employer or not: the candidate knows.
  if (jobs.length >= PACKET_JOBS || employers.some((employer) => names(employer, name)))
    return undefined;
  return { option: answers.no, note: `${company} is not in your Profile's work history.` };
}

function sponsorship(
  { question, options }: Question,
  fields: Fields,
): Pick<Suggestion, "option" | "note"> | undefined {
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

/**
 * Splits the open questions of a page: the ones a rule here can suggest an answer to, and the ones AI
 * may be asked. A question no saved answer is certainly about, and with nothing to suggest, is in
 * neither: it is the candidate's, and it never leaves the browser.
 */
export function splitOpenQuestions(
  questions: readonly { ref: string; question: string; options: string[] }[],
  packet: { fields: Fields; company: string },
): { ask: { ref: string; question: string; options: string[] }[]; suggest: Suggestion[] } {
  const ask: { ref: string; question: string; options: string[] }[] = [];
  const suggest: Suggestion[] = [];
  for (const item of questions) {
    const { ref, question, options } = item;
    const found =
      workedThere(item, packet.company, packet.fields) ?? sponsorship(item, packet.fields);
    if (found) suggest.push({ ref, question, options: [...options], ...found });
    else if (isMessagesQuestion(item))
      suggest.push({
        ref,
        question,
        options: [...options],
        remember: true,
        note: "Your choice is also saved to your Profile and suggested next time.",
      });
    else if (
      mayAskAi(
        { ref, name: "", label: question, type: "radio", required: true, options: [...options] },
        packet.fields,
      )
    )
      ask.push(item);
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
