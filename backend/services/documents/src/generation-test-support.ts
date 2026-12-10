/**
 * What the generation tests (`pnpm test:generation`) run against: the real model on Amazon Bedrock and a real local
 * PostgreSQL. Nothing here stands in for either. A missing database or missing AWS credentials fails the tests; it
 * never skips them.
 */
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { GetCallerIdentityCommand, STSClient } from "@aws-sdk/client-sts";
import postgres from "postgres";

/** The model both released task images are configured with. */
export const GENERATION_MODEL = "us.anthropic.claude-sonnet-4-6";

/** The PostgreSQL of `compose.yaml`, in a database only these tests use. */
export const GENERATION_DATABASE_URL =
  process.env.GENERATION_TEST_DATABASE_URL ??
  "postgres://ai_job_apply:local_only@127.0.0.1:55432/generation_tests";

const MIGRATIONS = {
  profile: "../../profile/dist/src/migrate.js",
  applications: "../../applications/dist/src/migrate.js",
  jobs: "../../jobs/dist/src/migrate.js",
  documents: "../dist/src/migrate.js",
} as const;

/** Creates the test database when absent and applies the named services' real migrations to it. Local only. */
export async function prepareGenerationDatabase(
  services: readonly (keyof typeof MIGRATIONS)[],
): Promise<void> {
  const target = new URL(GENERATION_DATABASE_URL);
  const name = target.pathname.slice(1);
  if (target.hostname !== "127.0.0.1" || !/^generation_[a-z0-9_]{1,40}$/u.test(name))
    throw Error("GenerationTestDatabaseRejected: only a local generation_* database is used");
  const maintenance = new URL(GENERATION_DATABASE_URL);
  maintenance.pathname = "/postgres";
  const admin = postgres(maintenance.href, { max: 1, onnotice: () => undefined });
  try {
    const [found] = await admin`SELECT 1 FROM pg_database WHERE datname = ${name}`;
    if (!found) await admin.unsafe(`CREATE DATABASE ${name}`);
  } catch (error) {
    throw Error(
      `GenerationTestDatabaseUnavailable: start PostgreSQL with "docker compose up -d postgres" (${String(error)})`,
    );
  } finally {
    await admin.end();
  }
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([key]) =>
      /^(?:path|systemroot|windir|temp|tmp|pathext|comspec|userprofile|home)$/iu.test(key),
    ),
  );
  for (const service of services)
    await promisify(execFile)(
      process.execPath,
      [fileURLToPath(new URL(MIGRATIONS[service], import.meta.url))],
      { env: { ...inherited, NODE_ENV: "test", DATABASE_URL: GENERATION_DATABASE_URL } },
    );
}

/** The caller's own AWS credentials (for example `AWS_PROFILE`), resolved once, and the account they belong to. */
export async function bedrockAccess(): Promise<{
  accountId: string;
  credentials: { accessKeyId: string; secretAccessKey: string; sessionToken: string };
}> {
  const sts = new STSClient({ region: "us-east-2" });
  try {
    const { Account } = await sts.send(new GetCallerIdentityCommand({}));
    const resolved = await sts.config.credentials();
    if (!Account) throw Error("no account");
    return {
      accountId: Account,
      credentials: {
        accessKeyId: resolved.accessKeyId,
        secretAccessKey: resolved.secretAccessKey,
        // Absent for long-lived keys; the SDK accepts that.
        sessionToken: resolved.sessionToken as string,
      },
    };
  } catch (error) {
    throw Error(
      `GenerationTestBedrockUnavailable: sign in to AWS and set AWS_PROFILE to a profile that may call ${GENERATION_MODEL} in us-east-2 (${String(error)})`,
    );
  } finally {
    sts.destroy();
  }
}
