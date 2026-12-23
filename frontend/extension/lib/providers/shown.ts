/** Shown to the candidate: not hidden by its own style or an ancestor's. */
export function shownElement(element: Element): boolean {
  const view = element.ownerDocument.defaultView;
  if (!view || !element.isConnected) return false;
  for (let node: Element | null = element; node; node = node.parentElement) {
    const style = view.getComputedStyle(node);
    if (
      node.hasAttribute("hidden") ||
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.visibility === "collapse"
    )
      return false;
  }
  return true;
}

/** Exactly one element for the selector, shown, with some text. */
export function oneShownWithText(document: Document, selector: string): boolean {
  const found = document.querySelectorAll(selector);
  const only = found[0];
  return (
    found.length === 1 &&
    only !== undefined &&
    shownElement(only) &&
    (only.textContent ?? "").trim() !== ""
  );
}
