import type { Application } from "@ai-job-apply/api-contracts";

type PacketField = NonNullable<Application["currentPacket"]>["fields"][number];

export interface ReviewGroups {
  /** Fields the candidate must supply before approval is possible. */
  needsInput: PacketField[];
  /** Every field that requires an explicit acknowledgement, including restricted answers. */
  needsReview: PacketField[];
  /** Fields filled without a per-field decision. Still listed on request. */
  automatic: PacketField[];
}

/**
 * Saved work history and education (`history.work.<n>.*`, `history.education.<n>.*`) come from the
 * Profile's Experience and Education sections. They are never asked as open questions here.
 */
export function isProfileHistoryField(fieldKey: string): boolean {
  return fieldKey.startsWith("history.");
}

/**
 * Whether the packet holds saved history it could not fill, as older packets did. Preparing the
 * packet again reads it from the Profile.
 */
export function hasBlankProfileHistory(application: Application): boolean {
  return (application.currentPacket?.fields ?? []).some(
    (field) =>
      isProfileHistoryField(field.fieldKey) &&
      field.disposition === "user_action" &&
      field.value === null,
  );
}

export function reviewGroups(application: Application): ReviewGroups {
  const fields = application.currentPacket?.fields ?? [];
  return {
    needsInput: fields.filter(
      (field) =>
        field.disposition === "user_action" &&
        field.value === null &&
        !isProfileHistoryField(field.fieldKey),
    ),
    needsReview: fields.filter((field) => field.requiresReview),
    automatic: fields.filter((field) => !field.requiresReview),
  };
}

/**
 * The resume file binding is confirmed by the Apply action itself: its identity (generated or
 * uploaded) and, for a generated resume, its exact preview are shown beside the button. Every other
 * answer that needs review keeps its own explicit confirmation.
 */
export const APPLY_CONFIRMED_FIELD_KEY = "documents.resume";

/** Answers the candidate must confirm one by one: everything that needs review except the resume. */
export function explicitReviewFields(groups: ReviewGroups): PacketField[] {
  return groups.needsReview.filter(
    (field) => field.fieldKey !== APPLY_CONFIRMED_FIELD_KEY && field.value !== null,
  );
}

/** Review fields with no value that the candidate cannot fill in: the server would refuse them. */
function unconfirmableFields(groups: ReviewGroups): PacketField[] {
  return groups.needsReview.filter(
    (field) =>
      field.fieldKey !== APPLY_CONFIRMED_FIELD_KEY &&
      field.value === null &&
      !groups.needsInput.includes(field),
  );
}

/** Apply needs every empty direct-action field filled and every explicit review item confirmed. */
export function canApply(groups: ReviewGroups, acknowledged: ReadonlySet<string>): boolean {
  return (
    groups.needsInput.length === 0 &&
    unconfirmableFields(groups).length === 0 &&
    explicitReviewFields(groups).every((field) => acknowledged.has(field.fieldKey))
  );
}

/** "1 answer still needs your input." or "16 answers still need your input." */
export function needsInputCopy(count: number): string {
  return count === 1
    ? "1 answer still needs your input."
    : `${count} answers still need your input.`;
}

/** Why Apply is not available yet, in fixed value-free copy. */
export function applyBlockers(groups: ReviewGroups, acknowledged: ReadonlySet<string>): string[] {
  const blockers: string[] = [];
  if (groups.needsInput.length > 0) {
    blockers.push(needsInputCopy(groups.needsInput.length));
  }
  if (unconfirmableFields(groups).length > 0) {
    blockers.push(
      "Some answers cannot be confirmed yet. Update your saved answers, then try again.",
    );
  }
  const unacknowledged = explicitReviewFields(groups).filter(
    (field) => !acknowledged.has(field.fieldKey),
  );
  if (unacknowledged.length > 0) {
    blockers.push(
      unacknowledged.length === 1
        ? "1 answer still needs your check."
        : `${unacknowledged.length} answers still need your check.`,
    );
  }
  return blockers;
}

/**
 * The acknowledgement the server requires for every reviewable field: the candidate's explicit
 * confirmations plus the resume binding the Apply action confirms. Sorted for a stable request.
 */
export function acknowledgementsForApply(
  groups: ReviewGroups,
  acknowledged: ReadonlySet<string>,
): string[] {
  return groups.needsReview
    .map((field) => field.fieldKey)
    .filter((key) => key === APPLY_CONFIRMED_FIELD_KEY || acknowledged.has(key))
    .sort();
}

/** Fixed, value-free explanations for why a field is shown for review. */
export const REASON_COPY: Record<PacketField["reasons"][number], string> = {
  restricted_answer: "Sensitive answer. It is shown every time. Check it for this application.",
  explicit_each_time: "This answer is confirmed for each application.",
  never_infer: "We never fill this from anything but your own answer.",
  unsupported_value: "We could not support this value from your confirmed profile.",
  unconfirmed_source: "This came from something you have not confirmed yet.",
  low_confidence: "We are not confident about this value.",
  generated_content: "Drafted for you. Read it carefully before applying.",
  unknown_field: "We do not recognize this question.",
  direct_user_action: "You must complete this yourself.",
};

export function formatFieldValue(value: PacketField["value"]): string {
  if (value === null) return "";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) return value.join(", ");
  return String(value);
}

export interface HistoryLine {
  /** From 1, in the candidate's order. */
  index: number;
  /** The entry's main words: "Title, Company" or "School". */
  heading: string;
  /** The rest: location, degree and field of study, dates. Empty parts are left out. */
  details: string[];
}

const HISTORY = /^history\.(work|education)\.([1-9][0-9]?)\.([a-z_]+)$/u;

/**
 * The saved work history and education the packet carries (ADR-063 amendment 2026-12-14), one line
 * per job or school, in the candidate's order, for the review screen. The application uses these
 * as they were when the packet was prepared.
 */
export function historyLines(application: Application): {
  work: HistoryLine[];
  education: HistoryLine[];
} {
  const entries = {
    work: new Map<number, Map<string, string>>(),
    education: new Map<number, Map<string, string>>(),
  };
  for (const field of application.currentPacket?.fields ?? []) {
    const match = HISTORY.exec(field.fieldKey);
    if (!match || typeof field.value !== "string" || !field.value.trim()) continue;
    const section = entries[match[1] as "work" | "education"];
    const index = Number(match[2]);
    const details = section.get(index) ?? new Map<string, string>();
    details.set(match[3] as string, field.value.trim());
    section.set(index, details);
  }
  const dates = (details: Map<string, string>, current: string) => {
    const start = details.get("start_date");
    const end = details.get("end_date");
    if (!start && !end) return [];
    return [`${start ?? "?"} to ${end ?? current}`];
  };
  const lines = (
    section: Map<number, Map<string, string>>,
    line: (details: Map<string, string>) => Omit<HistoryLine, "index">,
  ) =>
    [...section.entries()]
      .sort(([a], [b]) => a - b)
      .map(([index, details]) => ({ index, ...line(details) }));
  return {
    work: lines(entries.work, (details) => ({
      heading: [details.get("title"), details.get("company")].filter(Boolean).join(", "),
      details: [
        ...(details.get("location") ? [details.get("location") as string] : []),
        ...dates(details, "present"),
        details.get("description") ? "role description included" : "no role description",
      ],
    })),
    education: lines(entries.education, (details) => ({
      heading: details.get("school") ?? "",
      details: [
        ...[details.get("degree"), details.get("field")].filter((part): part is string =>
          Boolean(part),
        ),
        ...dates(details, "?"),
      ],
    })),
  };
}
