import type { PageGeometry } from "../../parsing/layout.js";
import type { AstLine } from "../../resume-ast/types.js";
import type { RenderBlock } from "../../tailoring/tailor.js";
import { pdfString } from "../pdf-text.js";
import { layoutRewrite, reflowPlan, rewriteRightLimit } from "../reflow.js";
import type { StandardFont } from "../standard-font-widths.js";
import { fontOf, standardWidth } from "../styled.js";
import { IDENTITY, type Matrix } from "./content-stream.js";
import { RewriteUnfit } from "./errors.js";
import type { FontCodec } from "./fonts.js";
import type { PageUnits } from "./page-units.js";
import { keyOf } from "./plan.js";

/**
 * New wording on the candidate's own page (ADR-059 amendment 2026-12-01). The text of a reworded
 * bullet is taken out and the new words are written where it stood: same baselines, same left edges,
 * same size and color, and the same font whenever that font holds every letter the new words need.
 * When it does not, that bullet's words are set in the nearest standard font and its marker still
 * comes from the original font. Everything else on the page is untouched.
 */

const BASELINE_TOLERANCE = 0.8;
const X_TOLERANCE = 2;

export interface DrawnRun {
  x: number;
  size: number;
  color?: string;
  /** Font resource name, with its slash. */
  font: string;
  /** Codes in the original font, as a hex string body; or text for a standard font. */
  hex?: string;
  literal?: string;
}

export interface Replacement {
  nodeId: string;
  /** Left edge of the words; a shape left of it is the bullet marker and stays. */
  bodyX: number;
  lines: Array<{ source: AstLine; runs: DrawnRun[] }>;
}

export interface Replacements {
  /** The blocks to plan with: a reworded block carries only the source lines its new wording uses. */
  blocks: RenderBlock[];
  /** By source line (see `keyOf`): which reworded block owns it and whether the new wording still uses it. */
  lines: Map<string, { nodeId: string; bodyX: number; dropped: boolean }>;
  byNode: Map<string, Replacement>;
  /** Standard fonts the new text needs, per page index, with the resource name each was given. */
  standardFonts: Map<number, Map<StandardFont, string>>;
}

/** The font resource that drew the text at `x` on a source line, or an empty string when unknown. */
function fontAt(units: PageUnits | undefined, page: PageGeometry, line: AstLine, x: number) {
  if (!units) return "";
  const baseline = page.height - line.y;
  const left = Math.min(...line.runs.map((run) => run.x)) - X_TOLERANCE;
  const right = Math.max(...line.runs.map((run) => run.x + run.w)) + X_TOLERANCE;
  const anchors = units.info
    .flatMap((info) => info.texts)
    .filter(
      (anchor) =>
        Math.abs(anchor.y - baseline) <= BASELINE_TOLERANCE &&
        anchor.x >= left &&
        anchor.x <= right,
    )
    .sort((a, b) => a.x - b.x);
  const before = anchors.filter((anchor) => anchor.x <= x + X_TOLERANCE).at(-1);
  return (before ?? anchors[0])?.font ?? "";
}

export function buildReplacements(input: {
  blocks: readonly RenderBlock[];
  page: PageGeometry;
  units: readonly PageUnits[];
  codec(pageIndex: number, resourceName: string): FontCodec | undefined;
}): Replacements {
  const result: Replacements = {
    blocks: [],
    lines: new Map(),
    byNode: new Map(),
    standardFonts: new Map(),
  };
  const unfit: string[] = [];
  const standardName = (pageIndex: number, font: StandardFont) => {
    const names = result.standardFonts.get(pageIndex) ?? new Map<StandardFont, string>();
    result.standardFonts.set(pageIndex, names);
    let name = names.get(font);
    if (!name) {
      name = `/AdStd${names.size + 1}`;
      names.set(font, name);
    }
    return name;
  };
  for (const block of input.blocks) {
    if (!block.rewritten) {
      result.blocks.push(block);
      continue;
    }
    const source = block.lines ?? [];
    const plan = reflowPlan(block);
    if (!plan) {
      unfit.push(block.nodeId);
      continue;
    }
    const stylePage = plan.styleRun.line.page - 1;
    const bodyFont = fontAt(
      input.units[stylePage],
      input.page,
      plan.styleRun.line,
      plan.styleRun.x,
    );
    const original = bodyFont ? input.codec(stylePage, bodyFont) : undefined;
    // The original font draws the words only when it has every one of their letters.
    const own = original?.encode(plan.body) ? original : undefined;
    const lines = layoutRewrite(plan, source, rewriteRightLimit(input.blocks, block), (text) => {
      if (!own) return standardWidth(text, plan.style);
      const encoded = own.encode(text);
      return encoded ? (encoded.units * plan.style.size) / 1000 : undefined;
    });
    if (!lines) {
      unfit.push(block.nodeId);
      continue;
    }
    const drawn: Replacement["lines"] = [];
    let ok = true;
    lines.forEach((line, index) => {
      const from = source[index] as AstLine;
      const pageIndex = from.page - 1;
      const runs: DrawnRun[] = [];
      const prefixCount = index === 0 ? plan.prefix.length : 0;
      line.runs.forEach((run, at) => {
        const base = { x: run.x, size: run.size, ...(run.color ? { color: run.color } : {}) };
        if (at < prefixCount) {
          // The marker: its own glyph from its own font.
          const name = fontAt(input.units[pageIndex], input.page, from, run.x);
          const encoded = name ? input.codec(pageIndex, name)?.encode(run.text.trim()) : undefined;
          if (encoded) runs.push({ ...base, font: name, hex: encoded.hex });
          else if (standardWidth(run.text.trim(), run) !== undefined)
            runs.push({
              ...base,
              font: standardName(pageIndex, fontOf(run)),
              literal: pdfString(run.text.trim()),
            });
          else ok = false;
          return;
        }
        // A page of a multi-page bullet may name the font differently; the words then use a standard font.
        const sameFont = own && pageIndex === stylePage;
        const encoded = sameFont ? own.encode(run.text) : undefined;
        if (encoded) runs.push({ ...base, font: bodyFont, hex: encoded.hex });
        else if (!own && standardWidth(run.text, plan.style) !== undefined)
          runs.push({
            ...base,
            font: standardName(pageIndex, fontOf(plan.style)),
            literal: pdfString(run.text),
          });
        else ok = false;
      });
      drawn.push({ source: from, runs });
    });
    if (!ok) {
      unfit.push(block.nodeId);
      continue;
    }
    result.byNode.set(block.nodeId, { nodeId: block.nodeId, bodyX: plan.firstX, lines: drawn });
    source.forEach((line, index) => {
      result.lines.set(keyOf(line), {
        nodeId: block.nodeId,
        bodyX: plan.firstX,
        dropped: index >= lines.length,
      });
    });
    result.blocks.push({ ...block, lines: source.slice(0, lines.length) });
  }
  if (unfit.length > 0) throw new RewriteUnfit(unfit);
  return result;
}

const number = (value: number) => String(Math.round(value * 1000) / 1000);

function color(value: string | undefined): string {
  const hex = value && /^#[0-9a-f]{6}$/u.test(value) ? value : "#000000";
  const channel = (offset: number) =>
    (Number.parseInt(hex.slice(offset, offset + 2), 16) / 255).toFixed(3);
  return `${channel(1)} ${channel(3)} ${channel(5)}`;
}

function inverse(matrix: Matrix): Matrix | undefined {
  const [a, b, c, d, e, f] = matrix;
  const det = a * d - b * c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-9) return undefined;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

/**
 * The content that draws a reworded block's lines of one page. It is written in plain page
 * coordinates, so the matrix in force where it stands is first undone; every text setting it relies on
 * is set here, and all of it ends with the enclosing `Q`.
 */
export function drawReplacement(
  replacement: Replacement,
  pageNumber: number,
  matrix: Matrix | undefined,
  baselineOf: (line: AstLine) => number | undefined,
): { content: string; fonts: string[] } | undefined {
  const undo = inverse(matrix ?? IDENTITY);
  if (!undo) return undefined;
  const fonts = new Set<string>();
  const parts = ["q", `${undo.map((value) => value.toFixed(6)).join(" ")} cm`];
  for (const line of replacement.lines) {
    if (line.source.page !== pageNumber) continue;
    const y = baselineOf(line.source);
    if (y === undefined) return undefined;
    for (const run of line.runs) {
      fonts.add(run.font);
      const shown = run.hex !== undefined ? `<${run.hex}>` : `(${run.literal ?? ""})`;
      parts.push(
        `BT 0 Tc 0 Tw 100 Tz 0 Ts 0 Tr ${run.font} ${number(run.size)} Tf ${color(run.color)} rg 1 0 0 1 ${number(run.x)} ${number(y)} Tm ${shown} Tj ET`,
      );
    }
  }
  parts.push("Q");
  return { content: parts.join("\n"), fonts: [...fonts] };
}
