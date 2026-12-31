import type { ApplicationFormModel, FormField } from "./form-model.js";
import { CITY_STATE, LATEST_COMPANY, LATEST_TITLE, PLACE } from "./saved-answers.js";

interface Synonym {
  key: string;
  /** Label patterns. An exact whole-label match scores 1.0; a partial match scores 0.8. */
  patterns: RegExp[];
  types?: FormField["type"][];
}

/**
 * Provider-neutral label-to-taxonomy synonyms. Sensitive taxonomy keys are mapped on purpose so a
 * matching control is recognized as sensitive and routed to review, never so it can be filled
 * silently.
 */
const SYNONYMS: readonly Synonym[] = [
  {
    key: "identity.legal_name.first",
    patterns: [/^(?:legal\s+)?first\s+name$/u, /\bgiven\s+name\b/u],
  },
  {
    // The packet derives this from the first and last name (ADR-053); it is not stored itself.
    key: "identity.legal_name.full",
    patterns: [/^(?:(?:full|legal|your)\s+)?name$/u],
  },
  { key: "identity.legal_name.middle", patterns: [/^middle\s+(?:name|initial)$/u] },
  {
    key: "identity.legal_name.last",
    patterns: [/^(?:legal\s+)?last\s+name$/u, /\b(?:family\s+name|surname)\b/u],
  },
  { key: "identity.preferred_name", patterns: [/\bpreferred\s+(?:first\s+)?name\b/u] },
  { key: "identity.pronouns", patterns: [/\bpronouns?\b/u] },
  { key: "contact.email", patterns: [/^e-?mail(?:\s+address)?$/u, /\be-?mail\b/u] },
  {
    key: "contact.phone",
    patterns: [
      /^(?:mobile\s+|phone\s+|telephone\s+)?(?:phone|mobile|telephone)(?:\s+number)?$/u,
      // The parts around a number (its device type, country code or extension) are not the number.
      /^(?!.*\b(?:type|extension|code)\b).*\b(?:phone|mobile|telephone)\b/u,
    ],
  },
  {
    key: "contact.address.line1",
    patterns: [/^(?:street\s+)?address(?:\s+line)?(?:\s+1)?$/u, /\bstreet\b/u],
  },
  { key: "contact.address.city", patterns: [/^city$/u] },
  {
    key: "contact.address.region",
    patterns: [/^(?:state|province|region)(?:\s*\/\s*(?:province|region))?$/u],
  },
  {
    key: "contact.address.postal_code",
    patterns: [/^(?:zip|postal)(?:\s*\/?\s*(?:postal\s+)?code)?$/u],
  },
  {
    // Where the candidate lives (ADR-062), never the job's country or a work-authorization question.
    key: "contact.address.country",
    patterns: [
      /^country(?:\s+of\s+residence)?$/u,
      /^(?!.*\b(?:authori[sz]\w*|eligible|sponsor\w*|citizen\w*)\b).*\bcountry\b.*\b(?:reside|live|based|located)\b/u,
    ],
  },
  {
    // Greenhouse's own "Location (City)" list, which is searched for a whole place.
    key: PLACE,
    patterns: [/^candidate\s+location$/u],
    types: ["unknown"],
  },
  {
    key: CITY_STATE,
    patterns: [
      /^(?!.*\bcountry\b).*\bcity\s+(?:and|&|or|\/)\s+state\s+(?:do\s+you|are\s+you)\s+(?:currently\s+)?(?:reside|live|located|based)(?:\s+in)?$/u,
      /^(?:current\s+)?city\s*(?:,|and|&|\/)\s*state$/u,
    ],
    types: ["text"],
  },
  { key: "links.linkedin", patterns: [/\blinkedin\b/u] },
  { key: "links.github", patterns: [/\bgithub\b/u] },
  { key: "links.portfolio", patterns: [/\bportfolio\b/u] },
  {
    // A website label that also names a portfolio is the portfolio's (ADR-062).
    key: "links.website",
    patterns: [
      /^(?!.*\bportfolio\b).*\b(?:personal\s+)?(?:website|web\s+site)\b/u,
      /^other\s+(?:website|links?|urls?)$/u,
    ],
  },
  { key: "links.x", patterns: [/\btwitter\b/u, /^x(?:\s+(?:profile|handle|url))?$/u] },
  { key: "employment.current_company", patterns: [/\bcurrent\s+(?:company|employer)\b/u] },
  {
    key: "employment.current_title",
    patterns: [/\bcurrent\s+(?:job\s+)?(?:title|position|role)\b/u],
  },
  {
    key: LATEST_COMPANY,
    patterns: [
      /^(?:(?:who|what)\s+(?:is|was)\s+)?(?:your\s+)?(?:(?:current\s*(?:or|and\/or|\/)\s*)(?:most\s+recent|previous|last|former)|most\s+recent)\s+(?:company|employer)(?:\s+name)?$/u,
    ],
    types: ["text"],
  },
  {
    key: LATEST_TITLE,
    patterns: [
      /^(?:what\s+(?:is|was)\s+)?(?:your\s+)?(?:(?:current\s*(?:or|and\/or|\/)\s*)(?:most\s+recent|previous|last|former)|most\s+recent)\s+(?:job\s+title|title|position|role)$/u,
    ],
    types: ["text"],
  },
  { key: "education.school", patterns: [/^(?:school|university|college)(?:\s+name)?$/u] },
  { key: "education.degree", patterns: [/^degree(?:\s+type)?$/u] },
  { key: "education.field", patterns: [/\b(?:field\s+of\s+study|major|discipline)\b/u] },
  { key: "education.graduation_date", patterns: [/\bgraduat\w*\b/u] },
  { key: "job.notice_period", patterns: [/\bnotice\s+period\b/u] },
  {
    // Total years only; years with a named tool or field stay with the candidate or Jev (ADR-062).
    key: "employment.years_experience",
    patterns: [
      /^(?:total\s+)?years\s+of\s+(?:professional\s+|relevant\s+|work\s+)?experience$/u,
      /^how\s+many\s+years\s+of\s+(?:total\s+|professional\s+|relevant\s+)?(?:work\s+)?experience\s+do\s+you\s+have$/u,
    ],
  },
  {
    key: "job.available_start_date",
    patterns: [/\b(?:available|earliest)\b.*\bstart\b/u, /\bstart\s+date\b/u],
  },
  {
    key: "job.salary_expectation",
    patterns: [
      /^(?!.*\b(?:meet|match|acceptable|within|current|previous|present|last|history)\b).*\b(?:salary|compensation|pay)\s+(?:expectation|requirement)s?\b/u,
      // "Desired salary", "desired annual salary", "target total compensation", "expected base salary".
      /^(?!.*\b(?:current|previous|present|last|history)\b).*\b(?:desired|target|expected)\s+(?:\w+\s+){0,2}(?:salary|compensation|pay)\b/u,
      /\b(?:what|which)\s+(?:salary|compensation)\b.*\b(?:looking\s+for|seeking|expect\w*)\b/u,
    ],
  },
  {
    // "Does the posted salary meet your expectations?" is a Yes/No about this job's range.
    key: "job.salary_acceptable",
    patterns: [
      /\b(?:meet|match)\b.*\b(?:salary|compensation|pay)\s+(?:expectation|requirement)s?\b/u,
      /\b(?:salary|compensation|pay)\b.*\b(?:meets?|matches|acceptable)\b.*\bexpectations?\b/u,
    ],
  },
  { key: "job.relocation", patterns: [/\brelocat\w*\b/u] },
  // Work-location questions answered from the Job preferences page (ADR-060). Choice fields only, so
  // a free-text "explain" box is never filled with Yes or No. A label that names two of these
  // (for example "in-person" and "remote") is ambiguous and stays with the candidate.
  {
    key: "job.onsite_willingness",
    patterns: [
      /\b(?:in[\s-]?person|on[\s-]?site)\b/u,
      /\bwork(?:ing)?\s+(?:in|from|at)\b.*\boffices?\b/u,
    ],
    types: ["radio", "select", "checkbox"],
  },
  {
    key: "job.hybrid_willingness",
    patterns: [/\bhybrid\b/u],
    types: ["radio", "select", "checkbox"],
  },
  {
    key: "job.remote_willingness",
    patterns: [/\bremote(?:ly)?\b/u],
    types: ["radio", "select", "checkbox"],
  },
  {
    key: "authorization.us_authorized",
    patterns: [
      /\b(?:legally\s+)?(?:authori[sz]ed|eligible)\s+to\s+work\b/u,
      // "Do you require a work authorization?" asks the opposite, and is the sponsorship question.
      /^(?!.*\b(?:require|need|sponsor\w*)\b).*\bwork\s+authori[sz]ation\b/u,
    ],
  },
  {
    key: "authorization.sponsorship_required",
    patterns: [/\bsponsor\w*\b/u, /\b(?:require|need)\b.*\bwork\s+authori[sz]ation\b/u],
  },
  { key: "authorization.export_control", patterns: [/\bexport\s+control\b/u] },
  // ADR-062. A label that also asks about work authorization or export control is ambiguous and
  // stays with the candidate.
  { key: "authorization.citizenship", patterns: [/\bcitizen(?:ship)?\b/u, /\bnationalit\w*\b/u] },
  {
    key: "disclosure.security_clearance",
    patterns: [/\bsecurity\s+clearance\b/u, /\bclearance\b/u],
  },
  {
    key: "eligibility.age_18_or_over",
    patterns: [
      /\b18\s+years\b/u,
      /\b(?:over|at\s+least)\s+(?:the\s+age\s+of\s+)?18\b/u,
      /\bage\s+of\s+18\b/u,
      /\b18\s+or\s+older\b/u,
    ],
  },
  { key: "demographic.gender", patterns: [/\bgender\b/u] },
  {
    key: "demographic.race_ethnicity",
    patterns: [/^(?!.*\b(?:hispanic|latin[oax])\b).*\b(?:race|ethnic\w*)\b/u],
  },
  { key: "demographic.hispanic_latino", patterns: [/\bhispanic\b/u, /\blatin[oax]\b/u] },
  { key: "demographic.veteran", patterns: [/\bveteran\b/u] },
  { key: "demographic.disability", patterns: [/\bdisabilit\w*\b/u] },
  {
    key: "demographic.sexual_orientation",
    patterns: [/\bsexual\s+orientation\b/u, /\blgbt\w*\b/u],
  },
  {
    key: "demographic.transgender",
    patterns: [/\btransgender\b/u, /\btrans\s+experience\b/u],
  },
  { key: "documents.resume", patterns: [/\b(?:resume|cv|curriculum)\b/u], types: ["file"] },
  { key: "documents.cover_letter", patterns: [/\bcover\s+letter\b/u] },
  {
    key: "questions.why_company",
    patterns: [/\bwhy\b.*\b(?:want|interested|join|us|this\s+(?:company|role))\b/u],
  },
  {
    key: "attestation.truthful",
    patterns: [/\b(?:certify|attest|true\s+and\s+(?:correct|accurate)|acknowledge)\b/u],
    types: ["checkbox"],
  },
  { key: "signature.electronic", patterns: [/\b(?:e-?signature|signature|sign\s+here)\b/u] },
];

export interface FieldMapping {
  ref: string;
  /** Null when no taxonomy key matched with enough confidence. */
  fieldKey: string | null;
  confidence: number;
  reason: "matched" | "unmapped" | "ambiguous";
}

function normalize(label: string): string {
  return label
    .toLowerCase()
    .replace(/[*:?]+/gu, " ")
    .replace(/\(.*?\)/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

/** Words around a plain field's name that do not change what it asks for. */
const FILLER =
  /\b(?:please|kindly|enter|provide|add|type|fill|in|insert|paste|share|give|us|the|a|an|your|my|link|to|url|of|for|profile|page|account|handle|address|candidate|applicant|optional|required|contact|primary|personal)\b/gu;
/** Keys that hold one plain fact: the label must name that fact and nothing else. */
const PLAIN_FACT = /^(?:identity|contact|links|employment|education)\./u;
/** A question about somebody else, whatever else its label says. */
const SOMEONE_ELSE =
  /\b(?:referr\w*|referees?|references?|emergency|next\s+of\s+kin|manager|supervisor|recruiter|spouse|partner|parents?|guardian|friend|relatives?|family\s+member|colleague|employees?)\b/u;
const LONGEST_CERTAIN_LABEL = 200;
/** A short name followed by a sentence of help: "LinkedIn URL Please provide a link to …". */
const HELP_AFTER_NAME =
  /^(.{2,40}?)\s+(?:please|e\.g\.?|for\s+example|if\s+you|feel\s+free|this\s+(?:section|field))\b(.*)$/u;
/** Help that turns a plain name into another one: "Email. Please use your work email". */
const ANOTHER_ONE =
  /\b(?:work|school|university|student|company|business|office|former|previous)\b/u;
/** "Are you willing to", "can you", "open to": what a stored willingness answers. */
const WILLING =
  /\b(?:willing\w*|able|open|happy|prepared|comfortable|agree\w*|interested|prefer\w*|(?:can|could|would|will)\s+you)\b/u;
const NOT_WILLINGNESS =
  /\b(?:experience|assistance|support|package|help|years?|ever|previously)\b/u;
/** Words that merely name a subject do not ask for the stored answer about it. */
const ASKS: readonly { key: RegExp; needs?: RegExp; never?: RegExp }[] = [
  {
    key: /^job\.(?:relocation|onsite_willingness|hybrid_willingness|remote_willingness)$/u,
    needs: WILLING,
    never: NOT_WILLINGNESS,
  },
  {
    key: /^job\.available_start_date$/u,
    never: /\b(?:last|previous|current|former|employment|job)\b/u,
  },
  {
    key: /^contact\.address\.country$/u,
    never: /\b(?:job|role|position|work\w*|right|permit|visa|office)\b/u,
  },
  { key: /^eligibility\.age_18_or_over$/u, never: /\bexperience\b/u },
  { key: /^demographic\./u, never: /\baccommodat\w*\b/u },
];

/**
 * The matches a label on an unknown website settles with certainty (ADR-071). A plain fact needs
 * the whole label, apart from filler words: "Your LinkedIn profile URL" is the candidate's, and
 * "Referrer's email" or "Email us at" is not. Anything else is left open and asked.
 */
function certainMatchesFor(field: FormField): Map<string, number> {
  const label = normalize(field.label).replace(/[’`´]/gu, "'");
  const matches = new Map<string, number>();
  if (!label || label.length > LONGEST_CERTAIN_LABEL || SOMEONE_ELSE.test(label)) return matches;
  const help = HELP_AFTER_NAME.exec(label);
  const named = help?.[1] && !ANOTHER_ONE.test(help[2] ?? "") ? help[1] : label;
  const bare = named
    .replace(FILLER, " ")
    .replace(/[^\p{L}\p{N}\s/&-]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  for (const synonym of SYNONYMS) {
    if (synonym.types && !synonym.types.includes(field.type)) continue;
    if (
      ASKS.some(
        (rule) =>
          rule.key.test(synonym.key) &&
          ((rule.needs && !rule.needs.test(label)) || rule.never?.test(label)),
      )
    )
      continue;
    const plain = PLAIN_FACT.test(synonym.key);
    for (const pattern of synonym.patterns) {
      const whole = [label, bare].some((text) => text && pattern.exec(text)?.[0] === text);
      if (whole) matches.set(synonym.key, 1);
      else if (!plain && !matches.has(synonym.key) && pattern.test(label))
        matches.set(synonym.key, 0.8);
    }
  }
  return matches;
}

function matchesFor(field: FormField): Map<string, number> {
  const label = normalize(field.label || field.name);
  const name = normalize(field.name.replace(/[_\-[\]]+/gu, " "));
  const matches = new Map<string, number>();
  for (const synonym of SYNONYMS) {
    if (synonym.types && !synonym.types.includes(field.type)) continue;
    for (const pattern of synonym.patterns) {
      for (const text of [label, name]) {
        const match = pattern.exec(text);
        if (!match) continue;
        const confidence = match[0].length === text.length ? 1 : 0.8;
        matches.set(synonym.key, Math.max(matches.get(synonym.key) ?? 0, confidence));
      }
    }
  }
  return matches;
}

const COUNTRY = "contact.address.country";

/**
 * The country list of a phone number is labelled "Country" too. Beside a question that asks where
 * the candidate lives, the bare "Country" right before the phone is the phone's, not a second claim.
 */
function phoneCountry(
  entries: readonly { field: FormField; matches: ReadonlyMap<string, number> }[],
): FormField | undefined {
  const claims = entries.filter((entry) => entry.matches.has(COUNTRY));
  const bare = claims.filter(({ field }) => normalize(field.label || field.name) === "country");
  if (claims.length !== 2 || bare.length !== 1) return undefined;
  const after = entries
    .slice(entries.indexOf(bare[0] as (typeof entries)[number]) + 1)
    // The list's own search box sits between them.
    .find(({ field }) => normalize(field.label) !== "search");
  return after?.matches.has("contact.phone") ? bare[0]?.field : undefined;
}

/**
 * Maps form controls to taxonomy keys. Conflicting keys within one control and keys claimed by
 * more than one control are ambiguous and mapped to none: the candidate decides, the SDK never picks.
 */
export function mapFormFields(form: ApplicationFormModel): FieldMapping[] {
  const matches = form.fields.map((field) => ({
    field,
    matches: form.labelsOnly ? certainMatchesFor(field) : matchesFor(field),
  }));
  const claims = new Map<string, number>();
  const phones = phoneCountry(matches);
  for (const entry of matches) {
    if (entry.field === phones) continue;
    for (const key of entry.matches.keys()) claims.set(key, (claims.get(key) ?? 0) + 1);
  }
  return matches.map(({ field, matches: candidates }): FieldMapping => {
    if (candidates.size === 0)
      return { ref: field.ref, fieldKey: null, confidence: 0, reason: "unmapped" };
    const [key, confidence] = candidates.entries().next().value as [string, number];
    if (field === phones || candidates.size !== 1 || (claims.get(key) ?? 0) > 1) {
      return { ref: field.ref, fieldKey: null, confidence: 0, reason: "ambiguous" };
    }
    return { ref: field.ref, fieldKey: key, confidence, reason: "matched" };
  });
}
