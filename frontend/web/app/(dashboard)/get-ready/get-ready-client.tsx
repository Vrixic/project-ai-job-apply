"use client";

import Link from "next/link";
import { useEffect } from "react";
import { rememberSetupComplete, settleSetup, setupSteps } from "../../../lib/setup-steps";
import { extensionPresence, SetupStepList } from "../../setup-step-list";
import { useApplicationBasics } from "../../use-application-basics";

/** What to do once before applying, one step at a time, with the jobs one press away. */
export function GetReadyClient({ accountKey }: { accountKey: string }) {
  const basics = useApplicationBasics(true);
  const ready = basics.status === "ready" && basics.missing.length === 0;

  useEffect(() => {
    if (!ready) return;
    settleSetup(accountKey);
    rememberSetupComplete(accountKey);
  }, [ready, accountKey]);

  return (
    <section className="get-ready" aria-labelledby="get-ready-heading">
      <h1 id="get-ready-heading">Get ready to apply</h1>
      {basics.status === "loading" ? (
        <p role="status">Checking what you have already…</p>
      ) : basics.status === "unavailable" ? (
        <p role="alert">
          We could not check your profile.{" "}
          <button type="button" className="secondary-button" onClick={basics.retry}>
            Try again
          </button>
        </p>
      ) : (
        <>
          <p>
            {ready
              ? "You have everything an application needs."
              : "Do this once. We use it for every job."}
          </p>
          <SetupStepList
            steps={setupSteps(basics.missing, extensionPresence())}
            from="setup"
            quiet={ready}
          />
        </>
      )}
      {ready ? (
        <Link className="button-link" href="/jobs">
          Look at jobs
        </Link>
      ) : (
        <Link className="setup-skip" href="/jobs" onClick={() => settleSetup(accountKey)}>
          Look at jobs first
        </Link>
      )}
    </section>
  );
}
