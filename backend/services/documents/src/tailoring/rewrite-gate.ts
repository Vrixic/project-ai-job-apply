import { winAnsiCode } from "../render/pdf-text.js";
import type { AstEntry, AstNode } from "../resume-ast/types.js";
import { holdsLink } from "./outbound-pii.js";
import { isVagueBullet, opensWithShare, statesShare, vagueOpening } from "./vague-bullets.js";

/**
 * The gate every reworded bullet passes (ADR-059 amendment 2026-12-01). New wording may say the same
 * thing in the language of the job; it may not bring in a fact. Two kinds of fact can be checked
 * exactly, and are:
 *
 * - a number: every figure in the new wording is a figure of the bullet it replaces;
 * - a named thing (a tool, product, employer, certification, acronym): every word written with a
 *   capital, a digit or a `+`/`#` is a word of the same entry, so a technology can not arrive in a job
 *   the candidate did not list it under;
 * - the action: the word a bullet opens with says what the candidate did, so the new wording must open
 *   with a word of the original bullet (in any form: "Profiled" for "by profiling"). The order of a
 *   bullet may change; "implemented" may not become "optimized" or "led".
 *
 * - the share: a bullet that opens with a share in the work ("Helped", "Contributed to") must still
 *   state a share; "helped improve" may not become "improved" (amendment 2026-12-09).
 *
 * Four more checks since 2026-12-30, all from real model output:
 *
 * - a link: new wording never gains one ("built with Capacitor github.com/...");
 * - the evidence: every number and named thing of a bullet that has them is still in its new wording;
 * - the change: a bullet that opens with a measured change ("Reduced latency by 20%") still says which way
 *   it went ("Optimized latency by 20%" does not);
 * - a compound: a hyphenated word may not get a new part ("cross-team" is not "cross-platform").
 *
 * A vague bullet (`vague-bullets.ts`) may be made specific with what its own entry states (amendments
 * 2026-12-09 and 2026-12-30): only words of the header lines and of the bullets about the same subject,
 * apart from small linking words. It keeps its own subject and never borrows a number. It may also run to one full line, which the
 * line-fit check at render enforces, instead of about the length of the original.
 *
 * Everything else is ordinary wording, which the prompt governs and the candidate reads before
 * approving. A wording that fails is dropped and the bullet keeps the candidate's own words.
 */

export const REWRITE_MAX_CHARS = 600;
const REWRITE_MIN_CHARS = 12;
/** New wording may run a little past the bullet it replaces; whether it fits the lines is checked at render. */
const GROWTH_ALLOWANCE = 1.15;
/**
 * The most a vague bullet's new wording may run to: about one line of a resume in a 10 or 11 point
 * font. Whether it really fits the lines its bullet had is checked at render (`unfitRewrites`).
 */
export const VAGUE_REWRITE_MAX_CHARS = 110;

export type RewriteProblem =
  | "empty"
  | "too_long"
  | "unsupported_character"
  | "new_number"
  | "new_named_term"
  | "new_action"
  | "lost_share"
  | "ungrounded_word"
  | "new_link"
  | "lost_evidence"
  | "lost_change"
  | "new_compound"
  | "new_scope"
  | "lost_subject";

/** Enough letters to tell one verb from another while letting its form change (profiled, profiling). */
const STEM_LENGTH = 4;
const EDGE_PUNCTUATION =
  /^[\s"'\u201c\u201d\u2018\u2019([{<]+|[\s"'\u201c\u201d\u2018\u2019)\]}>.,;:!?]+$/gu;
const SENTENCE_END = /[.!?:]$/u;

function strip(token: string): string {
  return token.replace(EDGE_PUNCTUATION, "").replace(/['\u2019]s$/u, "");
}

/** A token and the parts a slash or hyphen joins, lower-cased: `CI/CD` is also `ci` and `cd`. */
function forms(token: string): string[] {
  const whole = token.toLowerCase();
  return [whole, ...whole.split(/[/\-\u2013]/u).filter(Boolean)];
}

function tokens(text: string): string[] {
  return text.split(/\s+/u).filter(Boolean);
}

/** Every word of an entry (its title, employer and date lines and all its bullets), for the named-term check. */
export function entryVocabulary(entry: AstEntry): ReadonlySet<string> {
  const vocabulary = new Set<string>();
  for (const node of [...entry.lines, ...entry.bullets])
    for (const token of tokens(node.text))
      for (const form of forms(strip(token))) vocabulary.add(form);
  return vocabulary;
}

/**
 * What one vague bullet may draw on (decisions 22 and 53): the header lines of its entry, and the bullets
 * of its entry that are about the same subject. A bullet about other work may not lend it a detail.
 */
export interface EntryEvidence {
  /** Named things written with a digit ("PS5", "p95"). A plain number is never borrowed. */
  numbers: ReadonlySet<string>;
  stems: ReadonlySet<string>;
}

/** Words that name no subject: "Worked on various projects" may name any work of its entry. */
const GENERIC = new Set(
  (
    "work project task feature thing stuff duty effort area part item activity initiative various variety " +
    "multiple several numerous different miscellaneous etc other general related need require day more so " +
    "improve enhance optimize optimise increase boost help support"
  )
    .split(" ")
    .map((word) => stem(word)),
);

/** Words of one subject that share no stem. */
const TOPICS: readonly RegExp[] = [
  /^(?:perform|latenc|speed|fast|throughput|fps|optimi[sz])/u,
  /^(?:test|qa$|regress)/u,
  /^(?:debug|triag|bug|troubleshoot)/u,
  /^(?:render|shader|graphic)/u,
  /^(?:deploy|releas|builds?$|ci$|cd$)/u,
];

/** A job title in the header says who the candidate was, not what a bullet's work was or was for. */
const ROLE =
  /^(?:engineer|developer|manager|intern|analyst|designer|architect|programmer|scientist|consultant|director|lead|specialist|technician)/u;

const wordForms = (text: string) => tokens(text).flatMap((token) => forms(strip(token)));

/** What a vague bullet is about: its words without its opener, linking words and words that name nothing. */
function subjectWords(body: string): string[] {
  const opening = vagueOpening(body) ?? "";
  return tokens(body.trim().replace(/\s+/gu, " ").slice(opening.length))
    .map((token) => strip(token).toLowerCase())
    .filter((word) => word && !LINKING_WORDS.has(word) && !GENERIC.has(stem(word)));
}

/** Whether one of the words is the given word in any form, or a word of the same subject. */
function speaksOf(word: string, words: readonly string[]): boolean {
  const topic = TOPICS.find((candidate) => candidate.test(word));
  return words.some((other) => stem(other) === stem(word) || topic?.test(other) === true);
}

/** The other bullets of the entry a vague bullet may take a detail from. */
export function relatedBullets(entry: AstEntry, body: string): AstNode[] {
  const subject = subjectWords(body);
  return entry.bullets.filter((bullet) => {
    if (bullet.text.endsWith(body)) return false;
    const words = wordForms(bullet.text);
    return subject.length === 0 || subject.some((word) => speaksOf(word, words));
  });
}

export function entryEvidence(entry: AstEntry, body: string): EntryEvidence {
  const numbers = new Set<string>();
  const stems = new Set<string>();
  for (const line of entry.lines)
    for (const form of wordForms(line.text)) if (!ROLE.test(form)) stems.add(stem(form));
  for (const bullet of relatedBullets(entry, body))
    for (const form of wordForms(bullet.text)) {
      stems.add(stem(form));
      if (/^\p{L}.*\d/u.test(form)) numbers.add(form);
    }
  return { numbers, stems };
}

/**
 * Words that link the facts of a bullet and state none. Everything else in a vague bullet's new
 * wording must be a word of its entry. "at" is not one of them: what follows it in a vague bullet is the
 * employer, which the entry's header already shows ("Worked on dashboards at Example Labs").
 */
const LINKING_WORDS = new Set(
  (
    "a an and as both by each for from in including into its of on or our over per than that the " +
    "their them then these this those through to under up using via while with within"
  ).split(" "),
);

/**
 * A crude English stem, so a word may change its form ("caching", "cached", "cache"; "cutting",
 * "cut"). A final doubled consonant is single, so "added" and "add" meet.
 */
function stem(word: string): string {
  return undouble(suffixless(word.toLowerCase()));
}

function undouble(value: string): string {
  return value.replace(/([^aeiou])\1$/u, "$1");
}

function suffixless(lower: string): string {
  for (const [suffix, replacement] of [
    ["ations", "at"],
    ["ation", "at"],
    ["ings", ""],
    ["ing", ""],
    ["ies", "y"],
    ["ied", "y"],
    ["es", ""],
    ["ed", ""],
    ["s", ""],
    ["e", ""],
  ] as const) {
    if (lower.endsWith(suffix) && lower.length - suffix.length >= 3)
      return lower.slice(0, lower.length - suffix.length) + replacement;
  }
  return lower;
}

const CHANGES: readonly RegExp[] = [
  /\b(?:reduc|decreas|lower|cut|shorten|shrank|shrink|slash)/iu,
  /\b(?:increas|improv|rais|grew|grow|boost|expand|doubl|tripl)/iu,
];

/** The numbers and named things a text states, lower-cased, without a capital that only opens a sentence. */
function evidenceWords(text: string): string[] {
  const found: string[] = [];
  let sentenceStart = true;
  for (const raw of tokens(text)) {
    const token = strip(raw);
    const opens = sentenceStart;
    sentenceStart = SENTENCE_END.test(raw);
    if (opens && /^\p{Lu}[^\p{Lu}\d+#]*$/u.test(token)) continue;
    for (const part of token.split(/[/\-\u2013]/u))
      if (isNamed(part)) found.push(part.toLowerCase());
  }
  return found;
}

/** Words that say how far the work reached. The job's wording may not add one ("internal dashboards"). */
const SCOPE =
  /^(?:internal|external|enterprise|global|worldwide|production|company-wide|large-scale|customer-facing|mission-critical|scalable|distributed)$/u;

/** Checks for a bullet that already carries evidence, whose ordinary wording may take the job's language. */
function evidenceProblem(
  original: string,
  text: string,
  originalForms: ReadonlySet<string>,
): RewriteProblem | undefined {
  const words = tokens(text).map(strip);
  const said = new Set(words.flatMap(forms));
  if (evidenceWords(original).some((word) => !said.has(word))) return "lost_evidence";
  if (hasDigit(original))
    for (const change of CHANGES)
      if (original.search(change) === 0 && !change.test(text)) return "lost_change";
  for (const word of words) {
    const lower = word.toLowerCase();
    if (SCOPE.test(lower) && !originalForms.has(lower)) return "new_scope";
    if (!lower.includes("-") || originalForms.has(lower)) continue;
    if (lower.split(/[/\-\u2013]/u).some((part) => part && !originalForms.has(part)))
      return "new_compound";
  }
  return undefined;
}

/** The maximum length of new wording for a bullet. */
export function rewriteLengthLimit(original: string, vague: boolean): number {
  const growth = Math.ceil(original.length * GROWTH_ALLOWANCE) + 8;
  return Math.min(REWRITE_MAX_CHARS, vague ? Math.max(growth, VAGUE_REWRITE_MAX_CHARS) : growth);
}

const hasDigit = (value: string) => /\d/u.test(value);
const isNamed = (value: string) => /[\p{Lu}\d+#]/u.test(value);

/**
 * The gate for every bullet of one entry: a vague bullet is checked against the evidence of its entry,
 * any other bullet as before. `verifyTailoredFactuality` and the live tailor both use it, so they
 * always agree.
 */
export function entryRewriteGate(
  entry: AstEntry,
): (original: string, rewrite: string) => RewriteProblem | undefined {
  const vocabulary = entryVocabulary(entry);
  return (original, rewrite) => {
    if (!isVagueBullet(original)) return rewriteProblem(original, rewrite, vocabulary);
    return rewriteProblem(original, rewrite, vocabulary, entryEvidence(entry, original));
  };
}

/**
 * Why this wording may not replace the bullet, or undefined when it may. `vague` is the evidence of
 * the bullet's entry when the bullet is vague; without it the bullet is checked as any other.
 */
export function rewriteProblem(
  original: string,
  rewrite: string,
  vocabulary: ReadonlySet<string>,
  vague?: EntryEvidence,
): RewriteProblem | undefined {
  const text = rewrite.trim();
  if (text !== rewrite || text.length < REWRITE_MIN_CHARS) return "empty";
  if (text.length > rewriteLengthLimit(original, vague !== undefined)) return "too_long";
  if (/\s{2,}/u.test(text)) return "unsupported_character";
  try {
    for (const character of text) winAnsiCode(character);
  } catch {
    return "unsupported_character";
  }
  const originalForms = new Set(tokens(original).flatMap((token) => forms(strip(token))));
  const opening = strip(tokens(text)[0] ?? "").toLowerCase();
  const opener = opening.slice(0, STEM_LENGTH);
  if (!opener || ![...originalForms].some((form) => form.startsWith(opener))) return "new_action";
  if (opensWithShare(original) && !statesShare(text)) return "lost_share";
  if (holdsLink(text) && !holdsLink(original)) return "new_link";
  let sentenceStart = true;
  for (const raw of tokens(text)) {
    const token = strip(raw);
    const startsSentence = sentenceStart;
    sentenceStart = SENTENCE_END.test(raw);
    if (!token) continue;
    for (const part of [token, ...token.split(/[/\-\u2013]/u).filter(Boolean)]) {
      const lower = part.toLowerCase();
      if (hasDigit(part) && !originalForms.has(lower) && !vague?.numbers.has(lower)) {
        // The whole token is checked first; a part of it that the bullet has is fine too.
        if (part === token && token.split(/[/\-\u2013]/u).length > 1) continue;
        return "new_number";
      }
      if (hasDigit(part)) continue;
      const wholeCompound = part === token && token.split(/[/\-\u2013]/u).length > 1;
      if (
        vague &&
        !wholeCompound &&
        !LINKING_WORDS.has(lower) &&
        !originalForms.has(lower) &&
        !vague.stems.has(stem(lower))
      )
        return isNamed(part) ? "new_named_term" : "ungrounded_word";
      if (!isNamed(part)) continue;
      // A sentence opens with a capital; that alone names nothing.
      const onlyLeadingCapital = /^\p{Lu}[^\p{Lu}\d+#]*$/u.test(part);
      if (startsSentence && part === token && onlyLeadingCapital) continue;
      if (wholeCompound) continue;
      if (!vocabulary.has(lower)) return "new_named_term";
    }
  }
  if (!vague) return evidenceProblem(original, text, originalForms);
  const said = wordForms(text);
  return subjectWords(original).some((word) => !speaksOf(word, said)) ? "lost_subject" : undefined;
}
