"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { rememberSetupComplete, settleSetup } from "../lib/setup-steps";
import { readApplicationBasics } from "./use-application-basics";

/** Long enough for a slow first answer, short enough that nobody waits for it in vain. */
export const SETUP_CHECK_MILLISECONDS = 6_000;

/**
 * Where signing in leads: to the steps while something an application needs is missing, otherwise
 * to the jobs. A check that fails or takes too long also leads to the jobs, which never send anyone
 * back here.
 */
export function SetupEntry({ accountKey }: { accountKey: string }) {
  const router = useRouter();
  useEffect(() => {
    let decided = false;
    const go = (path: "/jobs" | "/get-ready") => {
      if (decided) return;
      decided = true;
      router.replace(path);
    };
    const timer = window.setTimeout(() => go("/jobs"), SETUP_CHECK_MILLISECONDS);
    readApplicationBasics()
      .then(({ missing }) => {
        if (missing.length > 0) return go("/get-ready");
        settleSetup(accountKey);
        rememberSetupComplete(accountKey);
        go("/jobs");
      })
      .catch(() => go("/jobs"));
    return () => {
      decided = true;
      window.clearTimeout(timer);
    };
  }, [accountKey, router]);

  return (
    <main>
      <p role="status">Opening ApplyDash…</p>
      <a href="/jobs">Go to jobs</a>
    </main>
  );
}
