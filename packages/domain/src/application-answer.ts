/**
 * Reusable Application answers (ADR-052). A saved answer is matched to a later question only by
 * the exact normalized question key. Restricted questions never enter the general Profile; they
 * stay in the ADR-010 restricted-answer vault with mandatory review.
 */

/** Lowercases, trims, collapses whitespace and strips trailing punctuation and a leading list marker. */
export function normalizeQuestionKey(question: string): string {
  return question
    .normalize("NFKC")
    .toLowerCase()
    .replace(/^\s*(?:[-*•]|\d{1,2}[.)])\s+/u, "")
    .replace(/\s+/gu, " ")
    .replace(/[\s?!.:;,]+$/u, "")
    .trim();
}

/**
 * Categories mirror the restricted entries of `data/taxonomies/application-fields.v1.json`
 * (authorization, disclosures, demographics) plus adjacent legal and protected-class topics.
 * The guard is deliberately broad: a false positive sends the candidate to the vault, while a
 * false negative would store a restricted answer in the general Profile.
 */
const RESTRICTED_PATTERNS: ReadonlyArray<{ category: string; pattern: RegExp }> = [
  {
    category: "work_authorization",
    pattern:
      /\b(?:authori[sz]ed|authori[sz]ation|eligible|eligibility|right)\b.{0,40}\b(?:work|employ)|\b(?:work|employment)\b.{0,40}\b(?:authori[sz]ation|permit|eligib)|\bvisa\b|\bcitizen(?:ship)?\b|\bgreen\s*card\b|\bpermanent\s+resident\b|\bimmigration\b|\bwork\s+permit\b|\bi-?9\b|\bh-?1b\b|\bopt\b|\bstem\s+opt\b/iu,
  },
  {
    category: "sponsorship",
    pattern: /\bsponsor(?:ship|ed)?\b/iu,
  },
  {
    category: "export_control",
    pattern:
      /\bexport\s+(?:control|controlled)\b|\bitar\b|\bear\b.{0,20}\bexport|\bsecurity\s+clearance\b|\bclearance\b/iu,
  },
  {
    category: "legal_disclosure",
    pattern:
      /\bnon-?\s?compete\b|\bnon-?\s?solicit|\bconflict\s+of\s+interest\b|\bcriminal\b|\bconvict(?:ed|ion)?\b|\bfelony\b|\bmisdemeanor\b|\barrest(?:ed)?\b|\bbackground\s+check\b|\blawsuit\b|\bgarnish/iu,
  },
  {
    category: "demographic",
    pattern:
      /\b(?:gender|sex|race|racial|ethnic(?:ity)?|hispanic|latino|latina|latinx|veteran|military\s+status|protected\s+veteran|disabilit(?:y|ies)|disabled|sexual\s+orientation|lgbtq?\+?|transgender|pronouns?|religio(?:n|us)|marital|pregnan|date\s+of\s+birth|\bage\b|birth\s*date|ssn|social\s+security|national\s+origin)\b/iu,
  },
  {
    category: "health_or_compensation_history",
    pattern:
      /\bmedical\b|\bhealth\s+(?:condition|status)\b|\bsalary\s+history\b|\bcurrent\s+(?:salary|compensation)\b|\bprevious\s+(?:salary|compensation)\b/iu,
  },
];

export type RestrictedQuestionCategory = (typeof RESTRICTED_PATTERNS)[number]["category"];

/**
 * Returns the matched restricted category, or undefined when the text looks general. Text that is
 * empty after normalization is treated as restricted because it cannot be classified.
 */
export function restrictedQuestionCategory(
  question: string,
): RestrictedQuestionCategory | undefined {
  const normalized = normalizeQuestionKey(question);
  if (normalized.length === 0) return "unclassifiable";
  for (const { category, pattern } of RESTRICTED_PATTERNS) {
    if (pattern.test(normalized)) return category;
  }
  return undefined;
}

export function isRestrictedQuestion(question: string): boolean {
  return restrictedQuestionCategory(question) !== undefined;
}

/**
 * How two employer questions relate, for keeping saved answers free of duplicates (ADR-052
 * amendment 2026-12-22).
 * - `same`: the same words but for case, punctuation, filler and word endings. One saved answer
 *   serves both.
 * - `similar`: close enough to be the same question reworded, not certain. Only the candidate says.
 * - `different`: anything else, and always when a name, number, negation or time differs, however
 *   alike the rest is: "related to a Workday employee" is not "related to an Acme employee".
 */
export type QuestionRelation = "same" | "similar" | "different";

const PHRASES: ReadonlyArray<readonly [RegExp, string]> = [
  [/[‘’ʼ`´]/gu, "'"],
  [/\((?:required|optional)\)/gu, " "],
  [/\bu\.\s?s\.(?:\s?a\.)?/gu, " us "],
  [/\bunited states(?: of america)?\b/gu, " us "],
  [/\busa\b/gu, " us "],
  [/\b(?:can't|cannot)\b/gu, "can not"],
  [/\bwon't\b/gu, "will not"],
  [/n't\b/gu, " not"],
  [/'(?:s|re|ve|ll|d|m)\b/gu, " "],
];
/** Words that never change what is asked. */
const FILLER = new Set(["a", "an", "the", "please", "kindly", "s"]);
/** Words that say how a question is put, not what it is about. */
const FRAME = new Set(
  (
    "are is was were be been am do does did have has had will would can could should may you your " +
    "yourself i my me we of to in on at for with by from as and or any some that this these those " +
    "it its which what who how if there please tell us describe indicate select"
  ).split(" "),
);
/** Words that turn a question into another one. */
const DECISIVE = new Set(
  (
    "not no never without except unless current former previous past ever now future before after " +
    "more less least most minimum maximum all only both neither first last start end"
  ).split(" "),
);
const SYNONYMS: Readonly<Record<string, string>> = {
  currently: "current",
  presently: "current",
  formerly: "former",
  previously: "previous",
  prior: "previous",
};

function stem(word: string): string {
  if (word.length > 5 && word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (word.length > 3 && word.endsWith("s") && !/(?:ss|us|is)$/u.test(word))
    return word.slice(0, -1);
  return word;
}

interface ReadQuestion {
  /** Every word that is not filler, in order. */
  words: string[];
  /** What it is about. */
  topic: Set<string>;
  /** Names, numbers and turning words: these must agree. */
  decisive: Set<string>;
}

function readQuestion(question: string): ReadQuestion {
  const plain = (text: string) => {
    let value = text;
    for (const [pattern, replacement] of PHRASES) value = value.replace(pattern, replacement);
    return value.match(/[\p{L}\p{N}][\p{L}\p{N}+#]*/gu) ?? [];
  };
  const toWord = (raw: string) => stem(SYNONYMS[raw] ?? raw);
  const words = plain(normalizeQuestionKey(question))
    .filter((word) => !FILLER.has(word))
    .map(toWord);
  const decisive = new Set(words.filter((word) => DECISIVE.has(word) || /\p{N}/u.test(word)));
  if (words.includes("us") && /\bU\.?\s?S\b|United States/u.test(question)) decisive.add("us");
  // A capital inside a sentence marks a name, unless the whole question is set in capitals.
  if (/\p{Ll}/u.test(question))
    for (const match of question
      .normalize("NFKC")
      .matchAll(/(?<![.!?:*•)]\s*|^\s*|["“(]\s*)(?<![\p{L}\p{N}])\p{Lu}[\p{L}\p{N}+#]*/gu)) {
      const word = match[0].toLowerCase();
      if (!FILLER.has(word) && !FRAME.has(word)) decisive.add(toWord(word));
    }
  return {
    words,
    topic: new Set(words.filter((word) => !FRAME.has(word))),
    decisive,
  };
}

export function compareQuestions(left: string, right: string): QuestionRelation {
  const a = readQuestion(left);
  const b = readQuestion(right);
  if (!a.words.length || !b.words.length) return "different";
  if (a.words.join(" ") === b.words.join(" ")) return "same";
  // A word that decides one question must at least be present in the other.
  const words = { a: new Set(a.words), b: new Set(b.words) };
  if ([...a.decisive].some((word) => !words.b.has(word))) return "different";
  if ([...b.decisive].some((word) => !words.a.has(word))) return "different";
  const shared = [...a.topic].filter((word) => b.topic.has(word)).length;
  const overlap = (2 * shared) / (a.topic.size + b.topic.size || 1);
  return shared >= 2 && overlap >= 0.7 ? "similar" : "different";
}
