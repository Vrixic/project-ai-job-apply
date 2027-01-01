import type postgres from "postgres";

/** The ways of working a job can offer, in the order they are always returned. */
export const OFFERED_WORK_MODES = ["remote", "hybrid", "on_site"] as const;
export type OfferedWorkMode = (typeof OFFERED_WORK_MODES)[number];

/*
 * PostgreSQL patterns (ADR-076), always matched against lower-cased text. \m and \M are word starts
 * and ends. Groups do not capture, except the one that holds the ways of working a pattern found.
 * A phrase has to say what the JOB offers. Anything doubtful adds nothing: a missing way of working
 * is a smaller mistake than an invented one.
 */
const QUALIFIER = `(?:(?:fully|entirely|completely|100%)[ -])?`;
// "Hybrid remote" is one way of working (hybrid), not two.
const MODE = String.raw`${QUALIFIER}(?:hybrid[ -]remote|remote[ -]hybrid|remote(?:ly)?|hybrid|on[ ‑–-]?site|in[ ‑–-](?:the[ -])?office|in[ ‑–-]person|office[ -]based)\M`;
const JOIN = String.raw`(?:\s*[,/|&]\s*(?:(?:and/or|or|and)\s+)?|\s+(?:and/or|or|and)\s+)`;
const LIST = String.raw`(?:(?:either|both)\s+)?(${MODE}(?:${JOIN}${MODE})*)(?!${JOIN}${MODE})`;
const LIST_OF_SEVERAL = String.raw`(?:(?:either|both)\s+)?(${MODE}(?:${JOIN}${MODE})+)(?!${JOIN}${MODE})`;

const ENDS = String.raw`\s*$|\s*[,:)\]|(*]|\s+[–—-]\s`;
const PLACE = String.raw`\s+(?:in|within|from|across)\M`;
const ARRANGEMENT = String.raw`(?:options?|arrangements?|schedules?|models?|basis|setup)\M`;
const JOB = String.raw`(?:role|position|job|opportunity|vacancy)\M`;
// What may follow the ways of working. "Remote teams", "hybrid cloud" and "on-site gym" do not pass.
const FOLLOWED = String.raw`(?=${ENDS}|${PLACE}|\s+(?:anywhere|based|with|but|or\s+(?:based|in|from|at))\M|\s+at\s+(?!times|first)|\s+only(?=${ENDS})|\s+${ARRANGEMENT}|\s+${JOB}|\s+work(?:ing)?\M(?=${ENDS}|${PLACE}|\s+${ARRANGEMENT}))`;
// An offer can be about a product too, so nothing may be added: "remote, on-site and cloud hosting".
const OFFER_ENDS = String.raw`(?=\s*$|\s*[()]|\s+[–—-]\s|${PLACE})`;
const WORK = String.raw`(?:\s+work(?:ing)?)?(?:\s+${ARRANGEMENT})?`;

const CLAUSE = String.raw`(?:^[^a-z0-9]*|[,:(]\s*|\s[–—-]\s+|\m(?:and|but|note|note that)\s+)`;
/** "This role can be remote or hybrid", "the position is on-site". */
const ABOUT_THE_JOB = String.raw`${CLAUSE}(?:this(?:\s+[a-z-]+){0,3}|the)\s+${JOB}\s+(?:is|can be|will be)(?:\s+(?:open to|offered|offered as|available|available as|available for|eligible for|performed|done|worked|based|an?)){0,2}\s+${LIST}${FOLLOWED}`;
/** "This is a hybrid role", "this is a full-time, remote or hybrid position". */
const THIS_IS = String.raw`${CLAUSE}this\s+is\s+an?\s+(?:(?:full-time|part-time|permanent|contract|salaried),?\s+){0,2}${LIST}(?:\s+(?:full-time|part-time|permanent|contract))?\s+${JOB}(?=${ENDS}|${PLACE}|\s+(?:based|with|at|for|open|reporting|that|where|which)\M)`;
/** "Workplace type: Hybrid", "Remote type: fully remote". */
const LABELLED = String.raw`^[^a-z0-9]*(?:(?:work|working|workplace|job|role|position)\s+(?:location type|types?|models?|modes?|arrangements?|settings?|styles?|policy|options?|setup|environment)|workplace|location type|flexible working|remote\s+(?:type|status|policy|options?))\s*(?::|\s[–—-]\s)\s*${LIST}${FOLLOWED}`;
/** "Location: Berlin, hybrid": only a location may name other words first. */
const LOCATED = String.raw`^[^a-z0-9]*(?:(?:work|working|job|role|position)\s+)?locations?\s*(?::|\s[–—-]\s)\s*(?:[^:]{0,80}?(?:[(,/|]\s*|\s[–—-]\s+|\s(?:or|and)\s+))??${LIST}${FOLLOWED}`;
/** "Open to remote, hybrid and in-office", "you can work remote or hybrid". */
const OFFERED = String.raw`\m(?:open to|offers?|offering|allows?|permits?|choice of|choose between|choose from|options? of|flexible|choose to work|(?:you|candidates)\s+(?:can|may)\s+work)\s+${LIST_OF_SEVERAL}${WORK}${OFFER_ENDS}`;
/** "We offer hybrid working": one way of working needs the word for work straight after it. */
const OFFERED_WORK = String.raw`\m(?:open to|offers?|offering|allows?(?:\s+for)?|permits?|option of|eligible for)\s+${LIST}\s+work(?:ing)?(?:\s+${ARRANGEMENT})?${OFFER_ENDS}`;
/** "Remote or hybrid work is available", "Hybrid possible", as a whole sentence. */
const AVAILABLE = String.raw`^[^a-z0-9]*${LIST}${WORK}\s+(?:(?:is|are)\s+)?(?:available|possible|an option|offered|permitted|allowed|welcome)${OFFER_ENDS}`;
/** A line that is nothing but a list: "Remote, hybrid or on-site". */
const WHOLE_LINE = `^[^a-z0-9]*${LIST_OF_SEVERAL}[^a-z0-9]*$`;

/** Offers that are about other people, products or services. */
const ABOUT_OTHERS = String.raw`\m(?:others?|some|experience|teams?|departments?|manag\w*|lead\w*|support\w*|tools?|products?|platforms?|software|services?|solutions?|deploy\w*|install\w*|deliver\w*|customers?|clients?|patients?|users?|employees|colleagues|workers|staff|events?|meetings?|interviews?|learn\w*|courses?|training|sessions?|class\w*|visits?)\M`;
/** "This role is not remote", "no remote or hybrid work", "we don't offer remote work". */
const DENIED_LIST = String.raw`(${MODE}(?:(?:${JOIN}|\s+nor\s+)${MODE})*)`;
const DENIED = String.raw`(?:\m(?:not|no|non|never|cannot|neither|nor|without)|n['’]t)(?:[\s-]+(?:be|an?|for|as|offer|allow|permit|support|open to|available|eligible for|offered|performed|done|worked|based|currently|considered|suitable for)){0,3}[\s-]+${DENIED_LIST}(?:${FOLLOWED}|(?=\s+nor\M))`;
/** "Remote work is not available", "hybrid isn't possible". */
const DENIED_AFTER = String.raw`\m${DENIED_LIST}${WORK}\s+(?:(?:(?:is|are|will)\s+(?:not|never)|(?:is|are|wo)n['’]t|cannot|can['’]t)\s+(?:be\s+)?(?:currently\s+)?(?:available|possible|an option|offered|permitted|allowed|supported|considered|accepted)|(?:is\s+|are\s+)?unavailable)\M`;

const REMOTE = "(?<!hybrid[ -])remote(?![ -]hybrid)";
const MENTIONS = String.raw`\m(?:remote|hybrid|on[ ‑–-]?site|in[ ‑–-](?:the[ -])?office|in[ ‑–-]person|office[ -]based)`;
const SENTENCE_END = String.raw`[\n\r.!;•]+`;
/** A sentence that denies, asks, sets a condition or speaks of another time proves nothing. */
const DOUBTFUL = String.raw`\?|n['’]t\M|\m(?:not|no|non|never|cannot|neither|nor|without|unable|unavailable|except|after|occasional\w*|sometimes|partly|partial\w*|if|whether|unless|until|when|once|while|during|temporar\w*|initially|previously|formerly|eventually|covid\w*|pandemic)\M`;
/** "Remote, with two days a week in the office" is not a remote job. */
const DAYS = String.raw`\m(?:\d|one|two|three|four|five)\+?\s+(?:to\s+\w+\s+)?(?:days?|x|times?)\M`;

const ANY_MODE = "(?:remote|hybrid|site|office|person)";
/** Each phrase with a cheap cue that it needs, because running every full pattern is slow. */
const PHRASES = [
  ["(?:role|position|job|opportunity|vacancy)\\s+(?:is|can|will)", ABOUT_THE_JOB],
  ["this\\s+is\\s+an?\\s", THIS_IS],
  [`(?::| [–—-] ).*${ANY_MODE}`, LABELLED],
  [`location.*${ANY_MODE}`, LOCATED],
  ["^.{0,80}$", WHOLE_LINE],
] as const;
const OFFERS = [
  [
    `(?:open to|offer|allow|permit|choice of|choose|options? of|flexible|work).*${ANY_MODE}.*${ANY_MODE}`,
    OFFERED,
  ],
  [`(?:open to|offer|allow|permit|option of|eligible for).*${ANY_MODE}\\s+work`, OFFERED_WORK],
  ["(?:available|possible|an option|offered|permitted|allowed|welcome)", AVAILABLE],
] as const;

// A title or a location counts a way of working only where it stands apart from the other words.
const APART_START = String.raw`(?:^|[([|,:/]|\s[–—-])\s*(?:(?:us|usa|uk|eu|emea|canada|europe)\s+)?`;
const APART_END = String.raw`(?=\s*$|\s*[)\]|(:;]|\s*[–—-]\s|\s+[–—-]|,(?!\s*(?:(?:and/or|or|and)\s+)?${MODE})|\s+(?:or|in|within|from|only|position|role|job|opportunity|us|usa|uk|eu|emea|canada|europe)\M)`;
const TITLE = `${APART_START}${LIST}${APART_END}`;
const LOCATION_START = String.raw`(?:^|[([|,:;/]|\s[–—-]|\m(?:or|and))\s*(?:(?:us|usa|uk|eu|emea|canada|europe)\s+)?`;
const LOCATION = `${LOCATION_START}${LIST}${APART_END}`;

/**
 * The single definition of the ways of working a posting offers, for both the filter and what is
 * shown: an SQL `text[]` in the fixed order, empty when the posting does not say. It reads the
 * employer's stored work mode, locations, title and description of the `jobs.canonical_jobs` row
 * aliased `job`. A denial in the description removes that mode, except the stored one. Reading a description is the costly part, so callers add this only when asked.
 */
export function offeredWorkModes(sql: postgres.TransactionSql) {
  const found = (phrases: readonly (readonly [string, string])[]) =>
    phrases.map(
      ([cue, phrase]) =>
        sql`CASE WHEN sentence.part ~ ${cue}::text THEN substring(sentence.part FROM ${phrase}::text) END, `,
    );
  return sql`(
    SELECT array_remove(ARRAY[
      CASE WHEN job.work_mode = 'remote' OR (
        bool_or(found.modes ~ ${REMOTE}::text AND NOT found.part_time)
        AND bool_or(found.denied ~ ${REMOTE}::text) IS NOT TRUE
      ) THEN 'remote' END,
      CASE WHEN job.work_mode = 'hybrid' OR (
        bool_or(found.modes ~ 'hybrid') AND bool_or(found.denied ~ 'hybrid') IS NOT TRUE
      ) THEN 'hybrid' END,
      CASE WHEN job.work_mode = 'on_site' OR (
        bool_or(found.modes ~ 'site|office|person' AND NOT found.part_time)
        AND bool_or(found.denied ~ 'site|office|person') IS NOT TRUE
      ) THEN 'on_site' END
    ], NULL)
    FROM (
      SELECT substring(place.part FROM ${LOCATION}::text) AS modes, NULL::text AS denied,
        false AS part_time
      FROM (
        SELECT lower(value) AS part FROM jsonb_array_elements_text(job.locations) AS value
      ) AS place
      WHERE place.part ~ ${MENTIONS}::text AND place.part !~ ${DOUBTFUL}::text
      UNION ALL
      SELECT substring(lower(job.title) FROM ${TITLE}::text), NULL, false
      WHERE lower(job.title) ~ ${MENTIONS}::text AND lower(job.title) !~ ${DOUBTFUL}::text
      UNION ALL
      SELECT
        CASE WHEN sentence.part !~ ${DOUBTFUL}::text THEN concat_ws(' | ', ${found(PHRASES)}
          CASE WHEN sentence.part !~ ${ABOUT_OTHERS}::text
            THEN concat_ws(' | ', ${found(OFFERS)} NULL) END) END,
        CASE WHEN sentence.part ~ ${DOUBTFUL}::text THEN concat_ws(' | ',
          substring(sentence.part FROM ${DENIED}::text),
          substring(sentence.part FROM ${DENIED_AFTER}::text)) END,
        sentence.part ~ ${DAYS}::text AND sentence.part !~ 'hybrid'
      FROM (
        SELECT btrim(split.part) AS part
        FROM regexp_split_to_table(
          CASE WHEN lower(job.description) ~ ${MENTIONS}::text THEN lower(job.description) END,
          ${SENTENCE_END}::text
        ) AS split(part)
        -- CASE keeps the order: LIKE drops most sentences at a small part of the cost of a pattern.
        WHERE CASE
          WHEN split.part LIKE ANY (ARRAY['%remote%', '%hybrid%', '%site%', '%office%', '%person%'])
          THEN length(split.part) <= 600 AND split.part ~ ${MENTIONS}::text
          ELSE false
        END
      ) AS sentence
    ) AS found
  )`;
}
