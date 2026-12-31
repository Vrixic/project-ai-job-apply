import { ADAPTER_DECLARATIONS, AdapterRegistry } from "@ai-job-apply/ats-sdk/registry";
import { ashbyProvider } from "../ashby/provider";
import { greenhouseProvider } from "../greenhouse/provider";
import { leverProvider } from "../lever/provider";
import { websiteProvider } from "../website/provider";
import { workdayProvider } from "../workday/provider";
import { buildExecutionControls } from "./controls";
import { applicationImplementationSha256 } from "./implementation";
import type { ApplicationProvider } from "./types";

/** Reviewed providers only. A page is supported when exactly one provider recognizes its URL. */
export const applicationProviders: readonly ApplicationProvider[] = [
  greenhouseProvider,
  ashbyProvider,
  leverProvider,
  workdayProvider,
];

export function providerForUrl(url: string): ApplicationProvider | undefined {
  const matches = applicationProviders.filter((provider) => provider.identity(url) !== undefined);
  return matches.length === 1 ? matches[0] : undefined;
}

/** The one execution gate for every provider: kill switches, live-effect approval and evidence. */
export const applicationExecutionRegistry = new AdapterRegistry(
  ADAPTER_DECLARATIONS,
  buildExecutionControls(applicationImplementationSha256),
);

/**
 * The provider that fills a page: a tailored one first, and only where none knows the address, the
 * general one, in a build that names it (ADR-071). It says nothing about which job the page is for.
 */
export function fillProviderForUrl(url: string): ApplicationProvider | undefined {
  const tailored = providerForUrl(url);
  if (tailored) return tailored;
  return websiteProvider.identity(url) !== undefined &&
    applicationExecutionRegistry.status(
      websiteProvider.adapterId,
      websiteProvider.variantId,
      new Date(),
    ).mode === "autofill"
    ? websiteProvider
    : undefined;
}
