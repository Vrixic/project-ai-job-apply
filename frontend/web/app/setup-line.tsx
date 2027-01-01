"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { rememberSetupComplete, setupSteps, setupWasComplete } from "../lib/setup-steps";
import { useApplicationBasics } from "./use-application-basics";

/**
 * The way back to the steps, above the jobs, until what an application needs is there. It says
 * nothing while that is not known, and never stands in the way of the jobs.
 */
export function SetupLine({ accountKey }: { accountKey: string }) {
  const [check, setCheck] = useState(false);
  useEffect(() => setCheck(!setupWasComplete(accountKey)), [accountKey]);
  const basics = useApplicationBasics(check);
  const complete = basics.status === "ready" && basics.missing.length === 0;
  useEffect(() => {
    if (!complete) return;
    rememberSetupComplete(accountKey);
    setCheck(false);
  }, [complete, accountKey]);

  if (basics.status !== "ready" || complete) return null;
  const left = setupSteps(basics.missing, undefined).filter((step) => !step.done).length;
  return (
    <div className="setup-line">
      <p>
        <strong>Finish getting ready</strong>
        <span>
          {left} {left === 1 ? "step" : "steps"} left before you can apply
        </span>
      </p>
      <Link
        className="button-link secondary-button"
        href="/get-ready"
        aria-label="Continue getting ready"
      >
        Continue
      </Link>
    </div>
  );
}
