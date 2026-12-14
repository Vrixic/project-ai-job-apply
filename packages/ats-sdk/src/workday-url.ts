/**
 * Workday candidate-site addresses (ADR-063). Every employer has its own subdomain of
 * `myworkdayjobs.com`. A posting's path is an optional language, the site, `job`, up to two
 * location segments and the posting's own segment (its title and requisition id); its
 * application pages add `/apply/<mode>`, or `/apply` alone once an application is under way.
 */
const HOST = /^[a-z0-9][a-z0-9-]{0,62}(?:\.wd\d{1,3})?\.myworkdayjobs\.com$/u;
const LOCALE = /^[a-z]{2}(?:-[A-Za-z]{2,4})?$/u;
const SITE = /^[A-Za-z0-9_.-]{1,100}$/u;
const SEGMENT = /^[A-Za-z0-9_.~%-]{1,300}$/u;

/** The ways Workday offers to start an application. Each is a page of the same application. */
export const WORKDAY_APPLY_MODES = [
  "applyManually",
  "autofillWithResume",
  "useMyLastApplication",
] as const;

export interface WorkdayPosting {
  origin: string;
  tenant: string;
  site: string;
  /** The posting's own last path segment: its title and requisition id. */
  posting: string;
  /** Present on an application page. */
  mode?: string;
}

/**
 * The posting a Workday URL names, or undefined. The language and the location segments are not
 * part of the posting's identity: the same posting is served with and without them. A query string
 * is ignored and never returned.
 */
export function workdayPosting(value: string): WorkdayPosting | undefined {
  try {
    const url = new URL(value);
    if (
      value.length > 2048 ||
      url.protocol !== "https:" ||
      !HOST.test(url.hostname) ||
      url.port ||
      url.username ||
      url.password ||
      url.hash
    )
      return undefined;
    const segments = url.pathname.split("/").filter(Boolean);
    if (segments[0] && LOCALE.test(segments[0]) && segments[1] !== "job") segments.shift();
    const site = segments.shift();
    if (!site || !SITE.test(site) || segments.shift() !== "job") return undefined;
    let mode: string | undefined;
    const apply = segments.indexOf("apply");
    if (apply >= 0) {
      // Once an application is under way, Workday shows its pages at `/apply` alone (seen on the
      // owner's run, 2026-12-14). The page that offers the ways to apply has the same address;
      // it has no form step, so the extension reads and fills nothing there.
      mode = segments.length === apply + 1 ? "apply" : segments[apply + 1];
      if (
        segments.length > apply + 2 ||
        !mode ||
        !(mode === "apply" || (WORKDAY_APPLY_MODES as readonly string[]).includes(mode))
      )
        return undefined;
      segments.length = apply;
    }
    // At most two location segments come before the posting's own segment.
    const posting = segments.pop();
    if (!posting || segments.length > 2 || ![posting, ...segments].every((s) => SEGMENT.test(s)))
      return undefined;
    return {
      origin: url.origin,
      tenant: url.hostname.split(".")[0] ?? "",
      site,
      posting,
      ...(mode ? { mode } : {}),
    };
  } catch {
    return undefined;
  }
}

/** Whether two Workday URLs name the same posting of the same site. */
export function sameWorkdayPosting(left: string, right: string): boolean {
  const a = workdayPosting(left);
  const b = workdayPosting(right);
  return (
    a !== undefined &&
    b !== undefined &&
    a.origin === b.origin &&
    a.site === b.site &&
    a.posting === b.posting
  );
}
