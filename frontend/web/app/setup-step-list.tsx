"use client";

import Link from "next/link";
import { extensionInstallUrl } from "../lib/extension-install";
import { nativeExtensionId, nativeExtensionMessenger } from "../lib/native-extension-transfer";
import type { SetupStep } from "../lib/setup-steps";
import { profileHrefFor, type SetupOrigin } from "./profile-href";

/** Whether the extension answers this page; undefined where the website offers none. */
export function extensionPresence(): "installed" | "missing" | undefined {
  if (!nativeExtensionId()) return undefined;
  return nativeExtensionMessenger() ? "installed" : "missing";
}

/**
 * The steps before a first application. Only the first unfinished one has a button, so there is one
 * thing to do next; the title of a later one is a link, for whoever wants another order. The pages
 * open inside the app, so answers typed for an application are still there on the way back.
 */
export function SetupStepList({
  steps,
  from,
  quiet = false,
  onOpen,
}: {
  steps: readonly SetupStep[];
  from: SetupOrigin;
  /** True when the page already has its one main button. */
  quiet?: boolean;
  onOpen?: () => void;
}) {
  const next = steps.find((step) => !step.done);
  const done = steps.filter((step) => step.done).length;
  return (
    <>
      <p className="setup-progress">
        {done} of {steps.length} done
      </p>
      <ol className="setup-steps">
        {steps.map((step) => {
          const href =
            step.key === "extension" ? extensionInstallUrl() : profileHrefFor(step.missing, from);
          return (
            <li key={step.key} data-done={step.done || undefined}>
              <svg className="setup-mark" viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="12" cy="12" r="10.5" />
                {step.done && <path d="M7 12.5l3.5 3.5L17 9" />}
              </svg>
              <div>
                <strong>
                  {step.done || step === next ? (
                    step.title
                  ) : (
                    <Link href={href} {...(onOpen ? { onClick: onOpen } : {})}>
                      {step.title}
                    </Link>
                  )}
                </strong>
                <span>{step.done ? "Done" : step.detail}</span>
              </div>
              {step === next && (
                <Link
                  className={quiet ? "button-link setup-quiet" : "button-link"}
                  href={href}
                  aria-label={`${step.action}: ${step.title}`}
                  {...(onOpen ? { onClick: onOpen } : {})}
                >
                  {step.action}
                </Link>
              )}
            </li>
          );
        })}
      </ol>
    </>
  );
}
