import { describe, expect, it } from "vitest";
import { inDateOrder } from "./profile-order";

const entry = (id: string, displayOrder: number, startDate?: string, endDate?: string) => ({
  id,
  displayOrder,
  startDate,
  endDate,
});

describe("inDateOrder", () => {
  it("puts a current entry first, then the latest end, and entries without dates last", () => {
    const entries = [
      entry("undated", 0),
      entry("old", 1, "2008-01-01", "2012-01-01"),
      entry("current", 2, "2015-01-01"),
      entry("recent", 3, "2014-01-01", "2021-01-01"),
      entry("newer current", 4, "2022-01-01"),
      entry("only an end", 5, undefined, "2016-01-01"),
      entry("also undated", 6),
    ];
    expect(inDateOrder(entries).map((item) => item.id)).toEqual([
      "newer current",
      "current",
      "recent",
      "only an end",
      "old",
      "undated",
      "also undated",
    ]);
  });
  it("keeps the saved order for equal dates and does not change what it was given", () => {
    const entries = [entry("b", 1, "2020-01-01"), entry("a", 0, "2020-01-01")];
    expect(inDateOrder(entries).map((item) => item.id)).toEqual(["a", "b"]);
    expect(entries[0]?.id).toBe("b");
  });
});
