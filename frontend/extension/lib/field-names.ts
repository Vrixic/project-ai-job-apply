import { questionLabel } from "./question-labels";

/** The approved answers in the order application forms ask them, by the name a form gives them. */
const NAMES: readonly (readonly [key: string, name: string])[] = [
  ["identity.legal_name.first", "First name"],
  ["identity.legal_name.middle", "Middle name"],
  ["identity.legal_name.last", "Last name"],
  ["identity.preferred_name", "Preferred name"],
  ["identity.pronouns", "Pronouns"],
  ["contact.email", "Email"],
  ["contact.phone", "Phone"],
  ["contact.address.line1", "Address"],
  ["contact.address.city", "City"],
  ["contact.address.region", "State or region"],
  ["contact.address.postal_code", "Postal code"],
  ["contact.address.country", "Country"],
  ["links.linkedin", "LinkedIn"],
  ["links.portfolio", "Portfolio"],
  ["links.github", "GitHub"],
  ["links.website", "Website"],
  ["links.x", "X (Twitter)"],
  ["employment.current_company", "Current company"],
  ["employment.current_title", "Current job title"],
  ["employment.start_date", "Current job: start date"],
  ["employment.end_date", "Current job: end date"],
  ["employment.years_experience", "Years of experience"],
  ["history.work", "Job"],
  ["education.school", "School"],
  ["education.degree", "Degree"],
  ["education.field", "Field of study"],
  ["education.graduation_date", "Graduation date"],
  ["history.education", "School"],
  ["job.notice_period", "Notice period"],
  ["job.available_start_date", "Earliest start date"],
  ["job.salary_expectation", "Salary expectation"],
  ["job.relocation", "Willing to relocate"],
  ["job.remote_preference", "Remote or on site"],
  ["job.remote_willingness", "Open to remote work"],
  ["job.hybrid_willingness", "Open to hybrid work"],
  ["job.onsite_willingness", "Willing to work on site"],
  ["authorization.us_authorized", "Allowed to work in the United States"],
  ["authorization.sponsorship_required", "Needs visa sponsorship"],
  ["authorization.work_countries", "Countries you may work in"],
  ["authorization.citizenship", "Citizenship"],
  ["authorization.export_control", "Export control"],
  ["eligibility.age_18_or_over", "18 or older"],
  ["disclosure.non_compete", "Non-compete agreement"],
  ["disclosure.conflict_of_interest", "Conflict of interest"],
  ["disclosure.security_clearance", "Security clearance"],
  ["questions.why_company", "Why this company"],
  ["questions.relevant_experience", "Relevant experience"],
  ["demographic.gender", "Gender"],
  ["demographic.race_ethnicity", "Race or ethnicity"],
  ["demographic.hispanic_latino", "Hispanic or Latino"],
  ["demographic.veteran", "Veteran status"],
  ["demographic.disability", "Disability"],
  ["demographic.sexual_orientation", "Sexual orientation"],
  ["demographic.transgender", "Transgender"],
];
const PLACE = new Map(NAMES.map(([key, name], index) => [key, { name, index }]));
const ENTRY = /^(history\.(?:work|education))\.(\d{1,2})\.(.+)$/u;
const DETAILS = [
  "title",
  "company",
  "school",
  "degree",
  "field",
  "location",
  "start_date",
  "end_date",
  "description",
];

/** The last part of a key as words, for one that has no name here. */
const inWords = (key: string) => {
  const words = questionLabel((key.split(".").pop() ?? key).replace(/[_-]+/gu, " "));
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** The plain name of an answer, such as "First name" or "Job 1: title". */
export function fieldName(key: string): string {
  const entry = ENTRY.exec(key);
  if (!entry) return PLACE.get(key)?.name ?? inWords(key);
  const [, list = "", number = "", detail = ""] = entry;
  return `${PLACE.get(list)?.name} ${number}: ${inWords(detail).toLowerCase()}`;
}

/** The answers in the order a form asks them; one that is not known here stays at the end. */
export function inFormOrder<T extends { fieldKey: string }>(fields: readonly T[]): T[] {
  const order = ({ fieldKey }: T) => {
    const [, list = "", number = "0", detail = ""] = ENTRY.exec(fieldKey) ?? [];
    const place = PLACE.get(list || fieldKey)?.index ?? NAMES.length;
    const known = DETAILS.indexOf(detail);
    return place * 10_000 + Number(number) * 100 + (known < 0 ? 99 : known);
  };
  return [...fields].sort((a, b) => order(a) - order(b));
}
