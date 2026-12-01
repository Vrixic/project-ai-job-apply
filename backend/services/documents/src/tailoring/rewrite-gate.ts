import { winAnsiCode } from "../render/pdf-text.js";
import type { AstEntry } from "../resume-ast/types.js";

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
 * Everything else is ordinary wording, which the prompt governs and the candidate reads before
 * approving. A wording that fails is dropped and the bullet keeps the candidate's own words.
 */

export const REWRITE_MAX_CHARS = 600;
const REWRITE_MIN_CHARS = 12;
/** New wording may run a little past the bullet it replaces; whether it fits the lines is checked at render. */
const GROWTH_ALLOWANCE = 1.15;

export type RewriteProblem =
  | "empty"
  | "too_long"
  | "unsupported_character"
  | "new_number"
  | "new_named_term"
  | "new_action";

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

const hasDigit = (value: string) => /\d/u.test(value);
const isNamed = (value: string) => /[\p{Lu}\d+#]/u.test(value);

/** Why this wording may not replace the bullet, or undefined when it may. */
export function rewriteProblem(
  original: string,
  rewrite: string,
  vocabulary: ReadonlySet<string>,
): RewriteProblem | undefined {
  const text = rewrite.trim();
  if (text !== rewrite || text.length < REWRITE_MIN_CHARS) return "empty";
  if (
    text.length > REWRITE_MAX_CHARS ||
    text.length > Math.ceil(original.length * GROWTH_ALLOWANCE) + 8
  )
    return "too_long";
  if (/\s{2,}/u.test(text)) return "unsupported_character";
  try {
    for (const character of text) winAnsiCode(character);
  } catch {
    return "unsupported_character";
  }
  const originalForms = new Set(tokens(original).flatMap((token) => forms(strip(token))));
  const opening = strip(tokens(text)[0] ?? "").toLowerCase();
  const stem = opening.slice(0, STEM_LENGTH);
  if (!stem || ![...originalForms].some((form) => form.startsWith(stem))) return "new_action";
  let sentenceStart = true;
  for (const raw of tokens(text)) {
    const token = strip(raw);
    const startsSentence = sentenceStart;
    sentenceStart = SENTENCE_END.test(raw);
    if (!token) continue;
    for (const part of [token, ...token.split(/[/\-\u2013]/u).filter(Boolean)]) {
      const lower = part.toLowerCase();
      if (hasDigit(part) && !originalForms.has(lower)) {
        // The whole token is checked first; a part of it that the bullet has is fine too.
        if (part === token && token.split(/[/\-\u2013]/u).length > 1) continue;
        return "new_number";
      }
      if (hasDigit(part)) continue;
      if (!isNamed(part)) continue;
      // A sentence opens with a capital; that alone names nothing.
      const onlyLeadingCapital = /^\p{Lu}[^\p{Lu}\d+#]*$/u.test(part);
      if (startsSentence && part === token && onlyLeadingCapital) continue;
      if (part === token && token.split(/[/\-\u2013]/u).length > 1) continue;
      if (!vocabulary.has(lower)) return "new_named_term";
    }
  }
  return undefined;
}
