import { rememberDeclined, sitePattern } from "./site-access";

export interface SiteAccessView {
  dispose(): void;
}

/** Says what the permission is for, before Chrome asks (ADR-071). Nothing is asked without a press. */
export function showSiteAccess(
  after: Element,
  host: string,
  done: (allowed: boolean) => void,
): SiteAccessView | undefined {
  const pattern = sitePattern(host);
  if (!pattern) return undefined;
  const box = document.createElement("div");
  box.dataset.draftChoice = "";
  box.dataset.siteAccess = "";
  box.setAttribute("role", "group");
  box.setAttribute("aria-label", `Permission for ${host}`);
  const text = (words: string, note = false) => {
    const line = document.createElement("p");
    if (note) line.dataset.draftNote = "";
    line.textContent = words;
    box.append(line);
  };
  text(`Let ApplyDash continue on ${host} by itself?`, true);
  text(
    `Without this, you click the ApplyDash icon again each time you come back to ${host}, for example after signing in. Chrome asks you to confirm, for this one site only.`,
  );
  text(
    "ApplyDash uses it only for an application you approved, or when you press Inspect current tab. To take it back, right-click the ApplyDash icon, choose Manage extension, and remove the site under Site access.",
  );
  const button = (words: string, name: string, press: () => void) => {
    const element = document.createElement("button");
    element.type = "button";
    element.textContent = words;
    element.dataset[name] = "";
    if (name === "siteDecline") element.className = "secondary";
    element.addEventListener("click", press);
    box.append(element);
  };
  const end = (allowed: boolean) => {
    box.remove();
    if (!allowed) void rememberDeclined(host);
    done(allowed);
  };
  button("Allow this site", "siteAllow", () => {
    for (const element of box.querySelectorAll("button")) element.disabled = true;
    // Chrome accepts the question only in the turn of the press, so nothing is awaited before it.
    let answer: Promise<boolean>;
    try {
      answer = chrome.permissions.request({ origins: [pattern] });
    } catch {
      answer = Promise.resolve(false);
    }
    void answer.then(
      (allowed) => end(allowed === true),
      () => end(false),
    );
  });
  button("Not now", "siteDecline", () => end(false));
  after.after(box);
  return { dispose: () => box.remove() };
}
