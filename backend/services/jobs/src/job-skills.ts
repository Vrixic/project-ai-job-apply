/**
 * Skills read from a posting by the AI (ADR-075). The model only points at words: a skill is kept,
 * and later shown, only while its exact words stand in the posting's description.
 */
export const maximumJobSkills = 30;

export type JobSkillLevel = "asked" | "preferred";
export interface JobSkill {
  name: string;
  /** "preferred" when the posting itself calls the skill optional. */
  level: JobSkillLevel;
}

const MAXIMUM_NAME_LENGTH = 60;
const MAXIMUM_NAME_WORDS = 8;
// Letters, digits and the marks that real names use, such as C++, C#, .NET, CI/CD and R&D. This also
// keeps out addresses, control characters and text-direction marks.
const NAME_PATTERN = /^[\p{L}\p{N}.][\p{L}\p{M}\p{N} .,+#&/'()-]*$/u;

/** One spelling for comparing: letter case, line breaks and typographic marks do not matter. */
function plain(value: string): string {
  return value
    .replace(/[™®©]/gu, " ")
    .normalize("NFKC")
    .replace(/[‘’ʼ]/gu, "'")
    .replace(/[‐‑‒–—]/gu, "-")
    .replace(/\s+/gu, " ")
    .trim()
    .toLowerCase();
}

/** The words stand there by themselves: "Java" is not in "JavaScript", nor "C" in "C++" or "R" in "R&D". */
function namedIn(text: string, name: string): boolean {
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) {
    const end = at + name.length;
    const before = text.slice(Math.max(0, at - 3), at);
    const after = text.slice(end, end + 3);
    if (!/[\p{L}\p{N}]&?$/u.test(before) && !/^(?:[\p{L}\p{N}+#]|&[\p{L}\p{N}])/u.test(after))
      return true;
  }
  return false;
}

/**
 * "root cause analysis" becomes "Root cause analysis". A short word alone, such as dbt, or with a
 * capital close behind, such as iOS or dbt Cloud, stays: its small letters may be the real name.
 */
function capitalized(name: string): string {
  return /^(?:\p{Ll}{4}|\p{Ll}+[ -]\p{Ll})/u.test(name)
    ? name.charAt(0).toUpperCase() + name.slice(1)
    : name;
}

/** The given skills that the description really names, each once. Anything else is dropped. */
export function groundedJobSkills(skills: unknown, description: string): JobSkill[] {
  if (!Array.isArray(skills)) return [];
  const text = plain(description);
  const kept = new Map<string, JobSkill>();
  for (const skill of skills as readonly unknown[]) {
    if (kept.size >= maximumJobSkills) break;
    if (skill === null || typeof skill !== "object") continue;
    const { name: raw, level } = skill as Record<string, unknown>;
    if (typeof raw !== "string" || (level !== "asked" && level !== "preferred")) continue;
    const name = raw.replace(/[‘’ʼ]/gu, "'").replace(/\s+/gu, " ").trim();
    const words = plain(name);
    if (
      name.length > MAXIMUM_NAME_LENGTH ||
      name.split(" ").length > MAXIMUM_NAME_WORDS ||
      !NAME_PATTERN.test(name) ||
      !/\p{L}/u.test(name) ||
      /^www\./u.test(words) ||
      kept.has(words) ||
      !namedIn(text, words)
    )
      continue;
    kept.set(words, { name: capitalized(name), level });
  }
  return [...kept.values()];
}
