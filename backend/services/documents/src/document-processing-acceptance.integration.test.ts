import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { executeDocumentProcessingAcceptance } from "./document-processing-acceptance.js";
import { documentProcessingAcceptanceFixtureSetSha256 } from "./document-processing-acceptance-manifest.js";

const databaseUrl = process.env.DATABASE_URL;
const describeWithDatabase = databaseUrl ? describe : describe.skip;
const execFileAsync = promisify(execFile);
const issuer = "https://acceptance.invalid/";

describeWithDatabase("document-processing acceptance SQL boundary", () => {
  const client = postgres(databaseUrl ?? "postgres://invalid", {
    max: 2,
    onnotice: () => undefined,
  });

  beforeAll(async () => {
    const environment = { ...process.env, DATABASE_URL: databaseUrl };
    await execFileAsync(
      process.execPath,
      [fileURLToPath(new URL("../../profile/dist/src/migrate.js", import.meta.url))],
      { env: environment },
    );
    await execFileAsync(
      process.execPath,
      [fileURLToPath(new URL("../dist/src/migrate.js", import.meta.url))],
      { env: environment },
    );
  });

  afterAll(async () => client.end());

  // The operator's other paths read the fact tables that Profile migration 0014 dropped, so they
  // can no longer run. This refusal happens before those reads.
  it("does not resolve or clean a subject collision under another issuer", async () => {
    const runId = crypto.randomUUID();
    const compact = runId.replaceAll("-", "");
    const userId = crypto.randomUUID();
    const fixtureManifest = [
      {
        fixture: "clean-pdf" as const,
        fileName: `generated-${compact}-clean.pdf`,
        mediaType: "application/pdf" as const,
        sizeBytes: 101,
        sha256: "1".repeat(64),
      },
      {
        fixture: "clean-docx" as const,
        fileName: `generated-${compact}-clean.docx`,
        mediaType:
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document" as const,
        sizeBytes: 102,
        sha256: "2".repeat(64),
      },
      {
        fixture: "invalid-pdf" as const,
        fileName: `generated-${compact}-invalid.pdf`,
        mediaType: "application/pdf" as const,
        sizeBytes: 103,
        sha256: "3".repeat(64),
      },
      {
        fixture: "malware-test" as const,
        fileName: `generated-${compact}-malware-test.pdf`,
        mediaType: "application/pdf" as const,
        sizeBytes: 104,
        sha256: "4".repeat(64),
      },
    ];
    await client`INSERT INTO identity.users (id) VALUES (${userId})`;
    try {
      await client`
        INSERT INTO identity.external_identities (issuer, subject, user_id)
        VALUES ('https://wrong-issuer.invalid/',
          ${`d1-document-processing-acceptance:${runId}`}, ${userId})
      `;
      await expect(
        executeDocumentProcessingAcceptance(client, {
          action: "cleanup",
          runId,
          issuer,
          fixtureManifest,
          fixtureSetSha256: documentProcessingAcceptanceFixtureSetSha256(fixtureManifest),
        }),
      ).rejects.toThrow("colliding persisted boundary");
      await expect(
        client`SELECT id FROM identity.users WHERE id = ${userId}`,
      ).resolves.toHaveLength(1);
    } finally {
      await client`DELETE FROM identity.users WHERE id = ${userId}`;
    }
  });
});
