import type { SectionKey } from "./sections";

/** The five sections of the Profile, in the order they are listed. */
export const PROFILE_TABS = [
  { id: "personal", label: "Personal" },
  { id: "background", label: "Background" },
  { id: "jobAnswers", label: "Job answers" },
  { id: "savedAnswers", label: "Saved answers" },
  { id: "equalEmployment", label: "Equal employment" },
] as const;

export type TabId = (typeof PROFILE_TABS)[number]["id"];

/** A part of a section. Links made when each part was a section of its own still name it. */
export type PartId =
  | "personal"
  | SectionKey
  | "screening"
  | "salary"
  | "preferences"
  | "locations"
  | "equalEmployment";

export const TAB_OF: Readonly<Record<PartId, TabId>> = {
  personal: "personal",
  workExperience: "background",
  education: "background",
  skill: "background",
  screening: "jobAnswers",
  salary: "jobAnswers",
  preferences: "jobAnswers",
  locations: "jobAnswers",
  applicationAnswer: "savedAnswers",
  equalEmployment: "equalEmployment",
};

/** The parts a section lists when it has more than one, in the order they are on the page. */
export const PARTS_OF: Readonly<
  Partial<Record<TabId, ReadonlyArray<{ id: PartId; label: string }>>>
> = {
  background: [
    { id: "workExperience", label: "Work experience" },
    { id: "education", label: "Education" },
    { id: "skill", label: "Skills" },
  ],
  jobAnswers: [
    { id: "screening", label: "Permission to work" },
    { id: "salary", label: "Salary" },
    { id: "preferences", label: "Start date and moving" },
    { id: "locations", label: "Places and ways of working" },
  ],
};

export const partHeadingId = (part: PartId) => `profile-part-${part}`;

/** Brings a part's heading into view and moves reading there. */
export function showPart(part: PartId): void {
  const heading = document.getElementById(partHeadingId(part));
  heading?.scrollIntoView?.({ block: "start" });
  heading?.focus({ preventScroll: true });
}

/** What `?tab=` asks for: a section, or a part with the section it is in now. */
export function placeFor(value: string | null): { tab: TabId; part?: PartId } | undefined {
  if (!value) return undefined;
  if (Object.hasOwn(TAB_OF, value)) return { tab: TAB_OF[value as PartId], part: value as PartId };
  const tab = PROFILE_TABS.find((item) => item.id === value);
  return tab && { tab: tab.id };
}
