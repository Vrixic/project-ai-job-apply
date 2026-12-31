/**
 * Splits a posting's plain text into the employer's own sections, so the job page can fold them.
 *
 * Shared jobs arrive as one line without breaks, and job-board text keeps its lines but not its
 * heading or bullet marks. The rules here therefore only recognize well-known headings and
 * sentence ends. They never change a word: an unknown heading stays in the text before it, and
 * text left out of the sections is reported in `hidden`, because the page always offers the
 * original text as well.
 */

export type DescriptionKind = "about" | "duties" | "needs" | "pay" | "other";
export type DescriptionBlock =
  | { type: "text"; text: string }
  | { type: "list"; items: readonly string[] };
export type DescriptionSection = {
  heading: string;
  kind: DescriptionKind;
  facts: readonly string[];
  blocks: readonly DescriptionBlock[];
  preview: string;
};
export type JobDescription = {
  /** Text before the first heading, or the whole posting when it has no heading we know. */
  intro: readonly DescriptionBlock[];
  sections: readonly DescriptionSection[];
  /** Equal opportunity and similar closing words. */
  notices: readonly DescriptionBlock[];
  /** Something of the original, such as the website's own links, is only in the original text. */
  hidden: boolean;
};

const headings: Record<DescriptionKind, readonly string[]> = {
  about: [
    "Summary",
    "Job Summary",
    "Position Summary",
    "Role Summary",
    "Overview",
    "Job Overview",
    "Role Overview",
    "Position Overview",
    "Introduction",
    "About Us",
    "About You",
    "About the Role",
    "About the Job",
    "About the Position",
    "About the Team",
    "About the Company",
    "About This Role",
    "The Role",
    "The Team",
    "The Opportunity",
    "Who We Are",
    "Our Team",
    "Our Mission",
    "Company Description",
    "Company Overview",
    "Why Join Us",
    "An Overview of This Role",
    "Meet the Team",
    "Our Values",
    "What We Value",
    "The Community You Will Join",
    "Our Commitment to Diversity and Inclusion",
    "Our Commitment to Inclusion & Belonging",
    "Our Commitment to Diversity, Equity and Inclusion",
  ],
  duties: [
    "Description",
    "Job Description",
    "Role Description",
    "Position Description",
    "Responsibilities",
    "Key Responsibilities",
    "Primary Responsibilities",
    "Core Responsibilities",
    "Main Responsibilities",
    "Job Responsibilities",
    "Your Responsibilities",
    "Roles and Responsibilities",
    "Duties",
    "Duties and Responsibilities",
    "Essential Duties and Responsibilities",
    "Essential Functions",
    "Key Duties",
    "What You'll Do",
    "What You'll Be Doing",
    "What You Will Do",
    "What You Will Be Doing",
    "What You'll Work On",
    "In This Role, You Will",
    "In This Role You Will",
    "As a Member of the Team, You Will",
    "You Will",
    "Your Role",
    "Your Impact",
    "The Impact You'll Have",
    "The Impact You Will Have",
    "A Day in the Life",
    "Day to Day",
    "Day-to-Day",
    "A Typical Day",
    "What You'll Achieve",
    "What You'll Own",
    "The Difference You Will Make",
    "The Difference You'll Make",
    "How You'll Contribute",
    "How You'll Make an Impact",
  ],
  needs: [
    "Qualifications",
    "Minimum Qualifications",
    "Basic Qualifications",
    "Required Qualifications",
    "Preferred Qualifications",
    "Additional Qualifications",
    "Desired Qualifications",
    "Key Qualifications",
    "Requirements",
    "Job Requirements",
    "Minimum Requirements",
    "Basic Requirements",
    "Preferred Requirements",
    "Preferred Skills",
    "Required Skills",
    "Skills and Experience",
    "Required Experience",
    "Preferred Experience",
    "Education and Experience",
    "Physical Requirements",
    "Who You Are",
    "What You'll Need",
    "What You Will Need",
    "What You'll Bring",
    "What You Will Bring",
    "What You Bring",
    "What We're Looking For",
    "What We Are Looking For",
    "What We Look For",
    "What We Need",
    "You Have",
    "You May Be a Good Fit If You",
    "You Might Be a Good Fit If You",
    "You Might Thrive in This Role If You",
    "Strong Candidates May Also",
    "Nice to Have",
    "Nice to Haves",
    "Nice-to-Haves",
    "Bonus Points",
    "Must Have",
    "Must Haves",
    "What We Require",
    "What You Should Have",
    "What You Have",
    "What You Need",
    "Your Expertise",
    "Your Experience",
    "Your Background",
    "Your Skills",
    "Skills You'll Need to Bring",
    "Qualifications and Experience",
    "Experience and Qualifications",
    "Knowledge, Skills and Abilities",
    "We'd Love to Hear From You If You Have",
    "You'll Be a Great Fit If You",
    "You Might Be a Great Fit If You",
    "It Would Be Great If You Have",
    "Technologies We Use",
  ],
  pay: [
    "Pay & Benefits",
    "Pay and Benefits",
    "Benefits",
    "Benefits & Perks",
    "Benefits and Perks",
    "Perks & Benefits",
    "Perks and Benefits",
    "Perks",
    "Compensation",
    "Compensation & Benefits",
    "Compensation and Benefits",
    "Compensation Range",
    "Salary Range",
    "Pay Range",
    "Base Pay Range",
    "Base Salary Range",
    "Annual Salary",
    "Pay Transparency",
    "Total Rewards",
    "What We Offer",
    "What We'll Offer",
    "What We Offer You",
    "What's in It for You",
    "Why You'll Love Working Here",
    "How We'll Take Care of You",
    "Pay Transparency Disclosure",
    "Pay Range Transparency",
    "Benefits Overview",
    "Employee Benefits",
    "Our Benefits",
  ],
  other: [
    "How to Apply",
    "Hiring Process",
    "Our Hiring Process",
    "Interview Process",
    "Application Process",
    "The Interview Process",
    "Next Steps",
    "Logistics",
    "Location",
    "Work Location",
    "Working Conditions",
    "Work Environment",
    "Schedule",
    "Travel",
    "Additional Information",
    "Equal Opportunity",
    "Equal Opportunity Employer",
    "Accommodations",
    "Reasonable Accommodations",
    "Where You'll Work",
    "Equal Employment Opportunity",
    "Equal Opportunity & Accommodations",
    "Equal Opportunity and Accommodations",
    "Your Location",
    "Privacy Notice",
  ],
};

const straight = (text: string) => text.replaceAll("’", "'");
const headingKey = (text: string) =>
  straight(text).toLowerCase().replaceAll("&", "and").replace(/\s+/gu, " ").trim();
const kindByHeading = new Map<string, DescriptionKind>(
  (Object.entries(headings) as [DescriptionKind, readonly string[]][]).flatMap(([kind, names]) =>
    names.map((name) => [headingKey(name), kind] as const),
  ),
);

/** A heading on a line of its own may also follow a common pattern, such as "About Example". */
function kindOfLine(line: string): DescriptionKind | undefined {
  if (line.length > 70 || /[.!;,]$/u.test(line) || marker.test(line)) return undefined;
  const key = headingKey(line)
    .replace(/[:?\s…]+$/u, "")
    .replace(/^[^\p{L}]+/u, "");
  const known = kindByHeading.get(key);
  if (known) return known;
  if (/^about [\p{L}\d&.' -]{2,40}$/u.test(key)) return "about";
  if (/^why (?:you|we|join|work|this)\b/u.test(key)) return "about";
  if (
    /^(?:what|how) you(?:'ll| will| would|'d)\b.*\b(?:do|doing|own|work|contribute|impact)\b/u.test(
      key,
    )
  )
    return "duties";
  if (
    /^(?:what|who) (?:we|you|you'll|we're)\b.*\b(?:bring|need|have|are|looking for|look for)$/u.test(
      key,
    )
  )
    return "needs";
  if (/\b(?:qualifications|requirements)$/u.test(key) && key.split(" ").length <= 5) return "needs";
  if (/\bresponsibilities$/u.test(key) && key.split(" ").length <= 5) return "duties";
  return undefined;
}

// Inside running text only the known headings count, in the ways employers write them.
const inlineNames = [...new Set(Object.values(headings).flat())].sort(
  (a, b) => b.length - a.length,
);
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
const sentenceCase = (name: string) => name.charAt(0) + name.slice(1).toLowerCase();
const inlinePattern = (names: readonly string[]) =>
  new RegExp(
    `(?<![\\p{L}\\d&'’/-])(?:${[
      ...new Set(names.flatMap((name) => [name, sentenceCase(name), name.toUpperCase()])),
    ]
      .sort((a, b) => b.length - a.length)
      .map((name) => escaped(name).replaceAll("'", "['’]"))
      .join(
        "|",
      )})(?=\\s*:|\\s*(?:…|\\.{3})|\\?|\\s+[\\p{Lu}\\d•●▪◦‣“"$]|(?<=\\p{Ll})\\p{Lu}\\p{Ll})`,
    "gu",
  );
const inlineHeading = inlinePattern(inlineNames);
/** Words that show the "heading" is part of a sentence: "see our Benefits", "the Minimum …". */
const joiningWord =
  /(?:^|[\s(])(?:a|an|and|or|the|our|your|their|its|my|his|her|this|these|those|of|for|in|on|to|with|from|by|at|as|all|any|see|view|meet|meets|about|more|following|full|other|no|new|per|is|are|be|&)$/iu;

type Token = { heading: string; kind: DescriptionKind } | { text: string };

function tokensOfRun(run: string, companyNames: readonly string[]): Token[] {
  const tokens: Token[] = [];
  let from = 0;
  const pattern = companyNames.length
    ? inlinePattern([...inlineNames, ...companyNames])
    : inlineHeading;
  for (const match of run.matchAll(pattern)) {
    const heading = match[0];
    const before = run.slice(from, match.index).trimEnd();
    const after = run.slice(match.index + heading.length);
    const colon = /^\s*:/u.test(after);
    const startsPiece =
      (before === "" && (from > 0 || match.index === 0)) ||
      /(?:[.!?:;)”"]|[^\p{L}\p{N}\s,&'’/$-])$/u.test(before);
    // One word on its own is too common inside a sentence to trust without a sentence end.
    const distinct = heading.includes(" ") || (colon && !/(?:^|\s)\p{Lu}\p{Ll}+$/u.test(before));
    const kind = kindByHeading.get(headingKey(heading)) ?? "about";
    if (!startsPiece) {
      const firstPiece = tokens.length === 0 && !/[.!?]/u.test(before);
      if (joiningWord.test(before) || !(distinct || (firstPiece && websiteWords.test(before))))
        continue;
    }
    if (before.trim()) tokens.push({ text: before.trim() });
    tokens.push({ heading, kind });
    from = match.index + heading.length + (/^\s*(?:[:?]|…|\.{3})/u.exec(after)?.[0].length ?? 0);
  }
  const rest = run.slice(from).trim();
  if (rest) tokens.push({ text: rest });
  return tokens;
}

/** Links and buttons of the careers website that a page reader picks up with the posting. */
const websiteWords =
  /\b(?:back to (?:search|jobs|results|all)|submit resume|apply (?:now|for this job)|share this (?:job|role)|save (?:job|this job)|see all (?:roles|jobs)|skip to (?:main )?content)\b/iu;

const abbreviation =
  /(?:^|[\s(])(?:e\.g|i\.e|etc|inc|ltd|corp|co|sr|jr|dr|mr|mrs|ms|st|no|vs|approx|dept|est|ph\.d|u\.s|u\.k|d\.c|b\.s|b\.a|m\.s|m\.a|\p{Lu})\.$/iu;

function sentences(text: string): string[] {
  const pieces = text.split(
    /(?<=[.!?][)”"]?)\s+(?=[\p{Lu}\d“"])|(?<=\p{Ll}{2}[.!?])(?=\p{Lu}\p{Ll})(?!Net\b|Js\b)|(?<=(?<!\bNote):)\s+(?=\p{Lu})/u,
  );
  const joined: string[] = [];
  for (const piece of pieces) {
    const last = joined.at(-1);
    if (last !== undefined && abbreviation.test(last))
      joined[joined.length - 1] = `${last} ${piece}`;
    else if (piece.trim()) joined.push(piece.trim());
  }
  return joined;
}

function paragraphs(text: string): DescriptionBlock[] {
  const blocks: DescriptionBlock[] = [];
  let current = "";
  const flush = () => {
    if (current) blocks.push({ type: "text", text: current });
    current = "";
  };
  for (const sentence of sentences(text)) {
    if (current && current.length + sentence.length > 330) flush();
    current = current ? `${current} ${sentence}` : sentence;
    if (sentence.endsWith(":")) flush();
  }
  flush();
  return blocks;
}

const marker = /^(?:[•●▪◦‣*–-]\s+|[•●▪◦‣])/u;
const proseStart =
  /^(?:you|we|our|this|the|these|it|they|your|if|in|as|at|by|after|when|while|here|for|there|i)\b/iu;

function append(blocks: DescriptionBlock[], items: readonly string[]) {
  for (const item of items) {
    if (item.endsWith(":")) {
      blocks.push({ type: "text", text: item });
      continue;
    }
    const last = blocks.at(-1);
    if (last?.type === "list")
      blocks[blocks.length - 1] = { type: "list", items: [...last.items, item] };
    else blocks.push({ type: "list", items: [item] });
  }
}

function blocksOf(kind: DescriptionKind, lines: readonly string[]): DescriptionBlock[] {
  const blocks: DescriptionBlock[] = [];
  const listKind = kind === "duties" || kind === "needs";
  for (let index = 0; index < lines.length; ) {
    const line = lines[index] ?? "";
    // Bullets that survived inside one line.
    const bullets = line.split(/\s*[•●▪◦‣]\s*/u).filter(Boolean);
    if (bullets.length > 2) {
      if (!marker.test(line)) blocks.push(...paragraphs(bullets.shift() ?? ""));
      append(blocks, bullets);
      index += 1;
      continue;
    }
    if (marker.test(line)) {
      append(blocks, [line.replace(marker, "")]);
      index += 1;
      continue;
    }
    // Job boards drop the bullet marks, so a run of short lines is a list.
    let end = index;
    while (end < lines.length) {
      const next = lines[end] ?? "";
      if (marker.test(next) || next.endsWith(":") || next.length > 320) break;
      if (!listKind && /[.!?]$/u.test(next)) break;
      end += 1;
    }
    if (end - index >= 3) {
      append(blocks, lines.slice(index, end));
      index = end;
      continue;
    }
    const pieces = sentences(line);
    const items = pieces.filter((piece) => !piece.endsWith(":"));
    const prose = items.filter((piece) => proseStart.test(piece)).length;
    if (listKind && items.length >= 3 && prose * 2 < items.length) append(blocks, pieces);
    else blocks.push(...paragraphs(line));
    index += 1;
  }
  return blocks;
}

const factLine =
  /^((?:date posted|posted|role number|job id|job number|requisition id|req id)\s*:\s*(?:\p{L}{3,9} \d{1,2}, \d{4}|[\w/-]+))\s+/iu;
const noticeStart =
  /\bequal (?:employment )?opportunity\b[^.]*\bemployer\b|\bwithout regard to\b[^.]*\brace\b|\bequal opportunity workplace\b/iu;
/** Pay stated after the equal opportunity words must not be folded away under them. */
const payWords = /[$€£]\s?\d|\b(?:salary|pay range|base pay|compensation range)\b/iu;

function preview(lines: readonly string[]): string {
  return lines.join(" ").slice(0, 200);
}

export function splitJobDescription(description: string, companyName = ""): JobDescription {
  const company = companyName.trim();
  const companyNames =
    company.length > 1 ? [`About ${company}`, `Life at ${company}`, `Why ${company}`] : [];
  const lines = description
    .split(/\r?\n/u)
    .map((line) => line.replace(/\s+/gu, " ").trim())
    .filter(Boolean);
  const tokens: Token[] = lines.flatMap((line): Token[] => {
    const kind = lines.length > 1 ? kindOfLine(line) : undefined;
    if (kind) return [{ heading: line.replace(/\s*:$/u, ""), kind }];
    return lines.length === 1 || line.length > 600
      ? tokensOfRun(line, companyNames)
      : [{ text: line }];
  });

  let hidden = false;
  const parts: { heading?: string; kind: DescriptionKind; lines: string[] }[] = [
    { kind: "about", lines: [] },
  ];
  for (const token of tokens) {
    if ("heading" in token) parts.push({ heading: token.heading, kind: token.kind, lines: [] });
    else parts.at(-1)?.lines.push(token.text);
  }

  const lead = parts[0];
  if (lead && parts.length > 1 && !/[.!?]/u.test(lead.lines.join(" "))) {
    if (websiteWords.test(lead.lines.join(" "))) {
      lead.lines = [];
      hidden = true;
    }
  }
  const last = parts.at(-1);
  const lastLine = last?.lines.at(-1);
  if (last && lastLine) {
    // Website links after the last sentence have no full stop of their own.
    const end = /(?<=[.!?])\s+([^.!?]{8,200})$/u.exec(lastLine);
    if (end?.[1] && websiteWords.test(end[1])) {
      last.lines[last.lines.length - 1] = lastLine.slice(0, end.index);
      hidden = true;
    }
  }

  let notices: DescriptionBlock[] = [];
  if (last) {
    const pieces = last.lines.flatMap((line, index) =>
      (noticeStart.test(line) ? sentences(line) : [line]).map((text) => ({ index, text })),
    );
    const start = pieces.findIndex(({ text }) => noticeStart.test(text));
    const closing = pieces.slice(start);
    if (start > 0 && !closing.some(({ text }) => payWords.test(text))) {
      const join = (list: typeof pieces) => {
        const joined = new Map<number, string>();
        for (const { index, text } of list)
          joined.set(index, joined.has(index) ? `${joined.get(index)} ${text}` : text);
        return [...joined.values()];
      };
      last.lines = join(pieces.slice(0, start));
      notices = join(closing).flatMap(paragraphs);
    }
  }

  const sections: DescriptionSection[] = [];
  for (const part of parts.slice(1)) {
    const facts: string[] = [];
    for (let match = factLine.exec(part.lines[0] ?? ""); match?.[1]; ) {
      facts.push(match[1].replace(/\s*:\s*/u, " "));
      part.lines[0] = (part.lines[0] ?? "").slice(match[0].length);
      match = factLine.exec(part.lines[0]);
    }
    if (!part.heading || part.lines.length === 0) {
      hidden = true;
      continue;
    }
    sections.push({
      heading: part.heading,
      kind: part.kind,
      facts,
      blocks: blocksOf(part.kind, part.lines),
      preview: preview(part.lines),
    });
  }
  return { intro: blocksOf("about", lead?.lines ?? []), sections, notices, hidden };
}
