/**
 * The two plain details a form asks for at the end of its own questions: the candidate's name and
 * today's date. Only a label that asks for exactly that, and nothing more, is recognized; one that
 * asks for a signature or initials, another person's name or another date is the candidate's.
 */
const plain = (label: string) =>
  label
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[‘’`´]/gu, "'")
    .replace(/\((?:required|mm\/dd\/yyyy|first and last|first, last)\)/gu, " ")
    .replace(/[^\p{L}\p{N}' ]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/^(?:please )?(?:enter|type|provide|print|write|add|fill in|input) /u, "")
    .replace(/ (?:here|below)$/u, "");

const NAME =
  /^(?:your |my |the )?(?:(?:applicant|candidate)(?:'s)? )?(?:full |legal |full legal |printed |first and last )?name$/u;
const TODAY = /^(?:the )?(?:today's|todays|current) date$/u;

export const asksOwnName = (label: string) => NAME.test(plain(label));
export const asksToday = (label: string) => TODAY.test(plain(label));

/** Today where the candidate is, as the page's own calendar would have it: `YYYY-MM-DD`. */
export function localToday(now: Date): string {
  const two = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}
