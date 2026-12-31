// @vitest-environment jsdom
// @ts-expect-error jsdom ships no types; only its documents are used, typed below.
import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";
import {
  addressNamesPosting,
  employerSitePage,
  findApplicationForm,
  findApplyPage,
  formPageProblem,
  readApplyLinks,
  readFormAddresses,
  readFormPageNames,
  sameApplicationForm,
  websiteSources,
} from "../lib/form-link";
import { greenhouseProvider } from "../lib/greenhouse/provider";

// Synthetic employers and postings, shaped like the public pages read on 2026-12-29.
const UUID = "960b966a-849f-421f-8c75-72924f28293e";
const OTHER_UUID = "1b63fc5e-ee6e-42b4-924c-a48836722cba";
const EMBED = "https://job-boards.greenhouse.io/embed/job_app?for=acme&token=8144196";
const ASHBY = `https://jobs.ashbyhq.com/acme/${UUID}/application`;
const LEVER = `https://jobs.lever.co/acme/${UUID}`;
const WORKDAY =
  "https://acme.wd1.myworkdayjobs.com/en-US/External/job/Remote/AI-Engineer_R0027082-1";
const LISTING = "https://acme.example.com/careers/listing/ai-engineer/8144196";
const APPLY = "https://acme.example.com/careers/apply/ai-engineer/8144196";

function form(address: string) {
  const search = findApplicationForm([address]);
  if (!("form" in search)) throw Error("fixture");
  return search.form;
}
const job = (title: string, name: string) => ({ title, company: { id: "x", name } });
const page = (title: string, headings: string[] = []) => ({ title, headings });

describe("findApplyPage", () => {
  it("is the one page of the same site that names the job's id", () => {
    expect(findApplyPage(LISTING, [`${APPLY}?utm_source=x#top`, `${APPLY}/`])).toBe(APPLY);
  });

  it.each<[string, string, string[]]>([
    ["another job", LISTING, [APPLY.replace("8144196", "8144197")]],
    ["another host", LISTING, [APPLY.replace("acme.example.com", "apply.acme.example.com")]],
    ["a lookalike host", LISTING, [APPLY.replace(".com/", ".com.evil.example/")]],
    ["two pages", LISTING, [APPLY, `${APPLY}/easy`]],
    ["the job's own page", LISTING, [`${LISTING}#apply`]],
    ["a script or plain http", LISTING, ["javascript:apply()", APPLY.replace("https", "http")]],
    ["a job without an id", "https://acme.example.com/careers/engineer", [APPLY]],
    [
      "only one of two ids",
      "https://acme.example.com/office12345/jobs/8144196",
      ["https://acme.example.com/office12345/jobs/8144197/apply"],
    ],
  ])("is not chosen for %s", (_name, source, links) => {
    expect(findApplyPage(source, links)).toBeUndefined();
  });
});

it("reads links that say Apply, never a button or another link", () => {
  const { window } = new JSDOM(
    `<a href="/apply/8144196"> Apply for this role</a><a href="/apply/8144196">Apply now</a>
     <a href="/easy/8144196" aria-label="Apply to Engineer"><svg></svg></a>
     <a href="/applying">Applying tips</a><a href="/how">How to apply</a><a>Apply</a>
     <button formaction="/send/8144196">Apply now</button>`,
    { url: "https://acme.example.com/careers" },
  );
  vi.stubGlobal("document", window.document);
  try {
    expect(readApplyLinks()).toEqual([
      "https://acme.example.com/apply/8144196",
      "https://acme.example.com/easy/8144196",
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("reads a link that says Submit Resume only when its address is an application page", () => {
  const { window } = new JSDOM(
    `<a href="/app/en-us/apply/200702797-3337">Submit
       Resume</a><a href="/x/apply/2">Submit your CV</a>
     <a href="/send/200702797-3337">Submit Resume</a><a href="/applying/3">Submit Resume</a>
     <a href="/x/apply/4">Submit application</a><a href="/x/apply/5">How to submit a resume</a>
     <button formaction="/apply/6">Submit Resume</button>`,
    { url: "https://jobs.example.com/details/200702797-3337/software-engineer" },
  );
  vi.stubGlobal("document", window.document);
  try {
    const links = readApplyLinks();
    expect(links).toEqual([
      "https://jobs.example.com/app/en-us/apply/200702797-3337",
      "https://jobs.example.com/x/apply/2",
    ]);
    expect(
      findApplyPage("https://jobs.example.com/details/200702797-3337/software-engineer", links),
    ).toBe(links[0]);
  } finally {
    vi.unstubAllGlobals();
  }
});

describe("findApplicationForm", () => {
  it("builds the form address of the one posting the page names", () => {
    expect(form(`${EMBED}&gh_src=tracking#app`)).toEqual({
      provider: "greenhouse",
      tenant: "acme",
      postingId: "8144196",
      formUrl: EMBED,
    });
    expect(form(`https://jobs.ashbyhq.com/acme/${UUID}?utm_source=x`).formUrl).toBe(ASHBY);
    expect(form(`${LEVER}?lever-source=x`).formUrl).toBe(`${LEVER}/apply`);
    expect(form(`${WORKDAY}/apply`).formUrl).toBe(
      "https://acme.wd1.myworkdayjobs.com/External/job/AI-Engineer_R0027082-1",
    );
  });

  it("counts one posting named several ways once", () => {
    expect(
      findApplicationForm([
        EMBED,
        "https://boards.greenhouse.io/embed/job_app?token=8144196&for=acme",
        "https://boards.greenhouse.io/acme/jobs/8144196",
        "https://acme.example.com/about",
      ]),
    ).toMatchObject({ form: { formUrl: EMBED } });
  });

  it("refuses two different postings, also when they are on different systems", () => {
    expect(findApplicationForm([EMBED, EMBED.replace("8144196", "8144197")])).toEqual({
      refused: "several",
    });
    expect(findApplicationForm([EMBED, EMBED.replace("for=acme", "for=other")])).toEqual({
      refused: "several",
    });
    expect(findApplicationForm([ASHBY, EMBED])).toEqual({ refused: "several" });
    expect(findApplicationForm(Array.from({ length: 101 }, () => EMBED))).toEqual({
      refused: "several",
    });
  });

  it.each([
    "https://job-boards.greenhouse.io.evil.example/embed/job_app?for=acme&token=8144196",
    "https://job-boards-greenhouse.io/embed/job_app?for=acme&token=8144196",
    "https://evil.example/https://job-boards.greenhouse.io/embed/job_app?for=acme&token=8144196",
    "https://job-boards.greenhouse.io@evil.example/embed/job_app?for=acme&token=8144196",
    "http://job-boards.greenhouse.io/embed/job_app?for=acme&token=8144196",
    "https://job-boards.greenhouse.io:8443/embed/job_app?for=acme&token=8144196",
    "https://job-boards.greenhouse.io/embed/job_app?for=acme&for=evil&token=8144196",
    "https://job-boards.greenhouse.io/embed/job_board?for=acme",
    `https://jobs.ashbyhq.com.evil.example/acme/${UUID}/application`,
    `https://jobs.lever.co.evil.example/acme/${UUID}/apply`,
    "https://acme.myworkdayjobs.com.evil.example/External/job/AI-Engineer_R0027082",
    "https://jobs.apple.com/app/en-us/apply/200000000",
    "javascript:alert(1)",
  ])("does not take %s for a form", (address) => {
    expect(findApplicationForm([address])).toEqual({ refused: "none" });
  });
});

describe("the posting id in the stored address", () => {
  it("stands as a whole word", () => {
    expect(addressNamesPosting(LISTING, form(EMBED))).toBe(true);
    expect(addressNamesPosting("https://acme.example.com/jobs?gh_jid=8144196", form(EMBED))).toBe(
      true,
    );
    expect(addressNamesPosting(`https://acme.example.com/careers/${UUID}`, form(ASHBY))).toBe(true);
    expect(addressNamesPosting("https://acme.example.com/jobs/R0027082", form(WORKDAY))).toBe(true);
  });

  it("is refused when absent, part of a longer id, only in the host, or too short", () => {
    for (const address of [
      "https://acme.example.com/careers/ai-engineer",
      "https://acme.example.com/careers/18144196",
      "https://acme.example.com/careers/81441960",
      "https://8144196.example.com/careers/ai-engineer",
    ])
      expect(addressNamesPosting(address, form(EMBED))).toBe(false);
    expect(
      addressNamesPosting(
        "https://acme.example.com/42",
        form("https://boards.greenhouse.io/acme/jobs/42"),
      ),
    ).toBe(false);
  });
});

describe("employerSitePage", () => {
  it("accepts the stored page and the same host's page of the same posting", () => {
    expect(employerSitePage(LISTING, `${LISTING}?utm_source=x`, form(EMBED))).toBe(true);
    expect(employerSitePage(LISTING, APPLY, form(EMBED))).toBe(true);
  });

  it.each([
    ["another host", APPLY.replace("acme.example.com", "acme.example.com.evil.example")],
    ["a subdomain", APPLY.replace("acme.", "jobs.acme.")],
    ["another posting", APPLY.replace("8144196", "8144197")],
    ["a page without the id", "https://acme.example.com/careers"],
    ["an unencrypted page", APPLY.replace("https:", "http:")],
  ])("refuses %s", (_name, address) => {
    expect(employerSitePage(LISTING, address, form(EMBED))).toBe(false);
  });

  it("refuses a form whose id the stored address does not carry, even on the stored page", () => {
    expect(employerSitePage(LISTING, LISTING, form(EMBED.replace("8144196", "8144197")))).toBe(
      false,
    );
  });
});

describe("sameApplicationForm", () => {
  it("knows the same posting's pages and no other", () => {
    expect(sameApplicationForm(form(EMBED), "https://boards.greenhouse.io/acme/jobs/8144196")).toBe(
      true,
    );
    expect(sameApplicationForm(form(WORKDAY), `${WORKDAY}/apply/applyManually`)).toBe(true);
    expect(sameApplicationForm(form(EMBED), EMBED.replace("8144196", "8144197"))).toBe(false);
    expect(sameApplicationForm(form(EMBED), EMBED.replace("for=acme", "for=other"))).toBe(false);
    expect(sameApplicationForm(form(ASHBY), ASHBY.replace(UUID, OTHER_UUID))).toBe(false);
    expect(sameApplicationForm(form(EMBED), LISTING)).toBe(false);
  });
});

describe("formPageProblem", () => {
  it("accepts the stored title and employer as each system writes them", () => {
    const accepted: [string, ReturnType<typeof page>, ReturnType<typeof job>][] = [
      [
        EMBED,
        page("Job Application for Engineer at Night at Acme"),
        job("Engineer at night", "Acme"),
      ],
      [ASHBY, page("AI Engineer  @ Acme"), job("AI Engineer", "Acme, Inc.")],
      [LEVER, page("Acme Technologies - AI Engineer - Core"), job("AI Engineer, Core", "Acme")],
      [WORKDAY, page("Careers", ["AI Engineer"]), job("AI Engineer", "ACME Corp")],
    ];
    for (const [address, names, stored] of accepted)
      expect(formPageProblem(form(address), names, stored)).toBeUndefined();
  });

  it("refuses another title", () => {
    for (const [shown, stored] of [
      ["Job Application for Senior AI Engineer at Acme", "AI Engineer"],
      ["Job Application for Engineer at Night at Acme", "Engineer"],
      ["Job Application for C++ Engineer at Acme", "C# Engineer"],
      ["AI Engineer", "AI Engineer"],
      ["", "AI Engineer"],
    ] as const)
      expect(formPageProblem(form(EMBED), page(shown), job(stored, "Acme"))).toBe("title");
  });

  it("refuses another employer, and never takes part of a name for the whole", () => {
    const shown = page("Job Application for AI Engineer at Acme");
    for (const name of ["Other", "Acme Health", "Ac", "Inc"])
      expect(formPageProblem(form(EMBED), shown, job("AI Engineer", name))).toBe("employer");
  });
});

it("reads only the page's own iframe and link addresses on the four systems", () => {
  document.body.innerHTML = `
    <iframe src="${EMBED.replace("&", "&amp;")}"></iframe>
    <a href="${ASHBY}">Apply</a><a href="${ASHBY}">Apply again</a>
    <a href="/careers">All jobs</a><p>${LEVER}</p>`;
  expect(readFormAddresses()).toEqual([EMBED, ASHBY]);
});

it("reads the page's title and headings", () => {
  document.title = "  AI   Engineer @ Acme ";
  document.body.innerHTML = "<h1>AI\n Engineer</h1><p>Text</p>";
  expect(readFormPageNames()).toEqual({ title: "AI Engineer @ Acme", headings: ["AI Engineer"] });
});

it("uses only addresses stored for a website without a tailored reader", () => {
  const at = "2026-12-29T00:00:00.000Z";
  const source = { provenance: "explicit_ugc" as const, firstObservedAt: at, lastVerifiedAt: at };
  expect(
    websiteSources({
      sources: [
        { ...source, provider: "other", canonicalUrl: LISTING },
        { ...source, provider: "greenhouse", canonicalUrl: "https://acme.example.com/jobs/1" },
        { ...source, provider: "other", canonicalUrl: `${LISTING}?utm_source=x` },
      ],
    }),
  ).toEqual([LISTING]);
});

it("the Greenhouse adapter reads an embedded form opened as its own page", () => {
  const page: Document = new JSDOM(
    `<form id="application-form"><label for="first_name">First Name</label>
    <input id="first_name" type="text" required><button type="submit">Submit</button></form>`,
    { url: EMBED },
  ).window.document;
  const inspection = greenhouseProvider.inspect(page, EMBED);
  expect(inspection.identity).toEqual({ tenant: "acme", jobId: "8144196" });
  expect(inspection.form.fields.map((field) => field.label)).toEqual(["First Name"]);
  inspection.dispose();
});
