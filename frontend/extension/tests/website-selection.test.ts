import { createHash } from "node:crypto";
import { activeJobRevisionDigestInput } from "@ai-job-apply/api-contracts/job-revision-canonical";
import { AdapterRegistry } from "@ai-job-apply/ats-sdk/registry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFormAddresses } from "../lib/form-link";
import { installNativeTransferBackground } from "../lib/native-transfer-background";
import { handoffFixture, LINK, WEB } from "./application-handoff-fixture";

/** What a build that names "website" answers: the tailored reader first, then the general one. */
const named = vi.hoisted(() => ({ website: true }));
vi.mock("../lib/providers", async (original) => {
  const actual = await original<typeof import("../lib/providers")>();
  const { websiteProvider } = await import("../lib/website/provider");
  return {
    ...actual,
    fillProviderForUrl: (url: string) =>
      actual.providerForUrl(url) ??
      (named.website && websiteProvider.identity(url) ? websiteProvider : undefined),
  };
});

const JOB = "https://careers.synthetic.example/jobs/4711234";
const FORM = `${JOB}/apply#form`;
const DOCUMENT = "00000000-0000-7000-8000-000000000007";
const GREENHOUSE = "https://job-boards.greenhouse.io/embed/job_app?for=synthetic&token=4711234";
let composition: ReturnType<typeof installNativeTransferBackground>;
let tabs: { id: number; url: string; incognito: boolean }[];
let addresses: string[];
let kinds: string[];
/** The sites Chrome allows for good, and what the build's manifest and session storage hold. */
let allowed: string[];
let optional: string[] | undefined;
let session: Record<string, unknown>;
let source: { canonicalUrl: string };
const asked = vi.fn();
const update = vi.fn(async () => undefined);

beforeEach(() => {
  named.website = true;
  tabs = [{ id: 7, url: FORM, incognito: false }];
  addresses = [];
  kinds = ["form"];
  allowed = [];
  optional = ["https://*/*"];
  session = {};
  asked.mockClear();
  update.mockClear();
  const fixture = handoffFixture();
  const stored = fixture.job.sources[0];
  const packet = fixture.application.currentPacket;
  if (!stored || !packet) throw Error("fixture");
  source = stored;
  stored.provider = "other";
  stored.canonicalUrl = JOB;
  packet.jobRevision = createHash("sha256")
    .update(activeJobRevisionDigestInput(fixture.job))
    .digest("hex");
  const listen = { addListener: vi.fn(), removeListener: vi.fn() };
  const tab = (id: number) => tabs.find((entry) => entry.id === id);
  vi.stubGlobal("chrome", {
    permissions: {
      contains: vi.fn(async ({ origins }: { origins: string[] }) =>
        origins.every((origin) => allowed.includes(origin)),
      ),
    },
    runtime: {
      getManifest: () => ({ optional_host_permissions: optional }),
      id: "me",
      sendMessage: vi.fn(),
      onMessage: listen,
      onMessageExternal: listen,
    },
    sidePanel: { open: vi.fn() },
    tabs: {
      get: vi.fn(async (id: number) => tab(id)),
      query: vi.fn(async (filter: { active?: boolean }) => (filter.active ? [tabs[0]] : tabs)),
      update,
      sendMessage: vi.fn(async (_tab: number, message: { schema?: string }) => {
        if (message.schema !== "website-form-check.v1") return undefined;
        asked();
        return { kind: kinds.length > 1 ? kinds.shift() : kinds[0] };
      }),
      onUpdated: listen,
      onRemoved: listen,
    },
    storage: {
      session: { get: vi.fn(async () => session), set: vi.fn(), remove: vi.fn() },
      onChanged: listen,
    },
    scripting: {
      executeScript: vi.fn(async (injection: { target: { tabId: number }; func?: unknown }) => [
        {
          frameId: 0,
          documentId: DOCUMENT,
          result:
            injection.func === readFormAddresses
              ? addresses
              : { url: tab(injection.target.tabId)?.url, topFrame: true },
        },
      ]),
    },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: URL | RequestInfo) =>
      Response.json(
        String(url).includes("/authorization?")
          ? fixture.proof
          : String(url).includes("/v1/jobs/")
            ? fixture.job
            : fixture.application,
        { headers: { "cache-control": "no-store" } },
      ),
    ),
  );
  const registry = new AdapterRegistry();
  vi.spyOn(registry, "status").mockReturnValue({ mode: "autofill", reasons: [] });
  composition = installNativeTransferBackground({
    webOrigin: WEB,
    apiOrigin: "https://api.example.invalid",
    registry,
    identity: async () => ({ accessToken: "synthetic", identityFence: "OWNER" }),
  });
});
afterEach(() => {
  composition.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("selects the job's own page with a form on it, also one drawn a moment later", async () => {
  kinds = ["none", "form"];
  await expect(composition.select(LINK)).resolves.toMatchObject({ ok: true });
  expect(asked).toHaveBeenCalledTimes(2);
});

it("does not look at a website in a build that does not name it", async () => {
  named.website = false;
  await expect(composition.select(LINK)).rejects.toMatchObject({ stage: "employer-tab" });
  expect(asked).not.toHaveBeenCalled();
});

it.each([
  ["another job on the same site", "https://careers.synthetic.example/jobs/9999999/apply"],
  ["another site", "https://careers.other.example/jobs/4711234/apply"],
])("refuses %s before it reads the page", async (_name, url) => {
  tabs = [{ id: 7, url, incognito: false }];
  await expect(composition.select(LINK)).rejects.toMatchObject({ stage: "employer-tab" });
  expect(chrome.scripting.executeScript).not.toHaveBeenCalled();
});

it("leaves a listing, and a page with a known system's form behind it, to that search", async () => {
  kinds = ["none"];
  await expect(composition.select(LINK)).rejects.toMatchObject({ stage: "employer-tab" });
  asked.mockClear();
  kinds = ["form"];
  addresses = [GREENHOUSE];
  await expect(composition.select(LINK)).rejects.toMatchObject({ stage: "employer-tab" });
  expect(asked).not.toHaveBeenCalled();
});

it("says so when the page asks for a sign-in", async () => {
  kinds = ["sign-in"];
  await expect(composition.select(LINK)).rejects.toMatchObject({ stage: "form-sign-in" });
});

it("finds the page again from another tab, past websites that are not the job's", async () => {
  tabs = [
    { id: 3, url: `${WEB}/applications/review`, incognito: false },
    { id: 4, url: "https://news.synthetic.example/articles/today", incognito: false },
    { id: 7, url: FORM, incognito: false },
  ];
  await expect(composition.select(LINK, true)).resolves.toMatchObject({ ok: true });
  expect(update).toHaveBeenCalledWith(7, { active: true });
});

describe("Chrome's permission for one site", () => {
  const SITE = "careers.synthetic.example";
  const news = [{ id: 7, url: "https://news.synthetic.example/articles/12345", incognito: false }];

  it("names the approved job's own site, whatever page is in front", async () => {
    tabs = news;
    const answer = { ok: true, site: SITE, held: false, declined: false };
    await expect(composition.jobSite(LINK)).resolves.toEqual(answer);
    allowed = [`https://${SITE}/*`];
    await expect(composition.jobSite(LINK)).resolves.toEqual({ ...answer, held: true });
    allowed = [];
    session = { siteAccessDeclined: [SITE] };
    await expect(composition.jobSite(LINK)).resolves.toEqual({ ...answer, declined: true });
    expect(chrome.scripting.executeScript).not.toHaveBeenCalled();
  });

  it.each([
    ["a build that does not name the general filler", () => (optional = undefined)],
    ["a job on a system with a reader of its own", () => (source.canonicalUrl = GREENHOUSE)],
  ])("is not asked for in %s", async (_name, change) => {
    change();
    await expect(composition.jobSite(LINK)).rejects.toThrow();
  });

  it("reads no page of an allowed site that is not the approved job's", async () => {
    tabs = news;
    allowed = ["https://news.synthetic.example/*"];
    await expect(composition.findForm(LINK)).rejects.toMatchObject({ stage: "form-job" });
    await expect(composition.followApply(LINK)).rejects.toMatchObject({ stage: "apply-page-none" });
    await expect(composition.select(LINK)).rejects.toMatchObject({ stage: "employer-tab" });
    expect(chrome.scripting.executeScript).not.toHaveBeenCalled();
  });

  it("still looks for the form on the approved job's allowed site", async () => {
    allowed = [`https://${SITE}/*`];
    await expect(composition.findForm(LINK)).rejects.toMatchObject({ stage: "form-none" });
    expect(chrome.scripting.executeScript).toHaveBeenCalledTimes(1);
  });
});
