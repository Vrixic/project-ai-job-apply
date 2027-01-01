import { createHash } from "node:crypto";
import type postgres from "postgres";
import { groundedJobSkills, type JobSkill } from "../job-skills.js";

/**
 * Skills read from published postings (ADR-075). They are read only after the posting is published,
 * so they can never affect whether a job is accepted, and they live beside the employer's own text.
 */

/** The model is asked at most this many times for one posting; then the job stays without skills. */
export const JOB_SKILLS_ATTEMPTS = 3;
/** Wait after the first and later attempts. Also the time a crashed run keeps its claim. */
const RETRY_DELAY_MILLISECONDS = [10 * 60_000, 6 * 60 * 60_000] as const;
const MAXIMUM_QUEUED_PER_COMMAND = 200;

/** The public posting's own words, and nothing about who shared it. */
export interface JobSkillsPosting {
  title: string;
  description: string;
}

export interface JobSkillsAnswer {
  skills: readonly JobSkill[];
  model: string;
  promptVersion: string;
}

export interface JobSkillsReaderPort {
  read(posting: JobSkillsPosting): Promise<JobSkillsAnswer>;
}

export interface JobSkillsPass {
  /** Postings with at least one skill stored. */
  read: number;
  /** Postings that name no skills. */
  none: number;
  /** Skills the model gave that are not written in the posting. They are never stored. */
  dropped: number;
  /** No usable answer; asked again later. */
  retried: number;
  /** Left without skills after every attempt failed. */
  gaveUp: number;
}

export interface JobSkillsSnapshot {
  schemaVersion: 1;
  /** Postings people can find whose current text has not been read for skills with the current question. */
  missing: number;
  /** Names exactly those postings. Queue refuses any other set. */
  fingerprint: string;
}

interface ClaimedPosting extends JobSkillsPosting {
  id: string;
  descriptionHash: string | null;
  attempts: number;
}

/** Inside the publication transaction: asks for skills when this text has not been read yet. */
export async function queueJobSkills(
  transaction: postgres.TransactionSql,
  jobId: string,
  now: Date,
): Promise<void> {
  await transaction`
    UPDATE jobs.canonical_jobs
    SET skills_due_at = ${now.toISOString()}, skills_attempts = 0
    WHERE id = ${jobId} AND skills_due_at IS NULL
      AND (skills IS NULL OR skills_record ->> 'descriptionHash' IS DISTINCT FROM description_hash)
  `;
}

export class PostgresJobSkillsStore {
  /** `promptVersion` is the question asked today: a posting read with another one can be read again. */
  constructor(
    private readonly client: postgres.Sql,
    private readonly promptVersion: string,
  ) {}

  /** Counts the attempt before the model is asked, so a crash cannot make attempts unlimited. */
  async claim(now: Date): Promise<ClaimedPosting | null> {
    const at = now.toISOString();
    const [first, later] = RETRY_DELAY_MILLISECONDS.map((delay) =>
      new Date(now.getTime() + delay).toISOString(),
    ) as [string, string];
    const [row] = await this.client<ClaimedPosting[]>`
      UPDATE jobs.canonical_jobs AS job
      SET skills_attempts = LEAST(job.skills_attempts + 1, ${JOB_SKILLS_ATTEMPTS + 1}),
        skills_due_at = CASE WHEN job.skills_attempts = 0
          THEN ${first}::timestamptz ELSE ${later}::timestamptz END
      WHERE job.id = (
        SELECT id FROM jobs.canonical_jobs
        WHERE skills_due_at <= ${at}::timestamptz
          AND status = 'active' AND delisted_at IS NULL AND expires_at > ${at}::timestamptz
          AND btrim(description) <> ''
        ORDER BY skills_due_at, id LIMIT 1
        FOR UPDATE SKIP LOCKED
      )
      RETURNING job.id, job.title, job.description, job.description_hash AS "descriptionHash",
        job.skills_attempts AS attempts
    `;
    return row ?? null;
  }

  /**
   * The last check before skills are stored: only words the posting itself holds get past it. An
   * answer about a text that changed meanwhile is ignored. Without an answer the job leaves the queue.
   */
  async settle(
    claimed: ClaimedPosting,
    answer: JobSkillsAnswer | null,
    now: Date,
  ): Promise<JobSkill[]> {
    const skills = answer ? groundedJobSkills(answer.skills, claimed.description) : [];
    const record = answer
      ? {
          model: answer.model,
          promptVersion: answer.promptVersion,
          descriptionHash: claimed.descriptionHash,
          readAt: now.toISOString(),
        }
      : null;
    await this.client`
      UPDATE jobs.canonical_jobs
      SET skills_due_at = NULL
        ${
          record
            ? this.client`, skills = ${this.client.json(skills as unknown as postgres.JSONValue)},
                skills_record = ${this.client.json(record)}`
            : this.client``
        }
      WHERE id = ${claimed.id} AND skills_attempts = ${claimed.attempts}
        AND skills_due_at IS NOT NULL
        AND description_hash IS NOT DISTINCT FROM ${claimed.descriptionHash}
    `;
    return skills;
  }

  /** Operator only. Counts what a queue command would do, without changing anything. */
  async inspect(now: Date): Promise<JobSkillsSnapshot> {
    return snapshot(await missing(this.client, this.promptVersion, now));
  }

  /**
   * Operator only. Queues exactly the inspected postings, at most 200 at a time. Safe to repeat: a
   * posting whose current text was read with the current question, or that waits in the queue, is never picked.
   */
  async queueMissing(expectedFingerprint: string, now: Date): Promise<{ queued: number }> {
    if (!/^[a-f0-9]{64}$/u.test(expectedFingerprint)) throw new Error("JobSkillsQueueRejected");
    return this.client.begin(async (transaction) => {
      const ids = await missing(transaction, this.promptVersion, now);
      if (snapshot(ids).fingerprint !== expectedFingerprint)
        throw new Error("JobSkillsQueueSnapshotChanged");
      if (ids.length === 0) return { queued: 0 };
      const queued = await transaction`
        UPDATE jobs.canonical_jobs
        SET skills_due_at = ${now.toISOString()}, skills_attempts = 0
        WHERE id = ANY(${transaction.array(ids)}::uuid[])
      `;
      return { queued: queued.count };
    });
  }
}

async function missing(
  client: postgres.Sql | postgres.TransactionSql,
  promptVersion: string,
  now: Date,
): Promise<string[]> {
  const rows = await client<{ id: string }[]>`
    SELECT id FROM jobs.canonical_jobs
    WHERE skills_due_at IS NULL
      AND (skills IS NULL OR skills_record ->> 'descriptionHash' IS DISTINCT FROM description_hash
        OR skills_record ->> 'promptVersion' IS DISTINCT FROM ${promptVersion})
      AND status = 'active' AND delisted_at IS NULL
      AND expires_at > ${now.toISOString()}::timestamptz AND btrim(description) <> ''
    ORDER BY id LIMIT ${MAXIMUM_QUEUED_PER_COMMAND}
  `;
  return rows.map((row) => row.id);
}

function snapshot(ids: readonly string[]): JobSkillsSnapshot {
  return {
    schemaVersion: 1,
    missing: ids.length,
    fingerprint: createHash("sha256")
      .update("job-skills-queue-v1\n")
      .update(ids.join("\n"))
      .digest("hex"),
  };
}

/**
 * One bounded pass over postings waiting for skills. Sequential. `mayContinue` is asked before every
 * posting, so a host with little time left stops between postings.
 */
export async function readJobSkills(input: {
  store: Pick<PostgresJobSkillsStore, "claim" | "settle">;
  reader: JobSkillsReaderPort;
  limit: number;
  mayContinue: () => boolean;
  now: () => Date;
}): Promise<JobSkillsPass> {
  const pass = { read: 0, none: 0, dropped: 0, retried: 0, gaveUp: 0 };
  for (let index = 0; index < input.limit && input.mayContinue(); index += 1) {
    const claimed = await input.store.claim(input.now());
    if (!claimed) break;
    let answer: JobSkillsAnswer | null = null;
    // Past the last attempt only when a run was cut off before it could settle.
    if (claimed.attempts <= JOB_SKILLS_ATTEMPTS) {
      answer = await input.reader
        .read({ title: claimed.title, description: claimed.description })
        .catch(() => null);
      if (answer) {
        const kept = groundedJobSkills(answer.skills, claimed.description).length;
        pass.dropped += answer.skills.length - kept;
        // Every skill was made up or unreadable: that is a failed answer, not "no skills".
        if (answer.skills.length > 0 && kept === 0) answer = null;
      }
      if (!answer && claimed.attempts < JOB_SKILLS_ATTEMPTS) {
        pass.retried += 1;
        continue;
      }
    }
    const stored = await input.store.settle(claimed, answer, input.now());
    if (!answer) pass.gaveUp += 1;
    else if (stored.length > 0) pass.read += 1;
    else pass.none += 1;
  }
  return pass;
}
