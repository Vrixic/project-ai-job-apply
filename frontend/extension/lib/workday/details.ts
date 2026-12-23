import type { PacketValue } from "@ai-job-apply/ats-sdk/plan";
import { asksOwnName, asksToday, localToday } from "../own-details";
import type { ApplicationInspection } from "../providers/types";
import { requireActionable } from "./fill";
import { type HistoryHooks, setValue, writeDate } from "./history";

/**
 * Fills the candidate's name and today's date where an employer's own question asks for just that
 * (ADR-063 amendment 2026-12-22). The name is the approved one. A box that holds anything is left
 * as it is. Answers which questions now hold their answer.
 */
export async function fillWorkdayDetails(
  inspection: ApplicationInspection,
  packet: readonly PacketValue[],
  hooks: HistoryHooks,
  now = new Date(),
): Promise<string[]> {
  const filled: string[] = [];
  const name = packet.find((entry) => entry.fieldKey === "identity.legal_name.full");
  for (const { ref, label, required, type } of inspection.form.fields) {
    const own = asksOwnName(label);
    if (!required || (!own && !asksToday(label))) continue;
    const controls = inspection.resolve(ref);
    const control = controls[0];
    const view = control?.ownerDocument.defaultView as (Window & typeof globalThis) | null;
    if (!control || !view || controls.length !== 1) continue;
    if (own) {
      const box =
        control instanceof view.HTMLTextAreaElement ||
        (control instanceof view.HTMLInputElement && type === "text")
          ? control
          : undefined;
      if (
        !box ||
        box.value.trim() !== "" ||
        !name ||
        name.needsUserAction ||
        typeof name.value !== "string" ||
        !name.value.trim()
      )
        continue;
      await hooks.reveal?.(box);
      await hooks.revalidate();
      if (!box.isConnected || box.value.trim() !== "") continue;
      requireActionable(box, view);
      setValue(box, view, name.value);
      if (box.value === name.value) filled.push(ref);
    } else {
      await hooks.reveal?.(control);
      await hooks.revalidate();
      if (await writeDate(control, view, localToday(now), hooks)) filled.push(ref);
    }
  }
  return filled;
}
