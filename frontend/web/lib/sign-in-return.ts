const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";

/**
 * The only places a sign-in may lead back to, written out in full. Anything else, another site
 * above all, goes to the home page.
 */
const returnPaths = [
  new RegExp(`^/jobs\\?job=${uuid}$`, "u"),
  new RegExp(`^/settings\\?account=(?:export|delete)(?:&request=${uuid})?$`, "u"),
];

export function safeSignInReturnPath(value: unknown): string {
  return typeof value === "string" && returnPaths.some((path) => path.test(value)) ? value : "/";
}

/** Sign-up, then back to this job. */
export function applyWithAccountPath(jobId: string): string {
  const returnTo = safeSignInReturnPath(`/jobs?job=${jobId}`);
  return `/auth/login?screen_hint=signup&returnTo=${encodeURIComponent(returnTo)}`;
}
