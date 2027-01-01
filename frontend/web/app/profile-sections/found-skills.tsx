"use client";

import type { ProfileImportDraft } from "@ai-job-apply/api-contracts";
import { useEffect, useRef, useState } from "react";
import { discardDraft, ProfileSectionRequestError, saveDraft } from "./api";

/** More words than this and the rest wait behind one press, so Save stays within reach. */
const SHOWN_AT_FIRST = 20;
const nameOf = (draft: ProfileImportDraft) => {
  const { name } = draft.values as { name?: unknown };
  return typeof name === "string" && name ? name : "Untitled skill";
};
const skills = (count: number) => `${count} ${count === 1 ? "skill" : "skills"}`;
const statusOf = (error: unknown) =>
  error instanceof ProfileSectionRequestError ? error.status : 0;

/**
 * The skills found in a resume as words that start ticked. One press saves the ticked ones and
 * removes the ones the candidate unticked; until then nothing is saved and nothing is removed.
 */
export function FoundSkills({
  drafts,
  room,
  heading: Heading,
  onSettled,
}: {
  drafts: readonly ProfileImportDraft[];
  /** How many more skills the Profile can hold. */
  room: number;
  heading: "h3" | "h4";
  /** Called after every press with what happened, also when only a part of it worked. */
  onSettled: (message: string) => Promise<void>;
}) {
  const [leftOut, setLeftOut] = useState<ReadonlySet<string>>(() => new Set());
  const [showAll, setShowAll] = useState(false);
  const [done, setDone] = useState<number>();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const chosen = drafts.filter((draft) => !leftOut.has(draft.id));
  const unticked = drafts.filter((draft) => leftOut.has(draft.id));
  const shown =
    showAll || drafts.length <= SHOWN_AT_FIRST + 4 ? drafts : drafts.slice(0, SHOWN_AT_FIRST);
  const busy = done !== undefined;
  const tooMany = chosen.length > room;

  async function save() {
    setDone(0);
    let saved = 0;
    let refused = 0;
    let removed = 0;
    let stopped = false;
    try {
      for (const draft of chosen) {
        try {
          // The same key every time: a press repeated after a lost answer saves nothing twice.
          await saveDraft(draft.id, {}, `profile-found-skill-${draft.id}`);
          saved += 1;
        } catch (error) {
          // Gone already means another tab dealt with it. A refusal keeps the word in the list.
          if (statusOf(error) === 404) continue;
          if (![400, 409, 422].includes(statusOf(error))) throw error;
          refused += 1;
        }
        if (mounted.current) setDone(saved);
      }
      for (const draft of unticked) {
        try {
          await discardDraft(draft.id);
        } catch (error) {
          if (statusOf(error) !== 404) throw error;
        }
        removed += 1;
      }
    } catch {
      stopped = true;
    }
    const words = [
      saved > 0 ? `Saved ${skills(saved)} from your resume.` : "",
      removed > 0 ? `Left out ${removed}.` : "",
      refused > 0
        ? `${skills(refused)} could not be saved, for example because you already have ${refused === 1 ? "it. Press it to leave it out." : "them. Press them to leave them out."}`
        : "",
      stopped
        ? "Something went wrong before the end. What is left is still here, so try again."
        : "",
    ];
    await onSettled(words.filter(Boolean).join(" "));
    if (mounted.current) setDone(undefined);
  }

  return (
    <section className="profile-drafts" aria-label="Skills found in your resume">
      <Heading>Found in your resume ({drafts.length})</Heading>
      <p className="field-help">
        These are suggestions. Nothing is part of your profile until you save it. Press one to leave
        it out.
      </p>
      <ul className="found-skills">
        {shown.map((draft) => {
          const ticked = !leftOut.has(draft.id);
          return (
            <li key={draft.id}>
              <button
                type="button"
                aria-pressed={ticked}
                disabled={busy}
                onClick={() =>
                  setLeftOut((before) => {
                    const after = new Set(before);
                    if (!after.delete(draft.id)) after.add(draft.id);
                    return after;
                  })
                }
              >
                {ticked && (
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M5 12.5l4.5 4.5L19 7.5" />
                  </svg>
                )}
                {nameOf(draft)}
              </button>
            </li>
          );
        })}
      </ul>
      {shown.length < drafts.length && (
        <button type="button" className="link-button" onClick={() => setShowAll(true)}>
          Show {drafts.length - shown.length} more
        </button>
      )}
      {unticked.length > 0 && (
        <p className="field-help">
          {unticked.length === 1
            ? "The 1 you left out is removed from this list when you press the button."
            : `The ${unticked.length} you left out are removed from this list when you press the button.`}
        </p>
      )}
      {tooMany && (
        <p className="field-help">
          Your profile has room for {skills(Math.max(0, room))} more. Leave out{" "}
          {chosen.length - Math.max(0, room)} to save.
        </p>
      )}
      <button type="button" disabled={busy || tooMany} onClick={() => void save()}>
        {busy
          ? chosen.length > 0
            ? `Saving ${done} of ${chosen.length}…`
            : "Removing…"
          : chosen.length > 0
            ? `Save ${skills(chosen.length)}`
            : `Leave out all ${drafts.length}`}
      </button>
    </section>
  );
}
