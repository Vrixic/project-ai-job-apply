/**
 * The extension lives in the browser's side panel: docked to the right, top to bottom, and open
 * while the candidate moves between tabs. The toolbar icon opens it for the window it was clicked
 * in, and so does pressing Apply on the ApplyDash website (see `OPEN_PANEL_REQUEST`). Clicking the
 * icon is also what gives the extension access to the page in front of the candidate (activeTab),
 * so an open panel is told when that happens, and when an application is armed, and looks again.
 */
export const PANEL_NOTICE = "panel_notice";

/**
 * Sent by the ApplyDash website in the turn of the candidate's Apply click, because the browser
 * opens a panel only in answer to a click. It carries nothing: no identifier, no page, no data.
 */
export const OPEN_PANEL_REQUEST = "application-open-panel.v1";
export const OPEN_PANEL_RECEIPT = "application-open-panel-receipt.v1";

interface SidePanelApi {
  action?: { onClicked?: { addListener(listener: (tab: chrome.tabs.Tab) => void): void } };
  runtime: { sendMessage(message: unknown): Promise<unknown> | undefined };
  sidePanel?: { open(options: { windowId: number }): Promise<void> | undefined };
}

/**
 * Opens the panel for a window. It must be called in the turn of the click that asked for it, so
 * nothing is awaited before it. Resolves false when the browser refuses or has no side panel.
 */
export function openSidePanel(windowId: number, api: SidePanelApi = chrome): Promise<boolean> {
  try {
    return Promise.resolve(api.sidePanel?.open({ windowId })).then(
      () => api.sidePanel !== undefined,
      () => false,
    );
  } catch {
    return Promise.resolve(false);
  }
}

/** Tells an open panel to look at the page and the pending application again. */
export function notifyPanel(api: Pick<SidePanelApi, "runtime"> = chrome, icon = false): void {
  // Nobody is listening when the panel is not open; it looks when it loads.
  try {
    void Promise.resolve(
      api.runtime.sendMessage(icon ? { panel: PANEL_NOTICE, icon: true } : { panel: PANEL_NOTICE }),
    ).catch(() => undefined);
  } catch {
    // Same: there is no panel to tell.
  }
}

/** The worker's word to the panel that the page whose icon was clicked is being read now. */
export const READING_NOTICE = "panel_reading";

export function notifyReading(api: Pick<SidePanelApi, "runtime"> = chrome): void {
  try {
    void Promise.resolve(api.runtime.sendMessage({ panel: READING_NOTICE })).catch(() => undefined);
  } catch {
    // There is no panel to tell.
  }
}

/** The page the candidate clicked the icon on. */
export interface IconClick {
  tabId: number;
  url: string;
}
/** How long a click may wait for the panel to open and ask. */
const ICON_CLICK_MS = 15_000;
let iconClick: (IconClick & { until: number }) | undefined;

/**
 * The page the icon was just clicked on, once. Only such a click lets the panel read a page without
 * a press of its own: changing tabs, loading a page or another notice never sets it.
 */
export function takeIconClick(now = Date.now()): IconClick | undefined {
  const click = iconClick;
  iconClick = undefined;
  return click && now < click.until ? { tabId: click.tabId, url: click.url } : undefined;
}

export function registerSidePanel(api: SidePanelApi = chrome): void {
  api.action?.onClicked?.addListener((tab) => {
    iconClick =
      tab.id !== undefined && !tab.incognito && tab.url && /^https?:\/\//u.test(tab.url)
        ? { tabId: tab.id, url: tab.url, until: Date.now() + ICON_CLICK_MS }
        : undefined;
    if (typeof tab.windowId === "number" && tab.windowId >= 0)
      void openSidePanel(tab.windowId, api);
    notifyPanel(api, true);
  });
}

function isNotice(
  kind: string,
  message: unknown,
  sender: { id?: string; tab?: unknown },
  extensionId: string,
): boolean {
  return (
    sender.id === extensionId &&
    sender.tab === undefined &&
    typeof message === "object" &&
    message !== null &&
    (message as { panel?: unknown }).panel === kind
  );
}

/** True for the background's own notice that the panel should look at the page again. */
export const isPanelNotice = (
  message: unknown,
  sender: { id?: string; tab?: unknown },
  extensionId: string,
): boolean => isNotice(PANEL_NOTICE, message, sender, extensionId);

/** True for the background's own notice that it is reading the clicked page now. */
export const isReadingNotice = (
  message: unknown,
  sender: { id?: string; tab?: unknown },
  extensionId: string,
): boolean => isNotice(READING_NOTICE, message, sender, extensionId);

/** True when that notice is about a click on the toolbar icon, and about nothing else. */
export const isIconNotice = (
  message: unknown,
  sender: { id?: string; tab?: unknown },
  extensionId: string,
): boolean =>
  isPanelNotice(message, sender, extensionId) && (message as { icon?: unknown }).icon === true;

/** The website's request is exactly its schema and nothing else. */
export function isOpenPanelRequest(message: unknown): boolean {
  if (typeof message !== "object" || message === null || Array.isArray(message)) return false;
  const keys = Object.keys(message);
  return keys.length === 1 && (message as { schema?: unknown }).schema === OPEN_PANEL_REQUEST;
}
