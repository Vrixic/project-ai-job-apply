import { publicReadFailureCode } from "@ai-job-apply/jobs-service";

export const publicJobReadDeadlineMilliseconds = 5_000;

/** Step timings of one database sign-in. Holds durations and fixed codes only, never the token. */
export interface PublicJobSignInTimings {
  event: "public_job_database_sign_in";
  /** "ok", or the driver or PostgreSQL error code. READ_DEADLINE: still waiting at the deadline. */
  outcome: string;
  /** False when this call waited for a sign-in that an earlier call started. */
  startedInThisCall: boolean;
  callMs: number;
  /** Call start until the server asked for the password: network, TLS and startup. */
  passwordAskedMs: number | null;
  /** Building the IAM token. Null if it was not finished when the call ended. */
  tokenMs: number | null;
  /** Token handed to the driver until the end of this call: the server's check, then the query. */
  afterTokenMs: number | null;
}

class PublicJobReadDeadlineError extends Error {
  readonly code = "READ_DEADLINE";

  constructor() {
    super("The public job read did not finish in time");
    this.name = "PublicJobReadDeadlineError";
  }
}

/**
 * Stops a call from waiting longer than the website does, without abandoning the sign-in it waits
 * for. PostgreSQL keeps checking a password after the client has gone, and an abandoned sign-in
 * that finishes late takes the reader role's only connection. The driver keeps the one connection
 * attempt, so the next call uses it.
 */
export class PublicJobReadDeadline {
  private signIn: { askedAt: number; tokenReadyAt?: number } | undefined;

  constructor(
    private readonly log: (timings: PublicJobSignInTimings) => void = (timings) =>
      console.error(timings),
    private readonly deadlineMilliseconds = publicJobReadDeadlineMilliseconds,
  ) {}

  /** Wraps the driver's password callback, which runs when the server asks for the password. */
  password(token: () => Promise<string>): () => Promise<string> {
    return async () => {
      const signIn: { askedAt: number; tokenReadyAt?: number } = { askedAt: performance.now() };
      this.signIn = signIn;
      const value = await token();
      signIn.tokenReadyAt = performance.now();
      return value;
    };
  }

  async run<Result>(read: () => Promise<Result>): Promise<Result> {
    const startedAt = performance.now();
    const waitingBefore = this.signIn;
    let timer: NodeJS.Timeout | undefined;
    let outcome = "ok";
    try {
      const result = await Promise.race([
        read(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new PublicJobReadDeadlineError()),
            this.deadlineMilliseconds,
          );
        }),
      ]);
      return result;
    } catch (error) {
      outcome = publicReadFailureCode(error);
      throw error;
    } finally {
      clearTimeout(timer);
      this.report(startedAt, waitingBefore, outcome);
      // Only a sign-in that is still under way carries over to the next call.
      if (outcome !== "READ_DEADLINE") this.signIn = undefined;
    }
  }

  private report(
    startedAt: number,
    waitingBefore: { askedAt: number } | undefined,
    outcome: string,
  ) {
    const signIn = this.signIn;
    if (!signIn && outcome === "ok") return;
    const now = performance.now();
    const startedInThisCall = signIn === undefined || signIn !== waitingBefore;
    const elapsed = (from: number, to: number) => Math.round(to - from);
    this.log({
      event: "public_job_database_sign_in",
      outcome,
      startedInThisCall,
      callMs: elapsed(startedAt, now),
      passwordAskedMs:
        signIn && startedInThisCall ? Math.max(0, elapsed(startedAt, signIn.askedAt)) : null,
      tokenMs:
        signIn?.tokenReadyAt === undefined ? null : elapsed(signIn.askedAt, signIn.tokenReadyAt),
      afterTokenMs: signIn?.tokenReadyAt === undefined ? null : elapsed(signIn.tokenReadyAt, now),
    });
  }
}
