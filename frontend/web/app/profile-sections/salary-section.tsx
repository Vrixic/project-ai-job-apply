"use client";

import type { ProfileApplicationAnswer } from "@ai-job-apply/api-contracts";
import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  parseSalaryInput,
  SALARY_QUESTION,
  salaryRecord,
  savedSalary,
} from "../../lib/salary-expectation";
import { createEntry, loadEntries, updateEntry } from "./api";
import { PROFILE_SECTIONS } from "./sections";
import { partHeadingId } from "./tabs";
import { useUnsaved } from "./unsaved";

const section = PROFILE_SECTIONS.applicationAnswer;

/**
 * The annual salary the candidate wants, set once. Applications answer every salary question from
 * it. It is saved as an ordinary saved answer, so nothing else in the Profile changes.
 */
export function SalarySection({
  authenticated,
  onSaved,
}: {
  authenticated: boolean;
  onSaved?: () => void;
}) {
  const id = useId();
  const [records, setRecords] = useState<ProfileApplicationAnswer[]>([]);
  const [text, setText] = useState("");
  const [message, setMessage] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    if (!authenticated) return;
    try {
      const entries = (await loadEntries(section)) as ProfileApplicationAnswer[];
      if (!mounted.current) return;
      setRecords(entries);
      const saved = savedSalary(entries);
      if (saved !== undefined) setText(String(saved));
      setLoaded(true);
    } catch {
      if (!mounted.current) return;
      setLoadFailed(true);
      setMessage("Your saved salary is temporarily unavailable.");
    }
  }, [authenticated]);

  useEffect(() => {
    void load();
  }, [load]);

  const stored = savedSalary(records);
  const typed = parseSalaryInput(text);
  // "$120,000" is the saved 120000 written another way, not a change.
  const dirty =
    loaded && (typed.ok ? typed.amount !== stored : text.trim() !== (stored ?? "").toString());
  useUnsaved("salary", "jobAnswers", dirty, save);

  async function save(): Promise<true | string> {
    const parsed = parseSalaryInput(text);
    if (!parsed.ok) {
      setMessage(parsed.message);
      return parsed.message;
    }
    setBusy(true);
    setMessage(undefined);
    try {
      const existing = salaryRecord(records);
      const answer = String(parsed.amount);
      if (existing) await updateEntry(section, existing, { answer });
      else await createEntry(section, { question: SALARY_QUESTION, answer });
      await load();
      if (mounted.current) {
        setText(answer);
        setMessage("Saved.");
      }
      onSaved?.();
      return true;
    } catch {
      if (mounted.current) setMessage("That did not save. Try again.");
      return "Your salary did not save. Try again.";
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  return (
    <section
      className="profile-part"
      aria-labelledby={partHeadingId("salary")}
      data-loading={(authenticated && !loaded && !loadFailed) || undefined}
    >
      <div className="section-heading">
        <h3 id={partHeadingId("salary")} tabIndex={-1}>
          Salary
        </h3>
      </div>
      <p className="field-help">
        Used to answer salary questions. Hourly pay and other currencies are left to you.
      </p>
      <div className="profile-entry-field">
        <label htmlFor={`${id}-salary`}>Desired annual salary (US dollars)</label>
        <input
          id={`${id}-salary`}
          data-needs="salary"
          inputMode="numeric"
          autoComplete="off"
          placeholder="120000"
          value={text}
          disabled={busy || !authenticated || !loaded}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void save();
            }
          }}
        />
      </div>
      <p role="status" aria-live="polite">
        {message}
      </p>
      {!loaded && loadFailed ? (
        <button
          type="button"
          onClick={() => {
            setLoadFailed(false);
            setMessage(undefined);
            void load();
          }}
        >
          Try again
        </button>
      ) : null}
      <div className="button-row" hidden={!loaded && loadFailed}>
        <button
          type="button"
          className="secondary-button"
          disabled={busy || !authenticated || !loaded}
          onClick={() => void save()}
        >
          {busy ? "Saving…" : "Save salary"}
        </button>
      </div>
    </section>
  );
}
