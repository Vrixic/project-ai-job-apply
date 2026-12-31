import { websiteJobUrl } from "@ai-job-apply/api-contracts/website-job-url";

/**
 * Chrome's own permission for one employer site (ADR-071). Only a build that names the general
 * filler lists sites as optional, the candidate gives one at a time from the panel, and Chrome asks
 * them again. It replaces the icon click on that site and nothing else: which page belongs to the
 * approved job is proven as before.
 */

/** Chrome's name for one site, or undefined for a host no employer's job can be stored under. */
export function sitePattern(host: unknown): string | undefined {
  if (typeof host !== "string") return undefined;
  const page = websiteJobUrl(`https://${host}/job`);
  return page && new URL(page).host === host ? `https://${host}/*` : undefined;
}

/** Whether this build may ask for a site at all. */
export const siteAccessBuilt = (): boolean =>
  (chrome.runtime.getManifest?.().optional_host_permissions?.length ?? 0) > 0;

export async function siteHeld(host: string): Promise<boolean> {
  const pattern = sitePattern(host);
  if (!pattern || !siteAccessBuilt()) return false;
  try {
    return await chrome.permissions.contains({ origins: [pattern] });
  } catch {
    return false;
  }
}

/** Sites the candidate said no to. Kept until the browser closes, so each is asked about once. */
const DECLINED_KEY = "siteAccessDeclined";
async function declinedSites(): Promise<string[]> {
  const stored: unknown = (await chrome.storage.session?.get(DECLINED_KEY))?.[DECLINED_KEY];
  return Array.isArray(stored) ? stored.filter((host) => typeof host === "string") : [];
}
export async function siteDeclined(host: string): Promise<boolean> {
  try {
    return (await declinedSites()).includes(host);
  } catch {
    return false;
  }
}
export async function rememberDeclined(host: string): Promise<void> {
  try {
    const others = (await declinedSites()).filter((other) => other !== host);
    await chrome.storage.session?.set({ [DECLINED_KEY]: [...others.slice(-49), host] });
  } catch {
    // Asked again at worst.
  }
}
