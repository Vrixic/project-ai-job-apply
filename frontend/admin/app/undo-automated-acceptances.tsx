"use client";

import type {
  UndoAutomatedAcceptancesRequest,
  UndoAutomatedAcceptancesResult,
} from "@ai-job-apply/api-contracts";
import { type FormEvent, useState } from "react";

type Batch = Omit<UndoAutomatedAcceptancesRequest, "confirmMatched">;

async function requestUndo(
  body: UndoAutomatedAcceptancesRequest,
): Promise<UndoAutomatedAcceptancesResult> {
  const response = await fetch("/api/trust/automated-acceptances/undo", {
    method: "POST",
    cache: "no-store",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (response.status === 409) throw new Error("The matching jobs changed. Count them again.");
  if (!response.ok) throw new Error("The request failed. Check your assigned reviewer role.");
  return (await response.json()) as UndoAutomatedAcceptancesResult;
}

function readBatch(form: FormData): Batch {
  const text = (name: string) => String(form.get(name) ?? "").trim();
  const model = text("model");
  const promptVersion = text("promptVersion");
  return {
    // The fields hold UTC without a zone, so the zone is added here and never guessed.
    acceptedFrom: new Date(`${text("acceptedFrom")}Z`).toISOString(),
    acceptedUntil: new Date(`${text("acceptedUntil")}Z`).toISOString(),
    reasonCode:
      text("reasonCode") === "credible_safety_risk"
        ? "credible_safety_risk"
        : "rights_or_policy_violation",
    ...(model ? { model } : {}),
    ...(promptVersion ? { promptVersion } : {}),
  };
}

/** Takes down every shared job the AI accepted in a period, after showing how many there are. */
export function UndoAutomatedAcceptances() {
  const [counted, setCounted] = useState<{ batch: Batch; matched: number }>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(
    "Count the matching jobs first. Counting changes nothing.",
  );

  async function count(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setCounted(undefined);
    setMessage("Counting…");
    try {
      const batch = readBatch(form);
      const { matched } = await requestUndo(batch);
      if (matched > 0) setCounted({ batch, matched });
      setMessage(`${matched} matching ${matched === 1 ? "job" : "jobs"}. Nothing has changed.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The request failed.");
    } finally {
      setBusy(false);
    }
  }

  async function undo() {
    if (busy || !counted) return;
    setBusy(true);
    let done = 0;
    let remaining = counted.matched;
    try {
      // The platform takes down at most 25 per request and checks the count every time.
      while (remaining > 0) {
        setMessage(`Taking down… ${done} of ${counted.matched} done.`);
        const result = await requestUndo({ ...counted.batch, confirmMatched: remaining });
        done += result.takenDown;
        remaining = result.remaining;
        if (result.takenDown === 0) break;
      }
      setMessage(
        remaining === 0
          ? `${done} taken down. The jobs leave search shortly.`
          : `${done} taken down, ${remaining} left. Count them again to continue.`,
      );
    } catch (error) {
      setMessage(
        `${done} taken down, then it stopped. ${error instanceof Error ? error.message : ""}`.trim(),
      );
    } finally {
      setCounted(undefined);
      setBusy(false);
    }
  }

  return (
    <section>
      <h2>Undo AI acceptances</h2>
      <form onSubmit={count} onChange={() => setCounted(undefined)}>
        <label>
          Accepted from (UTC)
          <input type="datetime-local" name="acceptedFrom" required disabled={busy} />
        </label>
        <label>
          Accepted before (UTC)
          <input type="datetime-local" name="acceptedUntil" required disabled={busy} />
        </label>
        <label>
          Model (optional)
          <input name="model" maxLength={100} autoComplete="off" disabled={busy} />
        </label>
        <label>
          Prompt version (optional)
          <input name="promptVersion" maxLength={100} autoComplete="off" disabled={busy} />
        </label>
        <label>
          Reason
          <select name="reasonCode" disabled={busy}>
            <option value="rights_or_policy_violation">Rights or policy violation</option>
            <option value="credible_safety_risk">Credible safety risk</option>
          </select>
        </label>
        <button type="submit" disabled={busy}>
          Count matching jobs
        </button>
        {counted ? (
          <button type="button" className="danger" disabled={busy} onClick={() => void undo()}>
            Take down {counted.matched} {counted.matched === 1 ? "job" : "jobs"}
          </button>
        ) : null}
      </form>
      <output aria-live="polite">{message}</output>
    </section>
  );
}
