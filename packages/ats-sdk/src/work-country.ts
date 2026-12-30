import type { FormField } from "./form-model.js";
import type { PacketValue } from "./plan.js";
import { parseCountryCodes } from "./profile-questions.js";

/**
 * Which country a work authorization or sponsorship question is about, and which saved answer, if
 * any, is true for it (ADR-062 amendment 2026-12-28). The candidate's two Yes/No answers are about
 * the United States only (ADR-010: never applied to a question that is not equivalent), so they
 * answer a question only when it names the United States, or names no country and the job is clearly
 * there. For any other country only the saved list of countries counts, and only where it settles
 * the question. Every doubt leaves the question to the candidate.
 */

const AUTHORIZED = "authorization.us_authorized";
const SPONSORSHIP = "authorization.sponsorship_required";
const COUNTRIES = "authorization.work_countries";
/** Added by the extension from the job itself, never by the candidate or the packet. */
export const JOB_LOCATIONS = "job.locations";

type Values = ReadonlyMap<string, PacketValue>;
/** Country codes; undefined when the text does not say clearly. */
type Countries = ReadonlySet<string> | undefined;

const ISO =
  "AD AE AF AG AI AL AM AO AR AT AU AW AZ BA BB BD BE BF BG BH BI BJ BM BN BO BR BS BT BW BY BZ CA CD CF CG CH CI CK CL CM CN CO CR CU CV CW CY CZ DE DJ DK DM DO DZ EC EE EG ER ES ET FI FJ FM FO FR GA GB GD GF GG GH GI GL GM GN GP GQ GR GT GW GY HK HN HR HT HU ID IE IL IM IN IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MG MH MK ML MM MN MO MQ MR MS MT MU MV MW MX MY MZ NA NC NE NG NI NL NO NP NR NZ OM PA PE PF PG PH PK PL PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SI SK SL SM SN SO SR SS ST SV SY SZ TC TD TG TH TJ TL TM TN TO TR TT TV TW TZ UA UG UY UZ VA VC VE VG VN VU WS YE ZA ZM ZW".split(
    " ",
  );

/** Names beside the standard English one. */
const OTHER_NAMES: Record<string, readonly string[]> = {
  AE: ["UAE", "U.A.E."],
  AU: ["New South Wales", "Queensland"],
  BA: ["Bosnia"],
  CA: [
    "Alberta",
    "British Columbia",
    "Manitoba",
    "New Brunswick",
    "Newfoundland",
    "Nova Scotia",
    "Ontario",
    "Prince Edward Island",
    "Quebec",
    "Saskatchewan",
  ],
  CD: ["Democratic Republic of the Congo", "DR Congo"],
  CG: ["Congo"],
  CI: ["Ivory Coast"],
  CZ: ["Czech Republic"],
  GB: [
    "UK",
    "U.K.",
    "Great Britain",
    "Britain",
    "England",
    "Scotland",
    "Wales",
    "Northern Ireland",
  ],
  HK: ["Hong Kong"],
  KR: ["Korea", "Republic of Korea"],
  MK: ["Macedonia"],
  MM: ["Myanmar", "Burma"],
  MO: ["Macau", "Macao"],
  NL: ["Holland", "The Netherlands"],
  PS: ["Palestine"],
  RU: ["Russian Federation"],
  TR: ["Turkey"],
  VN: ["Viet Nam"],
};

const US_STATES: Record<string, string> = {
  AL: "Alabama",
  AK: "Alaska",
  AZ: "Arizona",
  AR: "Arkansas",
  CA: "California",
  CO: "Colorado",
  CT: "Connecticut",
  DE: "Delaware",
  DC: "District of Columbia",
  FL: "Florida",
  // Also a country, so the word alone settles nothing.
  GA: "Georgia",
  HI: "Hawaii",
  ID: "Idaho",
  IL: "Illinois",
  IN: "Indiana",
  IA: "Iowa",
  KS: "Kansas",
  KY: "Kentucky",
  LA: "Louisiana",
  ME: "Maine",
  MD: "Maryland",
  MA: "Massachusetts",
  MI: "Michigan",
  MN: "Minnesota",
  MS: "Mississippi",
  MO: "Missouri",
  MT: "Montana",
  NE: "Nebraska",
  NV: "Nevada",
  NH: "New Hampshire",
  NJ: "New Jersey",
  NM: "New Mexico",
  NY: "New York",
  NC: "North Carolina",
  ND: "North Dakota",
  OH: "Ohio",
  OK: "Oklahoma",
  OR: "Oregon",
  PA: "Pennsylvania",
  RI: "Rhode Island",
  SC: "South Carolina",
  SD: "South Dakota",
  TN: "Tennessee",
  TX: "Texas",
  UT: "Utah",
  VT: "Vermont",
  VA: "Virginia",
  WA: "Washington",
  WV: "West Virginia",
  WI: "Wisconsin",
  WY: "Wyoming",
};

/** Cities a posting may name with no state, whose name is not a well-known place elsewhere. */
const US_CITIES =
  "San Francisco|SF Bay Area|Bay Area|Silicon Valley|New York City|NYC|Manhattan|Brooklyn|Los Angeles|San Diego|Sacramento|Oakland|Palo Alto|Mountain View|Menlo Park|Sunnyvale|Redwood City|San Mateo|Santa Monica|Irvine|Seattle|Bellevue|Chicago|Evanston|Naperville|Schaumburg|Boston|Austin|Dallas|Houston|San Antonio|Denver|Boulder|Atlanta|Alpharetta|Miami|Tampa|Orlando|Philadelphia|Pittsburgh|Phoenix|Scottsdale|Detroit|Ann Arbor|Minneapolis|Indianapolis|Nashville|Charlotte|Raleigh|Salt Lake City|Las Vegas|Baltimore|Milwaukee|Wilmington|Fort Wayne|Cincinnati|Cleveland|Kansas City|St\\. Louis";

/** Well-known cities elsewhere: never the United States without a state, or with their own code. */
const CITIES_ABROAD: Record<string, string> = {
  AE: "Dubai|Abu Dhabi",
  AR: "Buenos Aires|Cordoba|Rosario",
  AU: "Sydney|Melbourne|Brisbane|Perth",
  AZ: "Baku",
  BR: "Sao Paulo|Rio de Janeiro",
  CA: "Toronto|Vancouver|Montreal|Ottawa|Calgary|Edmonton|Waterloo|Winnipeg|Mississauga",
  CN: "Beijing|Shanghai|Shenzhen",
  CO: "Bogota|Medellin|Cali|Barranquilla",
  DE: "Berlin|Munich|Hamburg|Frankfurt|Cologne|Stuttgart|Dusseldorf|Leipzig",
  ES: "Madrid|Barcelona|Valencia",
  FR: "Paris|Lyon|Toulouse",
  GB: "London|Manchester|Edinburgh|Bristol|Birmingham|Cambridge|Oxford|Glasgow|Belfast",
  ID: "Jakarta|Bandung|Surabaya|Bali",
  IE: "Dublin|Cork|Galway",
  IL: "Tel Aviv|Haifa|Jerusalem|Herzliya|Ramat Gan|Petah Tikva|Netanya|Ra'anana",
  IN: "Bangalore|Bengaluru|Hyderabad|Pune|Mumbai|Chennai|Gurgaon|Gurugram|Noida|Delhi|Kolkata",
  JP: "Tokyo|Osaka",
  MA: "Casablanca|Rabat|Tangier|Marrakech",
  MT: "Valletta|Sliema|St\\.? Julian'?s",
  MX: "Mexico City|Guadalajara|Monterrey",
  NL: "Amsterdam|Rotterdam|Utrecht|Eindhoven",
  PA: "Panama City",
  PL: "Warsaw|Krakow|Wroclaw|Gdansk",
  PT: "Lisbon|Porto",
  RO: "Bucharest|Cluj",
  SE: "Stockholm|Gothenburg",
  SG: "Singapore",
  TN: "Tunis",
  CH: "Zurich|Geneva|Basel",
};

const REGIONS =
  /\b(?:EU|EEA|Europe(?:an)?|Schengen|DACH|Benelux|Nordics?|Scandinavian?|EMEA|APAC|LATAM|Asian?|Africa|Middle East|Caribbean|Commonwealth|(?:North|South|Latin|Central) American?|Americas)\b|\bE\.U\./iu;
const EVERYWHERE = /\b(?:anywhere|worldwide|globally|overseas|abroad)\b/iu;
/** Nationality words and visas of other countries: another country, but which one is not certain. */
const FOREIGN_WORDS =
  /\b(?:British|Canadian|Australian|Irish|German|French|Dutch|Spanish|Italian|Polish|Portuguese|Swiss|Austrian|Swedish|Danish|Norwegian|Finnish|Belgian|Mexican|Brazilian|Indian|Japanese|Chinese|Korean|Singaporean|Israeli|Blue Card|Skilled Worker|Tier 2|[Ss]ettled [Ss]tatus)\b/u;
/** Not where the job is: the candidate's own country, or everywhere but the one that is named. */
const EXCLUDES = /\b(?:outside|other than|except|non[- ]?U\.?S\b)/iu;
const OWN_COUNTRY =
  /\byour\s+(?:home\s+|own\s+|current\s+)?(?:country|location)\b|\bcountry\s+of\s+(?:residence|citizenship|origin)\b|\bwhere\s+you\s+(?:currently\s+|are\s+|now\s+)*(?:live|living|reside|residing|based|located)\b|\bin\s+which\s+you\s+(?:currently\s+|are\s+)*(?:live|living|reside|residing|based|located)\b/iu;
/** Visas and papers only the United States has. */
const US_PAPERS = /\bH-?1-?B\b|\bE-?Verify\b|\bUSCIS\b|\bForm I-9\b/u;

const UNITED_STATES =
  /\bUnited\s+States(?:\s+of\s+America)?\b|\bU\.\s?S\.?(?:\s?A\b\.?)?(?![\p{L}])|\bUSA\b|\bthe\s+us\b(?!\s+team)/giu;
/** In capitals only: "us" is also the employer. */
const US_CAPITALS = /\bUS\b/gu;

const plain = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/[’`]/gu, "'")
    .replace(/&/gu, " and ")
    .replace(/\s+/gu, " ")
    .trim();
const escapePattern = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
const words = (alternatives: string, flags = "giu") =>
  new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives})(?![\\p{L}\\p{N}])`, flags);

/** Every country name with its code, longest first, so "South Sudan" is not read as "Sudan". */
let names: { pattern: RegExp; codes: ReadonlyMap<string, string> } | undefined;
function countryNames() {
  if (names) return names;
  const standard = new Intl.DisplayNames(["en"], { type: "region" });
  const codes = new Map<string, string>();
  for (const code of ISO)
    for (const name of [standard.of(code) ?? "", ...(OTHER_NAMES[code] ?? [])]) {
      const key = plain(name).toLowerCase();
      if (key && key !== code.toLowerCase() && key !== "georgia") codes.set(key, code);
    }
  const pattern = words(
    [...codes.keys()]
      .sort((a, b) => b.length - a.length)
      .map(escapePattern)
      .join("|"),
  );
  names = { pattern, codes };
  return names;
}

// "Georgia" is left out: it may be the country.
const STATE_NAMES = words(
  Object.values(US_STATES)
    .filter((name) => name !== "Georgia")
    .concat("Washington,? D\\.?C\\.?")
    .sort((a, b) => b.length - a.length)
    .join("|"),
);
const CITY_NAMES = words(US_CITIES, "iu");
const ABROAD = Object.entries(CITIES_ABROAD).map(
  ([code, cities]) => [code, words(cities, "iu")] as const,
);

/** The countries a text names, and the text without those names. */
function namedCountries(text: string): { codes: Set<string>; rest: string; usPlace: boolean } {
  const codes = new Set<string>();
  let usPlace = false;
  // States first: "New Mexico" and "New Jersey" are not Mexico and Jersey.
  let rest = text.replace(STATE_NAMES, () => {
    usPlace = true;
    return " § ";
  });
  for (const pattern of [UNITED_STATES, US_CAPITALS])
    rest = rest.replace(pattern, () => {
      codes.add("US");
      return " § ";
    });
  const known = countryNames();
  rest = rest.replace(known.pattern, (name) => {
    const code = known.codes.get(name.toLowerCase());
    if (code) codes.add(code);
    return " § ";
  });
  return { codes, rest, usPlace };
}

/** The countries of one place of a posting: "San Francisco, CA", "Remote - US", "Berlin, Germany". */
function placeCountries(place: string): Countries | "no place" {
  const { codes, rest, usPlace } = namedCountries(place);
  if (REGIONS.test(rest)) return undefined;
  const abroad = ABROAD.filter(([, cities]) => cities.test(rest)).map(([code]) => code);
  const parts = place.split(",").map((part) => part.trim());
  const last = parts.at(-1) ?? "";
  const usCity = usPlace || CITY_NAMES.test(rest);
  // Two places in one line ("Austin, Ireland", "London, New York") are not one clear place.
  if (codes.size) return usCity && !codes.has("US") ? undefined : codes;
  if (usPlace) {
    const oneState =
      parts.length === 2 &&
      !/^(?:New York|Washington)$/iu.test(last) &&
      last.replace(STATE_NAMES, "") === "";
    return abroad.length && !oneState ? undefined : new Set(["US"]);
  }
  // "Austin, TX" or "Austin, TX 78701". Many state codes are also country codes (CA, DE, IN).
  const state = /^([A-Z]{2})(\s+\d{5}(?:-\d{4})?)?$/u.exec(last);
  if (state?.[1] && US_STATES[state[1]] && parts.length > 1) {
    const code = state[1];
    if (state[2]) return new Set(["US"]);
    if (abroad.includes(code) || (abroad.length && parts.length > 2)) return undefined;
    if (!ISO.includes(code) || usCity) return new Set(["US"]);
    // A code after a city and its region is a country's; so may be one after no city at all.
    if (parts.length > 2 || code === "DE" || code === "IN") return undefined;
    return /^(?:remote|hybrid|on-?site|office)$/iu.test(parts[0] ?? "")
      ? undefined
      : new Set(["US"]);
  }
  if (abroad.length) return undefined;
  if (usCity) return new Set(["US"]);
  return /^(?:\W|remote|hybrid|on-?site|in-?office|§)*$/iu.test(rest) ? "no place" : undefined;
}

/** Every country a job is in, or undefined when any of its places is not clear. */
export function jobCountries(locations: readonly string[]): Countries {
  const found = new Set<string>();
  for (const location of locations) {
    let known = false;
    for (const place of plain(location).split(/\s*(?:[;|/\n•]|\b(?:or|and)\b)\s*/u)) {
      if (!place) continue;
      const countries = placeCountries(place);
      if (countries === undefined) return undefined;
      if (countries === "no place") continue;
      known = true;
      for (const code of countries) found.add(code);
    }
    // "Remote" and nothing else may be anywhere.
    if (!known) return undefined;
  }
  return found.size ? found : undefined;
}

/** Words that follow "in" in a question without naming a place. */
const NOT_A_PLACE =
  /^(?:accordance|addition|any|area|city|compliance|countr(?:y|ies)|future|job|locations?|office|order|our|person|position|region|role|state|the|this|which|your)$/iu;

/**
 * The countries a question asks about. `named` is false when the question itself names none, so
 * they are the job's. Undefined: not clear, which leaves the question to the candidate.
 */
function questionCountries(
  field: Pick<FormField, "label" | "name" | "options">,
  locations: readonly string[],
): { codes: ReadonlySet<string>; named: boolean } | undefined {
  // Options such as "Yes, I can work in Germany" say what the question is about too.
  const text = plain([field.label || field.name, ...field.options].join(" . "));
  const { codes, rest, usPlace } = namedCountries(text);
  if (
    EXCLUDES.test(text) ||
    REGIONS.test(rest) ||
    FOREIGN_WORDS.test(rest) ||
    ABROAD.some(([, cities]) => cities.test(rest))
  )
    return undefined;
  if (codes.size) return { codes, named: true };
  if (usPlace || CITY_NAMES.test(rest)) return { codes: new Set(["US"]), named: true };
  if (OWN_COUNTRY.test(rest) || EVERYWHERE.test(rest)) return undefined;
  // A place this file does not know ("in Bavaria") is only fine when it is the job's own.
  const posted = locations.map((location) => plain(location).toLowerCase());
  for (const [, place = ""] of rest.matchAll(/\b[Ii]n(?:side)?\s+(?:the\s+)?(\p{Lu}[\p{L}'-]+)/gu))
    if (
      !NOT_A_PLACE.test(place) &&
      !posted.some((location) => location.includes(place.toLowerCase()))
    )
      return undefined;
  const job = jobCountries(locations);
  if (job) return { codes: job, named: false };
  return US_PAPERS.test(text) ? { codes: new Set(["US"]), named: true } : undefined;
}

const onlyUnitedStates = (codes: ReadonlySet<string>) => codes.size === 1 && codes.has("US");

function locationsOf(values: Values): readonly string[] {
  const value = values.get(JOB_LOCATIONS)?.value;
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

function yesNo(entry: PacketValue | undefined): boolean | undefined {
  if (!entry || entry.needsUserAction) return undefined;
  if (typeof entry.value === "boolean") return entry.value;
  const text = typeof entry.value === "string" ? entry.value.trim().toLowerCase() : "";
  return text === "yes" ? true : text === "no" ? false : undefined;
}

/** Wording the list of countries does not settle: the future, a kind of permit, a condition. */
const MORE_THAN_THE_LIST =
  /\b(?:not|unable|cannot|can't|don't|without|unless|if|future|indefinite\w*|permanent\w*|unrestricted|any\s+employer|status|type|kind|what|which|how|when|expir\w*|describe|explain)\b/iu;

/**
 * What the saved list of countries says. Being on the list settles that the candidate may work
 * there without sponsorship. Not being on it settles nothing: the candidate may not have listed it.
 */
function answerFromList(
  field: Pick<FormField, "label" | "name" | "type">,
  fieldKey: string,
  asked: { codes: ReadonlySet<string>; named: boolean },
  values: Values,
): boolean | undefined {
  const text = plain(field.label || field.name);
  if (!["radio", "select", "unknown"].includes(field.type)) return undefined;
  if (MORE_THAN_THE_LIST.test(asked.named ? text : text.replace(/\bin which\b/giu, "")))
    return undefined;
  const list = values.get(COUNTRIES);
  const allowed = new Set(
    list && !list.needsUserAction && typeof list.value === "string"
      ? parseCountryCodes(list.value)
      : [],
  );
  // The candidate's own United States answers come before the list for the United States.
  const authorized = yesNo(values.get(AUTHORIZED));
  const sponsorship = yesNo(values.get(SPONSORSHIP));
  if (fieldKey === AUTHORIZED ? authorized === true : sponsorship === false) allowed.add("US");
  if (authorized === false || (fieldKey === SPONSORSHIP && sponsorship !== false))
    allowed.delete("US");
  const may = (codes: ReadonlySet<string>) => [...codes].every((code) => allowed.has(code));
  let settled = may(asked.codes);
  if (!settled && asked.named && fieldKey === AUTHORIZED && /\bor\b/iu.test(text)) {
    // "The U.S. or Canada": the one the job is in decides.
    const job = /\band\b/iu.test(text) ? undefined : jobCountries(locationsOf(values));
    settled = job !== undefined && [...job].every((code) => asked.codes.has(code)) && may(job);
  }
  return settled ? fieldKey === AUTHORIZED : undefined;
}

export const isWorkCountryField = (fieldKey: string) =>
  fieldKey === AUTHORIZED || fieldKey === SPONSORSHIP;

/**
 * The saved answer to a work authorization or sponsorship question. `not_settled` when nothing the
 * candidate saved is certainly about the country it asks about.
 */
export function workCountryAnswer(
  field: FormField,
  fieldKey: string,
  values: Values,
): PacketValue | undefined | "not_settled" {
  const asked = questionCountries(field, locationsOf(values));
  if (!asked) return "not_settled";
  if (onlyUnitedStates(asked.codes)) return values.get(fieldKey);
  const value = answerFromList(field, fieldKey, asked, values);
  return value === undefined ? "not_settled" : { fieldKey, value, needsUserAction: false };
}

/**
 * The saved United States sponsorship answer, when it may be suggested for a job that is also posted
 * elsewhere (ADR-062 amendment 2026-12-30): the question names no country, and at least one of the
 * job's places is certainly in the United States. Only ever a suggestion the candidate confirms.
 */
export function unitedStatesAnswerMayApply(
  field: Pick<FormField, "label" | "options">,
  values: Values,
): boolean | undefined {
  const text = field.label.toLowerCase();
  if (!/\bsponsor\w*\b/u.test(text) || /\b(?:not|without|unless|type|kind|status)\b/u.test(text))
    return undefined;
  // As for a job in the United States alone: any other place or doubt in the wording leaves it.
  const asked = questionCountries({ ...field, name: "" }, ["United States"]);
  if (!asked || asked.named) return undefined;
  const places = locationsOf(values).flatMap((location) =>
    plain(location).split(/\s*(?:[;|/\n•]|\b(?:or|and)\b)\s*/u),
  );
  const certain = (place: string) => {
    const countries = place ? jobCountries([place]) : undefined;
    return countries !== undefined && onlyUnitedStates(countries);
  };
  const here = places.filter((place) => {
    if (certain(place)) return true;
    // Offices listed in one line: "Toronto, Atlanta, Chicago". Two parts are a list only when one of
    // them is a known city elsewhere; "Austin, Ireland" is not one.
    const parts = place.split(",").map((part) => part.trim());
    const list =
      parts.length > 2 ||
      (parts.length === 2 && parts.some((part) => ABROAD.some(([, cities]) => cities.test(part))));
    return list && parts.some(certain);
  });
  // A job in the United States alone is answered, not suggested.
  const everywhere = jobCountries(locationsOf(values));
  if (!here.length || (everywhere && onlyUnitedStates(everywhere))) return undefined;
  return yesNo(values.get(SPONSORSHIP));
}

/**
 * Whether AI may be asked for this question (ADR-061). It reads one saved statement: the list of
 * countries for work authorization, but the United States answer for sponsorship, or when there is
 * no list. That answer must not become a proposal for another country.
 */
export function mayAskAboutWorkCountry(
  field: Pick<FormField, "label" | "name" | "options">,
  fieldKey: string,
  values: Values,
): boolean {
  const asked = questionCountries(field, locationsOf(values));
  if (asked && onlyUnitedStates(asked.codes)) return true;
  const list = values.get(COUNTRIES);
  return fieldKey === AUTHORIZED && typeof list?.value === "string" && list.value.trim() !== "";
}
