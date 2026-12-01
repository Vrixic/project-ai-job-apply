/**
 * Skills in the order this job cares about (ADR-059 amendment 2026-12-01, decision 20). A skills line
 * is a list: an optional label and items separated by commas. The items the job names move to the
 * front, in the order the candidate had them; the rest follow, also in their order. No item is added,
 * dropped or changed, which `isSkillsReorder` checks exactly, so this needs no model and no judgement.
 */

const MIN_ITEMS = 3;
const LINE = /^([^:,]{1,40}:\s+)?(.+?)([.;]?)$/su;

interface SkillLine {
  label: string;
  items: string[];
  tail: string;
}

/** The parts of a skills line, only when it is exactly a label and a comma list this can write back. */
function parse(text: string): SkillLine | undefined {
  const match = LINE.exec(text);
  if (!match) return undefined;
  const [, label = "", body = "", tail = ""] = match;
  const items = body.split(", ");
  if (items.length < MIN_ITEMS) return undefined;
  // Brackets hold commas of their own ("AWS (EC2, S3)"): such a line is not a flat list.
  if (items.some((item) => !item.trim() || item !== item.trim() || /[()[\]]/u.test(item)))
    return undefined;
  const line = { label, items, tail };
  return write(line) === text ? line : undefined;
}

function write(line: SkillLine): string {
  return `${line.label}${line.items.join(", ")}${line.tail}`;
}

/**
 * The line with the items the job names first, or undefined when it is not a list or nothing moves.
 * `named` says whether the job names an item.
 */
export function reorderSkillLine(
  text: string,
  named: (item: string) => boolean,
): string | undefined {
  const line = parse(text);
  if (!line) return undefined;
  const first = line.items.filter((item) => named(item));
  if (first.length === 0 || first.length === line.items.length) return undefined;
  const reordered = write({ ...line, items: [...first, ...line.items.filter((i) => !named(i))] });
  return reordered === text ? undefined : reordered;
}

/** Whether `rewrite` is the same skills line with only the order of its items changed. */
export function isSkillsReorder(original: string, rewrite: string): boolean {
  const before = parse(original);
  const after = parse(rewrite);
  if (!before || !after || before.label !== after.label || before.tail !== after.tail) return false;
  if (before.items.length !== after.items.length) return false;
  const left = [...before.items].sort();
  const right = [...after.items].sort();
  return left.every((item, index) => item === right[index]);
}
