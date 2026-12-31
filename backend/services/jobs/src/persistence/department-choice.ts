import { createHash } from "node:crypto";
import type postgres from "postgres";
import {
  catchAllJobDepartment,
  isJobDepartment,
  type JobDepartment,
  jobDepartmentListVersion,
  jobDepartments,
} from "../job-departments.js";

/**
 * AI-chosen departments for postings whose employer named none (ADR-072). A choice is made only
 * after the posting is published, so it can never affect whether a job is accepted. The employer's
 * own `department` column is never written here.
 */

/** The model is asked at most this many times for one posting; then it gets the catch-all. */
export const DEPARTMENT_CHOICE_ATTEMPTS = 3;
/** Wait after the first and later attempts. Also the time a crashed run keeps its claim. */
const RETRY_DELAY_MILLISECONDS = [10 * 60_000, 6 * 60 * 60_000] as const;
const MAXIMUM_QUEUED_PER_COMMAND = 200;

/** The public posting's own words, and nothing about who shared it. */
export interface DepartmentChoicePosting {
  title: string;
  description: string;
}

export interface DepartmentChoiceAnswer {
  department: string;
  model: string;
  promptVersion: string;
}

export interface DepartmentChooserPort {
  choose(posting: DepartmentChoicePosting): Promise<DepartmentChoiceAnswer>;
}

export interface DepartmentChoicePass {
  chosen: number;
  /** Given the catch-all after every attempt failed. */
  caughtAll: number;
  /** No usable answer; asked again later. */
  retried: number;
}

export interface DepartmentChoiceSnapshot {
  schemaVersion: 1;
  /** Postings people can find that have neither an employer's department nor a chosen one. */
  missing: number;
  /** Names exactly those postings. Queue refuses any other set. */
  fingerprint: string;
}

interface ClaimedPosting extends DepartmentChoicePosting {
  id: string;
  attempts: number;
}

/** Inside the publication transaction: asks for a department only when there is none. */
export async function queueDepartmentChoice(
  transaction: postgres.TransactionSql,
  jobId: string,
  now: Date,
): Promise<void> {
  await transaction`
    UPDATE jobs.canonical_jobs
    SET department_choice_due_at = ${now.toISOString()}, department_choice_attempts = 0
    WHERE id = ${jobId} AND coalesce(btrim(department), '') = ''
      AND suggested_department IS NULL AND department_choice_due_at IS NULL
  `;
}

export class PostgresDepartmentChoiceStore {
  constructor(private readonly client: postgres.Sql) {}

  /** Counts the attempt before the model is asked, so a crash cannot make attempts unlimited. */
  async claim(now: Date): Promise<ClaimedPosting | null> {
    const at = now.toISOString();
    const [first, later] = RETRY_DELAY_MILLISECONDS.map((delay) =>
      new Date(now.getTime() + delay).toISOString(),
    ) as [string, string];
    const [row] = await this.client<ClaimedPosting[]>`
      UPDATE jobs.canonical_jobs AS job
      SET department_choice_attempts =
          LEAST(job.department_choice_attempts + 1, ${DEPARTMENT_CHOICE_ATTEMPTS + 1}),
        department_choice_due_at = CASE WHEN job.department_choice_attempts = 0
          THEN ${first}::timestamptz ELSE ${later}::timestamptz END
      WHERE job.id = (
        SELECT id FROM jobs.canonical_jobs
        WHERE department_choice_due_at <= ${at}::timestamptz
          AND coalesce(btrim(department), '') = ''
          AND status = 'active' AND delisted_at IS NULL AND expires_at > ${at}::timestamptz
          AND btrim(description) <> ''
        ORDER BY department_choice_due_at, id LIMIT 1
        FOR UPDATE SKIP LOCKED
      )
      RETURNING job.id, job.title, job.description, job.department_choice_attempts AS attempts
    `;
    return row ?? null;
  }

  /** The last check before a department is stored: nothing off the list gets past it. */
  async settle(
    claimed: Pick<ClaimedPosting, "id" | "attempts">,
    choice: DepartmentChoiceAnswer | null,
    now: Date,
  ): Promise<void> {
    const department: string = choice ? choice.department : catchAllJobDepartment;
    if (!isJobDepartment(department)) throw new Error("JobDepartmentRejected");
    const record = {
      source: choice ? "ai" : "catch_all",
      listVersion: jobDepartmentListVersion,
      ...(choice ? { model: choice.model, promptVersion: choice.promptVersion } : {}),
      chosenAt: now.toISOString(),
    };
    await this.client`
      UPDATE jobs.canonical_jobs
      SET suggested_department = ${department},
        suggested_department_record = ${this.client.json(record)}, department_choice_due_at = NULL
      WHERE id = ${claimed.id} AND department_choice_attempts = ${claimed.attempts}
        AND department_choice_due_at IS NOT NULL
    `;
  }

  /** Operator only. Counts what a queue command would do, without changing anything. */
  async inspect(now: Date): Promise<DepartmentChoiceSnapshot> {
    return snapshot(await missing(this.client, now));
  }

  /**
   * Operator only. Queues exactly the inspected postings, at most 200 at a time. Safe to repeat:
   * a posting with an employer's department, a department the AI chose from the current list, or a
   * place in the queue is never picked.
   */
  async queueMissing(expectedFingerprint: string, now: Date): Promise<{ queued: number }> {
    if (!/^[a-f0-9]{64}$/u.test(expectedFingerprint)) throw new Error("DepartmentQueueRejected");
    return this.client.begin(async (transaction) => {
      const ids = await missing(transaction, now);
      if (snapshot(ids).fingerprint !== expectedFingerprint)
        throw new Error("DepartmentQueueSnapshotChanged");
      if (ids.length === 0) return { queued: 0 };
      const queued = await transaction`
        UPDATE jobs.canonical_jobs
        SET department_choice_due_at = ${now.toISOString()}, department_choice_attempts = 0
        WHERE id = ANY(${transaction.array(ids)}::uuid[])
      `;
      return { queued: queued.count };
    });
  }
}

async function missing(
  client: postgres.Sql | postgres.TransactionSql,
  now: Date,
): Promise<string[]> {
  const rows = await client<{ id: string }[]>`
    SELECT id FROM jobs.canonical_jobs
    WHERE coalesce(btrim(department), '') = '' AND department_choice_due_at IS NULL
      AND (suggested_department IS NULL
        OR suggested_department <> ALL(${client.array([...jobDepartments])}::text[])
        OR suggested_department_record ->> 'source' = 'catch_all')
      AND status = 'active' AND delisted_at IS NULL
      AND expires_at > ${now.toISOString()}::timestamptz AND btrim(description) <> ''
    ORDER BY id LIMIT ${MAXIMUM_QUEUED_PER_COMMAND}
  `;
  return rows.map((row) => row.id);
}

function snapshot(ids: readonly string[]): DepartmentChoiceSnapshot {
  return {
    schemaVersion: 1,
    missing: ids.length,
    fingerprint: createHash("sha256")
      .update("job-department-queue-v1\n")
      .update(ids.join("\n"))
      .digest("hex"),
  };
}

/**
 * One bounded pass over postings waiting for a department. Sequential. `mayContinue` is asked
 * before every posting, so a host with little time left stops between postings.
 */
export async function chooseJobDepartments(input: {
  store: Pick<PostgresDepartmentChoiceStore, "claim" | "settle">;
  chooser: DepartmentChooserPort;
  limit: number;
  mayContinue: () => boolean;
  now: () => Date;
}): Promise<DepartmentChoicePass> {
  const pass = { chosen: 0, caughtAll: 0, retried: 0 };
  for (let index = 0; index < input.limit && input.mayContinue(); index += 1) {
    const claimed = await input.store.claim(input.now());
    if (!claimed) break;
    let answer: DepartmentChoiceAnswer | null = null;
    // Past the last attempt only when a run was cut off before it could settle.
    if (claimed.attempts <= DEPARTMENT_CHOICE_ATTEMPTS) {
      answer = await input.chooser
        .choose({ title: claimed.title, description: claimed.description })
        .catch(() => null);
      if (answer && !isJobDepartment(answer.department)) answer = null;
      if (!answer && claimed.attempts < DEPARTMENT_CHOICE_ATTEMPTS) {
        pass.retried += 1;
        continue;
      }
    }
    await input.store.settle(claimed, answer, input.now());
    if (answer) pass.chosen += 1;
    else pass.caughtAll += 1;
  }
  return pass;
}

/** What a read may show: a suggestion only when the employer named none and it is on the list. */
export function shownSuggestion(row: {
  department: string | null;
  suggestedDepartment: string | null;
}): JobDepartment | undefined {
  if (row.department?.trim()) return undefined;
  return isJobDepartment(row.suggestedDepartment) ? row.suggestedDepartment : undefined;
}
