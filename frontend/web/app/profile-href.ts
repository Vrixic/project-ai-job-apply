import type { MissingBasic } from "../lib/application-basics";

/** Where a step was opened from, so its page can lead back there. */
export type SetupOrigin = "apply" | "setup";

/** Where the first thing still missing is filled in: its part of the Profile, or the Resume page. */
export function profileHrefFor(
  missing: readonly MissingBasic[],
  from: SetupOrigin = "apply",
): string {
  const first = missing[0];
  if (!first) return "/profile";
  return first.section === "resume"
    ? `/resume?from=${from}`
    : `/profile?tab=${first.section}&from=${from}`;
}
