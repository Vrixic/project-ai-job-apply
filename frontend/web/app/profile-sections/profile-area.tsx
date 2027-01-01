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
import { SetupReturnLink } from "../setup-return-link";
import { useApplicationBasics } from "../use-application-basics";
import { loadDrafts } from "./api";
import { EntrySection } from "./entry-section";
import { PersonalSection } from "./personal-section";
import { SalarySection } from "./salary-section";
import { EqualEmploymentSection, ScreeningSection } from "./screening-section";
import { PROFILE_SECTIONS, type SectionKey } from "./sections";
import {
  PARTS_OF,
  type PartId,
  PROFILE_TABS,
  placeFor,
  showPart,
  TAB_OF,
  type TabId,
} from "./tabs";
import { UnsavedChanges } from "./unsaved";

const ARRIVAL_MILLISECONDS = 8_000;
const REVIEW_NAME: Readonly<Record<SectionKey | "personal", string>> = {
  personal: "personal details",
  workExperience: "work experience",
  education: "education",
  skill: "skills",
  applicationAnswer: "saved answers",
};
const reviewOrder: readonly (SectionKey | "personal")[] = [
  "personal",
  "workExperience",
  "education",
  "skill",
  "applicationAnswer",
];

/**
 * The candidate's structured Profile (ADR-052): one page with five sections. Resume uploads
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
  const tabs = PROFILE_TABS;
  const panels = useRef<HTMLElement>(null);
  /** The part a link, the banner or a list of parts asked for, until it is on screen. */
  const [arriving, setArriving] = useState<{ part: PartId; needed: boolean }>();
  const [active, setActive] = useState<TabId>("personal");
  // A tab stays in place once opened, so moving between tabs never drops what was typed.
  const [opened, setOpened] = useState<ReadonlySet<TabId>>(() => new Set(["personal"]));
  const basics = useApplicationBasics(authenticated);
  const tabRefs = useRef(new Map<TabId, HTMLButtonElement>());
  const stillNeeded = basics.missing.filter(
    (item) => item.section !== "resume" && TAB_OF[item.section] === active,
  );

  // The steps before applying link here with the part that still has something to fill in.
  useEffect(() => {
    const address = new URLSearchParams(window.location.search);
    const place = placeFor(address.get("tab"));
    if (!place) return;
    setActive(place.tab);
    if (place.part) setArriving({ part: place.part, needed: address.has("from") });
  }, []);
  // A part is further down a page that is still loading, so it is shown once its page is complete.
  // A person who starts doing something else first is left alone.
  const basicsReady = basics.status !== "loading";
  const missing = useRef(basics.missing);
  missing.current = basics.missing;
  useEffect(() => {
    if (!arriving || TAB_OF[arriving.part] !== active) return;
    const { part, needed } = arriving;
    const stop = () => setArriving(undefined);
    const show = () => {
      const panel = panels.current?.querySelector(`#profile-panel-${active}`);
      if (!panel || panel.querySelector("[data-loading]") || (needed && !basicsReady)) return;
      const key = needed ? missing.current.find((item) => item.section === part)?.key : undefined;
      const place = key ? panel.querySelector<HTMLElement>(`[data-needs~="${key}"]`) : undefined;
      const field = place?.matches("input, select")
        ? place
        : place?.querySelector<HTMLElement>("input, select, [data-edit], [data-add]");
      if (field) {
        field.scrollIntoView?.({ block: "center" });
        field.focus({ preventScroll: true });
      } else if (part !== active) showPart(part);
      stop();
    };
    show();
    const timer = window.setInterval(show, 100);
    const giveUp = window.setTimeout(stop, ARRIVAL_MILLISECONDS);
    const gestures = ["pointerdown", "keydown", "wheel", "touchstart"] as const;
    for (const gesture of gestures) window.addEventListener(gesture, stop, { passive: true });
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(giveUp);
      for (const gesture of gestures) window.removeEventListener(gesture, stop);
    };
  }, [arriving, active, basicsReady]);
  useEffect(() => {
    setOpened((current) => (current.has(active) ? current : new Set([...current, active])));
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

  /** Brings up a part, also one in another section. */
  const goTo = (part: PartId) => {
    setActive(TAB_OF[part]);
    setArriving({ part, needed: false });
  };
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
    drafts.filter((draft) => TAB_OF[draft.section as SectionKey | "personal"] === id).length;

  // On a section with suggestions they are in view already, so the banner would only repeat them.
  const nextToReview =
    badge(active) > 0 ? undefined : reviewOrder.find((part) => draftsFor(part).length > 0);
  const entrySection = (key: SectionKey, part: boolean) => (
    <div data-needs={key}>
      <EntrySection
        section={PROFILE_SECTIONS[key]}
        authenticated={authenticated}
        drafts={draftsFor(key)}
        onDraftsChanged={refreshDrafts}
        part={part}
      />
    </div>
  );

  return (
    <section aria-label="Profile" className="profile-area" ref={panels}>
      <UnsavedChanges active={active} onReveal={setActive}>
        <SetupReturnLink />
        {nextToReview && (
          <div className="profile-import-banner">
            <output aria-live="polite">
              {pending === 1
                ? "1 detail found in your resume is waiting for your review."
                : `${pending} details found in your resume are waiting for your review.`}
            </output>
            <button type="button" className="secondary-button" onClick={() => goTo(nextToReview)}>
              Review {REVIEW_NAME[nextToReview]}
            </button>
          </div>
        )}
        {/* A phone has no room for five names side by side, so it gets one menu instead. */}
        <label className="profile-menu">
          Section
          <select value={active} onChange={(event) => setActive(event.target.value as TabId)}>
            {tabs.map((tab, index) => (
              <option key={tab.id} value={tab.id}>
                {tab.label} ({index + 1} of {tabs.length})
                {badge(tab.id) > 0 ? `, ${badge(tab.id)} to review` : ""}
              </option>
            ))}
          </select>
        </label>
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
                {(tab.id === "background" || tab.id === "jobAnswers") && (
                  <>
                    <div className="section-heading">
                      <h2>{tab.label}</h2>
                    </div>
                    <nav className="profile-part-links" aria-label={`Parts of ${tab.label}`}>
                      {PARTS_OF[tab.id]?.map((part) => (
                        <button key={part.id} type="button" onClick={() => showPart(part.id)}>
                          {part.label}
                        </button>
                      ))}
                    </nav>
                  </>
                )}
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
                {tab.id === "background" && (
                  <>
                    {entrySection("workExperience", true)}
                    {entrySection("education", true)}
                    {entrySection("skill", true)}
                  </>
                )}
                {tab.id === "jobAnswers" && (
                  <>
                    <ScreeningSection authenticated={authenticated} onSaved={refreshBasics} />
                    <SalarySection authenticated={authenticated} onSaved={refreshBasics} />
                    {preferences}
                  </>
                )}
                {tab.id === "savedAnswers" && entrySection("applicationAnswer", false)}
                {tab.id === "equalEmployment" && (
                  <EqualEmploymentSection authenticated={authenticated} />
                )}
              </>
            )}
          </div>
        ))}
      </UnsavedChanges>
    </section>
  );
}
