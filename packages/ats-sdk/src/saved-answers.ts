import type { PacketValue } from "./plan.js";
import { PREFER_NOT_TO_SAY } from "./profile-questions.js";

/**
 * Questions an employer asks in one box that the candidate saved in parts, and the other ways a
 * form writes a saved choice. Everything here restates what the candidate saved; it adds no fact.
 * The derived keys exist only on the page: they are not in the packet or the platform's taxonomy.
 */

/** A searched list of places ("Austin, Texas, United States"). */
export const PLACE = "contact.address.place";
/** One text box for the city and the state. */
export const CITY_STATE = "contact.address.city_state";
/** The current employer and title or, with no current job, those of the latest one. */
export const LATEST_COMPANY = "employment.latest_company";
export const LATEST_TITLE = "employment.latest_title";

const COUNTRY = "contact.address.country";

const STATES =
  "AL Alabama|AK Alaska|AZ Arizona|AR Arkansas|CA California|CO Colorado|CT Connecticut|DE Delaware|DC District of Columbia|FL Florida|GA Georgia|HI Hawaii|ID Idaho|IL Illinois|IN Indiana|IA Iowa|KS Kansas|KY Kentucky|LA Louisiana|ME Maine|MD Maryland|MA Massachusetts|MI Michigan|MN Minnesota|MS Mississippi|MO Missouri|MT Montana|NE Nebraska|NV Nevada|NH New Hampshire|NJ New Jersey|NM New Mexico|NY New York|NC North Carolina|ND North Dakota|OH Ohio|OK Oklahoma|OR Oregon|PA Pennsylvania|RI Rhode Island|SC South Carolina|SD South Dakota|TN Tennessee|TX Texas|UT Utah|VT Vermont|VA Virginia|WA Washington|WV West Virginia|WI Wisconsin|WY Wyoming";
const STATE_BY_CODE = new Map(
  STATES.split("|").map((entry) => [entry.slice(0, 2), entry.slice(3)] as const),
);

/** Other names a form lists the very same country under. Never a part of it, never a neighbour. */
const COUNTRY_FORMS: Record<string, readonly string[]> = {
  AE: ["UAE", "U.A.E."],
  CZ: ["Czech Republic", "Czechia"],
  GB: ["UK", "U.K.", "Great Britain", "United Kingdom of Great Britain and Northern Ireland"],
  HK: ["Hong Kong", "Hong Kong SAR"],
  KR: ["South Korea", "Republic of Korea", "Korea, Republic of", "Korea, South"],
  NL: ["Netherlands", "The Netherlands"],
  RU: ["Russia", "Russian Federation"],
  TR: ["Turkey", "Türkiye"],
  TW: ["Taiwan"],
  US: ["USA", "U.S.", "U.S.A.", "United States of America"],
  VN: ["Vietnam", "Viet Nam"],
};

const same = (left: string, right: string) =>
  left.trim().toLowerCase() === right.trim().toLowerCase();

/** The saved country (a code such as "US", or a name typed before the list) and its other names. */
function country(saved: string): { code: string; names: string[] } {
  const text = saved.trim();
  let code = /^[A-Za-z]{2}$/u.test(text) ? text.toUpperCase() : "";
  if (code === "UK") code = "GB";
  const names = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });
  if (!code)
    code =
      Object.keys(COUNTRY_FORMS).find((entry) =>
        [names.of(entry) ?? "", ...(COUNTRY_FORMS[entry] ?? [])].some((form) => same(form, text)),
      ) ?? "";
  const name = code ? names.of(code) : undefined;
  if (!name) return { code: "", names: [text] };
  return { code, names: [name, code, ...(COUNTRY_FORMS[code] ?? [])] };
}

/** How forms word "I prefer not to say" on a voluntary question. */
const DECLINES = [
  "Decline To Self Identify",
  "Decline to self-identify",
  "I decline to self-identify",
  "I do not wish to self-identify",
  "I don't wish to self-identify",
  "I don't wish to answer",
  "I do not wish to answer",
  "I do not want to answer",
  "I don't want to answer",
  "I prefer not to answer",
  "Prefer not to answer",
  "Prefer not to say",
  "Prefer not to disclose",
  "Decline to answer",
];
const GENDERS: Record<string, readonly string[]> = {
  man: ["Male"],
  woman: ["Female"],
  "non-binary": ["Nonbinary", "Non binary"],
};

/**
 * The option labels a saved answer may be listed under, the saved words first. A fixed table: an
 * option outside it is never a nearest match, and stays with the candidate.
 */
export function listedForms(fieldKey: string, value: string): string[] {
  const text = value.trim();
  if (fieldKey === COUNTRY) return [...new Set([text, ...country(text).names])];
  if (!fieldKey.startsWith("demographic.")) return [value];
  if (same(text, PREFER_NOT_TO_SAY)) return [value, ...DECLINES];
  return fieldKey === "demographic.gender"
    ? [value, ...(GENDERS[text.toLowerCase()] ?? [])]
    : [value];
}

type Values = ReadonlyMap<string, PacketValue>;

const textOf = (values: Values, key: string) => {
  const entry = values.get(key);
  return entry && !entry.needsUserAction && typeof entry.value === "string"
    ? entry.value.trim()
    : "";
};

function address(values: Values, fieldKey: string): string | undefined {
  const city = textOf(values, "contact.address.city");
  const saved = textOf(values, COUNTRY);
  let region = textOf(values, "contact.address.region");
  if (!city || !region || !saved) return undefined;
  const { code, names } = country(saved);
  if (code === "US") region = STATE_BY_CODE.get(region.toUpperCase()) ?? region;
  // "City and state" is a question about a home in the United States.
  if (fieldKey === CITY_STATE) return code === "US" ? `${city}, ${region}` : undefined;
  return `${city}, ${region}, ${names[0]}`;
}

/**
 * One job answers both questions, so the title is never another employer's. A job with no end date
 * is the current one, as in the Profile; otherwise the one that ended last, if that is certain.
 */
function latestJob(values: Values, detail: "company" | "title"): string | undefined {
  const facts = {
    company: textOf(values, "employment.current_company"),
    title: textOf(values, "employment.current_title"),
  };
  if (facts.company || facts.title) return facts[detail] || undefined;
  const jobs: { company: string; title: string; end: string }[] = [];
  for (const key of values.keys()) {
    const number = /^history\.work\.(\d+)\.company$/u.exec(key)?.[1];
    if (!number) continue;
    const job = `history.work.${number}`;
    jobs[Number(number)] = {
      company: textOf(values, `${job}.company`),
      title: textOf(values, `${job}.title`),
      end: values.has(`${job}.end_date`) ? textOf(values, `${job}.end_date`) || "unclear" : "",
    };
  }
  const saved = jobs.filter(Boolean);
  const current = saved.find((job) => !job.end);
  if (current) return current[detail] || undefined;
  if (saved.some((job) => !/^\d{4}-\d{2}-\d{2}$/u.test(job.end))) return undefined;
  const last = saved
    .map((job) => job.end)
    .sort()
    .at(-1);
  const latest = saved.filter((job) => job.end === last);
  return latest.length === 1 ? latest[0]?.[detail] || undefined : undefined;
}

/** The answer to a derived key, or undefined when the saved parts do not settle it. */
export function derivedAnswer(fieldKey: string, values: Values): PacketValue | undefined {
  const value =
    fieldKey === PLACE || fieldKey === CITY_STATE
      ? address(values, fieldKey)
      : fieldKey === LATEST_COMPANY
        ? latestJob(values, "company")
        : fieldKey === LATEST_TITLE
          ? latestJob(values, "title")
          : undefined;
  return value ? { fieldKey, value, needsUserAction: false } : undefined;
}

export const isDerivedField = (fieldKey: string) =>
  [PLACE, CITY_STATE, LATEST_COMPANY, LATEST_TITLE].includes(fieldKey);
