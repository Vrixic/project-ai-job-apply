import type { FactGraph, GraphFact } from "@ai-job-apply/domain";

export interface GeneratedParagraph {
  text: string;
  factIds: string[];
}

export type FindingCode =
  | "schema_invalid"
  | "empty_output"
  | "too_many_paragraphs"
  | "paragraph_too_long"
  | "no_evidence"
  | "unknown_fact"
  | "unusable_fact"
  | "ungrounded_number"
  | "ungrounded_entity"
  | "sensitive_content";

export interface GroundingFinding {
  code: FindingCode;
  paragraph?: number;
  /** Only for ungrounded_entity: every offending word also appears in the job posting text. */
  origin?: "job_posting";
}

export interface GroundingLimits {
  maxParagraphs: number;
  maxParagraphChars: number;
}

export const DEFAULT_LIMITS: GroundingLimits = { maxParagraphs: 6, maxParagraphChars: 1_200 };

const SENSITIVE =
  /\b(?:visas?|sponsor(?:ship|ed|ing)?|citizen(?:ship)?|immigration|work\s+authori[sz]ation|veterans?|disabilit(?:y|ies)|disabled|race|racial|ethnic\w*|gender|religio\w*|pregnan\w*|marital|married|age|nationality|orientation|criminal|felony)\b/iu;

const NUMBER = /\d[\d,.]*\s?%?/gu;
const ALWAYS_ALLOWED = new Set([
  "i",
  "i'm",
  "i've",
  "i'd",
  "i'll",
  "my",
  "me",
  "dear",
  "sincerely",
]);

/** Parses untrusted model output into paragraphs; anything else is a schema failure. */
export function parseParagraphs(
  value: unknown,
  limits: GroundingLimits = DEFAULT_LIMITS,
): { paragraphs: GeneratedParagraph[]; findings: GroundingFinding[] } {
  const findings: GroundingFinding[] = [];
  const paragraphs: GeneratedParagraph[] = [];
  const candidate = value as { paragraphs?: unknown } | null;
  if (
    !candidate ||
    typeof candidate !== "object" ||
    !Array.isArray(candidate.paragraphs) ||
    Object.keys(candidate).length !== 1
  ) {
    return { paragraphs, findings: [{ code: "schema_invalid" }] };
  }
  if (candidate.paragraphs.length === 0) {
    return { paragraphs, findings: [{ code: "empty_output" }] };
  }
  if (candidate.paragraphs.length > limits.maxParagraphs) {
    findings.push({ code: "too_many_paragraphs" });
  }
  for (const [index, raw] of candidate.paragraphs.entries()) {
    const entry = raw as { text?: unknown; factIds?: unknown } | null;
    if (
      !entry ||
      typeof entry !== "object" ||
      Object.keys(entry).length !== 2 ||
      typeof entry.text !== "string" ||
      entry.text.trim().length === 0 ||
      !Array.isArray(entry.factIds) ||
      !entry.factIds.every((id) => typeof id === "string")
    ) {
      findings.push({ code: "schema_invalid", paragraph: index });
      continue;
    }
    if (entry.text.length > limits.maxParagraphChars) {
      findings.push({ code: "paragraph_too_long", paragraph: index });
    }
    // A fact cited twice in one paragraph is one citation; a stored draft never repeats an id.
    paragraphs.push({ text: entry.text.trim(), factIds: [...new Set(entry.factIds as string[])] });
  }
  return { paragraphs, findings };
}

function factText(fact: GraphFact): string {
  return `${fact.key} ${Array.isArray(fact.value) ? fact.value.join(" ") : String(fact.value)}`;
}

function words(text: string): string[] {
  return (text.match(/[\p{L}\p{N}][\p{L}\p{N}'+#.-]*/gu) ?? []).map((word) =>
    word.replace(/[.'-]+$/u, ""),
  );
}

export interface AllowedContext {
  /** Terms from the target job the letter may address, such as the company and role title. */
  jobTerms: readonly string[];
  /** The posting's own text. Never allows a word; it only labels where an ungrounded one came from. */
  postingText?: string;
}

/** Mid-sentence capitalized words of a paragraph that none of the given word sets contain. */
function ungroundedEntities(text: string, allowed: readonly ReadonlySet<string>[]): string[] {
  const found: string[] = [];
  for (const sentence of text.split(/(?<=[.!?])\s+/u)) {
    for (const token of words(sentence).slice(1)) {
      const lower = token.toLowerCase();
      if (
        token[0] !== token[0]?.toUpperCase() ||
        token[0] === token[0]?.toLowerCase() ||
        ALWAYS_ALLOWED.has(lower) ||
        allowed.some((set) => set.has(lower))
      )
        continue;
      found.push(lower);
    }
  }
  return found;
}

/**
 * A paragraph that names something from a fact this request disclosed, but forgot to cite that
 * fact, gets the citation added instead of being withheld. Nothing new is allowed: the name must
 * be in a usable confirmed fact of the candidate that the request disclosed, and after this every
 * name is still traceable to a fact the paragraph cites. Names found in no disclosed fact are left
 * for checkParagraphs to refuse.
 */
export function citeDisclosedEntities(
  paragraphs: readonly GeneratedParagraph[],
  graph: FactGraph,
  disclosedFactIds: readonly string[],
  context: AllowedContext,
): GeneratedParagraph[] {
  const jobWords = new Set(context.jobTerms.flatMap((term) => words(term.toLowerCase())));
  const disclosed = disclosedFactIds.flatMap((id) => {
    const fact = graph.get(id);
    return fact && graph.usability(id)?.usable === true
      ? [{ id, words: new Set(words(factText(fact).toLowerCase())) }]
      : [];
  });
  return paragraphs.map((paragraph) => {
    const factIds = [...paragraph.factIds];
    const citedWords = new Set(
      factIds.flatMap((id) => {
        const fact = graph.get(id);
        return fact ? words(factText(fact).toLowerCase()) : [];
      }),
    );
    for (const entity of ungroundedEntities(paragraph.text, [citedWords, jobWords])) {
      if (citedWords.has(entity)) continue;
      const source = disclosed.find((fact) => !factIds.includes(fact.id) && fact.words.has(entity));
      if (!source) continue;
      factIds.push(source.id);
      for (const word of source.words) citedWords.add(word);
    }
    return factIds.length === paragraph.factIds.length ? paragraph : { ...paragraph, factIds };
  });
}

/**
 * Deterministic unsupported-claim checks on top of fact grounding. A paragraph passes only if it
 * cites usable confirmed facts and every number and every mid-sentence proper noun it states is
 * present in those facts (or names the target job). It cannot pass by sounding plausible.
 */
export function checkParagraphs(
  paragraphs: readonly GeneratedParagraph[],
  graph: FactGraph,
  context: AllowedContext,
): GroundingFinding[] {
  const findings: GroundingFinding[] = [];
  const jobWords = new Set(context.jobTerms.flatMap((term) => words(term.toLowerCase())));
  const postingWords = new Set(words((context.postingText ?? "").toLowerCase()));
  for (const [index, paragraph] of paragraphs.entries()) {
    const grounding = graph.ground({ text: paragraph.text, factIds: paragraph.factIds });
    if (!grounding.grounded) {
      const code: FindingCode =
        grounding.reason === "no_evidence"
          ? "no_evidence"
          : grounding.reason === "unknown_fact"
            ? "unknown_fact"
            : "unusable_fact";
      findings.push({ code, paragraph: index });
      continue;
    }
    if (SENSITIVE.test(paragraph.text))
      findings.push({ code: "sensitive_content", paragraph: index });

    const cited = grounding.factIds
      .map((id) => graph.get(id))
      .filter((fact): fact is GraphFact => fact !== undefined);
    const citedText = cited.map(factText).join(" ");
    const citedWords = new Set(words(citedText.toLowerCase()));

    for (const match of paragraph.text.match(NUMBER) ?? []) {
      const number = match.trim().replace(/[.,]+$/u, "");
      if (number && !citedText.includes(number)) {
        findings.push({ code: "ungrounded_number", paragraph: index });
        break;
      }
    }

    // Proper nouns: capitalized words that do not start a sentence must come from the facts.
    const entities = ungroundedEntities(paragraph.text, [citedWords, jobWords]);
    if (entities.length > 0)
      findings.push({
        code: "ungrounded_entity",
        paragraph: index,
        ...(entities.every((entity) => postingWords.has(entity))
          ? { origin: "job_posting" as const }
          : {}),
      });
  }
  return findings;
}
