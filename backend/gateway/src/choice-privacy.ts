import { mapFormFields } from "@ai-job-apply/ats-sdk/mapping";
import type { OutboundScrubber } from "@ai-job-apply/documents-service/outbound-pii";
import type { GraphFact } from "@ai-job-apply/domain";

/**
 * What a choice request may say about the candidate (ADR-061, amendments 2026-12-10 and 2026-12-23).
 * The scrubber replaces identifying values; this file decides what it looks for, which saved answers
 * stay home altogether, and how the employer's own question and options are sent.
 */

interface ChoiceText {
  ref: string;
  question: string;
  options: string[];
}

/**
 * The candidate's own contact values, one per line and the name first, for the outbound scrubber:
 * name, email, phone, street address, postal code and links. They are never sent; they are what the
 * scrubber looks for in the text that is.
 */
export function contactLines(facts: readonly GraphFact[]): string[] {
  const value = (key: string) => {
    const found = facts.find((fact) => fact.kind === "identity" && fact.key === key)?.value;
    return typeof found === "string" && found.trim() ? found.trim() : undefined;
  };
  const name = ["legal_name.first", "legal_name.middle", "legal_name.last"]
    .map(value)
    .filter((part): part is string => part !== undefined)
    .join(" ");
  const rest = [
    "email",
    "phone",
    "address.line1",
    "address.postal_code",
    "linkedin",
    "github",
    "portfolio",
    "website",
    "x",
  ]
    .map(value)
    .filter((part): part is string => part !== undefined);
  // The house number with the street's first word finds the address however the rest is written
  // ("Street", "St", with or without the apartment).
  const house = value("address.line1")?.match(
    /^\d+\p{L}?\s+(?:[NSEW]{1,2}\.?\s+)?[\p{L}\p{N}'’-]{2,}/u,
  )?.[0];
  return name ? [name, ...rest, ...(house ? [house] : [])] : [];
}

const YES_OR_NO = /^(?:yes|no)$/iu;

/** Questions whose answer is a person, a contact detail or a document or account number. */
const PERSONAL_QUESTION =
  /\b(?:(?:sur|nick|user)?names?|call\s+you|initials|signature|address|street|zip|post(?:al)?\s?code|e-?mail|phone|mobile|telephone|whatsapp|skype|telegram|linkedin|github|gitlab|twitter|instagram|facebook|portfolio|websites?|urls?|links?|handle|licen[cs]e|passport|identification|badge|(?:id|identity|account|employee|registration|reference|member(?:ship)?)\s+(?:no|number|id)|references?|refer(?:red|rer|ral|ee)|emergency|contact|manager|supervisor|recruiter|spouse|partner|relatives?|birth\w*|born)\b/iu;

/**
 * True for a saved answer that is itself a personal detail: a name, a contact detail, another person,
 * a document number. Its shape does not give it away ("Jane", "X1234567"), so it is left out whole
 * instead of scrubbed. A Yes or No holds no detail and stays.
 */
export function isPersonalSavedAnswer(entry: { question: string; answer: string }): boolean {
  if (YES_OR_NO.test(entry.answer.trim())) return false;
  const question = entry.question.normalize("NFKC");
  if (PERSONAL_QUESTION.test(question)) return true;
  const [mapping] = mapFormFields({
    fields: [{ ref: "s", label: question, name: "", type: "text", required: false, options: [] }],
    challengePresent: false,
  });
  // The city and region are not removed anywhere: the job preferences already hold locations.
  return /^(?:identity|links)\.|^contact\.(?!address\.(?:city|region|country)$)/u.test(
    mapping?.fieldKey ?? "",
  );
}

const LEGAL_SUFFIX =
  /[\s,]+(?:inc|incorporated|llc|ltd|limited|corp|corporation|co|company|plc|gmbh|ag|s\.?a|b\.?v|pbc|lp|llp)\.?$/iu;
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/** Takes the employer and the job title out of a sensitive question, which must not name the job. */
export function withoutJob(job: { title: string; company: string }): (text: string) => string {
  const company = job.company.normalize("NFKC").trim();
  const replacements: [string, string][] = (
    [
      [job.title.normalize("NFKC").trim(), "this role"],
      [company, "the company"],
      [company.replace(LEGAL_SUFFIX, ""), "the company"],
    ] as [string, string][]
  ).filter(([value]) => value.length >= 2);
  return (text) => {
    let out = text.normalize("NFKC");
    // As written or in capitals: a company named Visa or Match must not swallow the ordinary word.
    for (const [value, plain] of replacements)
      out = out.replace(
        new RegExp(
          `(?<![\\p{L}\\p{N}])(?:${escapeRegExp(value)}|${escapeRegExp(value.toUpperCase())})(?![\\p{L}\\p{N}])`,
          "gu",
        ),
        plain,
      );
    return out;
  };
}

export interface OutboundQuestion {
  /** The question as it may be sent. */
  sent: ChoiceText;
  /** The employer's own option behind the one the provider chose. */
  original(option: string): string | undefined;
}

/**
 * The employer's question and options as they may be sent, or undefined when they still hold an
 * identifier or can no longer be told apart: that question is the candidate's. A form can greet the
 * candidate by name or offer their own phone number as a choice.
 */
export function outboundQuestion(
  question: ChoiceText,
  scrubber: OutboundScrubber,
  prepare: (text: string) => string = (text) => text,
): OutboundQuestion | undefined {
  const clean = (text: string) => scrubber.scrub(prepare(text));
  // Yes and No are sent as they are, also for a candidate whose name is No.
  const options = question.options.map((option) =>
    YES_OR_NO.test(option.trim()) ? option : clean(option),
  );
  const sent = { ref: question.ref, question: clean(question.question), options };
  const judged = [sent.question, ...options.filter((option) => !YES_OR_NO.test(option.trim()))];
  if (new Set(options).size !== options.length || judged.some((text) => scrubber.leaks(text)))
    return undefined;
  return { sent, original: (option) => question.options[options.indexOf(option)] };
}

/** What one request to the provider left out, as counts by type. It can hold no text by construction. */
export interface ChoicePrivacyReport {
  event: "choice_answers_sent";
  request: "standard" | "restricted";
  questions: number;
  /** Replaced values in the text sent, by the scrubber's own type names (NAME, EMAIL, PHONE, ...). */
  removed: Record<string, number>;
  /** Saved answers left out because they are personal details. */
  savedAnswersLeftOut: number;
  /** A request that fails the last check is never sent, so a reported one has passed it. */
  finalCheck: "passed";
}

const TOKEN_KIND = /\[\[([A-Z]{2,12})_\d{1,4}\]\]/gu;

/** Counts the replacement tokens in the exact text that is sent. */
export function choicePrivacyReport(
  request: ChoicePrivacyReport["request"],
  sent: { context: string; questions: readonly ChoiceText[] },
  savedAnswersLeftOut = 0,
): ChoicePrivacyReport {
  const removed: Record<string, number> = {};
  const texts = [
    sent.context,
    ...sent.questions.flatMap((question) => [question.question, ...question.options]),
  ];
  for (const text of texts)
    for (const [, kind] of text.matchAll(TOKEN_KIND))
      if (kind) removed[kind] = (removed[kind] ?? 0) + 1;
  return {
    event: "choice_answers_sent",
    request,
    questions: sent.questions.length,
    removed,
    savedAnswersLeftOut,
    finalCheck: "passed",
  };
}
