/**
 * What a page on an unknown website shows a person (ADR-071). Everything here only reads. Text is
 * the page's own and untrusted: it is compared and shown, never followed.
 */
export type View = Window & typeof globalThis;

const MAXIMUM_NODES = 30_000;
const MAXIMUM_TEXT = 1_000;
const refused = () => new Error("WebsiteInspectionUnavailable");

/** Every element in page order, including those inside open shadow roots. */
export function deepElements(root: ParentNode): Element[] {
  const found: Element[] = [];
  const walk = (parent: ParentNode) => {
    for (const element of Array.from(parent.children)) {
      if (found.length >= MAXIMUM_NODES) throw refused();
      found.push(element);
      if (element.shadowRoot) walk(element.shadowRoot);
      walk(element);
    }
  };
  walk(root);
  return found;
}

/** The parent as a person sees it: a shadow root's content stands inside its host. */
export function parentOf(element: Element): Element | null {
  if (element.parentElement) return element.parentElement;
  const root = element.getRootNode();
  return "host" in root ? (root as ShadowRoot).host : null;
}

export function closestDeep(element: Element, selector: string): Element | null {
  for (let node: Element | null = element; node; node = parentOf(node))
    if (node.matches(selector)) return node;
  return null;
}

export const containsDeep = (outer: Element, inner: Element): boolean => {
  for (let node: Element | null = inner; node; node = parentOf(node))
    if (node === outer) return true;
  return false;
};

/**
 * Whether a person can see this element: no hidden ancestor, a box of its own, and a place on the
 * page. A field moved off the page or shrunk to nothing is a trap for programs, or an answer the
 * page wants without showing it, and is never touched.
 */
export function visible(element: Element): boolean {
  const view = element.ownerDocument.defaultView;
  if (!view || !element.isConnected) return false;
  for (let node: Element | null = element; node; node = parentOf(node)) {
    const style = view.getComputedStyle(node);
    if (
      node.hasAttribute("hidden") ||
      node.hasAttribute("inert") ||
      node.getAttribute("aria-hidden") === "true" ||
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.visibility === "collapse" ||
      Number.parseFloat(style.opacity || "1") < 0.05
    )
      return false;
  }
  const page = element.ownerDocument.documentElement;
  // Only a document that is not laid out at all (a test without a browser) has no page box.
  if (page.getClientRects().length === 0) return true;
  const box = element.getBoundingClientRect();
  if (box.width < 4 || box.height < 4) return false;
  if (box.right + view.scrollX <= 0 || box.bottom + view.scrollY <= 0) return false;
  if (box.left + view.scrollX >= Math.max(page.scrollWidth, view.innerWidth)) return false;
  return !/rect\(0(?:px)?,? 0(?:px)?,? 0(?:px)?,? 0(?:px)?\)/u.test(
    view.getComputedStyle(element).clip,
  );
}

const tidy = (text: string) => text.replace(/\s+/gu, " ").trim();

/** Text of an element without the controls, pictures and hidden notes inside it. */
export function textOf(element: Element | null | undefined, skip: readonly Element[] = []): string {
  if (!element) return "";
  const view = element.ownerDocument.defaultView;
  const pieces: string[] = [];
  const walk = (node: Node) => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 3) pieces.push(child.textContent ?? "");
      else if (child.nodeType === 1) {
        const inner = child as Element;
        if (
          skip.includes(inner) ||
          // An error message waiting to be shown is not part of the question.
          view?.getComputedStyle(inner).display === "none" ||
          inner.matches(
            "input, textarea, select, button, script, style, svg, noscript, template, iframe, [role='listbox'], [role='option'], [role='alert'], [aria-hidden='true'], [hidden]",
          )
        )
          continue;
        pieces.push(" ");
        walk(inner);
        pieces.push(" ");
      }
    }
  };
  walk(element);
  return tidy(pieces.join("")).slice(0, MAXIMUM_TEXT);
}

const byIds = (element: Element, attribute: string): Element[] => {
  const root = element.getRootNode() as Document | ShadowRoot;
  return (element.getAttribute(attribute) ?? "")
    .split(/\s+/u)
    .flatMap((id) => (id ? [root.getElementById(id)] : []))
    .filter((found): found is HTMLElement => found !== null);
};
export const controlledBy = (element: Element): Element[] => [
  ...byIds(element, "aria-controls"),
  ...byIds(element, "aria-owns"),
];

export function labelsOf(control: Element): Element[] {
  return "labels" in control ? Array.from((control as HTMLInputElement).labels ?? []) : [];
}

const REQUIRED_MARK = /[*✱＊]|\brequired\b/iu;

/** The question without the page's own required and optional marks. */
export function cleanLabel(text: string): string {
  return tidy(
    text
      .replace(/[*✱＊]+/gu, " ")
      .replace(/\(\s*(?:required|optional)\s*\)/giu, " ")
      .replace(/(?:^|\s)(?:required|optional)\.?\s*$/iu, " ")
      .replace(/^\s*required\.?\s+/iu, " "),
  );
}
export const markedRequired = (text: string) =>
  REQUIRED_MARK.test(text.slice(0, 12)) || REQUIRED_MARK.test(text.slice(-14));

const HEADING = "label, legend, h1, h2, h3, h4, h5, h6, [class*='label' i], [class*='title' i]";

/** The words that stand around controls and around no other control: a question without a label. */
export function surroundingText(
  controls: readonly Element[],
  others: readonly Element[],
  skip: readonly Element[] = [],
): string {
  const first = controls[0];
  if (!first) return "";
  let node = parentOf(first);
  for (let level = 0; node && level < 6; level++, node = parentOf(node)) {
    const outer = node;
    if (outer.matches("form, body, main, html")) return "";
    if (!controls.every((control) => containsDeep(outer, control))) continue;
    if (others.some((other) => !controls.includes(other) && containsDeep(outer, other))) return "";
    // A heading right above the control names it better than everything around it.
    const heading = Array.from(outer.querySelectorAll(HEADING))
      .filter(
        (element) =>
          !skip.includes(element) &&
          (element.compareDocumentPosition(first) & 4) !== 0 &&
          !containsDeep(element, first) &&
          textOf(element) !== "",
      )
      .at(-1);
    const text = heading ? textOf(heading) : textOf(outer, skip);
    if (text) return text;
  }
  return "";
}

/** The text of one radio or checkbox: its own label, never its question. */
export function choiceLabel(control: Element): string {
  const labels = labelsOf(control);
  const text =
    labels.map((label) => textOf(label)).find(Boolean) ||
    byIds(control, "aria-labelledby")
      .map((element) => textOf(element))
      .filter(Boolean)
      .at(-1) ||
    tidy(control.getAttribute("aria-label") ?? "") ||
    textOf(control.nextElementSibling) ||
    (/^(?:on|true|1)?$/iu.test(control.getAttribute("value") ?? "")
      ? ""
      : tidy(control.getAttribute("value") ?? ""));
  return cleanLabel(text).slice(0, 200);
}

/** What an upload button says about itself, not about the file it wants. */
const BUTTON_WORDS =
  /^(?:(?:choose|upload|browse|attach|select|add|drag|drop|click)\b.{0,60}\b(?:files?|here|computer|device)|browse|upload|attach|choose)\.*$/iu;

/** "First" and "Last" name nothing by themselves: the group they stand in says "Name". */
const PART_OF_NAME = /^(?:first|last|middle|given|family)$/iu;
const NAME_GROUP = /^(?:(?:your|full|legal|full\s+legal)\s+)?name$/iu;
function nameGroup(control: Element): string {
  const group = closestDeep(control, "fieldset, [role='group']");
  if (!group) return "";
  const text =
    byIds(group, "aria-labelledby")
      .map((element) => textOf(element))
      .find(Boolean) ||
    tidy(group.getAttribute("aria-label") ?? "") ||
    textOf(group.querySelector(":scope > legend"));
  return NAME_GROUP.test(cleanLabel(text)) ? text : "";
}

/** The question a control asks, in the page's own words and before any mark is taken off. */
export function questionText(control: Element, others: readonly Element[]): string {
  const joined = (elements: readonly Element[]) =>
    elements
      .map((element) => textOf(element))
      .filter(Boolean)
      .join(" ")
      .slice(0, MAXIMUM_TEXT);
  const sources = [
    () => joined(labelsOf(control)),
    () => joined(byIds(control, "aria-labelledby").filter((element) => element !== control)),
    () => tidy(control.getAttribute("aria-label") ?? "").slice(0, MAXIMUM_TEXT),
    () => surroundingText([control], others),
    () => tidy(control.getAttribute("placeholder") ?? "").slice(0, MAXIMUM_TEXT),
  ];
  let fallback = "";
  for (const source of sources) {
    const text = source();
    if (PART_OF_NAME.test(cleanLabel(text))) return tidy(`${text} ${nameGroup(control)}`);
    if (text && !BUTTON_WORDS.test(cleanLabel(text))) return text;
    fallback ||= text;
  }
  return fallback;
}

/** The question of a group of radios or checkboxes. */
export function groupText(controls: readonly Element[], others: readonly Element[]): string {
  const first = controls[0];
  if (!first) return "";
  const group = closestDeep(first, "fieldset, [role='radiogroup'], [role='group']");
  if (group && controls.every((control) => containsDeep(group, control))) {
    const holdsOthers = others.some(
      (other) => !controls.includes(other) && containsDeep(group, other),
    );
    const text =
      byIds(group, "aria-labelledby")
        .map((element) => textOf(element))
        .filter(Boolean)
        .join(" ") ||
      tidy(group.getAttribute("aria-label") ?? "") ||
      textOf(group.querySelector(":scope > legend"));
    if (text && !holdsOthers) return text.slice(0, MAXIMUM_TEXT);
  }
  const skip = controls.flatMap((control) => [
    ...labelsOf(control),
    ...byIds(control, "aria-labelledby").slice(-1),
    ...(labelsOf(control).length || !control.nextElementSibling
      ? []
      : [control.nextElementSibling]),
  ]);
  return surroundingText(controls, others, skip);
}
