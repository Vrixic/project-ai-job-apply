import { type PDFDict, PDFDocument, PDFName } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { buildResumeAst } from "../../resume-ast/build.js";
import { materializeTailoredResume, tailorResume } from "../../tailoring/tailor.js";
import { renderTailoredPdf, unfitRewrites } from "../render.js";
import { verifyRenderedResume } from "../verify.js";
import { pageFontCodec } from "./fonts.js";
import { sourceLinesOf } from "./index.js";
import { linksOf, parse, resumePdf, runsByText } from "./test-support.js";

const JOB = { title: "Graphics Programmer", description: "Vulkan renderer shader work" };
const NEW = "Built a renderer in Vulkan that reloads shaders";

async function reworded(wording: string) {
  const original = await resumePdf();
  const ast = buildResumeAst(await parse(original));
  const bullet = ast.sections
    .flatMap((section) => section.entries.flatMap((entry) => entry.bullets))
    .find((node) => node.text.includes("Vulkan renderer"));
  if (!bullet) throw new Error("fixture");
  const tailored = { ...tailorResume(ast, JOB), rewrites: { [bullet.id]: wording } };
  return { original, ast, nodeId: bullet.id, blocks: materializeTailoredResume(ast, tailored) };
}

describe("new wording on the candidate's own page", () => {
  it("replaces only that bullet's words and leaves every other line exactly as it was", async () => {
    const { original, ast, blocks } = await reworded(NEW);
    const source = { bytes: original, sourceLines: sourceLinesOf(ast) };
    expect(await unfitRewrites(blocks, ast.page, source)).toEqual([]);
    const result = await renderTailoredPdf(blocks, ast.page, source);

    expect(result.method).toBe("original_page");
    expect((await verifyRenderedResume(result, blocks)).ok).toBe(true);
    const before = await runsByText(original);
    const after = await runsByText(result.bytes);
    const texts = [...after.keys()];
    expect(texts.some((text) => text.includes(NEW))).toBe(true);
    expect(texts.some((text) => text.includes("Vulkan renderer with shader reloading"))).toBe(
      false,
    );
    // Every line that was not reworded is drawn exactly as it was (the tailoring may have moved it).
    let unchanged = 0;
    for (const [text, style] of after) {
      if (text.includes(NEW)) continue;
      expect({ ...style, y: undefined }, text).toEqual({ ...before.get(text), y: undefined });
      unchanged += 1;
    }
    expect(unchanged).toBeGreaterThan(3);
    // The new words have the left edge and size the old ones had.
    const was = [...before.entries()].find(([text]) => text.includes("Vulkan renderer"))?.[1];
    const now = [...after.entries()].find(([text]) => text.includes(NEW))?.[1];
    expect({ ...now, y: undefined }).toEqual({ ...was, y: undefined });
    // The link pointed at words that are no longer there.
    expect(await linksOf(result.bytes)).toHaveLength(0);
  });

  it("names a wording that does not fit the lines its bullet had, so the caller takes it back", async () => {
    const long =
      `Built a renderer in Vulkan ${"with shader reloading and tools ".repeat(8)}`.trim();
    const { original, ast, nodeId, blocks } = await reworded(long);
    expect(
      await unfitRewrites(blocks, ast.page, { bytes: original, sourceLines: sourceLinesOf(ast) }),
    ).toEqual([nodeId]);
    // Drawn from layout, without the original file, the answer is the same.
    expect(await unfitRewrites(blocks, ast.page)).toEqual([nodeId]);
  });
});

describe("pageFontCodec", () => {
  async function withFont(font: Record<string, unknown>, cmap?: string) {
    const doc = await PDFDocument.create({ updateMetadata: false });
    const page = doc.addPage([612, 792]);
    const dict = doc.context.obj(font as never) as unknown as PDFDict;
    if (cmap !== undefined)
      dict.set(PDFName.of("ToUnicode"), doc.context.register(doc.context.flateStream(cmap)));
    page.node.set(PDFName.of("Resources"), doc.context.obj({ Font: { F1: dict } }));
    return doc;
  }
  const CMAP = [
    "1 begincodespacerange <0000> <FFFF> endcodespacerange",
    "3 beginbfchar <0003> <0020> <0010> <25CF> <0011> <00660069> endbfchar",
    "2 beginbfrange <0024> <0026> <0041> <0044> <0045> [<0061> <0062>] endbfrange",
  ].join("\n");
  const composite = {
    Type: "Font",
    Subtype: "Type0",
    Encoding: "Identity-H",
    DescendantFonts: [
      { Type: "Font", Subtype: "CIDFontType2", DW: 500, W: [3, [250], 36, 38, 600] },
    ],
  };

  it("spells text only from glyphs the font's own table names, with their widths", async () => {
    const codec = pageFontCodec(await withFont(composite, CMAP), 0, "/F1");
    expect(codec?.encode("AB C")).toEqual({
      hex: "0024002500030026",
      units: 600 + 600 + 250 + 600,
    });
    // `a` and `b` come from the array form of a range and take the default width.
    expect(codec?.encode("ab")).toEqual({ hex: "00440045", units: 1000 });
    // The standard bullet is drawn with whichever bullet glyph the font has.
    expect(codec?.encode("•")?.hex).toBe("0010");
    // A letter the font does not hold, and a ligature glyph, spell nothing.
    expect(codec?.encode("AZ")).toBeUndefined();
    expect(codec?.encode("fi")).toBeUndefined();
  });

  it("is not offered for a font without a character table or with a structure it does not read", async () => {
    expect(pageFontCodec(await withFont(composite), 0, "/F1")).toBeUndefined();
    expect(
      pageFontCodec(await withFont({ ...composite, Encoding: "Identity-V" }, CMAP), 0, "/F1"),
    ).toBeUndefined();
    expect(
      pageFontCodec(await withFont({ Type: "Font", Subtype: "Type3" }, CMAP), 0, "/F1"),
    ).toBeUndefined();
    expect(pageFontCodec(await withFont(composite, CMAP), 0, "/F9")).toBeUndefined();
    // One-byte codes for a simple font: a two-byte table does not belong to it.
    expect(
      pageFontCodec(
        await withFont({ Type: "Font", Subtype: "TrueType", FirstChar: 32, Widths: [250] }, CMAP),
        0,
        "/F1",
      ),
    ).toBeUndefined();
  });
});
