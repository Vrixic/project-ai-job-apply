"use client";

import type {
  JobPreferenceSet,
  ProfileApplicationAnswer,
  ProfileEducationEntry,
  ResumeDocumentCollection,
} from "@ai-job-apply/api-contracts";
import { useCallback, useEffect, useState } from "react";
import {
  type BasicsPreferences,
  type MissingBasic,
  missingBasics,
} from "../lib/application-basics";
import { savedSalary } from "../lib/salary-expectation";
import { type ScreeningAnswers, screeningAnswers } from "../lib/screening-questions";
import {
  alignStoredOrder,
  loadEntries,
  loadPersonal,
  PROFILE_CHANGED_EVENT,
} from "./profile-sections/api";
import { PROFILE_SECTIONS } from "./profile-sections/sections";

/** The saved Job preferences, or null when none are saved. Throws when they cannot be read. */
async function loadPreferences(): Promise<BasicsPreferences | null> {
  const response = await fetch("/api/platform/job-preferences", { cache: "no-store" });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("preferences unavailable");
  const saved = (await response.json()) as Partial<JobPreferenceSet>;
  return {
    relocation: saved.relocation,
    noticePeriod: saved.noticePeriod,
    availableStartDate: saved.availableStartDate,
  };
}

/** Whether an uploaded resume is ready to apply with. Throws when that cannot be read. */
async function loadHasResume(): Promise<boolean> {
  const response = await fetch("/api/platform/resumes", { cache: "no-store" });
  if (!response.ok) throw new Error("resumes unavailable");
  const saved = (await response.json()) as Partial<ResumeDocumentCollection>;
  if (!Array.isArray(saved.documents)) throw new Error("resumes unavailable");
  return saved.documents.some((document) => document.status === "parsed");
}

export interface ApplicationBasics {
  status: "loading" | "ready" | "unavailable";
  missing: readonly MissingBasic[];
  /** The candidate's screening answers, as the entries an application is prepared with. */
  answers: ScreeningAnswers;
  /** The annual salary the candidate set, which an application carries for salary questions. */
  salary: number | undefined;
  /** The full name saved in the Profile, which names the resume files an employer receives. */
  fullName: string | undefined;
  retry(): void;
}

/** Loads a dated section and keeps it stored newest first, which is what an application reads. */
const loadInOrder = async (section: (typeof PROFILE_SECTIONS)[keyof typeof PROFILE_SECTIONS]) =>
  alignStoredOrder(section, await loadEntries(section));

/** Reads once what an application needs from the saved Profile. Throws when any part is unread. */
export async function readApplicationBasics(): Promise<
  Omit<ApplicationBasics, "status" | "retry">
> {
  const [personal, entries, saved, work, preferences, hasResume] = await Promise.all([
    loadPersonal(),
    loadInOrder(PROFILE_SECTIONS.education),
    loadEntries(PROFILE_SECTIONS.applicationAnswer),
    loadInOrder(PROFILE_SECTIONS.workExperience),
    loadPreferences(),
    loadHasResume(),
  ]);
  const answers = screeningAnswers(saved as ProfileApplicationAnswer[]);
  const salary = savedSalary(saved as ProfileApplicationAnswer[]);
  return {
    answers,
    salary,
    fullName: personal?.fullName,
    missing: missingBasics({
      personal,
      education: entries as ProfileEducationEntry[],
      screening: answers,
      requireScreening: true,
      salary,
      workExperienceCount: work.length,
      preferences,
      hasResume,
    }),
  };
}

/**
 * Checks the candidate's saved Profile for the basics and screening answers every application needs.
 * It fails closed: a profile that cannot be read is not a complete one. It checks again when the
 * candidate comes back to this tab, since they complete the basics in the Profile.
 */
export function useApplicationBasics(enabled: boolean): ApplicationBasics {
  const [state, setState] = useState<Omit<ApplicationBasics, "retry">>({
    status: "loading",
    missing: [],
    answers: {},
    salary: undefined,
    fullName: undefined,
  });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((current) => current + 1), []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a retry is the trigger
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    const check = () => {
      void (async () => {
        try {
          const result = await readApplicationBasics();
          if (current) setState({ status: "ready", ...result });
        } catch {
          if (current)
            setState({
              status: "unavailable",
              missing: [],
              answers: {},
              salary: undefined,
              fullName: undefined,
            });
        }
      })();
    };
    check();
    window.addEventListener("focus", check);
    window.addEventListener(PROFILE_CHANGED_EVENT, check);
    return () => {
      current = false;
      window.removeEventListener("focus", check);
      window.removeEventListener(PROFILE_CHANGED_EVENT, check);
    };
  }, [enabled, attempt]);

  return { ...state, retry };
}
