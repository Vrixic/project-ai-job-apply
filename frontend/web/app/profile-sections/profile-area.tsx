"use client";

import type { ProfileImportDraft } from "@ai-job-apply/api-contracts";
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { ResumeUploadForm } from "../resume-upload-form";
import { useApplicationBasics } from "../use-application-basics";
import { useEntitlementSummary } from "../use-entitlement-summary";
import { loadDrafts } from "./api";
import { EntrySection } from "./entry-section";
import { PersonalSection } from "./personal-section";
import { SalarySection } from "./salary-section";
import { EqualEmploymentSection, ScreeningSection } from "./screening-section";
import { PROFILE_SECTIONS, type SectionKey } from "./sections";

type TabId =
  | "personal"
  | SectionKey
  | "screening"
  | "salary"
  | "resume"
  | "preferences"
  | "equalEmployment";

interface Tab {
  id: TabId;
  label: string;
}

const ALL_TABS: readonly Tab[] = [
  { id: "personal", label: "Personal" },
  { id: "education", label: "Education" },
  { id: "screening", label: "Screening" },
  { id: "salary", label: "Salary" },
  { id: "workExperience", label: "Experience" },
  { id: "skill", label: "Skills" },
  { id: "applicationAnswer", label: "Answers" },
  { id: "resume", label: "Resume" },
  { id: "preferences", label: "Preferences" },
  { id: "equalEmployment", label: "Equal employment" },
];

/**
 * The candidate's structured Profile (ADR-052): one page with a tab per section. Resume uploads
 * produce suggestions that only join the profile when the candidate saves them.
 */
export function ProfileArea({
  authenticated,
  name,
  email,
  preferences,
}: {
  authenticated: boolean;
  name?: string | undefined;
  email?: string | undefined;
  preferences: ReactNode;
}) {
  const tabs: readonly Tab[] = ALL_TABS;
  const [active, setActive] = useState<TabId>("personal");
  // A tab stays in place once opened, so moving between tabs never drops what was typed.
  const [opened, setOpened] = useState<ReadonlySet<TabId>>(() => new Set(["personal"]));
  const basics = useApplicationBasics(authenticated);
  const { view: plan } = useEntitlementSummary(authenticated);
  const maxStoredResumes =
    plan.status === "ready" ? plan.summary.limits?.maxStoredResumes : undefined;
  const tabRefs = useRef(new Map<TabId, HTMLButtonElement>());
  const stillNeeded = basics.missing.filter((item) => item.section === active);

  // The apply popup links here with the tab that still has something to fill in.
  useEffect(() => {
    const wanted = new URLSearchParams(window.location.search).get("tab");
    const match = ALL_TABS.find((tab) => tab.id === wanted);
    if (match) setActive(match.id);
  }, []);
  useEffect(() => {
    setOpened((current) => (current.has(active) ? current : new Set([...current, active])));
  }, [active]);
  // On a phone the tabs scroll sideways; the chosen one is brought fully into view.
  useEffect(() => {
    tabRefs.current.get(active)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [active]);
  // Coming back to a tab, or saving in one, is when what is still missing can have changed.
  const refreshBasics = basics.retry;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a tab change is the trigger
  useEffect(() => refreshBasics(), [active]);
  const [drafts, setDrafts] = useState<ProfileImportDraft[]>([]);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const refreshDrafts = useCallback(async () => {
    if (!authenticated) return;
    try {
      const loaded = await loadDrafts();
      if (mounted.current) setDrafts(loaded);
    } catch {
      // Suggestions are optional; the saved profile still works without them.
    }
  }, [authenticated]);

  useEffect(() => {
    if (!authenticated) {
      setDrafts([]);
      return;
    }
    void refreshDrafts();
  }, [authenticated, refreshDrafts]);

  const draftsFor = (section: SectionKey | "personal") =>
    drafts.filter((draft) => draft.section === section);
  const pending = drafts.length;

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = tabs.length - 1;
    const next =
      event.key === "ArrowRight"
        ? index === last
          ? 0
          : index + 1
        : event.key === "ArrowLeft"
          ? index === 0
            ? last
            : index - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : undefined;
    if (next === undefined) return;
    event.preventDefault();
    const tab = tabs[next];
    if (!tab) return;
    setActive(tab.id);
    tabRefs.current.get(tab.id)?.focus();
  }

  const badge = (id: TabId): number =>
    id === "personal" || id in PROFILE_SECTIONS
      ? draftsFor(id as SectionKey | "personal").length
      : 0;

  const nextToReview = badge(active) > 0 ? undefined : tabs.find((tab) => badge(tab.id) > 0);

  return (
    <section aria-label="Profile" className="profile-area">
      {pending > 0 && (
        <div className="profile-import-banner">
          <output aria-live="polite">
            {pending === 1
              ? "1 detail found in your resume is waiting for your review."
              : `${pending} details found in your resume are waiting for your review.`}
          </output>
          {nextToReview && (
            <button
              type="button"
              className="secondary-button"
              onClick={() => setActive(nextToReview.id)}
            >
              Review {nextToReview.label}
            </button>
          )}
        </div>
      )}
      <div role="tablist" aria-label="Profile sections" className="profile-tablist">
        {tabs.map((tab, index) => {
          const count = badge(tab.id);
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`profile-tab-${tab.id}`}
              aria-selected={active === tab.id}
              aria-controls={`profile-panel-${tab.id}`}
              tabIndex={active === tab.id ? 0 : -1}
              ref={(node) => {
                if (node) tabRefs.current.set(tab.id, node);
                else tabRefs.current.delete(tab.id);
              }}
              onClick={() => setActive(tab.id)}
              onKeyDown={(event) => onKeyDown(event, index)}
            >
              {tab.label}
              {count > 0 && (
                <>
                  <span className="profile-tab-count" aria-hidden="true">
                    {count}
                  </span>
                  <span className="profile-tab-count-label"> ({count} to review)</span>
                </>
              )}
            </button>
          );
        })}
      </div>
      {tabs.map((tab) => (
        <div
          key={tab.id}
          role="tabpanel"
          id={`profile-panel-${tab.id}`}
          aria-labelledby={`profile-tab-${tab.id}`}
          hidden={active !== tab.id}
        >
          {(active === tab.id || opened.has(tab.id)) && (
            <>
              {active === tab.id && stillNeeded.length > 0 && (
                <output className="profile-import-banner" aria-live="polite">
                  Still needed before you can apply:{" "}
                  {stillNeeded.map((item) => item.label).join("; ")}.
                </output>
              )}
              {tab.id === "personal" && (
                <PersonalSection
                  authenticated={authenticated}
                  name={name}
                  email={email}
                  drafts={draftsFor("personal")}
                  onDraftsChanged={() => void refreshDrafts()}
                />
              )}
              {tab.id in PROFILE_SECTIONS && (
                <EntrySection
                  section={PROFILE_SECTIONS[tab.id as SectionKey]}
                  authenticated={authenticated}
                  drafts={draftsFor(tab.id as SectionKey)}
                  onDraftsChanged={() => void refreshDrafts()}
                />
              )}
              {tab.id === "resume" && (
                <section aria-labelledby="profile-resume-heading">
                  <div className="section-heading">
                    <h2 id="profile-resume-heading">Resume</h2>
                  </div>
                  <p className="field-help">
                    Details found in an uploaded resume appear as suggestions in the other tabs.
                    Nothing joins your profile until you save it.
                  </p>
                  <ResumeUploadForm
                    authenticated={authenticated}
                    maxStoredResumes={maxStoredResumes}
                    onDocumentParsed={() => {
                      void refreshDrafts();
                      refreshBasics();
                    }}
                    onDocumentDeleted={() => {
                      void refreshDrafts();
                      refreshBasics();
                    }}
                  />
                </section>
              )}
              {tab.id === "screening" && (
                <ScreeningSection authenticated={authenticated} onSaved={refreshBasics} />
              )}
              {tab.id === "salary" && (
                <SalarySection authenticated={authenticated} onSaved={refreshBasics} />
              )}
              {tab.id === "preferences" && (
                <>
                  <div className="section-heading">
                    <h2>Preferences</h2>
                  </div>
                  {preferences}
                </>
              )}
              {tab.id === "equalEmployment" && (
                <EqualEmploymentSection authenticated={authenticated} />
              )}
            </>
          )}
        </div>
      ))}
    </section>
  );
}
