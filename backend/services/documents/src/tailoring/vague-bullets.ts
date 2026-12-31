/**
 * Vague bullets (ADR-059 amendment 2026-12-09, decision 22). A bullet is vague when it says that the
 * candidate did something without saying what: it opens with a weak verb ("Worked on", "Helped",
 * "Responsible for") or leans on filler ("various", "multiple", "etc."), and it names nothing concrete
 * (no number, tool, product or acronym). This is decided in code from the candidate's own words, so the
 * prompt and both checks (`rewriteProblem` and `verifyTailoredFactuality`) reach the same answer.
 *
 * A vague bullet may be made specific with what its own entry already states; see `rewrite-gate.ts`.
 */

/** Openers that say the candidate took part without saying what they did. Matched on the lower-cased text. */
const WEAK_OPENERS: readonly RegExp[] = [
  /^(?:worked|working)\s+(?:on|with|in|across)\b/u,
  /^help(?:ed|ing|s)?\b/u,
  /^assist(?:ed|ing|s)?\b/u,
  /^support(?:ed|ing|s)?\b/u,
  /^(?:was\s+|were\s+)?responsible\s+for\b/u,
  /^(?:was\s+|were\s+)?(?:involved|engaged)\s+in\b/u,
  /^(?:was\s+|were\s+)?tasked\s+with\b/u,
  /^(?:was\s+)?in\s+charge\s+of\b/u,
  /^participat(?:ed|ing|es)\s+in\b/u,
  /^took\s+part\s+in\b/u,
  /^contribut(?:ed|ing|es)\s+to\b/u,
  /^(?:handled|did|performed|dealt\s+with)\b/u,
  /^(?:duties|tasks|responsibilities)\s+(?:included|include|involved)\b/u,
  /^(?:gained|got)\s+(?:experience|exposure)\b/u,
  // An improvement with nothing said about how or by how much ("Improved engine performance").
  /^(?:improved|enhanced|optimi[sz]ed|increased|boosted)(?=(?:\s+[\p{L}-]+){1,3}[.]?$)/u,
];

/** Words and phrases that stand in for the specifics a bullet should state. */
const FILLER =
  /\b(?:various|variety\s+of|multiple|several|numerous|different|miscellaneous|etc|and\s+more|and\s+so\s+on|and\s+other|other\s+duties|as\s+needed|as\s+required|day[\s-]to[\s-]day|things|stuff|general\s+tasks|related\s+tasks)\b/u;

const EDGE = /^[^\p{L}\p{N}+#]+|[^\p{L}\p{N}+#]+$/gu;

/**
 * Whether the bullet names something concrete: a number, or a named thing (a word with a capital that
 * does not merely open the bullet, or a `+`/`#`, as in C++ or C#). Such a bullet already carries
 * evidence and is treated as any other bullet.
 */
export function hasSpecifics(body: string): boolean {
  if (/\d/u.test(body)) return true;
  const words = body.split(/\s+/u).filter(Boolean);
  let sentenceStart = true;
  for (const raw of words) {
    const word = raw.replace(EDGE, "");
    const startsSentence = sentenceStart;
    sentenceStart = /[.!?:;]$/u.test(raw);
    if (!word) continue;
    if (/[+#]/u.test(word)) return true;
    for (const part of word.split(/[/\-–]/u).filter(Boolean)) {
      // A capital after the first letter (API, GraphQL, iOS) always names something.
      if (/^.+\p{Lu}/u.test(part)) return true;
      if (/^\p{Lu}/u.test(part) && !(startsSentence && part === word)) return true;
    }
  }
  return false;
}

/** Whether a bullet's words (without its marker) are vague. */
export function isVagueBullet(body: string): boolean {
  const text = body.trim().toLowerCase().replace(/\s+/gu, " ");
  if (!text || hasSpecifics(body)) return false;
  return WEAK_OPENERS.some((opener) => opener.test(text)) || FILLER.test(text);
}

/**
 * The words a vague bullet's new wording has to open with: its weak opener ("Worked on", "Helped"), or
 * its first word when only filler makes it vague. Undefined for an empty text.
 */
export function vagueOpening(body: string): string | undefined {
  const text = body.trim().replace(/\s+/gu, " ");
  const lower = text.toLowerCase();
  for (const opener of WEAK_OPENERS) {
    const match = opener.exec(lower);
    if (match) return text.slice(0, match[0].length);
  }
  return text.split(" ")[0] || undefined;
}

/**
 * Words that say the candidate had a share in the work rather than all of it. A bullet that opens with
 * one must still say one after rewording: "Helped improve" may not become "Improved".
 */
const SHARE =
  /\b(?:help|assist|support|contribut|participat|involv|collaborat|took\s+part|worked\s+with)/u;
const SHARE_OPENER =
  /^(?:(?:was|were)\s+)?(?:help|assist|support|contribut|participat|involv|took\s+part|worked\s+with)/u;

/** Whether the bullet opens by stating a share in the work ("Helped", "Contributed to", "Assisted"). */
export function opensWithShare(body: string): boolean {
  return SHARE_OPENER.test(body.trim().toLowerCase());
}

/** Whether the text states a share in the work anywhere. */
export function statesShare(text: string): boolean {
  return SHARE.test(text.toLowerCase());
}
