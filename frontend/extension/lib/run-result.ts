/**
 * What a fill left to the candidate and what they should check, one line for each thing. Built from
 * the note codes of the page run. A code carries no page text and no value, and one that is not
 * known says nothing.
 */
export interface ResultLine {
  /** `left`: the candidate does it. `check`: it is done, and they look at it before submitting. */
  kind: "left" | "check";
  /** What it is about, in a few words. */
  text: string;
  /** The answer that was given, shown beside it. */
  answer?: string;
  /** Why it is listed and what helps, shown when it is asked for. */
  reason?: string;
  /** Saved in the Profile, it would be filled the next time. */
  profile?: true;
  /** Says what the list is about, so it is not one of its entries. */
  intro?: true;
}

export interface RunNotes {
  lines: ResultLine[];
  /** For support only: where the run stopped. Never shown among the results. */
  codes: string[];
  /** The run ended before the end of the application. */
  partly: boolean;
}

const NOTE_FIELDS: Readonly<Record<string, string>> = {
  "education.school": "School",
  "education.degree": "Degree",
  "education.field": "Discipline",
  "authorization.us_authorized": "Work authorization",
  "job.salary_expectation": "Salary",
};

const FILES: Readonly<Record<string, string>> = {
  "documents.resume": "Resume",
  "documents.cover_letter": "Cover letter",
};

/** The pages of an application of several pages (ADR-063), by the code a note names them with. */
const PAGE_NAMES: Readonly<Record<string, string>> = {
  autofill: "the resume page",
  my_information: "My Information",
  my_experience: "My Experience",
  application_questions: "Application Questions",
  my_availability: "My Availability",
  voluntary_disclosures: "Voluntary Disclosures",
  self_identify: "Self Identify",
  sign_in: "the sign-in page",
  website: "this page",
  other: "a page ApplyDash does not fill",
};

/** Answers the fill gave from the owner's standing instruction, for the candidate to check. */
const ASSUMED: Readonly<Record<string, { text: string; answer: string; reason: string }>> = {
  "workday.previous_worker": {
    text: "Worked here before",
    answer: "No",
    reason: "Change it on the page if that is wrong.",
  },
  "workday.source": {
    text: "How you heard about us",
    answer: "Other (applydash.ai)",
    reason: "Change it if you prefer another answer.",
  },
  "workday.source_job_alert": {
    text: "How you heard about us",
    answer: "Workday, Job Alert",
    reason: "Change it if you prefer another answer.",
  },
  "workday.source_workday": {
    text: "How you heard about us",
    answer: "Workday",
    reason: "The list had no Other. Change it if you prefer another answer.",
  },
  "workday.phone_code": {
    text: "Phone country code",
    answer: "From your address",
    reason: "It was set from the country of your address.",
  },
};

const HISTORY_SECTIONS: Readonly<
  Record<string, { name: string; entry: string; one: string; many: string }>
> = {
  work: { name: "Work experience", entry: "Job", one: "job", many: "jobs" },
  education: { name: "Education", entry: "School", one: "school", many: "schools" },
};

const HISTORY_DETAILS: Readonly<Record<string, string>> = {
  title: "title",
  company: "company",
  location: "location",
  start_date: "start date",
  end_date: "end date",
  description: "description",
  current: "I currently work here",
  school: "school",
  degree: "degree",
  field: "field of study",
};

/** Why an answer was left, in words. */
const LEFT_WHY: Readonly<Record<string, string>> = {
  input: "Its search box could not be used.",
  open: "Its list did not open or showed no results.",
  options: "Its list showed no options.",
  match: "Its list did not have your saved answer.",
  several: "Its list had more than one match.",
  take: "The page did not keep the choice.",
  day: "The page asks for an exact day, and your Profile keeps only the month and year.",
};

const own = <T>(table: Readonly<Record<string, T>>, key: string): T | undefined =>
  Object.hasOwn(table, key) ? table[key] : undefined;
type Extra = Omit<ResultLine, "kind" | "text">;
const left = (text: string, reason?: string, extra: Extra = {}): ResultLine => ({
  kind: "left",
  text,
  ...(reason ? { reason } : {}),
  ...extra,
});
const check = (text: string, reason?: string, extra: Extra = {}): ResultLine => ({
  ...left(text, reason, extra),
  kind: "check",
});
const SAVED_NEXT_TIME: Extra = { profile: true };

/** A `history:<section>:<what>[:<count>]` note in words (ADR-063 amendment 2026-12-14). */
export function historyNote(note: string): ResultLine[] {
  const [, part = "", what = "", count = "", details = ""] = note.split(":");
  if (part === "error")
    return [check("Work experience and education", "Filling stopped while they were being added.")];
  const section = own(HISTORY_SECTIONS, part);
  if (!section) return [];
  const n = /^[0-9]{1,3}$/u.test(count) ? Number(count) : 0;
  if (what === "added" && n)
    return [
      check(section.name, "Added from your Profile.", {
        answer: `${n} ${n === 1 ? section.one : section.many} added`,
      }),
    ];
  // Said entry by entry by the "missed" notes.
  if (what === "left") return [];
  if (what === "missed" && n)
    // A detail may carry why it was left: "school-match".
    return details.split(".").flatMap((detail) => {
      const [key = "", why = ""] = detail.split("-");
      const name = own(HISTORY_DETAILS, key);
      if (!name) return [];
      const reason = own(LEFT_WHY, why) ?? "ApplyDash could not write it on the page.";
      return [
        left(
          `${section.entry} ${n}: ${name}`,
          key === "degree" && why === "match"
            ? `${reason} If the list names specific degrees, such as Bachelor of Science, choose yours in your Profile and prepare the application again.`
            : reason,
          key === "degree" && why === "match" ? SAVED_NEXT_TIME : {},
        ),
      ];
    });
  if (what === "present")
    return [
      check(
        `${section.name}: the page already had entries`,
        "Only the ones that match your Profile were completed, and none were added.",
      ),
    ];
  if (what === "undescribed" && n)
    return [
      left(
        `${section.entry} ${n}: description`,
        "This application has no description for this job.",
        SAVED_NEXT_TIME,
      ),
    ];
  if (what === "unlocated" && n)
    return [
      left(
        `${section.entry} ${n}: location`,
        "This application has no location for this job.",
        SAVED_NEXT_TIME,
      ),
    ];
  if (what === "section")
    return [
      left(
        `${section.name}: add your entries yourself`,
        "ApplyDash did not find this section on the page.",
      ),
    ];
  if (what === "add")
    return [
      left(`${section.name}: add the rest yourself`, "ApplyDash could not add another entry."),
    ];
  return [];
}

function noteLines(note: string): ResultLine[] {
  const [kind, rest = "", count = ""] = note.split(":");
  const page = own(PAGE_NAMES, rest);
  const field = own(NOTE_FIELDS, rest);
  const file = own(FILES, rest);
  switch (kind) {
    case "review":
      return [
        left(
          "Read every page on Review, then submit it yourself",
          "ApplyDash went through the pages and stopped there.",
        ),
      ];
    case "waits":
      return page && /^[0-9]{1,3}$/u.test(count)
        ? [
            {
              ...left(
                `Stopped on ${page}: ${count} required question${count === "1" ? " has" : "s have"} no answer. Answer ${count === "1" ? "it" : "them"}, then continue on the page yourself.`,
              ),
              intro: true,
            },
          ]
        : [];
    case "blocked":
      return page
        ? [
            left(
              `Stopped on ${page}: fix what the page asks for, then continue yourself`,
              "The page did not move on. Check the messages on it.",
            ),
          ]
        : [];
    case "manual":
      return page
        ? [
            left(
              `Stopped on ${page}: check it, then continue yourself`,
              "ApplyDash did not press the button of that page.",
            ),
          ]
        : [];
    case "skipped":
      return page
        ? [
            check(
              `${page}: not filled by ApplyDash`,
              "Go back to that page and check it before you submit.",
            ),
          ]
        : [];
    case "halt":
      return [
        check("Fields ApplyDash did not reach", "Filling stopped part-way on a page of the form."),
      ];
    case "drafted":
      return /^[0-9]{1,2}$/u.test(rest)
        ? [
            check(
              `AI wrote ${rest} text answer${rest === "1" ? "" : "s"}: read ${rest === "1" ? "it" : "them"} first`,
              "Written from your Profile.",
            ),
          ]
        : [];
    case "own_details":
      return [
        check("Your name or today's date", "ApplyDash filled it in where the form asked for it."),
      ];
    case "step_left":
      return [left("One page ApplyDash could not read", "Fill it in on the page yourself.")];
    case "history":
      return historyNote(note);
    case "assumed": {
      const assumed = own(ASSUMED, rest);
      return assumed ? [check(assumed.text, assumed.reason, { answer: assumed.answer })] : [];
    }
    case "other":
      return field
        ? [check(field, "The list did not have your saved answer.", { answer: "Other" })]
        : [];
    case "empty":
      return field ? [left(field, "Your Profile has no answer for it.", SAVED_NEXT_TIME)] : [];
    case "near":
      return field
        ? [check(field, "None of the ranges held your salary.", { answer: "The closest range" })]
        : [];
    case "check":
      return field
        ? [
            left(
              field,
              "The question names another country, and your United States answer does not settle it.",
            ),
          ]
        : file
          ? [
              check(
                `${file}: check that it is attached once`,
                "ApplyDash could not confirm it on the page.",
              ),
            ]
          : [];
    case "kept":
      return file
        ? [
            check(
              `${file}: the page kept the file it had`,
              "The ApplyDash one was not added. To use it, delete the other file on the page, then fill again.",
            ),
          ]
        : [];
    case "several":
      return file
        ? [
            left(
              `${file}: keep one file, delete the others`,
              "The page has more than one file there, or an old one ApplyDash could not remove.",
            ),
          ]
        : [];
    case "unplaced":
      return file
        ? [
            left(
              `${file}: not attached`,
              "The page has no single upload place for it. Attach it yourself if the page asks for one.",
            ),
          ]
        : [];
    case "needs":
      return /^[0-9]{1,3}$/u.test(rest)
        ? [
            {
              ...left(
                `${rest} required question${rest === "1" ? "" : "s"} still need${rest === "1" ? "s" : ""} you.`,
              ),
              intro: true,
            },
          ]
        : [];
    default:
      return [];
  }
}

/** Every note the page run reported, in words. */
export function readNotes(value: unknown): RunNotes {
  const notes = Array.isArray(value)
    ? value.filter((note): note is string => typeof note === "string")
    : [];
  return {
    lines: notes.flatMap(noteLines),
    codes: notes.flatMap((note) => (/^halt:./u.test(note) ? [`halted at: ${note.slice(5)}`] : [])),
    partly: notes.some((note) => /^(?:waits|blocked|manual|halt)(?::|$)/u.test(note)),
  };
}

/** Nothing on an unknown website is known to confirm an application (ADR-071). */
export const afterSubmit = (notes: unknown) =>
  Array.isArray(notes) &&
  notes.some((note) => typeof note === "string" && /^[a-z]+:website(?::|$)/u.test(note))
    ? "ApplyDash cannot see on this site whether you submitted: if you do, say so on the ApplyDash website."
    : "If you submit it and the employer confirms it, ApplyDash records it.";

/**
 * Whether a run that could submit leaves it open if the application went out. Only a clear "not
 * submitted" counts as one: whatever cannot be told is unknown, and no submit is offered again.
 */
export function outcomeUnknown(response: unknown): boolean {
  const report = (response ?? {}) as Record<string, unknown>;
  if (report.ok === true && report.outcome === "confirmed") return false;
  if (report.outcome === "unknown" || report.submitPressed === true) return true;
  if (report.ok === true)
    return (
      report.submitPressed !== false &&
      report.result !== "precondition_failed" &&
      report.result !== "challenge_required"
    );
  // Refused with the step it stopped at, or before anything was sent to the page.
  return (
    report.outcome === "confirmed" ||
    (report.outcome === undefined && (typeof report.stage !== "string" || report.stage === ""))
  );
}
