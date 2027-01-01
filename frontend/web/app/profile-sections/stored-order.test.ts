import { afterEach, describe, expect, it, vi } from "vitest";
import { loadEntriesInStoredOrder } from "./api";
import { PROFILE_SECTIONS } from "./sections";

const at = "2026-10-01T00:00:00.000Z";
const job = (id: number, company: string, startDate: string, displayOrder: number) => ({
  id: `019d04cf-1f80-7000-8000-0000000001${id}`,
  company,
  title: "Developer",
  startDate,
  version: 1,
  origin: "entered",
  displayOrder,
  createdAt: at,
  updatedAt: at,
});
const older = job(10, "Older Co", "2018-01-01", 0);
const newer = job(11, "Newer Co", "2022-01-01", 1);

/** Answers reads with the older job first, and each attempt to store an order with one status. */
function serve(...statuses: number[]) {
  const calls: string[] = [];
  vi.stubGlobal("window", { dispatchEvent: vi.fn() });
  vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
    calls.push(`${init.method ?? "GET"} ${path.split("/").at(-1)}`);
    if (init.method !== "POST") return Response.json({ entries: [older, newer] });
    const status = statuses.shift() ?? 500;
    if (status !== 200) return Response.json({ code: "x" }, { status });
    return Response.json({
      entries: [
        { ...newer, displayOrder: 0 },
        { ...older, displayOrder: 1 },
      ],
    });
  });
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe("loadEntriesInStoredOrder", () => {
  const load = () => loadEntriesInStoredOrder(PROFILE_SECTIONS.workExperience);

  it("returns the entries once they are stored newest first", async () => {
    serve(200);
    expect((await load()).map((entry) => entry.id)).toEqual([newer.id, older.id]);
  });

  it("tries again with fresh entries when the order was refused", async () => {
    const calls = serve(409, 200);
    expect((await load()).map((entry) => entry.id)).toEqual([newer.id, older.id]);
    expect(calls).toEqual([
      "GET work-experience-entries",
      "POST reorder",
      "GET work-experience-entries",
      "POST reorder",
    ]);
  });

  it("fails rather than let an application start from the old order", async () => {
    const calls = serve(503, 503);
    await expect(load()).rejects.toThrow();
    expect(calls.filter((call) => call.startsWith("POST"))).toHaveLength(2);
  });
});
