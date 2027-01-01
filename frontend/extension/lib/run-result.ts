/**
 * What a fill left to the candidate and what they should check, one line for each thing. Built from
 * the note codes of the page run. A code carries no page text and no value, and one that is not
 * known says nothing.
 */
export interface ResultLine {
  /** `left`: the candidate does it. `check`: it is done, and they look at it before submitting. */
  kind: "left" | "check";
  text: string;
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

const UNPLACED_FILES: Readonly<Record<string, string>> = {
  "documents.resume": "resume",
  "documents.cover_letter": "cover letter",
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
const ASSUMED: Readonly<Record<string, string>> = {
  "workday.previous_worker":
    "Autofill answered No to having worked for this employer before: change it on the page if that is wrong.",
  "workday.source":
    "Autofill answered Other (applydash.ai) to how you heard about the job: change it if you prefer.",
  "workday.source_job_alert":
    "Autofill answered Workday, Job Alert to how you heard about the job: change it if you prefer.",
  "workday.source_workday":
    "The list had no Other, so Autofill answered Workday to how you heard about the job: change it if you prefer.",
  "workday.phone_code": "Autofill set the phone country code from your address country: check it.",
};

const HISTORY_SECTIONS: Readonly<Record<string, { name: string; one: string; many: string }>> = {
  work: { name: "Work Experience", one: "job", many: "jobs" },
  education: { name: "Education", one: "school", many: "schools" },
};

const HISTORY_DETAILS: Readonly<Record<string, string>> = {
  title: "Job Title",
  company: "Company",
  location: "Location",
  start_date: "From",
  end_date: "To",
  description: "Role Description",
  current: "I currently work here",
  school: "School or University",
  degree: "Degree",
  field: "Field of Study",
};

/** Why a list answer was left, in words. */
const LIST_LEFT: Readonly<Record<string, string>> = {
  input: "its search box could not be used",
  open: "its list did not open or showed no results",
  options: "its list showed no options",
  match: "its list did not have your saved answer",
  several: "its list had more than one match",
  take: "the page did not keep the choice",
};

const own = <T>(table: Readonly<Record<string, T>>, key: string): T | undefined =>
  Object.hasOwn(table, key) ? table[key] : undefined;
const left = (text: string): ResultLine => ({ kind: "left", text });
const check = (text: string): ResultLine => ({ kind: "check", text });

/** A `history:<section>:<what>[:<count>]` note in words (ADR-063 amendment 2026-12-14). */
export function historyNote(note: string): ResultLine[] {
  const [, part = "", what = "", count = "", details = ""] = note.split(":");
  if (part === "error")
    return [
      check("Autofill stopped while adding your work history or education: check those sections."),
    ];
  const section = own(HISTORY_SECTIONS, part);
  if (!section) return [];
  const n = /^[0-9]{1,3}$/u.test(count) ? Number(count) : 0;
  if (what === "added" && n)
    return [
      check(
        `Autofill added ${n} ${n === 1 ? section.one : section.many} to ${section.name} from your profile: check ${n === 1 ? "it" : "them"}.`,
      ),
    ];
  // Said entry by entry by the "missed" notes.
  if (what === "left") return [];
  if (what === "missed" && n) {
    // A list detail may carry why it was left: "school-match".
    const missed = details.split(".").map((detail) => detail.split("-"));
    const names = missed.flatMap(([key = "", why = ""]) => {
      const name = own(HISTORY_DETAILS, key);
      const reason = own(LIST_LEFT, why);
      return name ? [reason ? `${name} (${reason})` : name] : [];
    });
    if (!names.length) return [];
    const degree = missed.some(([key, why]) => key === "degree" && why === "match")
      ? " If the Degree list names specific degrees, such as Bachelor of Science, choose yours under Education in your ApplyDash profile and prepare the application again."
      : "";
    return [
      left(`${section.name} ${n}: Autofill left ${names.join(", ")} for you to fill.${degree}`),
    ];
  }
  if (what === "present")
    return [
      check(
        `${section.name} already had entries on the page, so Autofill only completed the ones that match your profile and added none.`,
      ),
    ];
  if (what === "undescribed" && n)
    return [
      left(
        `${section.name} ${n}: this application carries no Role Description for this job. Add Achievements to the job under Experience in your ApplyDash profile, then prepare the application again.`,
      ),
    ];
  if (what === "unlocated" && n)
    return [
      left(
        `${section.name} ${n}: this application carries no Location for this job. Add it to the job under Experience in your ApplyDash profile, then prepare the application again.`,
      ),
    ];
  if (what === "section")
    return [
      left(
        `Autofill did not find the ${section.name} section on the page: add your entries yourself.`,
      ),
    ];
  if (what === "add")
    return [
      left(`Autofill could not add another entry to ${section.name}: add the rest yourself.`),
    ];
  return [];
}

function noteLines(note: string): ResultLine[] {
  const [kind, rest = "", count = ""] = note.split(":");
  const page = own(PAGE_NAMES, rest);
  const field = own(NOTE_FIELDS, rest);
  const file = own(UNPLACED_FILES, rest);
  switch (kind) {
    case "review":
      return [
        left(
          "Autofill went through the pages and stopped on Review. Read every page there and submit it yourself.",
        ),
      ];
    case "waits":
      return page && /^[0-9]{1,3}$/u.test(count)
        ? [
            {
              ...left(
                `Autofill stopped on ${page}: ${count} required question${count === "1" ? " has" : "s have"} no answer. Answer ${count === "1" ? "it" : "them"} and continue on the page yourself.`,
              ),
              intro: true,
            },
          ]
        : [];
    case "blocked":
      return page
        ? [
            left(
              `Autofill stopped on ${page}: the page did not move on. Check the messages on the page, fix what it asks for and continue yourself.`,
            ),
          ]
        : [];
    case "manual":
      return page
        ? [
            left(
              `Autofill stopped on ${page} and did not press its button. Check the page and continue yourself.`,
            ),
          ]
        : [];
    case "skipped":
      return page
        ? [check(`${page} was not filled by ApplyDash: go back and check it before you submit.`)]
        : [];
    case "halt":
      return [check("Autofill stopped part-way on a page: check the fields it did not fill.")];
    case "drafted":
      return /^[0-9]{1,2}$/u.test(rest)
        ? [
            check(
              `AI wrote ${rest} text answer${rest === "1" ? "" : "s"} from your profile: read ${rest === "1" ? "it" : "them"} before you submit.`,
            ),
          ]
        : [];
    case "own_details":
      return [check("Your name or today's date was filled in where the form asked: check it.")];
    case "step_left":
      return [left("One page could not be read and was left to you.")];
    case "history":
      return historyNote(note);
    case "assumed": {
      const assumed = own(ASSUMED, rest);
      return assumed ? [check(assumed)] : [];
    }
    case "other":
      return field
        ? [check(`${field} was not in the board's list, so Other was chosen: check it.`)]
        : [];
    case "empty":
      return field ? [left(`${field} has no saved value: add it in your ApplyDash profile.`)] : [];
    case "near":
      return field
        ? [
            check(
              `${field}: none of the ranges held your salary, so the closest one was chosen: check it.`,
            ),
          ]
        : [];
    case "check":
      return field
        ? [
            left(
              `${field}: your United States answer does not settle a question that names another country, so it is left to you.`,
            ),
          ]
        : file
          ? [
              check(
                `Autofill could not confirm your ${file} on the page: check that it is attached once.`,
              ),
            ]
          : [];
    case "kept":
      return file
        ? [
            check(
              `The page already had a file where your ${file} goes, so Autofill kept it and did not add another. To use the ApplyDash one, delete that file on the page and run Autofill again.`,
            ),
          ]
        : [];
    case "several":
      return file
        ? [
            left(
              `The page has more than one file, or an old one Autofill could not remove, where your ${file} goes: keep one and delete the others.`,
            ),
          ]
        : [];
    case "unplaced":
      return file
        ? [
            left(
              `Your ${file} was not attached: the employer page has no single upload place for it. Attach it yourself if the page asks for one.`,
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
