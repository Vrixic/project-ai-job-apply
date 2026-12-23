import { describe, expect, it } from "vitest";
import {
  applyFillProgress,
  FILL_PROGRESS,
  type FillProgressEvent,
  type FillProgressItem,
  type FillProgressState,
  INITIAL_FILL_PROGRESS,
  isFillProgressMessage,
  MAXIMUM_PROGRESS_ITEMS,
  parseFillProgressMessage,
  progressItems,
  summarizeFillProgress,
} from "../lib/fill-progress";

const item = (
  ref: string,
  label: string,
  required: boolean,
  status: FillProgressItem["status"] = "waiting",
): FillProgressItem => ({ ref, label, required, status });

const PLAN: FillProgressItem[] = [
  item("f0", "First name", true),
  item("f1", "Last name", true),
  item("f2", "Are you legally authorized to work in the United States?", true),
  item("f3", "Phone", false),
  item("f4", "Cover letter", false),
];

const run = (...events: FillProgressEvent[]) =>
  events.reduce<FillProgressState>(applyFillProgress, INITIAL_FILL_PROGRESS);
const statuses = (state: FillProgressState) =>
  Object.fromEntries(state.items.map((entry) => [entry.ref, entry.status]));

describe("fill progress state", () => {
  it("starts filling with every planned field waiting", () => {
    const state = run({ kind: "plan", items: PLAN });
    expect(state.phase).toBe("filling");
    expect(Object.values(statuses(state))).toEqual(Array(5).fill("waiting"));
    expect(summarizeFillProgress(state)).toMatchObject({ filled: 0, total: 5, percent: 0 });
  });

  it("marks the field being filled, then filled", () => {
    let state = run({ kind: "plan", items: PLAN }, { kind: "field", ref: "f0" });
    expect(statuses(state).f0).toBe("filling");
    expect(summarizeFillProgress(state).active?.label).toBe("First name");
    state = applyFillProgress(state, { kind: "filled", ref: "f0" });
    expect(statuses(state).f0).toBe("filled");
    expect(summarizeFillProgress(state)).toMatchObject({
      filled: 1,
      percent: 20,
      active: undefined,
    });
  });

  it("leaves a field the run moved past without filling it to the candidate", () => {
    const state = run(
      { kind: "plan", items: PLAN },
      { kind: "field", ref: "f2" },
      { kind: "field", ref: "f3" },
    );
    expect(statuses(state)).toMatchObject({ f2: "left", f3: "filling" });
  });

  it("never takes a filled field back", () => {
    const state = run(
      { kind: "plan", items: PLAN },
      { kind: "field", ref: "f0" },
      { kind: "filled", ref: "f0" },
      { kind: "field", ref: "f0" },
      { kind: "left", ref: "f0" },
    );
    expect(statuses(state).f0).toBe("filled");
  });

  it("marks a field the run could not fill as left", () => {
    const state = run({ kind: "plan", items: PLAN }, { kind: "left", ref: "f4" });
    expect(statuses(state).f4).toBe("left");
  });

  it("ticks off a question the candidate answered while the run waits", () => {
    const waiting = (names: string[]) =>
      ({
        kind: "step",
        name: "Questions",
        index: 3,
        total: 6,
        state: "waiting",
        open: names.length,
        names,
      }) as const;
    const both = run(
      { kind: "plan", items: PLAN },
      waiting(["Phone", "Cover letter"]),
      waiting(["Cover letter"]),
    );
    expect(statuses(both)).toMatchObject({ f3: "filled", f4: "left", f0: "waiting" });
    // Cleared again: it is open again.
    expect(statuses(applyFillProgress(both, waiting(["Phone"]))).f3).toBe("left");
  });

  it("ignores a field it does not list", () => {
    const before = run({ kind: "plan", items: PLAN });
    expect(applyFillProgress(before, { kind: "field", ref: "f99" })).toBe(before);
  });

  it("ends with everything not filled left to the candidate and nothing spinning", () => {
    const state = run(
      { kind: "plan", items: PLAN },
      { kind: "field", ref: "f0" },
      { kind: "filled", ref: "f0" },
      { kind: "field", ref: "f1" },
      { kind: "end", outcome: "cancelled" },
    );
    expect(state.phase).toBe("cancelled");
    expect(statuses(state)).toEqual({
      f0: "filled",
      f1: "left",
      f2: "left",
      f3: "left",
      f4: "left",
    });
    expect(summarizeFillProgress(state).active).toBeUndefined();
  });

  it("changes nothing after the run ended until a new plan", () => {
    const ended = run({ kind: "plan", items: PLAN }, { kind: "end", outcome: "stopped" });
    expect(applyFillProgress(ended, { kind: "filled", ref: "f0" })).toBe(ended);
    expect(applyFillProgress(ended, { kind: "end", outcome: "done" })).toBe(ended);
    const again = applyFillProgress(ended, { kind: "plan", items: PLAN });
    expect(again.phase).toBe("filling");
  });

  it("ignores events before any plan", () => {
    expect(applyFillProgress(INITIAL_FILL_PROGRESS, { kind: "field", ref: "f0" })).toBe(
      INITIAL_FILL_PROGRESS,
    );
  });

  it("keeps the first of a repeated field and starts nothing as filling", () => {
    const state = run({
      kind: "plan",
      items: [item("f0", "First name", true, "filling"), item("f0", "Again", false)],
    });
    expect(state.items).toEqual([item("f0", "First name", true, "waiting")]);
  });

  it("splits required from optional and rounds the percent down", () => {
    const state = run(
      { kind: "plan", items: [...PLAN, item("f5", "Summary", false)] },
      { kind: "filled", ref: "f0" },
    );
    const summary = summarizeFillProgress(state);
    expect(summary.required.map((entry) => entry.ref)).toEqual(["f0", "f1", "f2"]);
    expect(summary.optional.map((entry) => entry.ref)).toEqual(["f3", "f4", "f5"]);
    expect(summary.percent).toBe(16);
  });

  it("is 100 percent only when every field is filled", () => {
    const filledAll = PLAN.map((entry) => ({ kind: "filled", ref: entry.ref }) as const);
    expect(summarizeFillProgress(run({ kind: "plan", items: PLAN }, ...filledAll)).percent).toBe(
      100,
    );
    expect(summarizeFillProgress(run({ kind: "plan", items: [] })).percent).toBe(0);
    expect(
      summarizeFillProgress(run({ kind: "plan", items: [] }, { kind: "end", outcome: "done" }))
        .percent,
    ).toBe(100);
  });
});

describe("fill progress items from a plan", () => {
  const fields = [
    { ref: "f0", label: "First name", required: true },
    { ref: "f1", label: "Resume", required: true },
    { ref: "f2", label: "Are you legally authorized?", required: true },
    { ref: "f3", label: "Signature", required: true },
    { ref: "f4", label: "Why us?", required: true },
    { ref: "f5", label: "Pronouns", required: false },
    { ref: "f6", label: "LinkedIn", required: false },
    { ref: "f7", label: "Favourite colour", required: false },
  ];
  const plan = {
    actions: [
      { kind: "fill", ref: "f0", fieldKey: "identity.legal_name.first", value: "x" },
      { kind: "attach_artifact", ref: "f1", fieldKey: "documents.resume" },
      {
        kind: "require_user",
        ref: "f2",
        fieldKey: "authorization.us_authorized",
        reason: "unsupported_control",
      },
      {
        kind: "require_user",
        ref: "f3",
        fieldKey: "signature.full_name",
        reason: "direct_action_field",
      },
      { kind: "require_user", ref: "f4", fieldKey: null, reason: "unmapped_required" },
      { kind: "require_user", ref: "f5", fieldKey: null, reason: "low_confidence" },
      { kind: "fill", ref: "f6", fieldKey: "links.linkedin", value: "x" },
      { kind: "skip", ref: "f7", reason: "unmapped_optional" },
    ],
  } as const;

  it("lists what the run fills, what it may choose, and what is left to the candidate", () => {
    expect(progressItems(plan, fields, () => false)).toEqual([
      item("f0", "First name", true),
      item("f1", "Resume", true),
      item("f2", "Are you legally authorized?", true),
      item("f3", "Signature", true, "left"),
      item("f4", "Why us?", true, "left"),
      item("f6", "LinkedIn", false),
    ]);
  });

  it("counts a question already answered on the page as filled", () => {
    const items = progressItems(plan, fields, (ref) => ref === "f4" || ref === "f2");
    expect(items.find((entry) => entry.ref === "f4")?.status).toBe("filled");
    expect(items.find((entry) => entry.ref === "f2")?.status).toBe("filled");
  });

  it("lists at most the bound", () => {
    const many = Array.from({ length: MAXIMUM_PROGRESS_ITEMS + 5 }, (_, index) => ({
      ref: `f${index}`,
      label: `Field ${index}`,
      required: false,
    }));
    const actions = many.map((field) => ({
      kind: "fill" as const,
      ref: field.ref,
      fieldKey: "x",
      value: "x",
    }));
    expect(progressItems({ actions }, many, () => false)).toHaveLength(MAXIMUM_PROGRESS_ITEMS);
  });
});

describe("fill progress messages", () => {
  const message = (event: unknown) => ({ schema: FILL_PROGRESS, event });

  it("accepts each event kind", () => {
    expect(parseFillProgressMessage(message({ kind: "field", ref: "f3" }))).toEqual({
      kind: "field",
      ref: "f3",
    });
    expect(parseFillProgressMessage(message({ kind: "filled", ref: "f3" }))).toBeDefined();
    expect(parseFillProgressMessage(message({ kind: "left", ref: "f3" }))).toBeDefined();
    expect(parseFillProgressMessage(message({ kind: "end", outcome: "cancelled" }))).toEqual({
      kind: "end",
      outcome: "cancelled",
    });
    expect(parseFillProgressMessage(message({ kind: "plan", items: PLAN }))).toEqual({
      kind: "plan",
      items: PLAN,
    });
  });

  it("makes labels safe to show", () => {
    const parsed = parseFillProgressMessage(
      message({
        kind: "plan",
        items: [item("f0", "First​ name\n *", true)],
      }),
    );
    expect(parsed).toEqual({ kind: "plan", items: [item("f0", "First name", true)] });
  });

  it("refuses anything else, including values", () => {
    for (const bad of [
      undefined,
      "text",
      { schema: "other", event: { kind: "field", ref: "f0" } },
      { schema: FILL_PROGRESS, event: { kind: "field", ref: "f0" }, extra: 1 },
      message({ kind: "field", ref: "../x" }),
      message({ kind: "field", ref: "f0", value: "secret" }),
      message({ kind: "end", outcome: "submitted" }),
      message({ kind: "plan", items: [{ ...item("f0", "A", true), value: "secret" }] }),
      message({ kind: "plan", items: [{ ...item("f0", "A", true), status: "done" }] }),
      message({ kind: "plan", items: [item("f0", "A".repeat(1001), true)] }),
      message({
        kind: "plan",
        items: Array.from({ length: MAXIMUM_PROGRESS_ITEMS + 1 }, (_, index) =>
          item(`f${index}`, "A", true),
        ),
      }),
      message({ kind: "unknown" }),
    ])
      expect(parseFillProgressMessage(bad)).toBeUndefined();
  });

  it("recognises its own schema so other listeners leave it alone", () => {
    expect(isFillProgressMessage(message({ kind: "end", outcome: "done" }))).toBe(true);
    expect(isFillProgressMessage({ action: "status" })).toBe(false);
  });
});
