import React, { useEffect, useRef } from "react";
import { rememberReturn, setupSteps } from "../lib/setup-steps";
import { profileHrefFor } from "./profile-href";
import { extensionPresence, SetupStepList } from "./setup-step-list";
import type { ApplicationBasics } from "./use-application-basics";

export { profileHrefFor };

/**
 * A popup, shown when Apply is pressed too early, with the same steps as the Get ready to apply
 * page. Each step opens in this tab and leads back to this job; nothing is filled in for the
 * candidate. Only a missing basic holds Apply back, never the extension.
 */
export function ApplicationBasicsDialog({
  basics,
  open,
  onClose,
}: {
  basics: ApplicationBasics;
  open: boolean;
  onClose(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const showing = open && basics.status !== "loading";

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (showing && !element.open) {
      if (typeof element.showModal === "function") element.showModal();
      else element.setAttribute("open", "");
    } else if (!showing && element.open) {
      if (typeof element.close === "function") element.close();
      else element.removeAttribute("open");
    }
  }, [showing]);

  return (
    <dialog
      ref={dialog}
      aria-labelledby="apply-screening-heading"
      className="screening-dialog"
      onClose={onClose}
    >
      {basics.status === "unavailable" ? (
        <>
          <h3 id="apply-screening-heading">We could not check your profile</h3>
          <p role="alert">Applying is paused until we can.</p>
          <div className="screening-actions">
            <button type="button" onClick={basics.retry}>
              Check again
            </button>
            <button type="button" className="screening-close" onClick={onClose}>
              Close
            </button>
          </div>
        </>
      ) : (
        <>
          <h3 id="apply-screening-heading">Finish your profile to apply</h3>
          <p>
            Every application asks for these. Add them once in your profile and they are used for
            every job.
          </p>
          <SetupStepList
            steps={setupSteps(basics.missing, extensionPresence())}
            from="apply"
            onOpen={rememberReturn}
          />
          <div className="screening-actions">
            <button type="button" className="screening-close" onClick={onClose}>
              Close
            </button>
          </div>
        </>
      )}
    </dialog>
  );
}
