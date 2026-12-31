import type { RawPageSnapshot } from "./job-capture";

/**
 * Reads one job posting from any website that has no reader of its own (ADR-069). It runs only
 * after the user invokes the extension on the page.
 *
 * Sources, in order: the page's schema.org `JobPosting` data (JSON-LD, then microdata), then the
 * visible page. Structured data is used only when it describes the posting in the address or on
 * screen, because careers sites swap postings without loading a page and list related jobs. Nothing
 * is guessed: a value the page does not give stays missing, and the user is told what is missing.
 *
 * chrome.scripting serializes this function, so it must remain self-contained.
 */
export function captureWebsiteJobPage(): RawPageSnapshot {
  type Data = Record<string, unknown>;
  const MAXIMUM_SOURCE = 200_000;
  const MAXIMUM_DESCRIPTION = 50_000;
  const result: RawPageSnapshot = { canonicalUrl: location.href };

  const page = new URL(location.href);

  const squashed = (value: string | null | undefined): string =>
    (value ?? "").replace(/\s+/gu, " ");
  const squash = (value: string | null | undefined): string => squashed(value).trim();
  const key = (value: string): string => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  const isData = (value: unknown): value is Data =>
    Boolean(value) && typeof value === "object" && !Array.isArray(value);
  const first = (value: unknown): unknown => (Array.isArray(value) ? value[0] : value);
  const parse = (html: string): HTMLElement =>
    new DOMParser().parseFromString(html, "text/html").body;
  // Blocks are kept apart: "Team:</p>Core" is two words.
  const spaced = (html: string): string =>
    html.replace(
      /<(?=\/?(?:article|br|dd|div|dl|dt|h[1-6]|li|ol|p|section|table|td|th|tr|ul)\b)/giu,
      " <",
    );
  /** The text of page data, which careers sites often write with its markup already escaped. */
  const pageData = (value: string): HTMLElement => {
    let body = parse(spaced(value));
    for (let pass = 0; pass < 2; pass += 1) {
      const text = body.textContent ?? "";
      if (!/<\/?[a-z][a-z0-9]*\b[^>]*>|&(?:#\d+|#x[\da-f]+|[a-z]{2,8});/iu.test(text)) break;
      body = parse(spaced(text));
    }
    for (const hidden of body.querySelectorAll("script, style, noscript, template"))
      hidden.remove();
    return body;
  };
  const plain = (value: string): string => squash(pageData(value).textContent);
  const ITEM = "\u0000";
  const ITEM_END = "\u0001";
  const block =
    /^(?:address|article|aside|blockquote|br|dd|details|div|dl|dt|figcaption|figure|h[1-6]|hr|li|main|ol|p|pre|section|summary|table|tr|ul)$/iu;
  /**
   * The lines of a text whose blocks end in a line break. A list item gets a bullet, because the
   * browser draws its own and it is not in the text. Only layout is added, never a word.
   */
  const lines = (text: string): string => {
    const result: string[] = [];
    let item = false;
    for (const part of text.split("\n")) {
      if (part.includes(ITEM_END)) item = false;
      if (part.includes(ITEM)) item = true;
      const line = squash(part.replaceAll(ITEM, "").replaceAll(ITEM_END, ""));
      if (!line) continue;
      // Some employers type the bullet themselves.
      result.push(item && !/^(?:[•●▪◦‣]|[*–-]\s)/u.test(line) ? `• ${line}` : line);
      item = false;
    }
    return result.join("\n");
  };
  /** What stands before and after an element's text when its lines are kept. */
  const edges = (element: Element, otherwise: string): [string, string] =>
    /^li$/iu.test(element.tagName)
      ? [`\n${ITEM}`, `\n${ITEM_END}`]
      : block.test(element.tagName)
        ? ["\n", "\n"]
        : [otherwise, otherwise];
  /** The lines of page data. Data without any markup already has its lines, if it has them at all. */
  const plainLines = (value: string): string => {
    const body = pageData(value);
    if (body.childElementCount === 0) return lines(body.textContent ?? "");
    const parts: string[] = [];
    const walk = (node: Node): void => {
      if (node.nodeType === 3) parts.push(squashed(node.textContent));
      if (node.nodeType !== 1) return;
      const [before, after] = edges(node as Element, "");
      parts.push(before);
      for (const child of node.childNodes) walk(child);
      parts.push(after);
    };
    for (const child of body.childNodes) walk(child);
    return lines(parts.join(""));
  };
  const textValue = (value: unknown): string | undefined => {
    const single = first(value);
    if (typeof single === "number") return String(single);
    if (typeof single !== "string" || single.length > MAXIMUM_SOURCE) return undefined;
    const text = plain(single);
    return text && !/^(?:null|undefined|none|n\/?a|-+)$/iu.test(text) ? text : undefined;
  };

  const ignored =
    "script, style, noscript, template, svg, iframe, nav, header, footer, form, button, select, dialog, [hidden], [role='navigation'], [role='banner'], [role='contentinfo'], [role='search'], [role='dialog']";
  const visible = (element: Element): boolean => {
    // aria-hidden is not used: a cookie notice marks the whole page behind it that way.
    if (element.closest("[hidden]")) return false;
    const check = (element as { checkVisibility?: (options?: object) => boolean }).checkVisibility;
    return typeof check === "function"
      ? check.call(element, { opacityProperty: true, visibilityProperty: true })
      : true;
  };
  const headings: { node: Element; text: string }[] = [...document.querySelectorAll("h1")]
    .filter(visible)
    .map((node) => ({ node, text: squash(node.textContent) }))
    .filter((heading) => heading.text.length > 0);
  const tabTitle = squash(document.title);

  // Hiring platforms put many employers on one site. Their own name is on every page, so there the
  // employer is the subdomain or the first part of the path, never the platform.
  const platform =
    /^(?:rippling|smartrecruiters|workable|jobvite|gem|icims|paylocity|paycomonline|ultipro|ukg|bamboohr|recruitee|teamtailor|personio|breezy|jazzhr|applytojob|pinpointhq|oraclecloud|successfactors|taleo|adp|dayforcehcm|comeet|eightfold|avature|freshteam|zohorecruit|jobscore|trakstar|hrmdirect|theapplicantmanager|polymer|welcometothejungle|wellfound|ycombinator|builtin|themuse|usajobs|governmentjobs|kula|traffit|softgarden|factorialhr|join)$/u;
  const general =
    /^(?:www\d*|jobs?|careers?|apply|ats|boards?|work|hire|hiring|recruiting|recruitment|talent|join|global|corporate|corp|about|search|explore|o|j|.{1,2}|[a-z]{2}-[a-z]{2})$/u;
  const hostLabels = page.hostname.toLowerCase().split(".").slice(0, -1);
  const onPlatform = hostLabels.some((part) => platform.test(part));
  const employerLabel = [
    ...hostLabels.filter((part) => !platform.test(part)),
    ...(onPlatform ? page.pathname.toLowerCase().split("/").filter(Boolean).slice(0, 2) : []),
  ]
    .find((part) => !general.test(part))
    ?.replace(/^(?:careers?|jobs?)-/u, "")
    .replace(/[^a-z0-9]/gu, "");

  // --- Structured data -------------------------------------------------------------------------
  const postings: Data[] = [];
  const isPosting = (value: Data): boolean =>
    [value["@type"]]
      .flat()
      .some((type) => typeof type === "string" && /(?:^|[/#:])JobPosting$/u.test(type));
  const collect = (value: unknown, depth: number): void => {
    if (depth > 8 || postings.length >= 200) return;
    if (Array.isArray(value)) {
      for (const item of value) collect(item, depth + 1);
      return;
    }
    if (!isData(value)) return;
    if (isPosting(value)) {
      postings.push(value);
      return;
    }
    for (const item of Object.values(value)) if (typeof item === "object") collect(item, depth + 1);
  };
  for (const node of document.querySelectorAll('script[type^="application/ld+json" i]')) {
    const source = node.textContent ?? "";
    if (source.length > 1_000_000) continue;
    try {
      collect(JSON.parse(source), 0);
    } catch {
      try {
        // Many sites leave raw line breaks inside the strings, which JSON does not allow.
        // biome-ignore lint/suspicious/noControlCharactersInRegex: these are the characters removed
        collect(JSON.parse(source.replace(/[\u0000-\u001f]+/gu, " ")), 0);
      } catch {
        // Malformed page-owned data is ignored, never reported.
      }
    }
  }
  if (postings.length === 0) {
    const property = (root: Element, name: string): Element | null =>
      root.querySelector(`[itemprop~="${name}"]`);
    const value = (element: Element | null, html = false): string | undefined =>
      element
        ? (element.getAttribute("content") ??
          element.getAttribute("datetime") ??
          (html ? element.innerHTML : (element.textContent ?? undefined)))
        : undefined;
    for (const root of document.querySelectorAll('[itemtype*="schema.org/JobPosting"]')) {
      const organization = property(root, "hiringOrganization");
      const place = property(root, "jobLocation");
      const part = (name: string) => (place ? value(property(place, name)) : undefined);
      const parts = {
        addressLocality: part("addressLocality"),
        addressRegion: part("addressRegion"),
        addressCountry: part("addressCountry"),
      };
      postings.push({
        title: value(property(root, "title")),
        description: value(property(root, "description"), true),
        identifier: value(property(root, "identifier")),
        validThrough: value(property(root, "validThrough")),
        jobLocationType: value(property(root, "jobLocationType")),
        hiringOrganization: organization
          ? (value(property(organization, "name")) ?? value(organization))
          : undefined,
        jobLocation: place
          ? { address: Object.values(parts).some(Boolean) ? parts : value(place) }
          : undefined,
      });
    }
  }

  let address = location.href.toLowerCase();
  try {
    address = decodeURIComponent(address);
  } catch {
    // A malformed escape leaves the address as it is.
  }
  const identifierOf = (posting: Data): string | undefined => {
    const values = [posting.identifier].flat().map((item) => (isData(item) ? item.value : item));
    const found = values.find(
      (item) => typeof item === "number" || (typeof item === "string" && item.trim() !== ""),
    );
    return found === undefined ? undefined : String(found).trim();
  };
  const inAddress = (identifier: string | undefined): boolean => {
    const wanted = identifier?.toLowerCase();
    if (!wanted || wanted.length < 3 || wanted.length > 200) return false;
    for (let at = address.indexOf(wanted); at >= 0; at = address.indexOf(wanted, at + 1)) {
      const around = `${address[at - 1] ?? ""}${address[at + wanted.length] ?? ""}`;
      if (!/[a-z0-9]/u.test(around)) return true;
    }
    return false;
  };
  /** 2: named by the address or the page's main heading. 1: only its title is on the page. */
  const rank = (posting: Data): 0 | 1 | 2 => {
    if (inAddress(identifierOf(posting))) return 2;
    const title = key(textValue(posting.title) ?? "");
    if (!title) return 0;
    if (headings.some((heading) => key(heading.text) === title)) return 2;
    return key(tabTitle).includes(title) ||
      headings.some((heading) => key(heading.text).includes(title))
      ? 1
      : 0;
  };
  const choose = (level: 1 | 2): Data | undefined => {
    const matches = postings.filter((posting) => rank(posting) >= level);
    // The same posting is often written twice. Different ones are never chosen between.
    const distinct = new Set(
      matches.map((posting) => `${identifierOf(posting)}\0${key(textValue(posting.title) ?? "")}`),
    );
    return distinct.size === 1 ? matches[0] : undefined;
  };
  const posting = choose(2) ?? (postings.some((item) => rank(item) === 2) ? undefined : choose(1));

  // --- The visible page ------------------------------------------------------------------------
  /** The text a person can read under an element, without menus, forms and other jobs. */
  const readableParts = (root: Element, keepLines: boolean): string => {
    const parts: string[] = [];
    let length = 0;
    const walk = (node: Node): void => {
      if (length > MAXIMUM_SOURCE) return;
      if (node.nodeType === 3) {
        const text = node.textContent ?? "";
        parts.push(squashed(text));
        length += text.length;
        return;
      }
      if (node.nodeType !== 1) return;
      const element = node as Element;
      if (element !== root && (element.matches(ignored) || !visible(element))) return;
      // Icon fonts draw a picture from a word that is not part of the text.
      if (element.matches("[aria-hidden='true']") && (element.textContent ?? "").length <= 40)
        return;
      const heading = element.querySelector(":scope > h2, :scope > h3, :scope > h4");
      if (
        element !== root &&
        !element.querySelector("h1") &&
        /^(?:(?:similar|related|recommended|other|more|recently viewed|latest) (?:jobs|roles|positions|openings|opportunities|postings|vacancies)|you (?:may|might) also like|jobs you might)/iu.test(
          squash(heading?.textContent),
        )
      )
        return;
      const inline =
        /^(?:a|abbr|b|bdi|bdo|cite|code|em|font|i|kbd|mark|q|s|small|span|strong|sub|sup|time|u|wbr)$/iu.test(
          element.tagName,
        );
      const gap = inline ? "" : " ";
      const [before, after] = keepLines ? edges(element, gap) : [gap, gap];
      parts.push(before);
      for (const child of element.childNodes) walk(child);
      parts.push(after);
    };
    walk(root);
    return parts.join("");
  };
  const readable = (root: Element): string => squash(readableParts(root, false));
  const generalHeading =
    /^(?:careers?|jobs?|job (?:details?|description|search|openings?)|(?:all |current |open |our )*(?:jobs|roles|positions|openings|vacancies|opportunities)|search(?: jobs| results)?|join (?:us|our team)|home|welcome|apply(?: now)?|page not found|not found|error|sign in|log in)\b[^\p{L}\p{N}]*$/iu;
  const jobWords = [
    /\b(?:responsibilit|what you(?:'|’)?ll (?:do|be doing)|what you will (?:do|be doing)|duties|day[- ]to[- ]day|in this role|about the (?:role|job|position)|job (?:description|summary))/iu,
    /\b(?:qualifications?|requirements?|what you(?:'|’)?ll (?:need|bring)|what we(?:'|’)?re looking for|years of experience|skills)\b/iu,
    /\b(?:salary|compensation|pay (?:range|&)|benefits|per (?:hour|year)|full[- ]time|part[- ]time|contract)\b/iu,
    /\b(?:equal opportunity|regardless of race|reasonable accommodation)/iu,
  ];
  const describesAJob = (text: string): boolean =>
    text.length >= 400 && jobWords.filter((words) => words.test(text)).length >= 2;

  const landmarks = [
    ...document.querySelectorAll("main, [role='main'], article, #main, #content"),
  ].filter(visible);
  const mainHeadings = headings.filter((item) => !generalHeading.test(item.text));
  // Without a main heading of its own, a posting's title is a smaller heading the tab repeats.
  const tabParts = tabTitle.split(/\s+[|–—·•:@-]\s+/u).map(key);
  const smallerHeadings = (): typeof headings =>
    [...document.querySelectorAll("h2, h3, h4")]
      .filter(visible)
      .map((node) => ({ node, text: squash(node.textContent) }))
      .filter(
        ({ text }) =>
          key(text).length >= 5 &&
          tabParts.includes(key(text)) &&
          !generalHeading.test(text) &&
          !/\b(?:careers?|jobs?)$/iu.test(text) &&
          key(text) !== employerLabel,
      )
      .slice(0, 5);
  let heading =
    mainHeadings.find(({ node }) => landmarks.some((item) => item.contains(node))) ??
    mainHeadings[0];
  let area = landmarks.find((item) => heading && item.contains(heading.node)) ?? landmarks[0];
  if (!heading) {
    // Such a page often lists other jobs beside this one and names it in both places, so the
    // smallest part that describes a job around one of its titles is the posting.
    let shortest = Number.POSITIVE_INFINITY;
    for (const candidate of smallerHeadings()) {
      heading ??= candidate;
      let around = candidate.node.parentElement;
      while (around && !describesAJob(readable(around))) around = around.parentElement;
      const length = around ? readable(around).length : shortest;
      if (around && length < shortest) {
        shortest = length;
        heading = candidate;
        area = around;
      }
    }
  }
  let pageText: string | undefined;
  let pageTextRoot: Element | undefined;
  const visibleText = (): string => {
    if (pageText === undefined) {
      pageTextRoot = area;
      pageText = area ? readable(area) : "";
      if (pageText.length < 400 && document.body) {
        pageTextRoot = document.body;
        pageText = readable(document.body);
      }
    }
    return pageText;
  };

  const readsLikeAPosting = (): boolean => {
    const text = visibleText();
    const canApply = [
      ...document.querySelectorAll("a, button, input[type='submit'], [role='button']"),
    ].some(
      (control) =>
        visible(control) &&
        /^(?:apply\b|submit (?:your )?(?:resume|cv|application)|i(?:'|’)?m interested|start (?:your )?application|easy apply)/iu.test(
          squash(
            control.textContent ||
              control.getAttribute("value") ||
              control.getAttribute("aria-label"),
          ),
        ),
    );
    return canApply && describesAJob(text);
  };

  /**
   * A careers page that lists the openings can also show one of them in full, with an Apply button.
   * Its address is the list's own and its tab does not name the job, or it links to postings filed
   * under its address.
   */
  const listsPostings = (title: string): boolean => {
    const path = page.pathname.toLowerCase().replace(/\/+$/u, "");
    const last = path
      .split("/")
      .filter((part) => part && !/^(?:[a-z]{2}(?:[-_][a-z]{2})?|global|index\.\w+)$/u.test(part))
      .at(-1);
    const namesPosting = [...page.searchParams].some(
      ([name, value]) =>
        value !== "" &&
        /^(?:gh_jid|jid|jk|p?id|career_job_req_id|(?:job|posting|position|opening|req|requisition|vacancy)_?(?:id|no|seqno|reqid)?)$/iu.test(
          name,
        ),
    );
    const listAddress =
      !namesPosting &&
      (last === undefined ||
        /^(?:careers?|(?:(?:all|current|open|our|job)-?)*(?:jobs?|positions|openings|roles|vacancies|opportunities)|search|results|hiring|join(?:-us|-our-team)?|work-(?:with|for|at)-[a-z-]+)$/u.test(
          last,
        ));
    if (listAddress && !key(tabTitle).includes(key(title))) return true;
    const below = new Set<string>();
    for (const link of document.querySelectorAll<HTMLAnchorElement>("a[href]")) {
      let target: URL;
      try {
        target = new URL(link.getAttribute("href") ?? "", page.href);
      } catch {
        continue;
      }
      const targetPath = target.pathname.toLowerCase().replace(/\/+$/u, "");
      if (target.host !== page.host || !targetPath.startsWith(`${path}/`)) continue;
      const rest = targetPath.slice(path.length + 1);
      if (
        /[\d-]/u.test(rest) &&
        !/^(?:apply|application|share|refer|print|e?mail|save|log-?in|sign-?in)/u.test(rest) &&
        !link.closest("nav, header, footer, [role='navigation']") &&
        visible(link)
      )
        below.add(targetPath);
    }
    return below.size >= (listAddress ? 1 : 3);
  };

  if (!posting) {
    // Several postings and no way to tell which one is open: a list, not a posting.
    if (
      !heading ||
      heading.text.length > 240 ||
      !readsLikeAPosting() ||
      listsPostings(heading.text)
    )
      return result;
  }

  // --- Title, company, place -------------------------------------------------------------------
  const title = textValue(posting?.title) ?? (posting ? undefined : heading?.text);
  if (title) result.title = title;

  const organization = first(posting?.hiringOrganization);
  const named = textValue(
    isData(organization) ? (organization.name ?? organization.legalName) : organization,
  );
  /**
   * The employer as the page names itself, accepted only when it agrees with the site's own
   * address, so a platform's or an agency's name is never taken for the employer's.
   */
  const companyFromPage = (): string | undefined => {
    const label = employerLabel;
    if (!label || label.length < 3) return undefined;
    const candidates = [
      document.querySelector('meta[property="og:site_name"]')?.getAttribute("content"),
      document.querySelector('meta[name="application-name"]')?.getAttribute("content"),
      ...tabTitle.split(/\s+[|–—·•:@-]\s+|\s+at\s+/u).reverse(),
      ...[...document.querySelectorAll("header img[alt], a[href='/'] img[alt]")].map((image) =>
        image.getAttribute("alt"),
      ),
      ...[...document.querySelectorAll("h2, h3, h4, strong, b")].map((node) =>
        /^about\s+(\S.{1,60})$/iu.exec(squash(node.textContent))?.[1]?.replace(/[:.]$/u, ""),
      ),
    ];
    let near: string | undefined;
    for (const candidate of candidates) {
      const name = squash(candidate)
        .replace(/^(?:(?:careers?|jobs?|work(?:ing)?) (?:at|with)|join)\s+/iu, "")
        .replace(/\s*(?:[-|–—]\s*)?\b(?:careers?(?: site| page)?|jobs?|logo|home(?:page)?)$/iu, "")
        .trim();
      const compact = key(name);
      if (compact.length < 3 || name.length > 80 || compact === key(title ?? "")) continue;
      if (compact === label) return name;
      if (compact.startsWith(label) || label.startsWith(compact)) near ??= name;
    }
    return near;
  };
  const company = named ?? companyFromPage();
  if (company) result.company = company;

  const placeText = (value: unknown): string | undefined => {
    if (!isData(value)) return textValue(value);
    const parts = [value.addressLocality, value.addressRegion, value.addressCountry]
      .map((part) => {
        const single = first(part);
        return textValue(isData(single) ? single.name : single);
      })
      .filter((part): part is string => part !== undefined)
      .flatMap((part) => part.split(",").map(squash))
      .filter((part) => part.length > 0);
    return parts.filter((part, at) => parts.indexOf(part) === at).join(", ") || undefined;
  };
  const place = first(posting?.jobLocation);
  const structuredPlace = isData(place)
    ? (placeText(first(place.address)) ?? textValue(place.name))
    : textValue(place);
  const remote = [posting?.jobLocationType]
    .flat()
    .some((type) => typeof type === "string" && /telecommute|remote/iu.test(type));
  /**
   * Whether text beside a "Location" label can be a place or a remote or hybrid statement. A note in
   * brackets, a remark about pay and a sentence are not: they are reported as missing, not guessed.
   */
  const looksLikeAPlace = (text: string): boolean => {
    if (/^[([{].*[)\]}]$/u.test(text)) return false;
    if (
      /\b(?:market rates?|salar(?:y|ies)|compensation|calculator|benefits|equity|per (?:hour|year|month)|pay (?:range|varies|depends))\b/iu.test(
        text,
      )
    )
      return false;
    if (/\b(?:remote|hybrid|on-?site|in-office|anywhere|worldwide)\b/iu.test(text)) return true;
    // Place names are capitalized, or are in a script that has no capitals.
    return (
      /(?:^|[^\p{L}])[\p{Lu}\p{Lt}\p{Lo}]/u.test(text) &&
      !/\b(?:is|are|was|you|your|we|will|may|depends|varies|based on)\b/u.test(text)
    );
  };
  const locationFromPage = (): string | undefined => {
    const accept = (value: string | null | undefined): string | undefined => {
      const text = squash(value).replace(/^(?:job |work |primary )?locations?\s*:?\s*/iu, "");
      return text.length >= 2 &&
        text.length <= 120 &&
        /\p{L}/u.test(text) &&
        !/^(?:s|all|any|select|search|filter|map|view|see|show|change|choose|multiple|various|\d+ locations?)\b/iu.test(
          text,
        ) &&
        looksLikeAPlace(text)
        ? text
        : undefined;
    };
    const usable = (element: Element): boolean =>
      visible(element) &&
      !element.closest("nav, footer, form, select, [role='search'], [role='navigation']");
    const scope = area ?? document.body;
    for (const selector of [
      '[itemprop~="jobLocation"]',
      "[data-job-location]",
      '[class*="job-location" i], [id*="job-location" i], [class*="joblocation" i]',
      '[class*="location" i], [id*="location" i], [data-testid*="location" i], [data-automation*="location" i]',
    ])
      for (const element of scope.querySelectorAll(selector)) {
        const text = usable(element) ? accept(element.textContent) : undefined;
        if (text) return text;
      }
    // A pin drawn beside the place, as a picture or as an icon font's word.
    const pins =
      '[data-icon*="location" i], [data-icon*="map-" i], [class*="map-marker" i], [class*="map-pin" i], [class*="location" i]';
    const pinned: { group: Element | null | undefined; text: string }[] = [];
    for (const icon of scope.querySelectorAll(`${pins}, i, span`)) {
      const word = squash(icon.textContent);
      const pin =
        word === "" ? icon.matches(pins) : /^(?:place|location_on|location_pin)$/u.test(word);
      if (!pin || !usable(icon)) continue;
      const text =
        accept(icon.nextElementSibling?.textContent) ??
        accept(icon.parentElement ? readable(icon.parentElement) : undefined);
      if (text) pinned.push({ group: icon.parentElement?.parentElement, text });
    }
    if (pinned[0]) {
      // A posting in several places can show one pin for each, side by side.
      const together = [
        ...new Set(
          pinned.filter(({ group }) => group === pinned[0]?.group).map(({ text }) => text),
        ),
      ].join("; ");
      return together.length <= 240 ? together : pinned[0].text;
    }
    // "Location: Paris" on a line of its own.
    // biome-ignore lint/performance/useDomNodeTextContent: the lines a person sees are what counts
    const lines = ((scope as HTMLElement).innerText ?? "").split("\n").map(squash);
    const line = lines.find((item) =>
      /^(?:job |work |primary )?locations?\s*:\s*\S.{1,80}$/iu.test(item),
    );
    if (line && accept(line)) return accept(line);
    for (const label of scope.querySelectorAll("dt, th, strong, b, span, h2, h3, h4, p, div")) {
      if (
        label.childElementCount === 0 &&
        /^(?:job |work |primary )?locations?\s*:?$/iu.test(squash(label.textContent)) &&
        usable(label)
      ) {
        // The label can be wrapped on its own: <h4><span>Location</span></h4><p>Paris</p>.
        let whole: Element = label;
        while (
          !whole.nextElementSibling &&
          whole.parentElement &&
          whole.parentElement !== scope &&
          squash(whole.parentElement.textContent) === squash(label.textContent)
        )
          whole = whole.parentElement;
        const text = accept(whole.nextElementSibling?.textContent);
        if (text) return text;
      }
    }
    return placeUnderTitle();
  };
  /**
   * A place on a line of its own right under the title, with no label: "United States",
   * "Seattle, WA", "Remote - USA". Every part must be a known country, a state of the United States or
   * a city with one of those, or say remote or hybrid; anything else stays missing.
   */
  const placeUnderTitle = (): string | undefined => {
    const start = heading?.node;
    if (!start) return undefined;
    const names = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });
    const known = new Set(["usa", "us", "u.s.", "u.s.a.", "uk", "u.k.", "england", "scotland"]);
    for (let a = 65; a <= 90; a++)
      for (let b = 65; b <= 90; b++) {
        const name = names.of(String.fromCharCode(a, b));
        if (name && name !== "Unknown Region") known.add(name.toLowerCase());
      }
    const codes = new Set(
      "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY".split(
        " ",
      ),
    );
    const states = new Set(
      "alabama|alaska|arizona|arkansas|california|colorado|connecticut|delaware|district of columbia|florida|georgia|hawaii|idaho|illinois|indiana|iowa|kansas|kentucky|louisiana|maine|maryland|massachusetts|michigan|minnesota|mississippi|missouri|montana|nebraska|nevada|new hampshire|new jersey|new mexico|new york|north carolina|north dakota|ohio|oklahoma|oregon|pennsylvania|rhode island|south carolina|south dakota|tennessee|texas|utah|vermont|virginia|washington|west virginia|wisconsin|wyoming".split(
        "|",
      ),
    );
    const isPlace = (text: string): boolean => {
      const parts = text.split(",").map(squash);
      const last = parts.at(-1) ?? "";
      if (parts.length === 1) return known.has(last.toLowerCase());
      return (
        parts.length <= 4 &&
        (codes.has(last) || states.has(last.toLowerCase()) || known.has(last.toLowerCase())) &&
        parts.slice(0, -1).every((part) => /^\p{Lu}[\p{L}\p{M}.'’ -]{0,40}$/u.test(part))
      );
    };
    const isMode = (text: string): boolean =>
      /^(?:(?:fully |100% )?remote|hybrid|on-?site|in[- ]office)$/iu.test(text);
    const read = (text: string): string | undefined => {
      if (text.length < 2 || text.length > 160) return undefined;
      const parts = text
        .replace(/\s*\(([^()]*)\)$/u, " - $1")
        .split(/\s*[|•·;/]\s*|\s+[-–—]\s+|\s+or\s+/u)
        .map(squash)
        .filter(Boolean);
      return parts.some(isPlace) && parts.every((part) => isPlace(part) || isMode(part))
        ? text
        : undefined;
    };
    // The few short lines after the title. A longer text is the posting itself.
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let lines = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (
        !parent ||
        !(start.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) ||
        start.contains(node)
      )
        continue;
      const text = squash(node.textContent);
      if (
        !text ||
        parent.closest(
          "script, style, noscript, nav, footer, form, select, button, [role='search'], [role='navigation']",
        ) ||
        !visible(parent)
      )
        continue;
      if (text.length > 160 || ++lines > 6) return undefined;
      const place = read(text) ?? read(squash(parent.textContent));
      if (place) return place;
    }
    return undefined;
  };
  const applicantPlace = first(posting?.applicantLocationRequirements);
  // "Remote" is a place only when the page says the job is remote and gives no other.
  const jobPlace =
    structuredPlace ??
    (remote
      ? (textValue(isData(applicantPlace) ? applicantPlace.name : applicantPlace) ?? "Remote")
      : locationFromPage());
  if (jobPlace) result.location = jobPlace;

  // --- Description -----------------------------------------------------------------------------
  // Every choice below is made on the text as one line. Its lines are added last.
  let description: string | undefined;
  let descriptionLines = (): string => "";
  const structuredDescription = first(posting?.description);
  if (typeof structuredDescription === "string") {
    if (structuredDescription.length > MAXIMUM_SOURCE)
      result.descriptionUnavailableReason = "source_too_large";
    else {
      description = plain(structuredDescription) || undefined;
      descriptionLines = () => plainLines(structuredDescription);
    }
  }
  // Some sites put only a summary in their data. The whole posting is then the one on screen.
  if (!result.descriptionUnavailableReason && (description?.length ?? 0) < 600) {
    const shown = visibleText();
    if (shown.length > 400 && shown.length > (description?.length ?? 0) * 2) {
      description = shown;
      descriptionLines = () => (pageTextRoot ? lines(readableParts(pageTextRoot, true)) : "");
    }
  }
  // Part of a description is never presented as the whole.
  if (description && description.length > MAXIMUM_DESCRIPTION)
    result.descriptionUnavailableReason = "too_long";
  else if (description) {
    const text = descriptionLines();
    // The layout may add a little. It never makes a description too long to share.
    result.description = text && text.length <= MAXIMUM_DESCRIPTION ? text : description;
  }

  // Sites also mark hybrid jobs as remote. The page's own words win over the marking.
  if (remote && !/\bhybrid\b/iu.test(`${title ?? ""} ${jobPlace ?? ""} ${description ?? ""}`))
    result.workMode = "remote";

  // --- Closed postings -------------------------------------------------------------------------
  const until = first(posting?.validThrough);
  const untilTime = typeof until === "string" ? Date.parse(until) : Number.NaN;
  // A date without a time zone can end a day later where the job is.
  const expired = Number.isFinite(untilTime) && untilTime + 36 * 3_600_000 < Date.now();
  const saysClosed = [...document.querySelectorAll("h1, h2, h3, p, div, span, strong")].some(
    (element) => {
      if (element.childElementCount > 2) return false;
      const text = squash(element.textContent);
      return (
        text.length <= 200 &&
        /^(?:sorry,? |unfortunately,? |we(?:'|’)?re sorry,? (?:but )?)?(?:this|the) (?:job|position|role|posting|vacancy|requisition|opening|opportunity)(?: posting| opening)? (?:is|has|has been|is currently)(?: now| been)? (?:no longer (?:available|accepting|open|active)|closed|filled|expired)/iu.test(
          text,
        ) &&
        visible(element)
      );
    },
  );
  if (expired || saysClosed) result.postingClosed = true;

  // --- A careers page in front of Workday (ADR-064 amendment) ----------------------------------
  const identifier = posting ? identifierOf(posting) : undefined;
  if (identifier) {
    result.externalJobId = identifier;
    const requisition = identifier.toLowerCase();
    if (requisition.length >= 3 && posting && rank(posting) === 2) {
      // The address is in the Apply link, or in the page's own data when a script opens it.
      const sources = [
        ...[...document.querySelectorAll<HTMLAnchorElement>("a[href]")].map((link) => link.href),
        ...[...document.querySelectorAll<HTMLScriptElement>("script:not([src])")].map(
          (script) => script.textContent ?? "",
        ),
      ].filter((source) => source.includes("myworkdayjobs.com"));
      const urls = sources.flatMap(
        (source) =>
          source
            .replace(/\\u002f/giu, "/")
            .replaceAll("\\/", "/")
            .match(/https:\/\/[a-z0-9.-]{1,100}\.myworkdayjobs\.com\/[a-z0-9_.~%/-]{1,600}/giu) ??
          [],
      );
      const matching = [...new Set(urls)]
        .filter((url) => url.toLowerCase().includes(requisition))
        .slice(0, 20);
      if (matching.length > 0) result.workdayPostingUrls = matching;
    }
  }
  return result;
}
