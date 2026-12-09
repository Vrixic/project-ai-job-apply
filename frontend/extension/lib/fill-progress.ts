import type { PlanAction } from "@ai-job-apply/ats-sdk/plan";
import { questionLabel } from "./question-labels";

/**
 * Live fill progress, from the page run to the side panel. It names the employer's own field
 * labels and whether each is filled, being filled, waiting, or left to the candidate. It never
 * carries a value the candidate entered or the extension wrote, and it is never stored or sent off
 * the browser.
 */
export const FILL_PROGRESS = "application-fill-progress.v1";

/** At most this many fields are listed; a longer form lists its first ones. */
export const MAXIMUM_PROGRESS_ITEMS = 200;

/**
 * - `waiting`: the run may still fill it.
 * - `filling`: the run is filling it now.
 * - `filled`: it has an answer (written by this run, or already answered on the page).
 * - `left`: the run did not fill it; it is the candidate's to answer or check.
 */
export type FillItemStatus = "waiting" | "filling" | "filled" | "left";

export interface FillProgressItem {
  /** The page-local handle of the field (`f0`, `f1`, ...). Not shown. */
  ref: string;
  label: string;
  required: boolean;
  status: FillItemStatus;
}

export type FillProgressEvent =
  /** The fields this run is about, in page order, with where each starts. */
  | { kind: "plan"; items: FillProgressItem[] }
  /** The run starts filling this field. */
  | { kind: "field"; ref: string }
  /** The run has written this field and checked it. */
  | { kind: "filled"; ref: string }
  /** The run could not fill this field. */
  | { kind: "left"; ref: string }
  /** The run is over: finished, stopped by a check, or cancelled by the candidate. */
  | { kind: "end"; outcome: FillEndOutcome };

export type FillEndOutcome = "done" | "stopped" | "cancelled";

export type FillPhase = "idle" | "filling" | FillEndOutcome;

export interface FillProgressState {
  phase: FillPhase;
  items: readonly FillProgressItem[];
}

export const INITIAL_FILL_PROGRESS: FillProgressState = Object.freeze({ phase: "idle", items: [] });

const REF = /^f[0-9]{1,4}$/u;
const STATUSES: readonly FillItemStatus[] = ["waiting", "filling", "filled", "left"];
const OUTCOMES: readonly FillEndOutcome[] = ["done", "stopped", "cancelled"];

const setStatus = (
  items: readonly FillProgressItem[],
  change: (item: FillProgressItem) => FillItemStatus,
) =>
  items.map((item) => {
    const status = change(item);
    return status === item.status ? item : { ...item, status };
  });

/**
 * The next progress state. Pure: the panel and the tests share it. A filled field never goes back
 * to waiting or left, and once the run has ended only a new plan changes anything.
 */
export function applyFillProgress(
  state: FillProgressState,
  event: FillProgressEvent,
): FillProgressState {
  if (event.kind === "plan") {
    const seen = new Set<string>();
    const items: FillProgressItem[] = [];
    for (const item of event.items) {
      if (seen.has(item.ref) || items.length >= MAXIMUM_PROGRESS_ITEMS) continue;
      seen.add(item.ref);
      // Nothing is being filled before the run says so.
      items.push({ ...item, status: item.status === "filling" ? "waiting" : item.status });
    }
    return { phase: "filling", items };
  }
  if (state.phase !== "filling") return state;
  if (event.kind === "end") {
    // Whatever was not filled by the end is left to the candidate: no spinner keeps turning.
    return {
      phase: event.outcome,
      items: setStatus(state.items, (item) => (item.status === "filled" ? "filled" : "left")),
    };
  }
  if (!state.items.some((item) => item.ref === event.ref)) return state;
  if (event.kind === "field")
    return {
      phase: state.phase,
      items: setStatus(state.items, (item) =>
        item.ref === event.ref
          ? item.status === "filled"
            ? "filled"
            : "filling"
          : // The run moved on without filling the one before: it is left to the candidate.
            item.status === "filling"
            ? "left"
            : item.status,
      ),
    };
  return {
    phase: state.phase,
    items: setStatus(state.items, (item) =>
      item.ref !== event.ref || item.status === "filled" ? item.status : event.kind,
    ),
  };
}

export interface FillProgressSummary {
  filled: number;
  total: number;
  /** Whole percent of the listed fields that are filled, rounded down: 100 only when all are. */
  percent: number;
  required: readonly FillProgressItem[];
  optional: readonly FillProgressItem[];
  /** The field being filled now, if any. */
  active: FillProgressItem | undefined;
}

export function summarizeFillProgress(state: FillProgressState): FillProgressSummary {
  const total = state.items.length;
  const filled = state.items.filter((item) => item.status === "filled").length;
  return {
    filled,
    total,
    percent: total === 0 ? (state.phase === "done" ? 100 : 0) : Math.floor((filled * 100) / total),
    required: state.items.filter((item) => item.required),
    optional: state.items.filter((item) => !item.required),
    active: state.items.find((item) => item.status === "filling"),
  };
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const onlyKeys = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).every((key) => keys.includes(key));

/** A progress message as the panel accepts it, or undefined. Labels are made safe to show. */
export function parseFillProgressMessage(value: unknown): FillProgressEvent | undefined {
  const message = record(value);
  if (!message || message.schema !== FILL_PROGRESS || !onlyKeys(message, ["schema", "event"]))
    return undefined;
  const event = record(message.event);
  if (!event) return undefined;
  if (event.kind === "plan") {
    if (
      !onlyKeys(event, ["kind", "items"]) ||
      !Array.isArray(event.items) ||
      event.items.length > MAXIMUM_PROGRESS_ITEMS
    )
      return undefined;
    const items: FillProgressItem[] = [];
    for (const raw of event.items) {
      const item = record(raw);
      if (
        !item ||
        !onlyKeys(item, ["ref", "label", "required", "status"]) ||
        typeof item.ref !== "string" ||
        !REF.test(item.ref) ||
        typeof item.label !== "string" ||
        item.label.length > 1000 ||
        typeof item.required !== "boolean" ||
        !STATUSES.includes(item.status as FillItemStatus)
      )
        return undefined;
      items.push({
        ref: item.ref,
        label: questionLabel(item.label),
        required: item.required,
        status: item.status as FillItemStatus,
      });
    }
    return { kind: "plan", items };
  }
  if (event.kind === "field" || event.kind === "filled" || event.kind === "left")
    return onlyKeys(event, ["kind", "ref"]) && typeof event.ref === "string" && REF.test(event.ref)
      ? { kind: event.kind, ref: event.ref }
      : undefined;
  if (event.kind === "end")
    return onlyKeys(event, ["kind", "outcome"]) &&
      OUTCOMES.includes(event.outcome as FillEndOutcome)
      ? { kind: "end", outcome: event.outcome as FillEndOutcome }
      : undefined;
  return undefined;
}

/** Whether a runtime message is fill progress, so other listeners leave it alone. */
export function isFillProgressMessage(value: unknown): boolean {
  return record(value)?.schema === FILL_PROGRESS;
}

/**
 * The fields a run lists, in page order, from the plan it is about to carry out. A field the run
 * will write starts waiting; a dropdown the provider may still choose from the packet starts
 * waiting too. A required question only the candidate can answer starts filled when the page
 * already has an answer (theirs, or a draft they asked for), otherwise left to them. Optional
 * fields the run will not touch are not listed.
 */
export function progressItems(
  plan: { readonly actions: readonly PlanAction[] },
  fields: readonly { ref: string; label: string; required: boolean }[],
  answered: (ref: string) => boolean,
): FillProgressItem[] {
  const actions = new Map(plan.actions.map((action) => [action.ref, action]));
  const items: FillProgressItem[] = [];
  for (const field of fields) {
    const action = actions.get(field.ref);
    if (!action || action.kind === "skip" || !REF.test(field.ref)) continue;
    let status: FillItemStatus;
    if (action.kind !== "require_user") status = "waiting";
    else if (answered(field.ref)) status = "filled";
    else if (
      action.fieldKey &&
      (action.reason === "unsupported_control" || action.reason === "option_not_found")
    )
      status = "waiting";
    else if (field.required) status = "left";
    else continue;
    items.push({ ref: field.ref, label: field.label, required: field.required, status });
    if (items.length >= MAXIMUM_PROGRESS_ITEMS) break;
  }
  return items;
}
