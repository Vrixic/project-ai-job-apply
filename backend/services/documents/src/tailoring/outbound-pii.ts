import type { ResumeAst } from "../resume-ast/types.js";

/**
 * Personal data never leaves for a model (ADR-059 amendment 2026-12-10, owner requirement). Text bound for the
 * provider is scrubbed here, before a prompt exists: every identifying value is replaced by a token such as
 * `[[EMAIL_1]]`, the real values stay in this process, and they are put back only in the model's answer, locally,
 * before the rewrite gate and the render. The same matcher is the dispatch guard: a request that still holds a
 * known identifier of the candidate, or anything shaped like one, is not sent.
 *
 * What counts as identifying:
 * - the candidate's own values, read from the contact section of their resume (the text before the first heading):
 *   the name and each word of it, every email address with its local part, every phone number, every link with its
 *   handle, and any contact part that carries a digit (a street address, a postal code);
 * - anything shaped like an identifier wherever it appears, in the resume or in the job text: an email address, a
 *   link, an @handle, a phone number, a social security number, a number that follows a document word (passport,
 *   visa, licence, date of birth), and a person named after a title (Dr, Mr, Ms).
 *
 * Employer and school names, job titles, employment dates and the employer's city go out as written: the model
 * cannot tailor a bullet without them and the rewrite gate checks new wording against them. Without the values
 * above they do not name a person. Not detected: the name of another person written without a title inside a
 * bullet. That needs a name recognizer and is recorded as an open decision.
 */

const TOKEN = /\[\[[A-Z]{2,12}_\d{1,4}\]\]/gu;

type Kind = "EMAIL" | "LINK" | "HANDLE" | "PHONE" | "ID" | "PERSON" | "NAME" | "ADDRESS" | "TEXT";

const EMAIL =
  /[\p{L}\p{N}._%+-]+\s?(?:@|\[at\]|\(at\))\s?[\p{L}\p{N}-]+(?:(?:\.|\s\.\s|\s?\[dot\]\s?|\s?\(dot\)\s?)[\p{L}\p{N}-]+)+/giu;
const SCHEME_LINK = /(?:https?:\/\/|www\.)[^\s<>"'\])]+/giu;
/** A bare host with a path (`github.com/someone`). The lower-case ending keeps names such as ASP.NET out. */
const PATH_LINK =
  /(?<![\p{L}\p{N}@.])(?:[A-Za-z0-9-]+\.)+(?:com|org|net|io|dev|me|app|ai|co|in|uk|de|fr|eu|edu|gov|us|ca|au|info|xyz|tech|page|site|link|gg|ly|be)\/[^\s<>"'\])]+/gu;
/** Hosts that hold personal profiles are links even without a path. */
const PROFILE_HOST =
  /(?<![\p{L}\p{N}@.])(?:[A-Za-z0-9-]+\.)*(?:linkedin\.com|github\.com|github\.io|gitlab\.com|bitbucket\.org|twitter\.com|x\.com|medium\.com|stackoverflow\.com|behance\.net|dribbble\.com|kaggle\.com|instagram\.com|facebook\.com|youtube\.com|t\.me|linktr\.ee)(?![\p{L}\p{N}])/giu;
const HANDLE = /(?<![\p{L}\p{N}._%+-])@[A-Za-z0-9_][A-Za-z0-9_.-]{1,38}/gu;
const SSN = /(?<![\p{L}\p{N}])\d{3}-\d{2}-\d{4}(?![\p{L}\p{N}])/gu;
const DOCUMENT_NUMBER =
  /\b(?:passport|visa|ssn|social security|national id|national insurance|driver'?s licen[cs]e|licen[cs]e|aadhaar|a-number|alien registration|uscis|ead|dob|date of birth|born)\b(?:\s*(?:no\.?|number|num\.?|id|#))?\s*[:#-]?\s*[A-Za-z0-9/.-]*\d[A-Za-z0-9/.-]*(?:[ ,]+(?:\d[A-Za-z0-9/.-]*|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?)){0,2}/giu;
const PHONE =
  /(?<![\p{L}\p{N}])(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)\s?|\d{2,4}[\s.-])\d{3,4}[\s.-]\d{3,4}(?![\p{L}\p{N}])|(?<![\p{L}\p{N}.,])\+?\d{10,15}(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])\+\d{1,3}(?:[\s.-]?\(?\d{1,4}\)?){3,6}(?![\p{L}\p{N}])/gu;
const TITLED_PERSON =
  /\b(?:Mr|Mrs|Ms|Miss|Mx|Dr|Prof)\.?\s+\p{Lu}[\p{L}'’-]+(?:\s+\p{Lu}[\p{L}'’-]+){0,2}/gu;

const PATTERNS: readonly (readonly [Kind, RegExp])[] = [
  ["EMAIL", EMAIL],
  ["LINK", SCHEME_LINK],
  ["LINK", PATH_LINK],
  ["LINK", PROFILE_HOST],
  ["HANDLE", HANDLE],
  // A titled person first, so a number pattern can never take the title and leave the name.
  ["PERSON", TITLED_PERSON],
  ["ID", SSN],
  ["ID", DOCUMENT_NUMBER],
  ["PHONE", PHONE],
];

/** Bullets, bars, wide gaps and spaced dashes (hyphen, U+2013, U+2014) between the parts of a contact line. */
const CONTACT_SEPARATOR = new RegExp(
  `[|•·●▪◦‣⁃∙\\t]|\\s{2,}|\\s[-${String.fromCharCode(0x2013, 0x2014)}]\\s`,
  "u",
);
const NAME_PART = /^\p{L}[\p{L}\p{M}.'’-]*(?:\s+\p{L}[\p{L}\p{M}.'’-]*){0,5}$/u;
const NOT_A_NAME = /^(?:resume|résumé|curriculum vitae|cv|contact|profile)$/iu;

const GENERIC_MAILBOX =
  /^(?:info|contact|hello|mail|email|admin|work|jobs|careers|resume|office|team|business|enquiries|inquiries)$/iu;

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
const digits = (value: string) => value.replace(/\D+/gu, "");
const fold = (value: string) => value.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ");

function matches(pattern: RegExp, text: string): string[] {
  return [...text.matchAll(pattern)].map((match) => match[0]);
}

/** Whether the text holds a web link, with or without its scheme. */
export function holdsLink(text: string): boolean {
  return [SCHEME_LINK, PATH_LINK, PROFILE_HOST].some(
    (pattern) => matches(pattern, text).length > 0,
  );
}

/** The forms a name word is written in: as given, capitalized and upper case. A lower-case word of ordinary text
 * (`price`) is therefore not taken for the surname Price; an email or handle that holds the name is caught whole. */
function nameForms(word: string): string[] {
  const lower = word.toLowerCase();
  return [...new Set([word, word.toUpperCase(), lower.charAt(0).toUpperCase() + lower.slice(1)])];
}

/** Every accented Latin letter by its plain letter, so a name is found with its accents added or dropped. */
const ACCENTED = new Map<string, string>();
for (const [from, to] of [
  [0x00c0, 0x024f],
  [0x1e00, 0x1eff],
] as const)
  for (let code = from; code <= to; code += 1) {
    const letter = String.fromCharCode(code);
    const plain = letter.normalize("NFD").charAt(0);
    if (plain !== letter) ACCENTED.set(plain, (ACCENTED.get(plain) ?? "") + letter);
  }

/** A name word as a pattern: any accents, any apostrophe or none, a hyphen written as a space or not at all. */
function namePattern(word: string): string {
  return [...word.normalize("NFC")]
    .map((letter) => {
      if (/['’‘ʼ]/u.test(letter)) return "['’‘ʼ]?";
      if (letter === "-") return "[-\\s]?";
      const plain = letter.normalize("NFD").charAt(0);
      const accented = ACCENTED.get(plain);
      return accented ? `[${plain}${accented}]` : escapeRegExp(letter);
    })
    .join("");
}

/** Written without spaces between words, so a name has no boundary to look for. */
const UNSPACED_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;
/** Characters that show nothing and would split a name in two. */
const INVISIBLE = /\u200B|\u2060|\uFEFF|\u00AD/gu;

interface KnownIdentifiers {
  /** The candidate's name as written, or undefined when the resume does not open with one. */
  name: string | undefined;
  /** Compiled matchers for the candidate's own values, longest first. */
  matchers: readonly (readonly [Kind, RegExp])[];
  /** Email addresses and links, folded, searched for anywhere in a request, whatever surrounds them. */
  folded: readonly string[];
  /** Phone numbers as digits only. */
  phones: readonly string[];
}

function contactLines(ast: ResumeAst): string[] {
  return ast.sections
    .filter((section) => section.kind === "contact")
    .flatMap((section) => section.entries.flatMap((entry) => [...entry.lines, ...entry.bullets]))
    .map((node) => node.text);
}

function knownIdentifiers(lines: readonly string[]): KnownIdentifiers {
  const exact: [Kind, string][] = [];
  const words: string[] = [];
  const phones: string[] = [];
  let name: string | undefined;
  for (const line of lines) {
    let rest = line;
    for (const email of matches(EMAIL, line)) {
      exact.push(["EMAIL", email]);
      const local = email.split(/@|\[at\]|\(at\)/iu)[0]?.trim() ?? "";
      if (local.length >= 4 && !GENERIC_MAILBOX.test(local)) exact.push(["HANDLE", local]);
    }
    rest = rest.replace(EMAIL, " | ");
    for (const pattern of [SCHEME_LINK, PATH_LINK, PROFILE_HOST])
      for (const link of matches(pattern, rest)) {
        exact.push(["LINK", link]);
        const bare = link.replace(/^https?:\/\//iu, "").replace(/^www\./iu, "");
        if (bare.length >= 4) exact.push(["LINK", bare.replace(/\/+$/u, "")]);
        const handle = bare.split(/[/?#]/u).filter(Boolean).at(-1) ?? "";
        if (bare.includes("/") && handle.length >= 4) exact.push(["HANDLE", handle]);
      }
    for (const pattern of [SCHEME_LINK, PATH_LINK, PROFILE_HOST])
      rest = rest.replace(pattern, " | ");
    for (const phone of matches(PHONE, rest)) {
      exact.push(["PHONE", phone]);
      const number = digits(phone);
      if (number.length >= 7) phones.push(number);
      // Without its country code too, so the same number written the local way is still recognized.
      if (number.length > 10) phones.push(number.slice(-10));
    }
    rest = rest.replace(PHONE, " | ");
    for (const raw of rest.split(CONTACT_SEPARATOR)) {
      const part = raw.replace(/^[\s,;:]+|[\s,;:]+$/gu, "");
      if (part.length < 2) continue;
      // A bare personal site (`someone.dev`) has no path and no scheme, so it is known only from here.
      if (/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/u.test(part)) exact.push(["LINK", part]);
      else if (/\d/u.test(part) && part.length >= 4) exact.push(["ADDRESS", part]);
      else if (name === undefined) {
        const candidate = (part.split(",")[0] ?? "").trim();
        if (NAME_PART.test(candidate) && !NOT_A_NAME.test(candidate)) {
          name = candidate;
          exact.push(["NAME", candidate]);
          for (const word of candidate.split(/\s+/u)) {
            const letters = word.replace(/[.'’]/gu, "");
            if (letters.length >= 2) words.push(word.replace(/\.$/u, ""));
          }
        }
      }
    }
  }
  const boundary = (source: string) =>
    UNSPACED_SCRIPT.test(source) ? source : `(?<![\\p{L}\\p{N}])${source}(?![\\p{L}\\p{N}])`;
  const unique = [
    ...new Map(exact.map(([kind, value]) => [fold(value), [kind, value] as const])).values(),
  ].sort((left, right) => right[1].length - left[1].length);
  // A known link takes the whole link around it: `github.com` of the contact line may not leave the
  // `/someone/project` of a longer link, or the subdomain before it, behind.
  const matchers: [Kind, RegExp][] = unique.map(([kind, value]) => {
    const source = escapeRegExp(value).replace(/\s+/gu, "\\s+");
    return [
      kind,
      new RegExp(
        kind === "LINK"
          ? `(?<![\\p{L}\\p{N}])(?:https?://)?(?:[A-Za-z0-9-]+\\.)*${source}(?![\\p{L}\\p{N}])(?:/[^\\s<>"'\\])]*)?`
          : boundary(source),
        "giu",
      ),
    ];
  });
  const [first, last] = [words[0], words.at(-1)];
  if (first && last && words.length > 1) {
    // First and last name together in any case: run together, joined by a sign, either way round, or
    // around a middle name. A lower-case first or last name alone stays an ordinary word.
    const [given, family] = [namePattern(first), namePattern(last)];
    const between = "[\\s._-]*(?:\\p{L}+\\.?[\\s._-]+)?";
    matchers.push([
      "NAME",
      new RegExp(
        `(?<![\\p{L}\\p{N}])(?:${given}${between}${family}|${family},?[\\s._-]*${given})(?![\\p{L}\\p{N}])`,
        "giu",
      ),
    ]);
  }
  // The candidate's own number by its last seven digits, whatever groups or prefix it is written with.
  for (const number of new Set(phones.map((phone) => phone.slice(-7))))
    matchers.push([
      "PHONE",
      new RegExp(
        `(?<![\\p{L}\\p{N}])\\+?\\(?(?:\\d[\\s().-]*){0,8}${[...number].join("[\\s().-]*")}(?!\\p{N})`,
        "gu",
      ),
    ]);
  // Each half of a hyphenated name is a name too.
  words.push(...words.flatMap((word) => word.split("-").filter((part) => part.length >= 3)));
  if (words.length > 0)
    matchers.push([
      "NAME",
      new RegExp(
        boundary(
          `(?:${[...new Set(words.flatMap(nameForms))]
            .sort((left, right) => right.length - left.length)
            .map(namePattern)
            .join("|")})`,
        ),
        "gu",
      ),
    ]);
  return {
    name,
    matchers,
    folded: unique
      .filter(([kind]) => kind === "EMAIL" || kind === "LINK")
      .map(([, value]) => fold(value)),
    phones: [...new Set(phones)],
  };
}

export interface OutboundScrubber {
  /** False when the resume does not open with a name: nothing may be sent, because the name cannot be recognized. */
  readonly candidateKnown: boolean;
  /** The text with every identifying value replaced by a token. */
  scrub(text: string): string;
  /** The text with every token put back, or undefined when it holds a token this scrubber never issued. */
  restore(text: string): string | undefined;
  /** True when the text still holds a known identifier of the candidate or anything shaped like one. */
  leaks(text: string): boolean;
}

export function createOutboundScrubber(ast: ResumeAst): OutboundScrubber {
  return createOutboundScrubberFromContactLines(contactLines(ast));
}

/**
 * The same scrubber for a caller that holds the candidate's contact values itself and has no resume: one line per
 * value (the name first, then each email address, phone number, link and street address), read exactly as the
 * contact section of a resume is. The Gateway uses it for the text it gives Jev (ADR-061).
 */
export function createOutboundScrubberFromContactLines(lines: readonly string[]): OutboundScrubber {
  const known = knownIdentifiers(lines);
  const all = [...known.matchers, ...PATTERNS];
  const tokenOf = new Map<string, string>();
  const values = new Map<string, string>();
  const counters = new Map<Kind, number>();
  const issue = (kind: Kind, value: string) => {
    const existing = tokenOf.get(value);
    if (existing) return existing;
    const next = (counters.get(kind) ?? 0) + 1;
    counters.set(kind, next);
    const token = `[[${kind}_${next}]]`;
    tokenOf.set(value, token);
    values.set(token, value);
    return token;
  };
  /** Applies `replace` to the text between tokens, so a token is never matched or split. */
  const outsideTokens = (text: string, replace: (segment: string) => string) => {
    let out = "";
    let last = 0;
    for (const match of text.matchAll(TOKEN)) {
      out += replace(text.slice(last, match.index)) + match[0];
      last = match.index + match[0].length;
    }
    return out + replace(text.slice(last));
  };
  const scrub = (text: string) => {
    // Text that already looks like a token is the candidate's own text: it gets a token of its own.
    let out = text
      .normalize("NFKC")
      .replace(INVISIBLE, "")
      .replace(TOKEN, (literal) => issue("TEXT", literal));
    for (const [kind, pattern] of all)
      out = outsideTokens(out, (segment) =>
        segment.replace(pattern, (value) => issue(kind, value)),
      );
    return out;
  };
  const leaks = (text: string) => {
    const plain = text.normalize("NFKC").replace(INVISIBLE, "");
    const open = plain.split(TOKEN).join(" ");
    for (const [, pattern] of all) {
      pattern.lastIndex = 0;
      if (pattern.test(open)) {
        pattern.lastIndex = 0;
        return true;
      }
    }
    const folded = fold(open);
    if (known.folded.some((value) => folded.includes(value))) return true;
    const numbers = digits(open);
    return known.phones.some((phone) => numbers.includes(phone));
  };
  return {
    candidateKnown: known.name !== undefined,
    scrub,
    leaks,
    restore(text) {
      let unknown = false;
      const out = text.replace(TOKEN, (token) => {
        const value = values.get(token);
        if (value === undefined) unknown = true;
        return value ?? token;
      });
      return unknown ? undefined : out;
    },
  };
}

/** Scrubbed text without the tokens of links and contact values, for lines whose job is only to say what and where. */
export function withoutContactTokens(scrubbed: string): string {
  return scrubbed
    .replace(/\[\[(?:LINK|EMAIL|HANDLE|PHONE)_\d{1,4}\]\]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function strings(value: unknown, seen: string[], depth = 0): boolean {
  if (depth > 32) return false;
  if (typeof value === "string") {
    seen.push(value);
    return true;
  }
  if (value === null || typeof value !== "object") return true;
  if (Array.isArray(value)) return value.every((item) => strings(item, seen, depth + 1));
  for (const [key, item] of Object.entries(value)) {
    seen.push(key);
    if (!strings(item, seen, depth + 1)) return false;
  }
  return true;
}

/**
 * The check at the dispatch boundary. It holds the scrubber of the one request being prepared and judges the exact
 * value handed to the transport: every string in it, keys included. With no scrubber armed nothing is permitted, so
 * a call that did not come through the scrubbing path can not leave either.
 */
export interface OutboundDispatchGuard {
  arm(scrubber: OutboundScrubber): void;
  disarm(): void;
  permits(request: unknown): boolean;
}

export function createOutboundDispatchGuard(): OutboundDispatchGuard {
  let armed: OutboundScrubber | undefined;
  return {
    arm(scrubber) {
      armed = scrubber;
    },
    disarm() {
      armed = undefined;
    },
    permits(request) {
      const scrubber = armed;
      if (!scrubber?.candidateKnown) return false;
      const seen: string[] = [];
      if (!strings(request, seen)) return false;
      return !seen.some((text) => scrubber.leaks(text));
    },
  };
}
