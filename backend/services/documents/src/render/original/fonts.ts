import { inflateSync } from "node:zlib";
import {
  PDFArray,
  PDFDict,
  type PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFStream,
} from "pdf-lib";

/**
 * Lets new wording be drawn in a font the candidate's own PDF already carries (ADR-059 amendment
 * 2026-12-01). A PDF usually holds only the letters its text uses, so a font is used for a piece of
 * text only when its own character map names a glyph for every character of it. The map is the
 * font's `ToUnicode` table, which lists the glyphs the file really has; a font without one is never
 * used, because nothing else says which glyphs are present.
 *
 * Nothing here draws or changes the font. It only answers: which codes spell this text, and how wide
 * is it.
 */

export interface FontCodec {
  /** The codes that spell `text` as a PDF hex string body, and its width in thousandths of the font size. */
  encode(text: string): { hex: string; units: number } | undefined;
}

const MAX_CMAP_BYTES = 400_000;
const MAX_MAPPINGS = 70_000;
/** Glyphs a leading bullet may have been before the parser wrote it as the standard bullet. */
const BULLET_GLYPHS = [
  "\u2022",
  "\u25cf",
  "\u25e6",
  "\u2043",
  "\u2219",
  "\u25aa",
  "\u25a0",
  "\u25cb",
  "\u2023",
  "\u25c6",
  "\u27a2",
  "\u25ba",
  "\u25b6",
];

function streamText(stream: PDFStream): string | undefined {
  if (!(stream instanceof PDFRawStream)) return undefined;
  const filter = stream.dict.lookup(PDFName.of("Filter"));
  if (stream.dict.has(PDFName.of("DecodeParms"))) return undefined;
  let bytes: Uint8Array;
  if (filter === undefined) bytes = stream.contents;
  else {
    const name =
      filter instanceof PDFName
        ? filter.asString()
        : filter instanceof PDFArray && filter.size() === 1
          ? String(filter.lookup(0))
          : "";
    if (name !== "/FlateDecode" && name !== "/Fl") return undefined;
    try {
      bytes = inflateSync(stream.contents, { maxOutputLength: MAX_CMAP_BYTES });
    } catch {
      return undefined;
    }
  }
  if (bytes.byteLength > MAX_CMAP_BYTES) return undefined;
  return Buffer.from(bytes).toString("latin1");
}

/** One Unicode character for a `ToUnicode` destination, or undefined when it is not exactly one. */
function singleCharacter(hex: string): string | undefined {
  if (hex.length === 0 || hex.length % 4 !== 0) return undefined;
  let text = "";
  for (let index = 0; index < hex.length; index += 4)
    text += String.fromCharCode(Number.parseInt(hex.slice(index, index + 4), 16));
  return [...text].length === 1 ? text : undefined;
}

/** Character to code, from the font's own table. Undefined when the table is not one this reads exactly. */
function parseToUnicode(text: string, codeBytes: number): Map<string, number> | undefined {
  const map = new Map<string, number>();
  const add = (code: number, character: string | undefined) => {
    if (character !== undefined && !map.has(character)) map.set(character, code);
  };
  const sections = /begin(bfchar|bfrange)([\s\S]*?)end\1/gu;
  for (const section of text.matchAll(sections)) {
    const tokens = [...(section[2] ?? "").matchAll(/<([0-9A-Fa-f\s]*)>|(\[)|(\])/gu)].map(
      (match) => (match[2] ? "[" : match[3] ? "]" : (match[1] ?? "").replace(/\s+/gu, "")),
    );
    let index = 0;
    const source = (): number | undefined => {
      const token = tokens[index++];
      if (token === undefined || token === "[" || token === "]") return undefined;
      if (token.length !== codeBytes * 2) return undefined;
      return Number.parseInt(token, 16);
    };
    while (index < tokens.length) {
      if (map.size > MAX_MAPPINGS) return undefined;
      if (section[1] === "bfchar") {
        const code = source();
        const destination = tokens[index++];
        if (code === undefined || destination === undefined || destination === "[")
          return undefined;
        add(code, singleCharacter(destination));
        continue;
      }
      const low = source();
      const high = source();
      if (low === undefined || high === undefined || high < low || high - low > 65_535)
        return undefined;
      const destination = tokens[index++];
      if (destination === undefined || destination === "]") return undefined;
      if (destination === "[") {
        let code = low;
        while (index < tokens.length && tokens[index] !== "]") {
          add(code, singleCharacter(tokens[index] as string));
          code += 1;
          index += 1;
        }
        if (tokens[index] !== "]") return undefined;
        index += 1;
        continue;
      }
      const first = singleCharacter(destination);
      const base = first?.codePointAt(0);
      if (base === undefined) continue;
      for (let code = low; code <= high; code += 1) {
        const point = base + (code - low);
        if (point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) break;
        add(code, String.fromCodePoint(point));
      }
    }
  }
  return map.size > 0 ? map : undefined;
}

function numberOf(value: unknown): number | undefined {
  return value instanceof PDFNumber ? value.asNumber() : undefined;
}

/** Glyph widths of a composite font's descendant, by code. */
function compositeWidths(font: PDFDict): ((code: number) => number | undefined) | undefined {
  const descendants = font.lookup(PDFName.of("DescendantFonts"));
  if (!(descendants instanceof PDFArray) || descendants.size() !== 1) return undefined;
  const descendant = descendants.lookup(0);
  if (!(descendant instanceof PDFDict)) return undefined;
  const fallback = numberOf(descendant.lookup(PDFName.of("DW"))) ?? 1000;
  const widths = new Map<number, number>();
  const table = descendant.lookup(PDFName.of("W"));
  if (table instanceof PDFArray) {
    let index = 0;
    while (index < table.size()) {
      const first = numberOf(table.lookup(index));
      const next = table.lookup(index + 1);
      if (first === undefined) return undefined;
      if (next instanceof PDFArray) {
        for (let offset = 0; offset < next.size(); offset += 1) {
          const width = numberOf(next.lookup(offset));
          if (width === undefined) return undefined;
          widths.set(first + offset, width);
        }
        index += 2;
        continue;
      }
      const last = numberOf(next);
      const width = numberOf(table.lookup(index + 2));
      if (last === undefined || width === undefined || last < first || last - first > 65_535)
        return undefined;
      for (let code = first; code <= last; code += 1) widths.set(code, width);
      index += 3;
      if (widths.size > MAX_MAPPINGS) return undefined;
    }
  } else if (table !== undefined) return undefined;
  return (code) => widths.get(code) ?? fallback;
}

function simpleWidths(font: PDFDict): ((code: number) => number | undefined) | undefined {
  const first = numberOf(font.lookup(PDFName.of("FirstChar")));
  const table = font.lookup(PDFName.of("Widths"));
  if (first === undefined || !(table instanceof PDFArray)) return undefined;
  return (code) =>
    code < first || code - first >= table.size() ? undefined : numberOf(table.lookup(code - first));
}

/**
 * The codec of one font resource of a page, or undefined when the font cannot be used for new text
 * (no `ToUnicode` table, an encoding or structure this does not read exactly).
 */
export function pageFontCodec(
  doc: PDFDocument,
  pageIndex: number,
  resourceName: string,
): FontCodec | undefined {
  try {
    const fonts = doc.getPage(pageIndex).node.Resources()?.lookupMaybe(PDFName.of("Font"), PDFDict);
    const font = fonts?.lookupMaybe(PDFName.of(resourceName.replace(/^\//u, "")), PDFDict);
    if (!font) return undefined;
    const subtype = font.lookup(PDFName.of("Subtype"));
    const kind = subtype instanceof PDFName ? subtype.asString() : "";
    const table = font.lookup(PDFName.of("ToUnicode"));
    if (!(table instanceof PDFStream)) return undefined;
    const cmap = streamText(table);
    if (cmap === undefined) return undefined;
    let codeBytes: number;
    let widthOf: ((code: number) => number | undefined) | undefined;
    if (kind === "/Type0") {
      const encoding = font.lookup(PDFName.of("Encoding"));
      if (!(encoding instanceof PDFName) || encoding.asString() !== "/Identity-H") return undefined;
      codeBytes = 2;
      widthOf = compositeWidths(font);
    } else if (kind === "/TrueType" || kind === "/Type1") {
      codeBytes = 1;
      widthOf = simpleWidths(font);
    } else return undefined;
    const codes = parseToUnicode(cmap, codeBytes);
    if (!codes || !widthOf) return undefined;
    const widths = widthOf;
    const codeFor = (character: string): number | undefined => {
      const direct = codes.get(character);
      if (direct !== undefined) return direct;
      if (character === " ") return codes.get("\u00a0");
      if (character === "\u2022")
        for (const glyph of BULLET_GLYPHS) {
          const code = codes.get(glyph);
          if (code !== undefined) return code;
        }
      return undefined;
    };
    return {
      encode(text) {
        let hex = "";
        let units = 0;
        for (const character of text) {
          const code = codeFor(character);
          if (code === undefined) return undefined;
          const width = widths(code);
          // A glyph with no width draws nothing: the letter is not really there.
          if (width === undefined || !Number.isFinite(width) || width < 0) return undefined;
          if (width === 0 && character.trim() !== "") return undefined;
          hex += code
            .toString(16)
            .padStart(codeBytes * 2, "0")
            .toUpperCase();
          units += width;
        }
        return { hex, units };
      },
    };
  } catch {
    return undefined;
  }
}
