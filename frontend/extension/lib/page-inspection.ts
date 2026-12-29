import type { RawPageSnapshot } from "./job-capture";

// This function is serialized by chrome.scripting and therefore must remain self-contained.
// It reads a strict public-job allowlist only after the user invokes the extension action.
export function captureCurrentPublicJobPage(): RawPageSnapshot {
  let descriptionUnavailableReason: "too_long" | "source_too_large" | undefined;
  const normalize = (value: string | null | undefined): string | undefined => {
    const normalized = value?.replace(/\s+/gu, " ").trim();
    return normalized ? normalized.slice(0, 50_000) : undefined;
  };
  const normalizedWorkMode = (value: unknown): "hybrid" | "on_site" | "remote" | undefined => {
    if (typeof value !== "string") return undefined;
    const token = value
      .trim()
      .toLowerCase()
      .replace(/[\s_-]+/gu, "_");
    if (token === "remote" || token === "telecommute") return "remote";
    if (token === "hybrid") return "hybrid";
    if (token === "on_site" || token === "onsite") return "on_site";
    return undefined;
  };
  const splitLocation = (
    value: string | undefined,
    explicitWorkMode: "hybrid" | "on_site" | "remote" | undefined,
  ): { location?: string; workMode?: "hybrid" | "on_site" | "remote" } => {
    if (!value) return explicitWorkMode ? { workMode: explicitWorkMode } : {};
    const combined = value.match(/^(remote|hybrid|on[\s_-]?site)\s*(?:[-–—|·]|,)\s*(\S.*)$/iu);
    const prefixMode = normalizedWorkMode(combined?.[1]);
    const location = normalize(combined?.[2] ?? value);
    const workMode = explicitWorkMode ?? prefixMode;
    return {
      ...(location ? { location } : {}),
      ...(workMode ? { workMode } : {}),
    };
  };
  const text = (...selectors: string[]): string | undefined => {
    for (const selector of selectors) {
      const value = normalize(document.querySelector(selector)?.textContent);
      if (value) {
        return value;
      }
    }
    return undefined;
  };
  const attribute = (name: string, ...selectors: string[]): string | undefined => {
    for (const selector of selectors) {
      const value = normalize(document.querySelector(selector)?.getAttribute(name));
      if (value) {
        return value;
      }
    }
    return undefined;
  };
  const descriptionText = (
    root: Pick<Element, "firstElementChild" | "textContent">,
  ): string | undefined => {
    // Never present a truncated prefix as the complete selected description. Check the full
    // normalized text before the optional duplicate-heading adjustment below.
    const fullText = root.textContent?.replace(/\s+/gu, " ").trim();
    if (fullText && fullText.length > 50_000) {
      descriptionUnavailableReason = "too_long";
      return undefined;
    }
    const firstElement = root.firstElementChild;
    if (!fullText || !firstElement || !/^H[1-6]$/u.test(firstElement.tagName)) {
      return fullText;
    }
    const heading = normalize(firstElement.textContent);
    if (!heading || !fullText.toLowerCase().startsWith(heading.toLowerCase())) {
      return fullText;
    }
    const afterHeading = fullText.slice(heading.length).trimStart();
    const repeatedPrefix = afterHeading.slice(0, heading.length);
    const boundary = afterHeading.at(heading.length);
    return repeatedPrefix.toLowerCase() === heading.toLowerCase() &&
      (!boundary || /[\s.,:;!?—–-]/u.test(boundary))
      ? afterHeading || undefined
      : fullText;
  };
  let structured: Record<string, unknown> | undefined;
  let oversizedStructuredSource = false;
  for (const node of document.querySelectorAll<HTMLScriptElement>(
    'script[type="application/ld+json"]',
  )) {
    try {
      const source = node.textContent ?? "";
      if (source.length > 200_000) {
        oversizedStructuredSource = true;
        continue;
      }
      const parsed = JSON.parse(source) as unknown;
      const roots = Array.isArray(parsed) ? parsed : [parsed];
      const candidates = roots.flatMap((candidate) => {
        if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
          return [candidate];
        }
        const graph = (candidate as { "@graph"?: unknown })["@graph"];
        return Array.isArray(graph) ? [candidate, ...graph] : [candidate];
      });
      structured = candidates.find((candidate): candidate is Record<string, unknown> =>
        Boolean(
          candidate &&
            typeof candidate === "object" &&
            !Array.isArray(candidate) &&
            ((candidate as { "@type"?: unknown })["@type"] === "JobPosting" ||
              (Array.isArray((candidate as { "@type"?: unknown })["@type"]) &&
                ((candidate as { "@type": unknown[] })["@type"] as unknown[]).includes(
                  "JobPosting",
                ))),
        ),
      );
      if (structured) break;
    } catch {
      // Malformed page-owned structured data is ignored, never reported.
    }
  }
  // The already-authorized active tab is the source identity. Page-owned canonical links are
  // untrusted input and can incorrectly downgrade HTTPS or point at another origin.
  let activeHostname: string | undefined;
  try {
    activeHostname = new URL(location.href).hostname.toLowerCase();
  } catch {
    // The detector will reject malformed active-tab URLs.
  }
  // Every Workday employer has its own host. A Workday page's first heading is the careers site
  // name, so its own fields are read only from Workday's job posting elements.
  const workdayPage =
    activeHostname !== undefined &&
    /^[a-z0-9][a-z0-9-]{0,62}(?:\.wd[0-9]{1,3})?\.myworkdayjobs\.com$/u.test(activeHostname);
  // Ashby's job board also swaps the posting it shows without loading a page. Its structured data
  // is written once, for the posting the page was loaded with, or not at all when that was the job
  // list. It names its posting by the identifier in the address, so data that names another posting
  // is not used while a posting is on screen; the visible posting is read instead.
  const ashbyTitle =
    activeHostname === "jobs.ashbyhq.com" ? text(".ashby-job-posting-heading") : undefined;
  if (ashbyTitle && structured) {
    const named = structured.identifier;
    const posting =
      named && typeof named === "object" && !Array.isArray(named)
        ? (named as { value?: unknown }).value
        : named;
    if (
      typeof posting !== "string" ||
      !posting ||
      !location.href.toLowerCase().includes(posting.toLowerCase())
    )
      structured = undefined;
  }
  const ashbyVisiblePosting = ashbyTitle !== undefined && !structured;
  const organization = structured?.hiringOrganization;
  const organizationName =
    organization && typeof organization === "object" && !Array.isArray(organization)
      ? (organization as { name?: unknown }).name
      : undefined;
  // Workday's job search swaps the posting it shows without loading a page, so the structured data
  // can still describe the posting the page was first loaded with, or be missing when that was the
  // job list. The company is the same for the whole site. Everything else is taken from the structured data only when it names the posting
  // in the address or the one on screen, and otherwise from the visible posting.
  if (workdayPage && structured) {
    const identifier = structured.identifier;
    const requisition =
      identifier && typeof identifier === "object" && !Array.isArray(identifier)
        ? (identifier as { value?: unknown }).value
        : identifier;
    let path = "";
    try {
      path = decodeURIComponent(new URL(location.href).pathname);
    } catch {
      // The detector will reject malformed active-tab URLs.
    }
    const shown = normalize(
      document.querySelector('[data-automation-id="jobPostingHeader"]')?.textContent,
    );
    const namedInAddress =
      typeof requisition === "string" && requisition.length >= 3 && path.includes(requisition);
    const namedOnScreen =
      shown !== undefined &&
      typeof structured.title === "string" &&
      shown === normalize(structured.title);
    if (!namedInAddress && !namedOnScreen && (shown !== undefined || /\/details\//u.test(path)))
      structured = undefined;
  }
  // An employer's own careers page can be a front for its Workday site (ADR-064 amendment). Such a
  // page is read only from structured data that names a requisition, and only when that data
  // describes the posting in the address or on screen.
  const employerPage =
    activeHostname !== undefined &&
    !workdayPage &&
    ![
      "boards.greenhouse.io",
      "job-boards.greenhouse.io",
      "jobs.ashbyhq.com",
      "jobs.eu.lever.co",
      "jobs.lever.co",
    ].includes(activeHostname);
  let workdayPostingUrls: string[] = [];
  if (employerPage && structured) {
    const named = structured.identifier;
    const value =
      named && typeof named === "object" && !Array.isArray(named)
        ? (named as { value?: unknown }).value
        : named;
    const requisition = typeof value === "string" ? value.trim().toLowerCase() : "";
    const shown = normalize(document.querySelector("h1")?.textContent);
    const current =
      requisition.length >= 3 &&
      (location.href.toLowerCase().includes(requisition) ||
        (shown !== undefined &&
          typeof structured.title === "string" &&
          shown === normalize(structured.title)));
    if (current) {
      // The address is in the Apply link, or in the page's own data when a script opens it.
      const sources = [
        ...[...document.querySelectorAll<HTMLAnchorElement>("a[href]")].map((link) => link.href),
        ...[...document.querySelectorAll<HTMLScriptElement>("script:not([src])")].map(
          (script) => script.textContent ?? "",
        ),
      ].filter((source) => source.includes("myworkdayjobs.com"));
      const found = sources.flatMap(
        (source) =>
          source
            .replace(/\\u002f/giu, "/")
            .replaceAll("\\/", "/")
            .match(/https:\/\/[a-z0-9.-]{1,100}\.myworkdayjobs\.com\/[a-z0-9_.~%/-]{1,600}/giu) ??
          [],
      );
      workdayPostingUrls = [...new Set(found)]
        .filter((url) => url.toLowerCase().includes(requisition))
        .slice(0, 20);
    }
  }
  const identifier = structured?.identifier;
  const identifierValue = Array.isArray(identifier)
    ? identifier.find(
        (candidate) =>
          candidate &&
          typeof candidate === "object" &&
          !Array.isArray(candidate) &&
          typeof (candidate as { value?: unknown }).value === "string",
      )
    : identifier;
  const jobLocation = structured?.jobLocation;
  const locationValue = Array.isArray(jobLocation) ? jobLocation[0] : jobLocation;
  const address =
    locationValue && typeof locationValue === "object" && !Array.isArray(locationValue)
      ? (locationValue as { address?: unknown }).address
      : undefined;
  const addressRecord =
    address && typeof address === "object" && !Array.isArray(address)
      ? (address as Record<string, unknown>)
      : undefined;
  const structuredLocation = addressRecord
    ? [addressRecord.addressLocality, addressRecord.addressRegion, addressRecord.addressCountry]
        .filter((part): part is string => typeof part === "string" && part.length > 0)
        .join(", ")
    : undefined;
  // Lever writes its page data already escaped, so "R&D" arrives as "R&amp;D", and puts a literal
  // "\n" between the sections of a description.
  const leverPage = activeHostname === "jobs.lever.co" || activeHostname === "jobs.eu.lever.co";
  const plainName = (value: string): string =>
    leverPage || employerPage
      ? (new DOMParser().parseFromString(value, "text/html").body.textContent ?? value)
      : value;
  const structuredDescription =
    leverPage && typeof structured?.description === "string"
      ? structured.description.replaceAll("\\n", " ")
      : structured?.description;
  const description =
    typeof structuredDescription === "string"
      ? (() => {
          if (structuredDescription.length > 200_000) {
            descriptionUnavailableReason = "source_too_large";
            return undefined;
          }
          const parse = (html: string) => new DOMParser().parseFromString(html, "text/html").body;
          if (employerPage) {
            // Careers sites often write the description's markup already escaped, so reading it
            // once gives the tags as text. Blocks are kept apart: "Team:</p>Core" is two words.
            const spaced = (html: string) =>
              html.replace(/<(?=\/?(?:br|div|h[1-6]|li|ol|p|section|table|td|tr|ul)\b)/giu, " <");
            const once = parse(spaced(structuredDescription));
            const markup = once.textContent ?? "";
            return descriptionText(
              /<\/?(?:br|div|h[1-6]|li|p|span|ul)\b[^>]*>/iu.test(markup)
                ? parse(spaced(markup))
                : once,
            );
          }
          return descriptionText(parse(structuredDescription));
        })()
      : (() => {
          if (ashbyVisiblePosting) {
            const node = document.querySelector(".ashby-job-posting-description");
            if (!node) return undefined;
            // Ashby adds a pay line here that it hides from the reader and that is not part of the
            // employer's description.
            const shown = node.cloneNode(true) as Element;
            for (const child of shown.querySelectorAll<HTMLElement>(":scope > [style]"))
              if (child.style.display === "none") child.remove();
            return descriptionText(shown);
          }
          for (const selector of workdayPage
            ? ['[data-automation-id="jobPostingDescription"]']
            : ["[data-job-description]", ".job__description", ".content", "main article"]) {
            const node = document.querySelector(selector);
            if (node) return descriptionText(node);
          }
          return undefined;
        })();
  if (!description && !descriptionUnavailableReason && !structured && oversizedStructuredSource) {
    descriptionUnavailableReason = "source_too_large";
  }
  const result: RawPageSnapshot = { canonicalUrl: location.href };
  const visibleCompany =
    activeHostname === "boards.greenhouse.io" || activeHostname === "job-boards.greenhouse.io"
      ? text("[data-company-name]", ".company-name") ||
        attribute("alt", "#logo img[alt]", ".logo img[alt]", ".company-logo img[alt]")
      : activeHostname === "jobs.lever.co" || activeHostname === "jobs.eu.lever.co"
        ? text("[data-company-name]", '[data-qa="company-name"]', ".company-name") ||
          attribute("alt", ".main-header-logo img[alt]", ".company-logo img[alt]")
        : activeHostname === "jobs.ashbyhq.com"
          ? text(
              '[data-testid="company-name"]',
              ".ashby-job-posting-heading__company-name",
              "[data-company-name]",
            ) ||
            attribute("alt", '[data-testid="job-posting-header"] img[alt]') ||
            // The tab is titled "<posting> @ <employer>".
            (ashbyVisiblePosting && normalize(document.title)?.startsWith(`${ashbyTitle} @ `)
              ? normalize(normalize(document.title)?.slice(`${ashbyTitle} @ `.length))
              : undefined)
          : undefined;
  // Workday can name the employer with its internal number, as in "2100 NVIDIA USA". The number is
  // dropped only when the rest names the employer in the address, so "100 Thieves" keeps its own.
  const withoutWorkdayNumber = (name: string): string => {
    const rest = workdayPage ? /^\d{2,6}\s+(\S.*)$/u.exec(name.trim())?.[1] : undefined;
    const tenant = activeHostname?.split(".")[0]?.replace(/[^a-z0-9]/gu, "");
    return rest &&
      tenant &&
      rest
        .toLowerCase()
        .replace(/[^a-z0-9]/gu, "")
        .includes(tenant)
      ? rest
      : name;
  };
  const company =
    typeof organizationName === "string"
      ? plainName(withoutWorkdayNumber(organizationName))
      : visibleCompany;
  const externalJobId =
    typeof structured?.identifier === "string"
      ? structured.identifier
      : identifierValue && typeof identifierValue === "object" && !Array.isArray(identifierValue)
        ? (identifierValue as { value?: unknown }).value
        : text("[data-job-id]", "[data-requisition-id]");
  // A Workday posting in several places can show only how many there are, which is not a place.
  const workdayLocation = workdayPage ? text('[data-automation-id="locations"] dd') : undefined;
  const publicLocation =
    structuredLocation ||
    (workdayPage
      ? /^\d+ locations$/iu.test(workdayLocation ?? "")
        ? undefined
        : workdayLocation
      : text(
          "[data-job-location]",
          ".job__location",
          ".location",
          ".posting-categories .location",
        ));
  // Workday's structured data says "telecommute" for roles the page itself labels otherwise, so
  // when the page shows its own remote type only that label counts.
  const workdayRemoteType = workdayPage
    ? document.querySelector('[data-automation-id="remoteType"]')
    : null;
  const explicitWorkMode = workdayRemoteType
    ? normalizedWorkMode(
        normalize(
          (workdayRemoteType.querySelector("dd") ?? workdayRemoteType).textContent,
        )?.replace(/^remote type\s*/iu, ""),
      )
    : (normalizedWorkMode(structured?.jobLocationType) ??
      normalizedWorkMode(
        text("[data-job-work-mode]", "[data-workplace-type]", ".workplace-type"),
      ) ??
      normalizedWorkMode(
        activeHostname === "jobs.lever.co" || activeHostname === "jobs.eu.lever.co"
          ? text(".posting-categories .workplaceTypes")
          : undefined,
      ));
  // Ashby's structured data says "telecommute" for hybrid roles too. When the page shows its own
  // posting details, only their location type counts.
  const ashbyDetails = ashbyTitle
    ? document.querySelector(".ashby-job-posting-left-pane")
    : undefined;
  const ashbyLocationType = ashbyDetails
    ? [...ashbyDetails.querySelectorAll("h2")].find(
        (heading) => normalize(heading.textContent) === "Location Type",
      )?.nextElementSibling?.textContent
    : undefined;
  const separatedLocation = splitLocation(
    publicLocation,
    ashbyDetails ? normalizedWorkMode(normalize(ashbyLocationType)) : explicitWorkMode,
  );
  const title =
    typeof structured?.title === "string"
      ? plainName(structured.title)
      : workdayPage
        ? text('[data-automation-id="jobPostingHeader"]')
        : (ashbyTitle ?? text("h1", "[data-job-title]", ".posting-headline h2"));
  if (company) result.company = company;
  if (description) result.description = description;
  if (descriptionUnavailableReason)
    result.descriptionUnavailableReason = descriptionUnavailableReason;
  if (typeof externalJobId === "string" && externalJobId) result.externalJobId = externalJobId;
  if (separatedLocation.location) result.location = separatedLocation.location;
  if (separatedLocation.workMode) result.workMode = separatedLocation.workMode;
  if (title) result.title = title;
  if (workdayPostingUrls.length > 0) result.workdayPostingUrls = workdayPostingUrls;
  return result;
}
