import { once } from "node:events";
import { type AddressInfo, createServer, type Socket } from "node:net";
import type { PublicJobLambdaConfig } from "@ai-job-apply/config";
import postgres from "postgres";
import { describe, expect, it, vi } from "vitest";
import {
  createLazyProjectionHandler,
  createProjectionHandler,
  publicJobPostgresOptions,
} from "./public-job-projection-lambda.js";
import {
  PublicJobReadDeadline,
  type PublicJobSignInTimings,
  publicJobReadDeadlineMilliseconds,
} from "./public-job-read-deadline.js";

const jobId = "019c0000-0000-7000-8000-000000000001";

/** Speaks just enough of the PostgreSQL protocol to answer a password after a delay. */
function slowSignInDatabase(signInMilliseconds: number, onConnection?: () => void) {
  const message = (type: string, body: Buffer) => {
    const header = Buffer.alloc(5);
    header.write(type);
    header.writeInt32BE(body.length + 4, 1);
    return Buffer.concat([header, body]);
  };
  const ready = message("Z", Buffer.from("I"));
  const authentication = (code: number) => message("R", Buffer.from([0, 0, 0, code]));
  return createServer((socket: Socket) => {
    onConnection?.();
    socket.on("error", () => undefined);
    socket.once("data", () => {
      socket.write(authentication(3));
      socket.once("data", () => {
        setTimeout(() => {
          if (socket.destroyed) return;
          socket.on("data", (data) => {
            if (data[0] === "Q".charCodeAt(0)) {
              socket.write(Buffer.concat([message("C", Buffer.from("SELECT 0\0")), ready]));
            }
          });
          socket.write(Buffer.concat([authentication(0), ready]));
        }, signInMilliseconds);
      });
    });
  });
}

describe("public job projection Lambda", () => {
  it("keeps one sign-in across calls when the server is slow to accept it", async () => {
    let connections = 0;
    const server = slowSignInDatabase(700, () => {
      connections += 1;
    }).listen(0, "127.0.0.1");
    await once(server, "listening");
    const logged: PublicJobSignInTimings[] = [];
    const deadline = new PublicJobReadDeadline((timings) => logged.push(timings), 300);
    const client = postgres({
      ...publicJobPostgresOptions(
        {
          PUBLIC_JOB_DATABASE_HOST: "127.0.0.1",
          PUBLIC_JOB_DATABASE_PORT: (server.address() as AddressInfo).port,
          PUBLIC_JOB_DATABASE_NAME: "ai_job_apply",
          PUBLIC_JOB_DATABASE_USER: "ai_job_apply_public_job_reader",
        } as PublicJobLambdaConfig,
        deadline.password(async () => "short-lived-token"),
      ),
      ssl: false,
      fetch_types: false,
    });
    const read = () => deadline.run(async () => client`SELECT 1`.simple());
    try {
      await expect(read()).rejects.toMatchObject({ code: "READ_DEADLINE" });
      await expect(read()).rejects.toMatchObject({ code: "READ_DEADLINE" });
      await expect(read()).resolves.toHaveLength(0);
      await expect(read()).resolves.toHaveLength(0);
      expect(connections).toBe(1);
      expect(logged).toMatchObject([
        { outcome: "READ_DEADLINE", startedInThisCall: true, tokenMs: expect.any(Number) },
        { outcome: "READ_DEADLINE", startedInThisCall: false, passwordAskedMs: null },
        { outcome: "ok", startedInThisCall: false },
      ]);
      expect(logged[2]?.afterTokenMs).toBeGreaterThanOrEqual(650);
      expect(JSON.stringify(logged)).not.toContain("short-lived-token");
    } finally {
      await client.end({ timeout: 0 });
      server.close();
    }
  });

  it("logs a failure code but never the error text", async () => {
    const logged: PublicJobSignInTimings[] = [];
    const deadline = new PublicJobReadDeadline((timings) => logged.push(timings));
    const failure = Object.assign(new Error("private detail"), { code: "53300" });
    await expect(deadline.run(() => Promise.reject(failure))).rejects.toBe(failure);
    expect(logged).toMatchObject([
      { outcome: "53300", passwordAskedMs: null, tokenMs: null, afterTokenMs: null },
    ]);
    expect(JSON.stringify(logged)).not.toContain("private detail");
  });

  it("ends the call inside the function timeout, before the sign-in gives up", () => {
    const options = publicJobPostgresOptions({} as PublicJobLambdaConfig, async () => "token");
    expect(publicJobReadDeadlineMilliseconds).toBeLessThan(8_000);
    expect(options.connect_timeout * 1_000).toBeGreaterThan(publicJobReadDeadlineMilliseconds);
  });

  it("exports a private lazy handler without connecting during import", async () => {
    const module = await import("./public-job-projection-lambda.js");
    expect(module.projectionHandler).toBeTypeOf("function");
    expect(module.projectionHandler).toHaveLength(2);
    expect(module.createConfiguredProjectionHandler).toBeTypeOf("function");
  });

  it("initializes once and forwards only the internal event", async () => {
    const configured = vi.fn(async () => ({ kind: "absent" as const }));
    const initialize = vi.fn(async () => configured);
    const handler = createLazyProjectionHandler(initialize);
    await expect(handler({ schemaVersion: 1, jobId }, {} as never)).resolves.toEqual({
      kind: "absent",
    });
    await handler({ schemaVersion: 1, jobId }, {} as never);
    expect(initialize).toHaveBeenCalledTimes(1);
    expect(configured).toHaveBeenCalledTimes(2);
  });

  it("retries a private initialization failure without projecting it as absence", async () => {
    const configured = vi.fn(async () => ({ kind: "absent" as const }));
    const initialize = vi
      .fn()
      .mockRejectedValueOnce(new Error("private"))
      .mockResolvedValueOnce(configured);
    const handler = createLazyProjectionHandler(initialize);
    await expect(handler({ schemaVersion: 1, jobId }, {} as never)).rejects.toThrow("private");
    await expect(handler({ schemaVersion: 1, jobId }, {} as never)).resolves.toMatchObject({
      kind: "absent",
    });
  });

  it("accepts only an exact identifier-only internal event", async () => {
    const projector = { get: vi.fn(async () => ({ kind: "absent" as const })) };
    const handler = createProjectionHandler(projector);
    await expect(handler({ schemaVersion: 1, jobId }, {} as never)).resolves.toEqual({
      kind: "absent",
    });
    await expect(
      handler({ schemaVersion: 1, jobId, query: "forbidden" }, {} as never),
    ).rejects.toThrow("request is invalid");
    await expect(
      handler({ schemaVersion: 1, jobId: jobId.toUpperCase() }, {} as never),
    ).rejects.toThrow("request is invalid");
    expect(projector.get).toHaveBeenCalledTimes(1);
  });

  it("accepts only the tagged bounded sitemap projection event", async () => {
    const detail = { get: vi.fn(async () => ({ kind: "absent" as const })) };
    const sitemap = {
      list: vi.fn(async () => ({ kind: "page" as const, items: [], hasMore: false })),
    };
    const handler = createProjectionHandler(detail, sitemap);
    await expect(
      handler({ schemaVersion: 1, operation: "sitemap", cursor: null }, {} as never),
    ).resolves.toEqual({ kind: "page", items: [], hasMore: false });
    await expect(
      handler({ schemaVersion: 1, operation: "sitemap", cursor: null, limit: 10_000 }, {} as never),
    ).rejects.toThrow("request is invalid");
    await expect(
      handler(
        {
          schemaVersion: 1,
          operation: "sitemap",
          cursor: { jobId, lastModifiedAt: "not-an-instant" },
        },
        {} as never,
      ),
    ).rejects.toThrow("request is invalid");
    expect(sitemap.list).toHaveBeenCalledTimes(1);
  });
});
