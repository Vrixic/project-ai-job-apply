"use client";

import type { Application, ApplicationPacketPreparation } from "@ai-job-apply/api-contracts";
import { useEffect, useState } from "react";
import { readApplicationPreparation } from "../lib/application-preparation-client";
import { applicationsCall } from "../lib/applications-client";

const maximumReads = 120;
const maximumPollingMs = 240_000;
const pollIntervalMs = 2_000;

/** Polls only the accepted operation. A status retry never starts or redispatches generation. */
export function ApplicationPreparationProgress({
  preparation,
  onResolved,
  fetchImplementation,
}: {
  preparation: ApplicationPacketPreparation;
  onResolved(operation: ApplicationPacketPreparation, current: Application): void;
  fetchImplementation?: typeof globalThis.fetch;
}) {
  const [cycle, setCycle] = useState(0);
  const [paused, setPaused] = useState(false);
  const [state, setState] = useState(preparation.state);
  const [message, setMessage] = useState<string>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: an explicit status-check retry starts a new bounded read cycle.
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let wake: (() => void) | undefined;
    const options = {
      signal: controller.signal,
      ...(fetchImplementation ? { fetch: fetchImplementation } : {}),
    };
    const pause = (copy: string) => {
      if (controller.signal.aborted) return;
      setMessage(copy);
      setPaused(true);
    };
    const endTimer = setTimeout(() => {
      pause("This is taking longer than usual. Check again; it will not start a second letter.");
      controller.abort();
      wake?.();
    }, maximumPollingMs);
    setPaused(false);
    setMessage(undefined);
    void (async () => {
      const deadline = Date.now() + maximumPollingMs;
      let operation = preparation;
      for (let read = 0; read < maximumReads && Date.now() < deadline; read += 1) {
        if (controller.signal.aborted) return;
        if (operation.state === "succeeded" || operation.state === "failed") {
          const current = await applicationsCall(
            "GET",
            `/api/platform/applications/${operation.applicationId}`,
            options,
          );
          if (controller.signal.aborted) return;
          if (!current.ok || current.application.id !== operation.applicationId) {
            pause("Your cover letter finished, but we could not load it. Check again.");
            return;
          }
          if (
            operation.result &&
            (current.application.revision < operation.result.revision ||
              (current.application.revision === operation.result.revision &&
                current.application.currentPacket?.id !== operation.result.packetId))
          ) {
            pause(
              "Your cover letter finished, but it could not be matched to this application. Check again.",
            );
            return;
          }
          onResolved(operation, current.application);
          return;
        }
        const result = await readApplicationPreparation(
          operation.applicationId,
          operation.id,
          options,
        );
        if (controller.signal.aborted) return;
        if (!result.ok || result.kind !== "preparation") {
          pause(
            "We could not check on your cover letter. Check again; it will not start a second letter.",
          );
          return;
        }
        operation = result.preparation;
        setState(operation.state);
        if (operation.state === "queued" || operation.state === "running")
          await new Promise<void>((resolve) => {
            wake = resolve;
            timer = setTimeout(resolve, pollIntervalMs);
          });
      }
      pause(
        "Your cover letter is still being written. Check again; it will not start a second letter.",
      );
    })();
    return () => {
      controller.abort();
      clearTimeout(endTimer);
      clearTimeout(timer);
      wake?.();
    };
  }, [preparation, cycle, onResolved, fetchImplementation]);

  return (
    <section aria-label="Your cover letter" className="resume-step">
      <h3>Your cover letter</h3>
      <p role="status">
        {message ?? (state === "queued" ? "Cover letter queued." : "Writing your cover letter.")}
      </p>
      <p>You can leave this page; the letter will be here when you come back.</p>
      {paused ? (
        <button type="button" onClick={() => setCycle((current) => current + 1)}>
          Check again
        </button>
      ) : null}
    </section>
  );
}
