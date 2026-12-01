import type { LayoutRun } from "../parsing/layout.js";
import type { AstLine } from "../resume-ast/types.js";
import type { RenderBlock } from "../tailoring/tailor.js";

/**
 * Lays new wording into the lines its bullet had (ADR-059 amendment 2026-12-01). The bullet keeps its
 * marker, its left edges, its baselines and the look of its text; only the words change. New wording
 * never takes more lines than the bullet had, so nothing below it moves down; when it needs fewer, the
 * spare lines close up like any line the tailoring left out.
 */

export type RunStyle = Pick<LayoutRun, "size" | "bold" | "italic" | "family" | "color">;

export interface ReflowPlan {
  /** Marker runs of the first line, drawn exactly as they were. */
  prefix: LayoutRun[];
  /** The text to lay out after the marker. */
  body: string;
  /** How the body is set: the look most of the bullet's own text had. */
  style: RunStyle;
  /** Where a source run with that look sits, so a renderer can find the font that drew it. */
  styleRun: { line: AstLine; x: number };
  /** Left edge of the text on the first line and on the lines that continue it. */
  firstX: number;
  /** Spaces the first run of the text opened with: the gap after a label, which the new text keeps. */
  lead: number;
  nextX: number;
}

const styleKey = (run: LayoutRun) =>
  `${run.size}|${run.bold ? 1 : 0}|${run.italic ? 1 : 0}|${run.family ?? ""}|${run.color ?? ""}`;

function styleOf(run: LayoutRun): RunStyle {
  return {
    size: run.size,
    ...(run.bold ? { bold: true as const } : {}),
    ...(run.italic ? { italic: true as const } : {}),
    ...(run.family ? { family: run.family } : {}),
    ...(run.color ? { color: run.color } : {}),
  };
}

/** How a reworded block is to be laid out, or undefined when its source lines do not say. */
export function reflowPlan(block: RenderBlock): ReflowPlan | undefined {
  const lines = block.lines ?? [];
  const first = lines[0];
  if (!first) return undefined;
  const firstRuns = [...first.runs].sort((left, right) => left.x - right.x);
  // Leading runs whose words the new text still starts with stay exactly as they were: the bullet
  // marker, and a lead-in set apart from the rest (a bold label). The words after them are laid out.
  const prefix: LayoutRun[] = [];
  let consumed = "";
  for (const run of firstRuns.slice(0, -1)) {
    const next = consumed ? `${consumed} ${run.text.trim()}` : run.text.trim();
    if (!run.text.trim() || !block.text.startsWith(`${next} `)) break;
    prefix.push(run);
    consumed = next;
  }
  const body = block.text.slice(consumed.length).trimStart();
  const bodyRuns: Array<{ line: AstLine; run: LayoutRun }> = [
    ...firstRuns.slice(prefix.length).map((run) => ({ line: first, run })),
    ...lines.slice(1).flatMap((line) => line.runs.map((run) => ({ line, run }))),
  ];
  const firstBody = bodyRuns[0];
  if (!firstBody || !body.trim()) return undefined;
  // White text is not something a reader sees on a page, so it never sets the look of new words
  // (unless the whole bullet is white, on a dark page).
  const seen = bodyRuns.filter(({ run }) => run.color !== "#ffffff");
  const considered = seen.length > 0 ? seen : bodyRuns;
  const weight = new Map<string, number>();
  for (const { run } of considered)
    weight.set(styleKey(run), (weight.get(styleKey(run)) ?? 0) + run.text.trim().length);
  let chosen = considered[0] ?? firstBody;
  for (const candidate of considered)
    if ((weight.get(styleKey(candidate.run)) ?? 0) > (weight.get(styleKey(chosen.run)) ?? 0))
      chosen = candidate;
  const second = lines[1];
  return {
    prefix,
    body,
    style: styleOf(chosen.run),
    styleRun: { line: chosen.line, x: chosen.run.x },
    firstX: firstBody.run.x,
    lead: prefix.length > 0 ? firstBody.run.text.length - firstBody.run.text.trimStart().length : 0,
    nextX: second ? Math.min(...second.runs.map((run) => run.x)) : firstBody.run.x,
  };
}

/**
 * The right edge new wording may reach: as far as any line of its page and zone already goes. That is
 * the edge of the text column (a date set against the margin, a full paragraph line), which a resume
 * of short bullets would otherwise understate.
 */
export function rewriteRightLimit(blocks: readonly RenderBlock[], block: RenderBlock): number {
  const own = block.lines?.[0];
  let right = 0;
  for (const other of blocks) {
    for (const line of other.lines ?? []) {
      if (!own || line.page !== own.page || (line.zone ?? 0) !== (own.zone ?? 0)) continue;
      for (const run of line.runs) right = Math.max(right, run.x + run.w);
    }
  }
  return right;
}

const FIT_TOLERANCE = 0.5;

/**
 * The block's lines with the new wording in them, at most as many as it had. `measure` gives the width
 * of a piece of body text in points, in whatever font will draw it. Undefined when the wording does not
 * fit.
 */
export function layoutRewrite(
  plan: ReflowPlan,
  source: readonly AstLine[],
  right: number,
  measure: (text: string) => number | undefined,
): AstLine[] | undefined {
  const words = plan.body.split(" ").filter(Boolean);
  const gap = plan.lead > 0 ? measure(" ".repeat(plan.lead)) : 0;
  if (gap === undefined) return undefined;
  const firstX = plan.firstX + gap;
  const rows: Array<{ text: string; width: number }> = [];
  let current = "";
  let currentWidth = 0;
  for (const word of words) {
    const x = rows.length === 0 ? firstX : plan.nextX;
    const candidate = current ? `${current} ${word}` : word;
    const width = measure(candidate);
    if (width === undefined) return undefined;
    if (x + width <= right + FIT_TOLERANCE) {
      current = candidate;
      currentWidth = width;
      continue;
    }
    if (!current) return undefined; // one word wider than the line
    rows.push({ text: current, width: currentWidth });
    if (rows.length >= source.length) return undefined;
    const alone = measure(word);
    if (alone === undefined || plan.nextX + alone > right + FIT_TOLERANCE) return undefined;
    current = word;
    currentWidth = alone;
  }
  if (current) rows.push({ text: current, width: currentWidth });
  if (rows.length === 0 || rows.length > source.length) return undefined;
  return rows.map((row, index) => {
    const from = source[index] as AstLine;
    return {
      page: from.page,
      y: from.y,
      ...(from.dy !== undefined ? { dy: from.dy } : {}),
      ...(from.zone !== undefined ? { zone: from.zone } : {}),
      runs: [
        ...(index === 0 ? plan.prefix.map((run) => ({ ...run })) : []),
        {
          x: index === 0 ? firstX : plan.nextX,
          w: row.width,
          text: row.text,
          ...plan.style,
        },
      ],
    };
  });
}
