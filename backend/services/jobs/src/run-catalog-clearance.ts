import postgres from "postgres";
import { executeCatalogClearance, parseCatalogClearanceEnvironment } from "./catalog-clearance.js";

// One fixed internal task entrypoint, not a public API or a general SQL executor.
let client: postgres.Sql | undefined;
try {
  if (process.argv.length !== 2) throw new Error("CatalogClearanceRejected");
  const input = parseCatalogClearanceEnvironment(process.env);
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("CatalogClearanceRejected");
  client = postgres(databaseUrl, {
    max: 1,
    idle_timeout: 1,
    connect_timeout: 10,
    onnotice: () => undefined,
  });
  const result = await executeCatalogClearance(client, input);
  process.stdout.write(`${JSON.stringify(result)}\n`);
} catch {
  process.stderr.write("Catalog clearance refused without emitting catalog values.\n");
  process.exitCode = 1;
} finally {
  try {
    await client?.end({ timeout: 1 });
  } catch {
    process.stderr.write("Catalog clearance connection cleanup failed.\n");
    process.exitCode = 1;
  }
}
