const RECENT_MS = 180 * 24 * 60 * 60_000;

/** "Dec 30", with the year only when leaving it out could be read as another year's date. */
export function shortDate(value: string, now = new Date()): string {
  const date = new Date(value);
  const recent =
    date.getFullYear() === now.getFullYear() ||
    Math.abs(now.getTime() - date.getTime()) < RECENT_MS;
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(recent ? {} : { year: "numeric" }),
  });
}

/** "December 30, 2026", for where there is room or for screen readers. */
export function fullDate(value: string): string {
  return new Date(value).toLocaleDateString(undefined, {
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}
