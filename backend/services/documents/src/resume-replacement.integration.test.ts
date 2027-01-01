import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  createProfileSectionStore,
  PostgresResumeProposalWriter,
} from "@ai-job-apply/profile-service";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  PostgresDocumentStore,
  ResumeDocumentLimitError,
  ResumeNotReplaceableError,
  ResumeUploadInProgressError,
  type ResumeUploadSigner,
} from "./index.js";
import type { NormalizedResumeDocument } from "./parsing/index.js";
import { PostgresDocumentProcessorStore } from "./processor.js";
import { PostgresParsedResumeSource } from "./resume-tailoring.js";

const databaseUrl = process.env.DATABASE_URL;
const describeWithDatabase = databaseUrl ? describe : describe.skip;
const execFileAsync = promisify(execFile);

/** Replacing a resume (ADR-033 amendment): the old one stays until the new one is read, and the limit holds. */
describeWithDatabase("replacing a resume", () => {
  const client = postgres(databaseUrl ?? "postgres://invalid", {
    max: 4,
    onnotice: () => undefined,
  });
  const signer: ResumeUploadSigner = {
    async createGrant(input) {
      return {
        url: "https://candidate-documents.example.test/",
        method: "POST",
        fields: { key: input.objectKey },
        expiresAt: "2027-01-01T12:05:00.000Z",
      };
    },
  };
  const storeFor = (maxStoredResumes: number) =>
    new PostgresDocumentStore(client, signer, { maxStoredResumes: async () => maxStoredResumes });
  const store = storeFor(1);
  const processor = new PostgresDocumentProcessorStore(client, new PostgresResumeProposalWriter());
  const source = new PostgresParsedResumeSource(client);
  const sections = createProfileSectionStore(client);
  const newKey = () => `resume-upload-${crypto.randomUUID()}`;
  const input = (fileName: string, replacesDocumentId?: string) => ({
    fileName,
    mediaType: "application/pdf" as const,
    sizeBytes: 2048,
    sha256: "c".repeat(64),
    ...(replacesDocumentId ? { replacesDocumentId } : {}),
  });

  beforeAll(async () => {
    const env = { ...process.env, DATABASE_URL: databaseUrl };
    for (const path of ["../../profile/dist/src/migrate.js", "../dist/src/migrate.js"])
      await execFileAsync(process.execPath, [fileURLToPath(new URL(path, import.meta.url))], {
        env,
      });
  });
  afterAll(async () => client.end());

  const withUsers = async (count: number, run: (users: string[]) => Promise<void>) => {
    const users = Array.from({ length: count }, () => crypto.randomUUID());
    for (const user of users) await client`INSERT INTO identity.users (id) VALUES (${user})`;
    try {
      await run(users);
    } finally {
      for (const user of users)
        await client`DELETE FROM identity.users WHERE id = ${user}`.catch(() => undefined);
    }
  };

  const scan = async (documentId: string) => {
    const accepted = await processor.acceptScan({
      schemaVersion: 1,
      eventId: `event-${crypto.randomUUID()}`,
      accountId: "123456789012",
      region: "us-east-2",
      protectionPlanArn:
        "arn:aws:guardduty:us-east-2:123456789012:malware-protection-plan/syntheticplan",
      bucketName: "synthetic-candidate-documents",
      objectKey: `quarantine/${documentId}/source`,
      objectVersion: "v1",
      scanStatus: "COMPLETED",
      scanResult: "NO_THREATS_FOUND",
      observedAt: "2027-01-01T12:00:00.000Z",
    });
    if (accepted.kind !== "process") throw new Error("expected a process job");
    return accepted.job;
  };
  const parse = async (documentId: string, skill: string) => {
    const job = await scan(documentId);
    const text = `Skills: ${skill}`;
    const normalized: NormalizedResumeDocument = {
      documentId,
      version: 1,
      parserVersion: "resume-parser-v1",
      mediaType: "application/pdf",
      sourceSha256: job.sha256,
      createdAt: job.createdAt,
      blocks: [{ index: 0, text, startOffset: 0, endOffset: text.length, page: 1 }],
    };
    const result = {
      ok: true as const,
      normalizedObjectKey: `normalized/${documentId}/resume.json`,
      normalizedObjectVersion: "v1",
      normalizedSha256: "d".repeat(64),
      parserVersion: "resume-parser-v1",
      pageCount: 1,
      characterCount: text.length,
    };
    const complete = () => processor.completeParsed(job, result, normalized);
    await complete();
    return complete;
  };
  const names = async (user: string) =>
    (await store.listResumeDocuments(user)).documents.map(({ fileName }) => fileName);
  const upload = async (user: string, name: string, replaces?: string, using = store) =>
    (await using.createResumeUpload(user, input(name, replaces), newKey(), "trace")).document.id;

  it("keeps the old resume in use until the new one is read, then swaps them in one step", async () => {
    await withUsers(1, async ([owner]) => {
      const user = owner as string;
      const old = await upload(user, "old.pdf");
      await parse(old, "TypeScript");

      const next = await upload(user, "new.pdf", old);
      expect(await names(user)).toEqual(["new.pdf", "old.pdf"]);
      expect((await source.findParsedResume(user))?.id).toBe(old);

      const again = await parse(next, "PostgreSQL");
      expect(await names(user)).toEqual(["new.pdf"]);
      expect((await source.findParsedResume(user))?.id).toBe(next);
      // The old file's unreviewed suggestions go with it, as when it is deleted by hand.
      expect((await sections.listDrafts(user)).map(({ values }) => values)).toEqual([
        { name: "PostgreSQL" },
      ]);
      const audits = () => client`
        SELECT metadata FROM documents.audit_events
        WHERE document_id = ${old} AND action = 'resume.deleted'`;
      expect([...(await audits())]).toEqual([
        { metadata: { version: 1, status: "parsed", replaced: true } },
      ]);
      // A repeated delivery changes nothing.
      await again();
      expect(await names(user)).toEqual(["new.pdf"]);
      expect(await audits()).toHaveLength(1);
      // The freed place is not a second one.
      await expect(upload(user, "third.pdf")).rejects.toBeInstanceOf(ResumeDocumentLimitError);
    });
  });

  it("leaves the old resume in use when the new one is refused or never arrives", async () => {
    await withUsers(1, async ([owner]) => {
      const user = owner as string;
      const old = await upload(user, "old.pdf");
      await parse(old, "TypeScript");

      const unreadable = await upload(user, "unreadable.pdf", old);
      await processor.rejectAfterParse(await scan(unreadable), {
        ok: false,
        failureCode: "parse_failed",
        reasonCode: "SYNTHETIC",
      });
      expect((await source.findParsedResume(user))?.id).toBe(old);

      const lost = await upload(user, "lost.pdf", old);
      await client`
        UPDATE documents.resume_documents SET status = 'failed', failure_code = 'scan_failed'
        WHERE id = ${lost}`;
      expect((await source.findParsedResume(user))?.id).toBe(old);

      // Neither failure took the place of a later, good replacement.
      await parse(await upload(user, "good.pdf", old), "PostgreSQL");
      expect(await source.findParsedResume(user, old)).toBeNull();
    });
  });

  it("lets only one of two requests at once through, and never stores more than the plan allows", async () => {
    await withUsers(6, async (users) => {
      for (const user of users) {
        const old = await upload(user, "old.pdf");
        await parse(old, "TypeScript");
        const results = await Promise.allSettled([
          upload(user, "x.pdf", old),
          upload(user, "y.pdf", old),
          upload(user, "z.pdf"),
        ]);
        const accepted = results.flatMap((result) =>
          result.status === "fulfilled" ? [result.value] : [],
        );
        expect(accepted).toHaveLength(1);
        for (const result of results) {
          if (result.status === "rejected")
            expect(
              result.reason instanceof ResumeUploadInProgressError ||
                result.reason instanceof ResumeDocumentLimitError,
            ).toBe(true);
        }
        await parse(accepted[0] as string, "PostgreSQL");
        expect(await names(user)).toHaveLength(1);
      }
    });
  });

  it("replaces one of two on the larger plan and leaves the other", async () => {
    await withUsers(1, async ([owner]) => {
      const user = owner as string;
      const pro = storeFor(2);
      const first = await upload(user, "first.pdf", undefined, pro);
      await parse(first, "TypeScript");
      await parse(await upload(user, "second.pdf", undefined, pro), "PostgreSQL");
      await parse(await upload(user, "third.pdf", first, pro), "Python");
      expect(await names(user)).toEqual(["third.pdf", "second.pdf"]);
      // On a plan that now allows one, replacing does not keep two.
      await expect(upload(user, "fourth.pdf", first)).rejects.toThrow();
    });
  });

  it("refuses to replace a resume that is someone else's, gone, or not read yet", async () => {
    await withUsers(2, async ([owner, other]) => {
      const user = owner as string;
      const theirs = await upload(other as string, "theirs.pdf");
      await parse(theirs, "TypeScript");
      await expect(upload(user, "mine.pdf", theirs)).rejects.toBeInstanceOf(
        ResumeNotReplaceableError,
      );
      expect((await source.findParsedResume(other as string))?.id).toBe(theirs);

      const mine = await upload(user, "mine.pdf");
      await client`
        UPDATE documents.resume_documents SET status = 'failed', failure_code = 'scan_failed'
        WHERE id = ${mine}`;
      await expect(upload(user, "next.pdf", mine)).rejects.toBeInstanceOf(
        ResumeNotReplaceableError,
      );
      await store.deleteResume(user, mine, "trace");
      await expect(upload(user, "next.pdf", mine)).rejects.toBeInstanceOf(
        ResumeNotReplaceableError,
      );
    });
  });

  it("accepts the new resume when the old one was deleted by hand in the meantime", async () => {
    await withUsers(1, async ([owner]) => {
      const user = owner as string;
      const old = await upload(user, "old.pdf");
      await parse(old, "TypeScript");
      const next = await upload(user, "new.pdf", old);
      await store.deleteResume(user, old, "trace");
      await parse(next, "PostgreSQL");
      expect(await names(user)).toEqual(["new.pdf"]);
    });
  });

  it("answers a repeated request with the same registration and without internal fields", async () => {
    await withUsers(1, async ([owner]) => {
      const user = owner as string;
      const old = await upload(user, "old.pdf");
      await parse(old, "TypeScript");
      const key = newKey();
      const first = await store.createResumeUpload(user, input("new.pdf", old), key, "trace");
      const replay = await store.createResumeUpload(user, input("new.pdf", old), key, "trace");
      expect(replay).toEqual(first);
      expect(Object.keys(replay).sort()).toEqual(["document", "upload"]);
    });
  });
});
