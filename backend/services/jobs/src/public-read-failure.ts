const failureCodePattern = /^[A-Z0-9_]{1,40}$/;

/**
 * Returns only the driver or PostgreSQL error code, such as CONNECT_TIMEOUT or 53300. The error's
 * message, query and parameters are never exposed.
 */
export function publicReadFailureCode(error: unknown): string {
  const code =
    error && typeof error === "object" ? (error as Record<string, unknown>).code : undefined;
  return typeof code === "string" && failureCodePattern.test(code) ? code : "UNKNOWN";
}
