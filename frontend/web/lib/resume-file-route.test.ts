import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET as readFile } from "../app/api/platform/resumes/[documentId]/file/route";
import { GET as listResumes } from "../app/api/platform/resumes/route";

const mocks = vi.hoisted(() => ({
  forwardPlatformRequest: vi.fn(),
  getLazyAuth0Session: vi.fn(() => ({ synthetic: "auth0-client" })),
}));

vi.mock("./platform-api", () => ({ forwardPlatformRequest: mocks.forwardPlatformRequest }));
vi.mock("./auth0", () => ({ getLazyAuth0Session: mocks.getLazyAuth0Session }));

const documentId = "019d04cf-1f80-7000-8000-000000000012";
const context = (value = documentId) => ({ params: Promise.resolve({ documentId: value }) });
const request = (query = "") =>
  new Request(`http://localhost/api/platform/resumes/${documentId}/file${query}`);
const file = (contentBase64 = "AQID") => ({
  documentId,
  fileName: "synthetic.pdf",
  format: "pdf",
  mediaType: "application/pdf",
  sha256: "a".repeat(64),
  sizeBytes: 3,
  contentBase64,
});

beforeEach(() => vi.clearAllMocks());

describe("resume file route (ADR-033 amendment)", () => {
  it("returns the owner's file, above the usual 1 MiB, and never lets it be cached", async () => {
    const large = file("A".repeat(2_000_000));
    mocks.forwardPlatformRequest.mockResolvedValueOnce(Response.json(large));
    const response = await readFile(request(), context());
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual(large);
    expect(mocks.forwardPlatformRequest.mock.calls[0]?.[0]).toBe(`/v1/resumes/${documentId}/file`);
  });

  it.each([
    ["a body outside the contract", { ...file(), objectKey: "private" }],
    ["a body above the limit", file("A".repeat(3 * 1024 * 1024))],
  ])("answers unavailable for %s", async (_name, body) => {
    mocks.forwardPlatformRequest.mockResolvedValueOnce(Response.json(body));
    const response = await readFile(request(), context());
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("private");
  });

  it("refuses an address it does not know without asking the platform", async () => {
    expect((await readFile(request(), context("../jobs"))).status).toBe(400);
    expect((await readFile(request("?user=other"), context())).status).toBe(400);
    expect(mocks.forwardPlatformRequest).not.toHaveBeenCalled();
  });
});

describe("what the server offers for a resume", () => {
  it.each([
    [undefined, null],
    ["replace, view", "replace, view"],
    ["view, something-new", "view"],
    ["something-new", null],
  ])("passes on %s as %s", async (sent, received) => {
    mocks.forwardPlatformRequest.mockResolvedValueOnce(
      Response.json({ documents: [] }, sent ? { headers: { "resume-actions": sent } } : {}),
    );
    const response = await listResumes();
    expect(response.status).toBe(200);
    expect(response.headers.get("resume-actions")).toBe(received);
  });
});
