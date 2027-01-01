"use client";

import type { CanonicalJobSummary, JobSearchPage, SavedJob } from "@ai-job-apply/api-contracts";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { APPLICATIONS_CHANGED_EVENT, listAppliedApplications } from "../lib/applications-client";
import { fromOlderPlatform } from "../lib/job-search-older-platform";
import { JOBS_VIEWS, type JobsView, jobsViewAddress, jobsViewFrom } from "../lib/jobs-view";
import {
  addSavedJobs,
  forgetSavedJob,
  knownSavedJobs,
  subscribeSavedJobs,
} from "../lib/known-saved-jobs";
import { clearLastJobSearch, readLastJobSearch, saveLastJobSearch } from "../lib/last-job-search";
import { JobPostingSlot } from "./job-posting-slot";
import { isNewJob, JobColumns, JobRow, rowLocation } from "./job-row";
import {
  type ActiveFilter,
  activeFilters,
  appendJobSearchPage,
  buildJobSearchRequest,
  hasJobFilters,
  type JobSearchFields,
  jobSearchFailureAction,
  noJobsMatch,
} from "./job-search-state";
import { JobsListAddress } from "./jobs-list-address";
import { SAVED_JOBS_CHANGED_EVENT } from "./saved-jobs-panel";
import { WayOfWorkingFilter } from "./way-of-working-filter";

// Applications is shown only when the deployment turns the surface on at build time; the platform
// still refuses callers whose token lacks the Applications permissions.
const applicationsUiEnabled = process.env.NEXT_PUBLIC_APPLICATIONS_UI === "enabled";

const initialFields: JobSearchFields = {
  query: "",
  company: "",
  location: "",
  workModes: [],
  sort: "relevance",
};

const viewLabels: Readonly<Record<JobsView, string>> = {
  search: "Search",
  saved: "Saved",
  applications: "Applications",
};
const noSavedJobs: ReadonlyMap<string, string> = new Map();
const saveJobTimeoutMilliseconds = 20_000;
const jobSearchTimeoutMilliseconds = 20_000;
const saveJobTimeoutMessage = "Saving timed out. Try again; nothing is saved twice.";
const removeJobTimeoutMessage = "Removing timed out. Try again.";
const removeJobFailureMessage = "The job could not be removed from your Saved list. Try again.";
const unsaidLeftOut = "Jobs that do not say their way of working are left out.";
const saveJobFailureMessage = "The job could not be saved. Try again; nothing is saved twice.";

interface SaveJobIntent {
  jobId: string;
  idempotencyKey: string;
  /** Set when the job is being taken off the list: its entry there. */
  savedId?: string;
}

interface SaveJobAttempt {
  controller: AbortController;
  generation: number;
  intent: SaveJobIntent;
  rejectDeadline: ((reason?: unknown) => void) | undefined;
  timedOut: boolean;
  timeout: number | undefined;
}

class SaveJobRequestDeadlineError extends Error {}

interface JobSearchChain {
  generation: number;
  controller: AbortController | undefined;
  timeout: number | undefined;
}

type JobSearchRequestResult =
  | { action: "success"; page: JobSearchPage; older: boolean }
  | { action: "restart" }
  | { action: "error"; message: string };

async function readProblem(response: Response): Promise<{ code?: string; message: string }> {
  try {
    const problem = (await response.json()) as { code?: unknown };
    const code = typeof problem.code === "string" ? problem.code : undefined;
    return {
      ...(code ? { code } : {}),
      message:
        code === "authentication_required" || code === "session_expired"
          ? "Sign in again to search or save jobs."
          : code === "forbidden"
            ? "Your session is not allowed to search or save jobs."
            : code === "invalid_request"
              ? "Check the search filters and try again."
              : "Job search is temporarily unavailable.",
    };
  } catch {
    return { message: "Job search is temporarily unavailable." };
  }
}

export function JobSearchForm({
  authenticated,
  savedPanel,
  appliedPanel,
  setupLine,
  detail,
  selectedJobId,
}: {
  authenticated: boolean;
  /** When provided, renders a Search/Saved toggle alongside the filter bar and shows this in the "Saved" view. */
  savedPanel?: ReactNode;
  /**
   * When provided alongside savedPanel, adds an Applications tab and shows this in it. It is there
   * only while the tab is open, so what it lists is read anew each time.
   */
  appliedPanel?: ReactNode;
  /** One line above the jobs, for someone who cannot apply yet. */
  setupLine?: ReactNode;
  /** The open job: beside the list on a wide screen, a screen of its own on a narrow one. */
  detail?: ReactNode;
  /** Which job `detail` shows, to mark its row and to save it. */
  selectedJobId?: string;
}) {
  const knownSaved = useSyncExternalStore(subscribeSavedJobs, knownSavedJobs, () => noSavedJobs);
  const [postingSlot, setPostingSlot] = useState<HTMLElement | null>(null);
  // The address names the chosen list. An open job has its own address, which names none, so the list
  // it was opened from stays as it is.
  const address = useSearchParams();
  const wantedView = address?.has("job") ? undefined : jobsViewFrom(address?.get("view"));
  const wantedWords = address?.has("job")
    ? undefined
    : address?.get("query")?.trim().slice(0, 200).trim() || undefined;
  const addressView = wantedView === "applications" && !appliedPanel ? "search" : wantedView;
  const [seenAddressView, setSeenAddressView] = useState(addressView);
  const [jobsView, setJobsView] = useState<JobsView>(addressView ?? "search");
  if (addressView !== seenAddressView) {
    setSeenAddressView(addressView);
    if (addressView) setJobsView(addressView);
  }
  const shownView = useRef(jobsView);
  const tabId = useId();
  const tabRefs = useRef(new Map<JobsView, HTMLButtonElement>());
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filterFormId = useId();
  const filtersToggle = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const keywords = useRef<HTMLInputElement>(null);
  const previousJobId = useRef(selectedJobId);
  const [fields, setFields] = useState(initialFields);
  const [submittedFields, setSubmittedFields] = useState<JobSearchFields>();
  const [items, setItems] = useState<CanonicalJobSummary[]>([]);
  const [appliedJobIds, setAppliedJobIds] = useState<ReadonlySet<string>>(() => new Set());
  const [appliedRefresh, setAppliedRefresh] = useState(0);
  const [cursor, setCursor] = useState<string>();
  /** The platform that answered does not know when a job was added or its way of working. */
  const [olderPlatform, setOlderPlatform] = useState(false);
  const [searching, setSearching] = useState(false);
  const [savingJobId, setSavingJobId] = useState<string>();
  const [message, setMessage] = useState<string>();
  const [searchFailed, setSearchFailed] = useState(false);
  const [messageAbout, setMessageAbout] = useState<"search" | "save">("search");
  const authenticatedRef = useRef(authenticated);
  /** What to focus once a search or a save ends: its controls are disabled meanwhile, which drops it. */
  const focusToRestore = useRef<HTMLElement | undefined>(undefined);
  const sessionGeneration = useRef(0);
  const activeControllers = useRef(new Set<AbortController>());
  const searchChain = useRef<JobSearchChain | undefined>(undefined);
  const activeSave = useRef<SaveJobAttempt | undefined>(undefined);
  const saveIntent = useRef<SaveJobIntent | undefined>(undefined);
  authenticatedRef.current = authenticated;

  useEffect(() => {
    sessionGeneration.current += 1;
    focusToRestore.current = undefined;
    const currentSearch = searchChain.current;
    searchChain.current = undefined;
    window.clearTimeout(currentSearch?.timeout);
    if (currentSearch) currentSearch.timeout = undefined;
    currentSearch?.controller?.abort();
    if (currentSearch) currentSearch.controller = undefined;
    const currentSave = activeSave.current;
    activeSave.current = undefined;
    if (currentSave?.timeout !== undefined) window.clearTimeout(currentSave.timeout);
    if (currentSave) currentSave.timeout = undefined;
    currentSave?.controller.abort();
    currentSave?.rejectDeadline?.(new Error("saved job request cancelled"));
    if (currentSave) currentSave.rejectDeadline = undefined;
    saveIntent.current = undefined;
    for (const controller of activeControllers.current) controller.abort();
    activeControllers.current.clear();
    setSearching(false);
    setSavingJobId(undefined);
    if (!authenticated) {
      setFields(initialFields);
      setItems([]);
      setCursor(undefined);
      setSubmittedFields(undefined);
      setMessage(undefined);
    }
    return () => {
      sessionGeneration.current += 1;
      const pendingSearch = searchChain.current;
      searchChain.current = undefined;
      window.clearTimeout(pendingSearch?.timeout);
      if (pendingSearch) pendingSearch.timeout = undefined;
      pendingSearch?.controller?.abort();
      if (pendingSearch) pendingSearch.controller = undefined;
      const pendingSave = activeSave.current;
      activeSave.current = undefined;
      if (pendingSave?.timeout !== undefined) window.clearTimeout(pendingSave.timeout);
      if (pendingSave) pendingSave.timeout = undefined;
      pendingSave?.controller.abort();
      pendingSave?.rejectDeadline?.(new Error("saved job request cancelled"));
      if (pendingSave) pendingSave.rejectDeadline = undefined;
      saveIntent.current = undefined;
      for (const controller of activeControllers.current) controller.abort();
      activeControllers.current.clear();
    };
  }, [authenticated]);

  useEffect(() => {
    const target = focusToRestore.current;
    if (searching || savingJobId || !target) return;
    focusToRestore.current = undefined;
    // On a touch screen, focusing a text field would open the keyboard over the results.
    const touch = window.matchMedia?.("(pointer: coarse)").matches === true;
    if (!authenticatedRef.current || (touch && target instanceof HTMLInputElement)) return;
    // On a phone the filters fold away after a search, and the pressed button with them.
    (target.checkVisibility?.() === false ? filtersToggle.current : target)?.focus();
  }, [searching, savingJobId]);

  // A link inside a list that leads to another list goes away with it; the new tab takes the focus.
  useLayoutEffect(() => {
    if (shownView.current === jobsView) return;
    shownView.current = jobsView;
    const active = document.activeElement;
    if (!active || active === document.body || active.closest("[hidden]"))
      tabRefs.current.get(jobsView)?.focus();
  }, [jobsView]);

  // Closing a job returns focus to the row it was opened from.
  useEffect(() => {
    const closed = previousJobId.current;
    previousJobId.current = selectedJobId;
    if (!closed || selectedJobId) return;
    const links = root.current?.querySelectorAll<HTMLAnchorElement>("a[data-job-link]") ?? [];
    Array.from(links)
      .find((link) => link.dataset.jobLink === closed && !link.closest("[hidden]"))
      ?.focus();
  }, [selectedJobId]);

  useEffect(() => {
    const refresh = () => setAppliedRefresh((value) => value + 1);
    window.addEventListener(APPLICATIONS_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(APPLICATIONS_CHANGED_EVENT, refresh);
  }, []);

  // Submitted jobs are excluded from search results; see the filter in `results` below. A new
  // submission only adds to the set, so a job stays hidden even if this read fails.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a logged submission triggers a fresh read.
  useEffect(() => {
    if (!authenticated || !applicationsUiEnabled) {
      setAppliedJobIds(new Set());
      return;
    }
    const controller = new AbortController();
    void listAppliedApplications({ signal: controller.signal }).then((result) => {
      if (controller.signal.aborted || !result.ok) return;
      setAppliedJobIds(
        (current) =>
          new Set([
            ...current,
            ...result.applications.map((application) => application.canonicalJobId),
          ]),
      );
    });
    return () => controller.abort();
  }, [authenticated, appliedRefresh]);

  // A job opens on its own page, so coming back restores the search it was opened from. It is held in
  // memory only, never in browser storage.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once, when the page opens
  useEffect(() => {
    if (!authenticatedRef.current || wantedWords) return;
    const saved = readLastJobSearch();
    if (!saved) {
      // The Jobs page opens on a list, not on an empty screen.
      if (savedPanel) {
        setSubmittedFields(initialFields);
        void search(initialFields);
      }
      return;
    }
    setFields(saved.fields);
    setSubmittedFields(saved.fields);
    setItems(saved.items);
    setCursor(saved.cursor);
    setOlderPlatform(saved.olderPlatform === true);
  }, []);

  // A link can ask for a search, such as for jobs like one that is gone. It leaves the address once
  // it is taken up, so a reload, Back or a later search does not meet it again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only new words, or the end of the search before them, start it.
  useEffect(() => {
    if (!wantedWords || !authenticated || searching) return;
    window.history.replaceState(null, "", jobsViewAddress("search"));
    void startSearch({ ...initialFields, query: wantedWords });
  }, [wantedWords, authenticated, searching]);

  // The search is kept while it has results, replaced by the next one, and dropped when a search finds
  // nothing or the candidate signs out.
  useEffect(() => {
    if (!authenticated) {
      clearLastJobSearch();
      return;
    }
    if (!submittedFields || searching) return;
    if (items.length > 0) {
      saveLastJobSearch({
        fields: submittedFields,
        items,
        ...(cursor ? { cursor } : {}),
        ...(olderPlatform ? { olderPlatform } : {}),
      });
    } else {
      clearLastJobSearch();
    }
  }, [authenticated, submittedFields, searching, items, cursor, olderPlatform]);

  function update<Key extends keyof JobSearchFields>(key: Key, value: JobSearchFields[Key]) {
    setFields((current) => ({ ...current, [key]: value }));
  }

  async function requestSearchPage(
    chain: JobSearchChain,
    requestFields: JobSearchFields,
    nextCursor?: string,
  ): Promise<"complete" | "restart"> {
    if (
      !authenticatedRef.current ||
      chain.generation !== sessionGeneration.current ||
      searchChain.current !== chain
    ) {
      return "complete";
    }
    const controller = new AbortController();
    chain.controller = controller;
    activeControllers.current.add(controller);
    let timedOut = false;
    let rejectDeadline: ((reason?: unknown) => void) | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      rejectDeadline = reject;
    });
    const timeout = window.setTimeout(() => {
      if (searchChain.current === chain && chain.controller === controller) {
        timedOut = true;
        controller.abort();
        rejectDeadline?.(new DOMException("Timed out", "AbortError"));
      }
    }, jobSearchTimeoutMilliseconds);
    chain.timeout = timeout;
    const ownsSearch = () =>
      authenticatedRef.current &&
      chain.generation === sessionGeneration.current &&
      searchChain.current === chain;

    try {
      const response = await Promise.race([
        (async (): Promise<JobSearchRequestResult> => {
          const searchResponse = await fetch("/api/platform/jobs/search", {
            method: "POST",
            headers: { "content-type": "application/json" },
            // Going on with a list keeps the words its cursor was made with.
            body: JSON.stringify(
              buildJobSearchRequest(
                requestFields,
                nextCursor,
                nextCursor !== undefined && olderPlatform,
              ),
            ),
            signal: controller.signal,
          });
          if (!searchResponse.ok) {
            const problem = await readProblem(searchResponse);
            return jobSearchFailureAction(
              searchResponse.status,
              problem.code,
              Boolean(nextCursor),
            ) === "restart"
              ? { action: "restart" }
              : { action: "error", message: problem.message };
          }
          return {
            action: "success",
            page: (await searchResponse.json()) as JobSearchPage,
            older: fromOlderPlatform(searchResponse),
          };
        })(),
        deadline,
      ]);
      if (!ownsSearch()) return "complete";
      if (response.action === "restart") return "restart";
      if (response.action === "error") throw new Error(response.message);
      const { page } = response;
      if (!nextCursor) setOlderPlatform(response.older);
      setItems((current) => (nextCursor ? appendJobSearchPage(current, page) : page.items));
      setCursor(page.nextCursor);
      setMessage(page.items.length === 0 && !nextCursor ? noJobsMatch(requestFields) : undefined);
    } catch (error) {
      if (ownsSearch()) {
        setSearchFailed(true);
        setMessage(
          timedOut
            ? "Job search timed out. Try again."
            : error instanceof Error
              ? error.message
              : "Job search could not be completed",
        );
      }
    } finally {
      window.clearTimeout(timeout);
      activeControllers.current.delete(controller);
      if (chain.timeout === timeout) chain.timeout = undefined;
      if (chain.controller === controller) chain.controller = undefined;
    }
    return "complete";
  }

  async function search(requestFields: JobSearchFields, nextCursor?: string) {
    if (!authenticatedRef.current || searchChain.current) return;
    const chain: JobSearchChain = {
      generation: sessionGeneration.current,
      controller: undefined,
      timeout: undefined,
    };
    searchChain.current = chain;
    setSearching(true);
    setMessage(undefined);
    setMessageAbout("search");
    setSearchFailed(false);
    try {
      const action = await requestSearchPage(chain, requestFields, nextCursor);
      if (
        action === "restart" &&
        authenticatedRef.current &&
        chain.generation === sessionGeneration.current &&
        searchChain.current === chain
      ) {
        setItems([]);
        setCursor(undefined);
        setMessage("The catalog changed. Restarting this search with current jobs.");
        await requestSearchPage(chain, requestFields);
      }
    } finally {
      if (searchChain.current === chain) {
        searchChain.current = undefined;
      }
      if (chain.generation === sessionGeneration.current) {
        setSearching(false);
      }
    }
  }

  function keepFocus(): void {
    const focused = document.activeElement;
    focusToRestore.current =
      focused instanceof HTMLElement && root.current?.contains(focused) ? focused : undefined;
  }

  /** `boxes`: what the form shows, when it holds changes that are not part of this search. */
  async function startSearch(nextFields: JobSearchFields, boxes: JobSearchFields = nextFields) {
    if (!authenticatedRef.current || searchChain.current) return;
    setFiltersOpen(false);
    setFields(boxes);
    setSubmittedFields(nextFields);
    setItems([]);
    setCursor(undefined);
    await search(nextFields);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    keepFocus();
    await startSearch({ ...fields });
  }

  async function clearSearch() {
    // The button that was pressed goes away with the filters it cleared.
    focusToRestore.current = keywords.current ?? undefined;
    await startSearch({ ...initialFields, sort: fields.sort });
  }

  async function removeFilter(filter: ActiveFilter) {
    // The button that was pressed goes away with its filter.
    focusToRestore.current = filtersToggle.current ?? undefined;
    if (!submittedFields) return;
    // Words typed but not searched for stay in their boxes, and are not searched for now either.
    const box = filter.key === "company" || filter.key === "location" ? filter.key : undefined;
    const edited = box !== undefined && fields[box].trim() !== submittedFields[box].trim();
    await startSearch(filter.remove(submittedFields), edited ? fields : filter.remove(fields));
  }

  /** Saves a job or, given its entry on the saved list, takes it off. */
  async function changeSaved(jobId: string, savedId?: string) {
    if (!authenticatedRef.current || activeSave.current) return;
    keepFocus();
    const generation = sessionGeneration.current;
    const intent: SaveJobIntent =
      saveIntent.current?.jobId === jobId && saveIntent.current.savedId === savedId
        ? saveIntent.current
        : {
            jobId,
            idempotencyKey: `saved-job-${crypto.randomUUID()}`,
            ...(savedId ? { savedId } : {}),
          };
    saveIntent.current = intent;
    const controller = new AbortController();
    const attempt: SaveJobAttempt = {
      controller,
      generation,
      intent,
      rejectDeadline: undefined,
      timedOut: false,
      timeout: undefined,
    };
    activeSave.current = attempt;
    activeControllers.current.add(controller);
    setSavingJobId(jobId);
    setMessage(undefined);
    setMessageAbout("save");
    let rejectedMessage: string | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      attempt.rejectDeadline = reject;
    });
    attempt.timeout = window.setTimeout(() => {
      if (activeSave.current !== attempt) return;
      attempt.timedOut = true;
      attempt.timeout = undefined;
      controller.abort();
      attempt.rejectDeadline?.(new SaveJobRequestDeadlineError("saved job request timed out"));
      attempt.rejectDeadline = undefined;
    }, saveJobTimeoutMilliseconds);
    try {
      const result = await Promise.race([
        (async () => {
          // Removing an entry that is already gone succeeds, so a repeat is safe either way.
          const response = savedId
            ? await fetch(`/api/platform/saved-jobs/${encodeURIComponent(savedId)}`, {
                method: "DELETE",
                signal: controller.signal,
              })
            : await fetch("/api/platform/saved-jobs", {
                method: "POST",
                headers: {
                  "content-type": "application/json",
                  "idempotency-key": attempt.intent.idempotencyKey,
                },
                body: JSON.stringify({ jobId: attempt.intent.jobId }),
                signal: controller.signal,
              });
          if (controller.signal.aborted) throw new SaveJobRequestDeadlineError();
          if (!response.ok) return { response, problem: await readProblem(response) };
          const saved = savedId ? undefined : ((await response.json()) as SavedJob);
          return { response, problem: undefined, saved };
        })(),
        deadline,
      ]);
      if (
        activeSave.current !== attempt ||
        !authenticatedRef.current ||
        attempt.generation !== sessionGeneration.current ||
        saveIntent.current !== attempt.intent ||
        controller.signal.aborted
      ) {
        return;
      }
      const { problem, response, saved } = result;
      if (!response.ok) {
        rejectedMessage = problem?.message;
        if (response.status < 500 && saveIntent.current === attempt.intent) {
          saveIntent.current = undefined;
        }
        throw new Error("saved job request rejected");
      }
      saveIntent.current = undefined;
      if (saved) addSavedJobs([{ id: saved.id, requestedJobId: jobId }]);
      else forgetSavedJob(jobId);
      setMessage(
        saved ? "Job saved. It is in your Saved list." : "Job removed from your Saved list.",
      );
      window.dispatchEvent(new Event(SAVED_JOBS_CHANGED_EVENT));
    } catch {
      if (
        authenticatedRef.current &&
        attempt.generation === sessionGeneration.current &&
        activeSave.current === attempt &&
        (!controller.signal.aborted || attempt.timedOut)
      ) {
        setMessage(
          attempt.timedOut
            ? savedId
              ? removeJobTimeoutMessage
              : saveJobTimeoutMessage
            : (rejectedMessage ?? (savedId ? removeJobFailureMessage : saveJobFailureMessage)),
        );
      }
    } finally {
      if (attempt.timeout !== undefined) window.clearTimeout(attempt.timeout);
      attempt.timeout = undefined;
      attempt.rejectDeadline = undefined;
      activeControllers.current.delete(controller);
      if (activeSave.current === attempt) {
        activeSave.current = undefined;
        if (attempt.generation === sessionGeneration.current) setSavingJobId(undefined);
      }
    }
  }

  if (!authenticated) {
    return (
      <section className="job-search" aria-label="Search current jobs">
        <p>Sign in to search the candidate job catalog.</p>
      </section>
    );
  }

  const shownFilters = submittedFields ? activeFilters(submittedFields) : [];

  const primaryFilters = (
    <>
      <label className="job-filter job-filter-keywords">
        <span>Keywords</span>
        <input
          ref={keywords}
          type="search"
          maxLength={200}
          placeholder="Title, description, department, or company"
          value={fields.query}
          onChange={(event) => update("query", event.target.value)}
          disabled={!authenticated || searching}
        />
      </label>
      {/* Shown only on a narrow screen, where the other filters stay folded away until asked for. */}
      <button
        ref={filtersToggle}
        type="button"
        className="job-filters-toggle secondary-button"
        aria-expanded={filtersOpen}
        onClick={() => setFiltersOpen((open) => !open)}
      >
        Filters{shownFilters.length > 0 ? ` (${shownFilters.length})` : ""}
      </button>
      <label className="job-filter">
        <span>Company</span>
        <input
          maxLength={200}
          value={fields.company}
          onChange={(event) => update("company", event.target.value)}
          disabled={!authenticated || searching}
        />
      </label>
      <label className="job-filter">
        <span>Location</span>
        <input
          maxLength={200}
          value={fields.location}
          onChange={(event) => update("location", event.target.value)}
          disabled={!authenticated || searching}
        />
      </label>
      {olderPlatform ? null : (
        <WayOfWorkingFilter
          chosen={fields.workModes}
          onChange={(workModes) => update("workModes", workModes)}
          disabled={searching}
        />
      )}
      {hasJobFilters(fields) || (submittedFields && hasJobFilters(submittedFields)) ? (
        <button
          type="button"
          className="job-filters-clear link-button"
          aria-label="Clear filters"
          onClick={() => void clearSearch()}
          disabled={searching}
        >
          Clear
        </button>
      ) : null}
    </>
  );

  const sortAndSubmit = (formId?: string) => (
    <>
      <label className="job-filter job-filter-narrow job-filter-sort">
        <span>Sort</span>
        <select
          form={formId}
          value={fields.sort}
          onChange={(event) => {
            keepFocus();
            void startSearch({ ...fields, sort: event.target.value as JobSearchFields["sort"] });
          }}
          disabled={!authenticated || searching}
        >
          <option value="relevance">Relevance</option>
          <option value="added">{olderPlatform ? "Recently checked" : "Newest first"}</option>
        </select>
      </label>
      <button
        form={formId}
        className="job-filter-submit"
        type="submit"
        disabled={!authenticated || searching}
      >
        {searching && !cursor ? "Searching…" : "Search"}
      </button>
    </>
  );

  const visibleItems =
    appliedJobIds.size > 0 ? items.filter((job) => !appliedJobIds.has(job.id)) : items;

  // On a narrow screen Search stays out of the way until pressing it would change the results.
  const searchPending =
    !submittedFields || JSON.stringify(fields) !== JSON.stringify(submittedFields);
  /** `title` tells the rows' buttons apart; the open job has only one. */
  const saveButton = (jobId: string, title?: string) => {
    const savedId = savedPanel ? knownSaved.get(jobId) : undefined;
    const saving = savingJobId === jobId;
    const words = saving ? (savedId ? "Removing…" : "Saving…") : savedId ? "Saved" : "Save job";
    return (
      <button
        className="secondary-button save-toggle"
        type="button"
        aria-pressed={savedPanel ? Boolean(savedId) : undefined}
        aria-label={title ? `${words}: ${title}` : undefined}
        title={savedId ? "Press again to remove it from your Saved list" : undefined}
        onClick={() => void changeSaved(jobId, savedId)}
        disabled={!authenticated || Boolean(savingJobId)}
      >
        {savedId && !saving ? (
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M5 13l4 4L19 7" />
          </svg>
        ) : null}
        {words}
      </button>
    );
  };

  // The count is of what is on screen; jobs already applied to are left out, and it says so.
  const hiddenApplied = items.length - visibleItems.length;
  const loaded =
    submittedFields && !searching && items.length > 0
      ? `${visibleItems.length} job${visibleItems.length === 1 ? "" : "s"}.${
          hiddenApplied > 0
            ? ` ${hiddenApplied} you already applied to ${hiddenApplied === 1 ? "is" : "are"} in Applications.`
            : ""
        }${submittedFields.workModes.length > 0 ? ` ${unsaidLeftOut}` : ""}`
      : undefined;
  const shownMessage = message ?? loaded;
  const nothingFound =
    Boolean(message) &&
    messageAbout === "search" &&
    !searchFailed &&
    !searching &&
    items.length === 0;
  const status = shownMessage ? (
    <output
      aria-live="polite"
      className="jobs-message"
      data-about={message ? messageAbout : "search"}
      data-rows={visibleItems.length > 0 ? "some" : "none"}
    >
      {nothingFound ? <strong>{shownMessage}</strong> : shownMessage}
      {nothingFound && submittedFields && hasJobFilters(submittedFields) ? (
        <>
          {submittedFields.workModes.length > 0 ? (
            <span className="jobs-message-next">{unsaidLeftOut} </span>
          ) : null}
          <span className="jobs-message-next">Try fewer words, or start again.</span>
          <button type="button" onClick={() => void clearSearch()}>
            Clear search
          </button>
        </>
      ) : null}
      {messageAbout === "search" &&
      searchFailed &&
      submittedFields &&
      !searching &&
      visibleItems.length === 0 ? (
        <button
          className="secondary-button"
          type="button"
          onClick={() => void search(submittedFields)}
        >
          Try again
        </button>
      ) : null}
    </output>
  ) : null;

  const results = (
    <>
      {visibleItems.length > 0 ? <h2 className="visually-hidden">Search results</h2> : null}
      {visibleItems.length > 0 && (
        <>
          <JobColumns date={olderPlatform ? "Last checked" : "Added"} />
          <ol className="job-results" aria-label="Job search results">
            {visibleItems.map((job) => (
              <li key={job.id}>
                <JobRow
                  title={job.title}
                  href={`/jobs?job=${encodeURIComponent(job.id)}`}
                  linkId={job.id}
                  selected={job.id === selectedJobId}
                  company={job.company.name}
                  department={job.department}
                  location={
                    job.locations.length > 0 ? rowLocation(job.locations) : "Location flexible"
                  }
                  {...(olderPlatform
                    ? {
                        date: {
                          label: "Last checked",
                          word: "Checked",
                          value: job.lastVerifiedAt,
                        },
                      }
                    : {
                        date: { label: "Added", word: "Added", value: job.firstObservedAt },
                        isNew: isNewJob(job.firstObservedAt, Date.now()),
                        workModes: job.workModes,
                      })}
                  action={saveButton(job.id, job.title)}
                />
              </li>
            ))}
          </ol>
        </>
      )}
      {cursor && submittedFields && (
        <button
          className="secondary-button jobs-more"
          type="button"
          onClick={() => search(submittedFields, cursor)}
          disabled={searching}
        >
          {searching ? "Loading…" : "Load more jobs"}
        </button>
      )}
    </>
  );

  if (savedPanel) {
    const views = JOBS_VIEWS.filter((view) => view !== "applications" || appliedPanel);
    const chooseView = (view: JobsView) => {
      if (view === jobsView) return;
      setJobsView(view);
      // An open job keeps its own address; closing it goes to the list chosen here.
      if (!address?.has("job")) window.history.pushState(null, "", jobsViewAddress(view));
    };
    const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
      const last = views.length - 1;
      const next = {
        ArrowRight: index === last ? 0 : index + 1,
        ArrowLeft: index === 0 ? last : index - 1,
        Home: 0,
        End: last,
      }[event.key];
      const view = next === undefined ? undefined : views[next];
      if (!view || event.altKey || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      chooseView(view);
      tabRefs.current.get(view)?.focus();
    };
    const panel = (view: JobsView) => ({
      role: "tabpanel",
      id: `${tabId}-${view}`,
      "aria-labelledby": `${tabId}-${view}-tab`,
      hidden: jobsView !== view,
    });
    const hasList = jobsView !== "search" || searching || visibleItems.length > 0;
    return (
      <div
        ref={root}
        className="jobs"
        data-job={detail ? "open" : undefined}
        data-list={hasList ? "some" : "none"}
      >
        <div
          className="jobs-toolbar"
          data-view={jobsView}
          data-filters={filtersOpen ? "open" : "closed"}
          data-search={searchPending ? "pending" : "done"}
        >
          <div className="dashboard-subtabs" role="tablist" aria-label="Jobs view">
            {views.map((view, index) => (
              <button
                key={view}
                type="button"
                role="tab"
                id={`${tabId}-${view}-tab`}
                aria-selected={jobsView === view}
                aria-controls={`${tabId}-${view}`}
                tabIndex={jobsView === view ? 0 : -1}
                ref={(node) => {
                  if (node) tabRefs.current.set(view, node);
                  else tabRefs.current.delete(view);
                }}
                className="dashboard-subtab"
                onClick={() => chooseView(view)}
                onKeyDown={(event) => onTabKeyDown(event, index)}
              >
                {viewLabels[view]}
              </button>
            ))}
          </div>
          <form
            id={filterFormId}
            className="job-filter-bar"
            onSubmit={submit}
            aria-label="Job filters"
            hidden={jobsView !== "search"}
          >
            {primaryFilters}
          </form>
          <div className="job-filter-secondary" hidden={jobsView !== "search"}>
            {sortAndSubmit(filterFormId)}
          </div>
          {/* A phone folds the filters away, so what is still on shows here. */}
          {shownFilters.length > 0 ? (
            <ul
              className="job-filters-on"
              aria-label="Filters that are on"
              hidden={jobsView !== "search"}
            >
              {shownFilters.map((filter) => (
                <li key={filter.key}>
                  <button
                    type="button"
                    className="secondary-button"
                    aria-label={`${filter.value}: remove this ${filter.kind} filter`}
                    disabled={searching}
                    onClick={() => void removeFilter(filter)}
                  >
                    <span>{filter.value}</span>
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M6 6l12 12M18 6L6 18" />
                    </svg>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        {jobsView === "search" || messageAbout === "save" ? status : null}
        <div className="jobs-split">
          <div className="jobs-list">
            <div {...panel("search")}>
              {setupLine}
              {!shownMessage && !searching && visibleItems.length === 0 ? (
                <p className="jobs-hint">Choose any filters you want, then press Search.</p>
              ) : null}
              {searching && visibleItems.length === 0 ? (
                <p className="jobs-hint">Searching for jobs…</p>
              ) : null}
              {results}
            </div>
            <div {...panel("saved")}>{savedPanel}</div>
            {appliedPanel && (
              <div {...panel("applications")}>
                {jobsView === "applications" ? appliedPanel : null}
              </div>
            )}
          </div>
          {detail ? (
            <section aria-label="Job" className="jobs-detail">
              <div className="jobs-detail-bar">
                <Link href={jobsViewAddress(jobsView)} className="jobs-close">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path className="jobs-close-back" d="M20 12H4M10 6l-6 6 6 6" />
                    <path className="jobs-close-x" d="M6 6l12 12M18 6L6 18" />
                  </svg>
                  <span className="jobs-close-back">
                    Back<span className="jobs-close-where"> to jobs</span>
                  </span>
                  <span className="jobs-close-x">Close</span>
                </Link>
                {selectedJobId ? saveButton(selectedJobId) : null}
                <span className="jobs-posting" ref={setPostingSlot} />
              </div>
              <JobsListAddress.Provider value={jobsViewAddress(jobsView)}>
                <JobPostingSlot.Provider value={postingSlot}>{detail}</JobPostingSlot.Provider>
              </JobsListAddress.Provider>
            </section>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <section className="job-search" aria-label="Search current jobs">
      <form className="job-filter-bar" onSubmit={submit} aria-label="Job filters">
        {primaryFilters}
        {sortAndSubmit()}
      </form>
      {status}
      {results}
    </section>
  );
}
