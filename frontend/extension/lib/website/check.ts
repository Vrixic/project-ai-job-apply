import { credentialsShown, readWebsiteForm } from "./inspect";

/**
 * Whether the page in front shows an application form of its own (ADR-071). The extension asks
 * before it selects a page of an unknown website, so a listing is never taken for a form. The
 * answer is one word and carries nothing from the page.
 */
const FORM_CHECK = "website-form-check.v1";
export type WebsitePageKind = "form" | "sign-in" | "none";

/** Worker to page. */
export async function askForWebsiteForm(page: {
  tabId: number;
  documentId: string;
}): Promise<WebsitePageKind> {
  await chrome.scripting.executeScript({
    target: { tabId: page.tabId, documentIds: [page.documentId] },
    files: ["application-execution.js"],
    world: "ISOLATED",
  });
  const reply: unknown = await chrome.tabs.sendMessage(
    page.tabId,
    { schema: FORM_CHECK },
    { documentId: page.documentId, frameId: 0 },
  );
  const kind = (reply as { kind?: unknown } | undefined)?.kind;
  return kind === "form" || kind === "sign-in" ? kind : "none";
}

/** The page's side; undefined for any other message. */
export function answerWebsiteFormCheck(
  message: unknown,
  document: Document,
): { kind: WebsitePageKind } | undefined {
  if ((message as { schema?: unknown } | undefined)?.schema !== FORM_CHECK) return undefined;
  try {
    if (readWebsiteForm(document)) return { kind: "form" };
    return { kind: credentialsShown(document) ? "sign-in" : "none" };
  } catch {
    return { kind: "none" };
  }
}
