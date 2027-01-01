import type { Application } from "@ai-job-apply/api-contracts";
import { useEffect, useState } from "react";
import { applicationWaiting, confirmedAt } from "./application-list-state";
import { RowDate } from "./job-row";

/** Minutes left on a tailored resume are shown, so a list follows the clock. */
const CLOCK_MS = 15_000;

/** The time, for a list that says how many minutes are left. */
export function useListClock(running = true): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => window.clearInterval(timer);
  }, [running]);
  return now;
}

/** The small label of one application. "Submitted" is only for a confirmed submission. */
export function ApplicationStatusLabel({
  application,
  now,
}: {
  application: Application;
  now: number;
}) {
  if (application.status === "applied") {
    const at = confirmedAt(application);
    return (
      <span>{at ? <RowDate label="Submitted" word="Submitted" value={at} /> : "Submitted"}</span>
    );
  }
  const nativeMaterials = process.env.NEXT_PUBLIC_NATIVE_MATERIAL_UI === "enabled";
  const { text, outcomeNeeded } = applicationWaiting(application, nativeMaterials, now);
  return <span data-urgent={outcomeNeeded}>{text}</span>;
}
