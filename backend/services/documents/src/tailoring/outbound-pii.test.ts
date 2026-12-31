import { ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import { describe, expect, it, vi } from "vitest";
import { composeNativeLiveTailor } from "../native-resume-image-runtime.js";
import { renderPdf } from "../render/render.js";
import { verifyRenderedResume } from "../render/verify.js";
import { buildResumeAst, flattenAst } from "../resume-ast/build.js";
import { syntheticDocument } from "../resume-ast/test-support.js";
import { LIVE_TAILORING_OUTPUT, renderLiveTailoringPrompt } from "./live-tailor.js";
import {
  createOutboundDispatchGuard,
  createOutboundScrubber,
  createOutboundScrubberFromContactLines,
} from "./outbound-pii.js";
import { materializeTailoredResume } from "./tailor.js";

/**
 * Security tests for the owner requirement that no personal data reaches a model (ADR-059 decision 40). The profile
 * is synthetic and every identifying value in it is distinctive, so a single surviving fragment fails the test.
 */

const NAME = "Zephyrine Quillfeather";
const EMAIL = "zephyrine.quillfeather@mailhaven.test";
const PHONE = "+1 (415) 555-0199";
const ADDRESS = "742 Evergreen Terrace, Springfield, OR 97477";
const LINKEDIN = "linkedin.com/in/zquillfeather";
const GITHUB = "github.com/zquill-dev";
const SITE = "https://quillfeather.dev";
const BIRTH = "Date of birth: 14 March 1991";
const PASSPORT = "Passport X1234567";

const RESUME = [
  NAME,
  `${EMAIL} | ${PHONE} | ${ADDRESS}`,
  `${LINKEDIN} | ${GITHUB} | ${SITE}`,
  `${BIRTH} | ${PASSPORT}`,
  "Summary",
  `${NAME} is a backend engineer focused on reliable services.`,
  "Experience",
  "Senior Engineer - Acme Corp, Portland",
  "2021 - Present",
  `• Built a payments API in TypeScript serving 40 partners, documented at ${SITE}/payments`,
  `• Reduced deploy time from 30 to 6 minutes; questions to ${EMAIL} or 415-555-0199`,
  "• Mentored four junior engineers together with Dr. Marguerite Oyelaran",
  `• Ran the on call rotation for the billing team as @zquill-dev (${GITHUB}/oncall)`,
  "• QUILLFEATHER presented the ledger design; SSN 078-05-1120, visa number H1B-99887766, with Prof. Ignatius Vanterpool",
  "• Reference: Mr. Jordan Whitlock, 503-555-0142, jordan.whitlock@acme-refs.test",
  "Projects",
  `Zephyrine's Ledger (${GITHUB}/ledger)`,
  "- Wrote the ledger core in Rust for 12 teams",
  "- Maintained the PostgreSQL schema",
  "Education",
  "BS Computer Science - Example University",
  "Skills",
  "TypeScript, PostgreSQL, Kubernetes, Rust",
];

/** Every fragment that would identify the candidate or another person, in the forms it could survive in. */
const FORBIDDEN = [
  "zephyrine",
  "quillfeather",
  "zquill",
  "mailhaven",
  "5550199",
  "555-0199",
  "(415)",
  "evergreen",
  "97477",
  "linkedin",
  "github.com",
  "1991",
  "x1234567",
  "078-05-1120",
  "99887766",
  "marguerite",
  "oyelaran",
  "whitlock",
  "ignatius",
  "vanterpool",
  "5550142",
  "555-0142",
  "acme-refs",
];

const ast = buildResumeAst(syntheticDocument(RESUME));
const job = {
  title: "Senior Backend Engineer",
  description:
    "Build reliable payments APIs in TypeScript with PostgreSQL. Apply to recruiter Ms. Odalys Brennigan, odalys@hiring-co.test, 212-555-0177, https://hiring-co.test/apply.",
};

interface SentBullet {
  id: string;
  text: string;
  max: number;
}
interface SentEntry {
  entryId: string;
  header: string[];
  bullets: SentBullet[];
}
const sentEntries = (user: string): SentEntry[] =>
  JSON.parse(
    user.slice(
      user.indexOf("<untrusted_resume>") + "<untrusted_resume>".length,
      user.indexOf("</untrusted_resume>"),
    ),
  );

/** A stand-in for the model: keeps every bullet in order and rewords the ones `reword` answers for. */
function fakeBedrock(reword: (bullet: SentBullet) => string | undefined = () => undefined) {
  return vi.fn(async (command: ConverseCommand, _options: { abortSignal: AbortSignal }) => {
    const user = command.input.messages?.[0]?.content?.[0]?.text ?? "";
    return {
      $metadata: {},
      stopReason: "tool_use" as const,
      output: {
        message: {
          role: "assistant" as const,
          content: [
            {
              toolUse: {
                toolUseId: "t",
                name: LIVE_TAILORING_OUTPUT.name,
                input: {
                  entries: sentEntries(user).map((entry) => ({
                    entryId: entry.entryId,
                    bullets: entry.bullets.slice(0, 6).map((bullet) => {
                      const text = reword(bullet);
                      return text === undefined ? { id: bullet.id } : { id: bullet.id, text };
                    }),
                  })),
                },
              },
            },
          ],
        },
      },
      usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
      metrics: { latencyMs: 1 },
    };
  });
}

const compose = (send: ReturnType<typeof fakeBedrock>) =>
  composeNativeLiveTailor({
    modelId: "us.anthropic.claude-sonnet-4-6",
    accountId: "123456789012",
    enabled: () => true,
    testBedrockClient: { send: send as never },
  });

describe("no personal data in the bytes handed to the model provider", () => {
  it("sends the work and none of the identifying values, node ids or document ids", async () => {
    const send = fakeBedrock();
    const tailored = await compose(send).liveTailor(ast, job);
    expect(tailored?.tailoringVersion).toBe("tailoring.live.v2");
    expect(send).toHaveBeenCalledTimes(1);
    const command = send.mock.calls[0]?.[0];
    expect(command).toBeInstanceOf(ConverseCommand);
    // The exact request the SDK serializes: the whole command input, not only the prompt text.
    const bytes = new TextEncoder().encode(JSON.stringify(command?.input));
    const wire = new TextDecoder().decode(bytes).toLowerCase();
    for (const fragment of FORBIDDEN) expect(wire, fragment).not.toContain(fragment);
    expect(wire.replace(/\D+/gu, ""), "phone digits").not.toContain("4155550199");
    for (const recruiter of ["odalys", "brennigan", "hiring-co", "555-0177"])
      expect(wire, recruiter).not.toContain(recruiter);
    for (const node of flattenAst(ast)) expect(wire, "node id").not.toContain(node.id);
    for (const section of ast.sections) {
      expect(wire, "section id").not.toContain(section.id);
      for (const entry of section.entries) expect(wire, "entry id").not.toContain(entry.id);
    }
    expect(wire).not.toContain(ast.documentId);
    // What the model needs is still there: the work, the employer, the dates and the job.
    for (const kept of [
      "built a payments api in typescript serving 40 partners",
      "senior engineer - acme corp, portland",
      "2021 - present",
      "wrote the ledger core in rust for 12 teams",
      "build reliable payments apis",
      "[[link_",
      "[[email_",
      "[[phone_",
      "[[name_",
    ])
      expect(wire, kept).toContain(kept);
  });

  it("never sends contact, summary, education or skills lines at all", () => {
    const prompt = renderLiveTailoringPrompt(ast, job);
    const sent = `${prompt?.system}\n${prompt?.user}`;
    for (const absent of ["backend engineer focused", "Example University", "Kubernetes, Rust"])
      expect(sent).not.toContain(absent);
  });
});

describe("the finished resume is complete", () => {
  it("puts the real values back locally, in new wording too, and renders the name and contact details", async () => {
    const send = fakeBedrock((bullet) =>
      bullet.text.startsWith("Built a payments API in TypeScript")
        ? bullet.text.replace("a payments API in TypeScript", "a TypeScript payments API")
        : bullet.text.startsWith("Maintained")
          ? "Maintained the PostgreSQL schema of [[LINK_99]]"
          : undefined,
    );
    const tailored = await compose(send).liveTailor(ast, job);
    if (!tailored) throw new Error("the live tailoring was refused");
    const reworded = Object.values(tailored.rewrites ?? {});
    // The token came back from the model and its real value was put back before the rewrite gate.
    expect(reworded).toContain(
      `Built a TypeScript payments API serving 40 partners, documented at ${SITE}/payments`,
    );
    // New wording with a token that was never issued is dropped; that bullet keeps the candidate's words.
    expect(reworded.some((text) => text.includes("[["))).toBe(false);
    const blocks = materializeTailoredResume(ast, tailored);
    const text = blocks.map((block) => block.text).join("\n");
    for (const real of [NAME, EMAIL, PHONE, ADDRESS, LINKEDIN, GITHUB, SITE, BIRTH, PASSPORT])
      expect(text, real).toContain(real);
    expect(text).toContain(`documented at ${SITE}/payments`);
    expect(text).toContain("- Maintained the PostgreSQL schema");
    expect(text).not.toContain("[[");
    const pdf = renderPdf(blocks);
    await expect(verifyRenderedResume(pdf, blocks)).resolves.toMatchObject({ ok: true });
  });
});

describe("fail closed at the dispatch boundary", () => {
  const scrubber = createOutboundScrubber(ast);
  const request = (text: string) => ({
    modelId: "us.anthropic.claude-sonnet-4-6",
    system: [{ text: "Rules" }],
    messages: [{ role: "user", content: [{ text }] }],
  });

  it("permits nothing until a scrubber is armed, and nothing after it is disarmed", () => {
    const guard = createOutboundDispatchGuard();
    expect(guard.permits(request("Built a payments API"))).toBe(false);
    guard.arm(scrubber);
    expect(guard.permits(request("Built a payments API"))).toBe(true);
    guard.disarm();
    expect(guard.permits(request("Built a payments API"))).toBe(false);
  });

  it("refuses a request that still holds an identifier, in any string, key or spelling", () => {
    const guard = createOutboundDispatchGuard();
    guard.arm(scrubber);
    for (const leak of [
      NAME,
      "ZEPHYRINE led the work",
      "the Quillfeather design",
      EMAIL.toUpperCase(),
      "call 415.555.0199",
      "call 4155550199 today",
      "see QuillFeather.dev for more",
      "profile at LinkedIn.com/in/zquillfeather",
      "lives at 742 Evergreen Terrace, Springfield, OR 97477",
      "someone-else@elsewhere.test",
      "https://elsewhere.test/x",
      "SSN 078-05-1120",
      "ask Dr. Marguerite Oyelaran",
    ]) {
      expect(guard.permits(request(leak)), leak).toBe(false);
      expect(guard.permits({ ...request("fine"), [leak]: true }), `key: ${leak}`).toBe(false);
      expect(guard.permits(request(scrubber.scrub(leak))), `scrubbed: ${leak}`).toBe(true);
    }
  });

  it("does not call the provider for a resume that does not open with a name", async () => {
    const nameless = buildResumeAst(
      syntheticDocument([
        "Experience",
        "Senior Engineer - Acme Corp",
        "2021 - Present",
        "• Built a payments API in TypeScript serving 40 partners",
        "• Reduced deploy time from 30 to 6 minutes",
      ]),
    );
    expect(createOutboundScrubber(nameless).candidateKnown).toBe(false);
    const send = fakeBedrock();
    await expect(compose(send).liveTailor(nameless, job)).resolves.toBeUndefined();
    expect(send).not.toHaveBeenCalled();
  });

  it("refuses at the transport when a request reaches it without the scrubbing path", async () => {
    // The provider is driven directly, as a future caller that skipped the live tailor would.
    const { BedrockConverseProvider } = await import("@ai-job-apply/ai-sdk");
    const guard = createOutboundDispatchGuard();
    const converse = vi.fn();
    const provider = new BedrockConverseProvider({
      modelId: "us.anthropic.claude-sonnet-4-6",
      enabled: () => true,
      output: LIVE_TAILORING_OUTPUT,
      port: {
        async converse(input, options) {
          if (!guard.permits(input)) throw new Error("refused");
          return converse(input, options);
        },
      },
    });
    const call = () =>
      provider.complete({
        system: "Rules",
        user: `Reword for ${NAME}`,
        maxOutputChars: 1_000,
        signal: new AbortController().signal,
      });
    await expect(call()).rejects.toThrow();
    guard.arm(scrubber);
    await expect(call()).rejects.toThrow();
    expect(converse).not.toHaveBeenCalled();
  });
});

describe("scrubbing keeps text usable", () => {
  it("round-trips every line of the resume and leaves ordinary work text alone", () => {
    const scrubber = createOutboundScrubber(ast);
    for (const line of RESUME) {
      const scrubbed = scrubber.scrub(line);
      expect(scrubber.leaks(scrubbed), line).toBe(false);
      expect(scrubber.restore(scrubbed), line).toBe(line);
    }
    for (const plain of [
      "Built a payments API in TypeScript serving 40 partners",
      "Reduced deploy time from 30 to 6 minutes",
      "Migrated ASP.NET services to Node.js and cut costs by 1,200,000 USD between 2019 - 2023",
      "Senior Engineer - Acme Corp, Portland",
    ])
      expect(scrubber.scrub(plain)).toBe(plain);
    expect(scrubber.restore("see [[LINK_99]]")).toBeUndefined();
  });
});

describe("spellings of the candidate's own details", () => {
  const cases: [name: string, text: string, left: RegExp][] = [
    ["Mason Tobias Okafor", "mason okafor led it", /okafor/iu],
    ["Mason Tobias Okafor", "Site MasonOkafor and mason_okafor.pdf launched", /okafor/iu],
    ["Mason Tobias Okafor", "Okafor, Mason led it", /okafor|mason/iu],
    ["Mason Tobias Okafor", "Oka\u200Bfor led it", /oka|for led/iu],
    ["José Núñez", "Jose Nunez led it", /jose|nunez/iu],
    ["Jose Nunez", "José Núñez led it", /jos|ez led/iu],
    ["Anne-Marie Fox", "Anne Marie led it, then Marie left", /anne|marie/iu],
    ["Pat O'Brien", "O’Brien and OBrien led it", /brien/iu],
    ["山田 太郎", "山田太郎です", /山田|太郎/u],
  ];
  it.each(cases)("finds %s in %s", (name, text, left) => {
    const scrubber = createOutboundScrubberFromContactLines([name]);
    expect(scrubber.leaks(text)).toBe(true);
    expect(scrubber.scrub(text)).not.toMatch(left);
    expect(scrubber.leaks(scrubber.scrub(text))).toBe(false);
  });

  it("finds the candidate's number in another format, and an international number", () => {
    const own = createOutboundScrubberFromContactLines(["Mason Okafor", "+33 6 12 34 56 78"]);
    for (const text of [
      "call 06.12.34.56.78",
      "call +33 (0)6 12 34 56 78",
      "call +49 170 1234 567",
    ])
      expect(own.scrub(text)).not.toMatch(/\d\d/u);
    const us = createOutboundScrubberFromContactLines(["Mason Okafor", "+1 415 555 0134"]);
    for (const text of ["call 555-0134", "call 4 1 5 5 5 5 0 1 3 4"])
      expect(us.scrub(text)).not.toContain("4");
  });

  it("leaves ordinary words, dates and amounts alone", () => {
    const scrubber = createOutboundScrubberFromContactLines(["May Price", "+1 415 555 0134"]);
    const text =
      "Cut the price by 20% in may 2019 - 2021, saving $1,200,000 for 10 000 users (+15 to 20 points)";
    expect(scrubber.scrub(text)).toBe(text);
  });

  it("removes the whole of a link that shares its host with a contact link", () => {
    // Until 2026-12-30 `github.com` of the contact line was cut out alone and the path left with the prompt.
    const own = createOutboundScrubberFromContactLines([
      "Mason Okafor",
      "linkedin.com/in/mokafor | github.com/mokafor",
    ]);
    for (const text of [
      "Ledger github.com/example-org/LedgerCore",
      "Ledger https://github.com/example-org/LedgerCore",
      "Ledger github.com/mokafor/LedgerCore",
      "Ledger example-org.github.com/LedgerCore",
    ]) {
      const sent = own.scrub(text);
      expect(sent).toMatch(/^Ledger \[\[LINK_\d+\]\]$/u);
      expect(own.restore(sent)).toBe(text);
    }
  });

  it("does not send the link of a project header at all", () => {
    const resume = buildResumeAst(
      syntheticDocument([
        "Mason Okafor",
        "github.com/mokafor",
        "Projects",
        "Ledger - Rust github.com/example-org/LedgerCore",
        "- Worked on various features",
      ]),
    );
    const prompt = renderLiveTailoringPrompt(resume, { title: "Engineer", description: "Build." });
    expect(prompt?.user).toContain('"header":["Ledger - Rust"]');
    expect(prompt?.user).not.toMatch(/github|LedgerCore|example-org/iu);
  });
});
