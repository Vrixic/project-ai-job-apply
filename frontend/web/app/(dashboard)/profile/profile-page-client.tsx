"use client";

import {
  compileComponentValidator,
  type JobPreferenceSet,
  type PutJobPreferencesResponse,
} from "@ai-job-apply/api-contracts";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import {
  type CandidateProblemSurface,
  candidateSafeProblemMessage,
} from "../../../lib/candidate-safe-problem";
import { NOTICE_PERIOD_OPTIONS, withSaved } from "../../../lib/profile-options";
import {
  buildJobPreferenceRequest,
  emptyJobPreferenceFields,
  hydrateJobPreferenceFields,
  type JobPreferenceFields,
  legacySponsorshipMessage,
  normalizePreferenceValues,
  toggleOrderedChoice,
  type WorkMode,
} from "../../preference-form-state";
import { PROFILE_CHANGED_EVENT } from "../../profile-sections/api";
import { ProfileArea } from "../../profile-sections/profile-area";
import { partHeadingId } from "../../profile-sections/tabs";
import { UnsavedForm } from "../../profile-sections/unsaved";

const workModeOptions: ReadonlyArray<{ value: WorkMode; label: string }> = [
  { value: "remote", label: "Remote" },
  { value: "hybrid", label: "Hybrid" },
  { value: "on_site", label: "On-site" },
];
const WORK_MODE_WORDS = { remote: "remote", hybrid: "hybrid", on_site: "on-site" } as const;

/** What employers are told as the boxes are now: on-site also answers Yes to hybrid (ADR-060). */
function workModeEffect(ticked: readonly WorkMode[]): string {
  if (ticked.length === 0) return "Tick at least one. With none saved, this gives no answer.";
  const yes = (mode: WorkMode) =>
    ticked.includes(mode) || (mode === "hybrid" && ticked.includes("on_site"));
  const words = (wanted: boolean) =>
    (Object.keys(WORK_MODE_WORDS) as WorkMode[])
      .filter((mode) => yes(mode) === wanted)
      .map((mode) => WORK_MODE_WORDS[mode])
      .join(" and ");
  const no = words(false);
  return no
    ? `As ticked now, that is Yes to ${words(true)} work and No to ${no} work.`
    : "As ticked now, that is Yes to all three.";
}
const workModeValues = workModeOptions.map((option) => option.value);
type LegacyJobPreferenceSet = JobPreferenceSet & { requiresSponsorship?: boolean };

const validateJobPreferenceSet = compileComponentValidator("JobPreferenceSet");

function parseJobPreferenceSet(value: unknown): LegacyJobPreferenceSet {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("The preference response is invalid");
  }
  if (Object.hasOwn(value, "requiresSponsorship")) {
    const legacy = value as Record<string, unknown>;
    if (typeof legacy.requiresSponsorship !== "boolean") {
      throw new Error("The preference response is invalid");
    }
    const { requiresSponsorship, ...current } = legacy;
    if (!validateJobPreferenceSet(current)) {
      throw new Error("The preference response is invalid");
    }
    return { ...(current as JobPreferenceSet), requiresSponsorship };
  }
  if (!validateJobPreferenceSet(value)) {
    throw new Error("The preference response is invalid");
  }
  return value as JobPreferenceSet;
}

/** Read by the Settings page's dev-only isolation-conformance tool. */
const devConformanceOperationStorageKey = "dev-conformance-operation-id";

const preferenceLoadTimeoutMilliseconds = 20_000;
const preferenceLoadTimeoutMessage = "Loading saved preferences timed out. Try again.";
const preferenceLoadFailureMessage = "Job preferences are temporarily unavailable.";
const preferenceSaveTimeoutMilliseconds = 20_000;
const preferenceSaveTimeoutMessage =
  "Saving preferences timed out. Try again; nothing is saved twice.";
const preferenceSaveFailureMessage = "Job preferences are temporarily unavailable.";
interface PreferenceSaveIntent {
  body: string;
  idempotencyKey: string;
}

interface PreferenceLoadOwner {
  generation: number;
  controller: AbortController;
  timeout: number | undefined;
  timedOut: boolean;
}

interface PreferenceSaveOwner {
  generation: number;
  intent: PreferenceSaveIntent;
  controller: AbortController;
  timeout: number | undefined;
  timedOut: boolean;
}

/** The fields as they would be saved, so a blank row or a spare space is not a change. */
function savedForm(fields: JobPreferenceFields): string {
  return JSON.stringify({
    ...fields,
    locations: normalizePreferenceValues(fields.locations),
    noticePeriod: (fields.noticePeriod ?? "").trim(),
  });
}

class ApiRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ApiRequestError";
  }
}

class PreferenceSaveTimeoutError extends Error {
  constructor() {
    super("The preference save timed out");
    this.name = "PreferenceSaveTimeoutError";
  }
}

class PreferenceLoadTimeoutError extends Error {
  constructor() {
    super("The preference load timed out");
    this.name = "PreferenceLoadTimeoutError";
  }
}

async function apiRequest<T>(
  path: string,
  surface: CandidateProblemSurface,
  init: RequestInit = {},
): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...init.headers,
    },
  });
  if (!response.ok) {
    throw new ApiRequestError(
      await candidateSafeProblemMessage(response, surface),
      response.status,
    );
  }
  return (await response.json()) as T;
}

export function ProfilePageClient({
  authenticated,
  name,
  email,
}: {
  authenticated: boolean;
  name?: string | undefined;
  email?: string | undefined;
}) {
  const [preferenceFields, setPreferenceFields] = useState<JobPreferenceFields>(() =>
    emptyJobPreferenceFields(),
  );
  const [savedFields, setSavedFields] = useState<string>();
  const [loadingPreferences, setLoadingPreferences] = useState(authenticated);
  const [preferenceLoadFailed, setPreferenceLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string>();
  const authenticatedRef = useRef(authenticated);
  authenticatedRef.current = authenticated;
  const preferenceSessionGeneration = useRef(0);
  const activePreferenceLoad = useRef<PreferenceLoadOwner | undefined>(undefined);
  const preferenceSaveIntent = useRef<PreferenceSaveIntent | undefined>(undefined);
  const activePreferenceSave = useRef<PreferenceSaveOwner | undefined>(undefined);
  const locationRowSequence = useRef(0);
  const [locationRowIds, setLocationRowIds] = useState<string[]>([]);
  const preferenceControlsDisabled =
    loadingPreferences || preferenceLoadFailed || saving || !authenticated;

  const cancelPreferenceLoad = useCallback((): void => {
    const owner = activePreferenceLoad.current;
    activePreferenceLoad.current = undefined;
    if (!owner) return;
    window.clearTimeout(owner.timeout);
    owner.timeout = undefined;
    owner.controller.abort();
  }, []);

  const cancelPreferenceSave = useCallback((): void => {
    const owner = activePreferenceSave.current;
    activePreferenceSave.current = undefined;
    preferenceSaveIntent.current = undefined;
    if (!owner) return;
    window.clearTimeout(owner.timeout);
    owner.timeout = undefined;
    owner.controller.abort();
  }, []);

  function isActivePreferenceSave(owner: PreferenceSaveOwner): boolean {
    return activePreferenceSave.current === owner;
  }

  function ownsPreferenceSave(owner: PreferenceSaveOwner): boolean {
    return (
      authenticatedRef.current &&
      owner.generation === preferenceSessionGeneration.current &&
      isActivePreferenceSave(owner)
    );
  }

  function beginPreferenceSave(body: string): PreferenceSaveOwner | undefined {
    if (!authenticatedRef.current || activePreferenceSave.current) return undefined;
    const currentIntent = preferenceSaveIntent.current;
    const intent =
      currentIntent?.body === body
        ? currentIntent
        : {
            body,
            idempotencyKey: `preferences-${crypto.randomUUID()}`,
          };
    preferenceSaveIntent.current = intent;
    const owner: PreferenceSaveOwner = {
      generation: preferenceSessionGeneration.current,
      intent,
      controller: new AbortController(),
      timeout: undefined,
      timedOut: false,
    };
    activePreferenceSave.current = owner;
    return owner;
  }

  function clearPreferenceSaveIntent(owner: PreferenceSaveOwner): void {
    if (preferenceSaveIntent.current === owner.intent) preferenceSaveIntent.current = undefined;
  }

  async function runPreferenceSave(owner: PreferenceSaveOwner): Promise<PutJobPreferencesResponse> {
    let rejectDeadline: ((reason?: unknown) => void) | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      rejectDeadline = reject;
    });
    owner.timeout = window.setTimeout(() => {
      if (!isActivePreferenceSave(owner)) return;
      owner.timedOut = true;
      owner.controller.abort();
      rejectDeadline?.(new PreferenceSaveTimeoutError());
    }, preferenceSaveTimeoutMilliseconds);

    try {
      return await Promise.race([
        apiRequest<PutJobPreferencesResponse>("/api/platform/job-preferences", "preferences", {
          method: "PUT",
          signal: owner.controller.signal,
          headers: { "idempotency-key": owner.intent.idempotencyKey },
          body: owner.intent.body,
        }),
        deadline,
      ]);
    } finally {
      window.clearTimeout(owner.timeout);
      owner.timeout = undefined;
    }
  }

  const replacePreferenceFields = useCallback((fields: JobPreferenceFields) => {
    setPreferenceFields(fields);
    setSavedFields(savedForm(fields));
    setLocationRowIds(fields.locations.map(() => `location-${++locationRowSequence.current}`));
  }, []);

  const loadPreferences = useCallback(
    async (generation: number): Promise<void> => {
      if (!authenticatedRef.current || activePreferenceLoad.current) return;
      const owner: PreferenceLoadOwner = {
        generation,
        controller: new AbortController(),
        timeout: undefined,
        timedOut: false,
      };
      activePreferenceLoad.current = owner;
      setLoadingPreferences(true);
      setPreferenceLoadFailed(false);
      setMessage(undefined);

      function ownsLoad(): boolean {
        return (
          authenticatedRef.current &&
          owner.generation === preferenceSessionGeneration.current &&
          activePreferenceLoad.current === owner
        );
      }

      let rejectDeadline: ((reason?: unknown) => void) | undefined;
      const deadline = new Promise<never>((_resolve, reject) => {
        rejectDeadline = reject;
      });
      owner.timeout = window.setTimeout(() => {
        if (!ownsLoad()) return;
        owner.timedOut = true;
        owner.controller.abort();
        rejectDeadline?.(new PreferenceLoadTimeoutError());
      }, preferenceLoadTimeoutMilliseconds);

      try {
        const result = await Promise.race([
          (async () => {
            const response = await fetch("/api/platform/job-preferences", {
              cache: "no-store",
              signal: owner.controller.signal,
            });
            if (response.status === 404) return undefined;
            if (!response.ok) {
              await candidateSafeProblemMessage(response, "preferences");
              throw new Error(preferenceLoadFailureMessage);
            }
            return parseJobPreferenceSet(await response.json());
          })(),
          deadline,
        ]);
        if (!ownsLoad()) return;
        if (!result) {
          replacePreferenceFields(emptyJobPreferenceFields());
          setMessage(undefined);
          return;
        }
        const fields = hydrateJobPreferenceFields(result);
        replacePreferenceFields(fields);
        setMessage(fields.legacySponsorshipPresent ? legacySponsorshipMessage : undefined);
      } catch (error) {
        if (!ownsLoad()) return;
        setPreferenceLoadFailed(true);
        setMessage(
          owner.timedOut || error instanceof PreferenceLoadTimeoutError
            ? preferenceLoadTimeoutMessage
            : preferenceLoadFailureMessage,
        );
      } finally {
        window.clearTimeout(owner.timeout);
        owner.timeout = undefined;
        if (activePreferenceLoad.current === owner) {
          activePreferenceLoad.current = undefined;
          if (
            authenticatedRef.current &&
            owner.generation === preferenceSessionGeneration.current
          ) {
            setLoadingPreferences(false);
          }
        }
      }
    },
    [replacePreferenceFields],
  );

  useEffect(() => {
    const generation = ++preferenceSessionGeneration.current;
    cancelPreferenceLoad();
    cancelPreferenceSave();
    setSaving(false);
    setPreferenceLoadFailed(false);
    setMessage(undefined);
    if (!authenticated) {
      replacePreferenceFields(emptyJobPreferenceFields());
      setLoadingPreferences(false);
      return;
    }

    void loadPreferences(generation);
    return () => {
      if (preferenceSessionGeneration.current === generation) {
        cancelPreferenceLoad();
        cancelPreferenceSave();
      }
    };
  }, [
    authenticated,
    cancelPreferenceLoad,
    cancelPreferenceSave,
    loadPreferences,
    replacePreferenceFields,
  ]);

  function updateLocation(index: number, value: string) {
    setPreferenceFields((current) => ({
      ...current,
      locations: current.locations.map((item, itemIndex) => (itemIndex === index ? value : item)),
    }));
  }

  function addLocation() {
    if (preferenceFields.locations.length >= 10) return;
    setPreferenceFields((current) => ({ ...current, locations: [...current.locations, ""] }));
    setLocationRowIds((current) => [...current, `location-${++locationRowSequence.current}`]);
  }

  function removeLocation(index: number) {
    setPreferenceFields((current) => ({
      ...current,
      locations: current.locations.filter((_, itemIndex) => itemIndex !== index),
    }));
    setLocationRowIds((current) => current.filter((_, itemIndex) => itemIndex !== index));
  }

  const unsaved =
    !loadingPreferences &&
    !preferenceLoadFailed &&
    savedFields !== undefined &&
    savedForm(preferenceFields) !== savedFields;

  async function save(): Promise<true | string> {
    if (preferenceLoadFailed || loadingPreferences || activePreferenceSave.current)
      return "Try again in a moment.";
    setMessage(undefined);
    const result = buildJobPreferenceRequest(preferenceFields);
    if (!result.ok) {
      preferenceSaveIntent.current = undefined;
      setMessage(result.message);
      return result.message;
    }
    const serializedBody = JSON.stringify(result.request);
    const owner = beginPreferenceSave(serializedBody);
    if (!owner) return "Try again in a moment.";
    setSaving(true);
    try {
      const response = await runPreferenceSave(owner);
      if (!ownsPreferenceSave(owner)) return true;
      clearPreferenceSaveIntent(owner);
      replacePreferenceFields(hydrateJobPreferenceFields(response.preferences));
      window.dispatchEvent(new Event(PROFILE_CHANGED_EVENT));
      try {
        window.sessionStorage.setItem(devConformanceOperationStorageKey, response.operationId);
      } catch {
        // Best-effort only; the dev-only isolation tool degrades gracefully without it.
      }
      setMessage("Preferences saved.");
      return true;
    } catch (error) {
      if (!ownsPreferenceSave(owner)) return preferenceSaveFailureMessage;
      if (error instanceof ApiRequestError && error.status < 500) {
        clearPreferenceSaveIntent(owner);
      }
      const reason =
        owner.timedOut || error instanceof PreferenceSaveTimeoutError
          ? preferenceSaveTimeoutMessage
          : error instanceof ApiRequestError
            ? error.message
            : preferenceSaveFailureMessage;
      setMessage(reason);
      return reason;
    } finally {
      if (isActivePreferenceSave(owner)) {
        activePreferenceSave.current = undefined;
        if (owner.generation === preferenceSessionGeneration.current) setSaving(false);
      }
    }
  }

  const preferencesPanel = (
    <>
      <UnsavedForm id="preferences" tab="jobAnswers" dirty={unsaved} save={save} />
      <form
        className="preference-form"
        aria-label="Job preferences"
        data-loading={loadingPreferences || undefined}
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          void save();
        }}
      >
        <div className="profile-part">
          <h3 id={partHeadingId("preferences")} tabIndex={-1}>
            Start date and moving
          </h3>
          <fieldset disabled={preferenceControlsDisabled}>
            <legend className="visually-hidden">Start date and moving</legend>
            <div className="paired-fields">
              <label>
                Open to relocation
                <select
                  data-needs="relocation preferences"
                  value={preferenceFields.relocation ?? ""}
                  onChange={(event) =>
                    setPreferenceFields((current) => ({
                      ...current,
                      relocation: event.target.value as "" | "yes" | "no",
                    }))
                  }
                >
                  <option value="">Not answered</option>
                  <option value="yes">Yes</option>
                  <option value="no">No</option>
                </select>
              </label>
              <label>
                Earliest start date
                <span>Optional if you give a notice period</span>
                <input
                  type="date"
                  data-needs="start"
                  value={preferenceFields.availableStartDate ?? ""}
                  onChange={(event) =>
                    setPreferenceFields((current) => ({
                      ...current,
                      availableStartDate: event.target.value,
                    }))
                  }
                />
              </label>
              <label>
                Notice period
                <span>Optional if you give a start date</span>
                <select
                  value={preferenceFields.noticePeriod ?? ""}
                  onChange={(event) =>
                    setPreferenceFields((current) => ({
                      ...current,
                      noticePeriod: event.target.value,
                    }))
                  }
                >
                  <option value="">Not answered</option>
                  {withSaved(NOTICE_PERIOD_OPTIONS, preferenceFields.noticePeriod ?? "").map(
                    (option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ),
                  )}
                </select>
              </label>
            </div>
          </fieldset>
        </div>
        <div className="profile-part">
          <h3 id={partHeadingId("locations")} tabIndex={-1}>
            Places you would work
          </h3>
          <fieldset className="repeatable-field" disabled={preferenceControlsDisabled}>
            <legend className="visually-hidden">Places you would work</legend>
            <span className="field-help">
              Optional, up to ten. AI may use these to answer an employer's question about where you
              would work. Left empty, AI is given no places. This does not change your job search.
            </span>
            {locationRowIds.map((rowId, index) => (
              <div className="repeatable-row" key={rowId}>
                <label>
                  <span className="visually-hidden">Place {index + 1}</span>
                  <input
                    maxLength={120}
                    value={preferenceFields.locations[index] ?? ""}
                    onChange={(event) => updateLocation(index, event.target.value)}
                    required
                  />
                </label>
                <button
                  type="button"
                  aria-label={`Remove place ${index + 1}`}
                  onClick={() => removeLocation(index)}
                >
                  Remove
                </button>
              </div>
            ))}
            <button
              type="button"
              onClick={addLocation}
              disabled={preferenceFields.locations.length >= 10}
            >
              Add a place
            </button>
          </fieldset>
          <fieldset disabled={preferenceControlsDisabled}>
            <legend>Ways you are willing to work</legend>
            <span className="field-help" aria-live="polite">
              If a form asks, we answer Yes for the ones you tick and No for the rest.{" "}
              {workModeEffect(preferenceFields.workModes)}
            </span>
            <div className="choice-group">
              {workModeOptions.map((option) => (
                <label className="choice-option" key={option.value}>
                  <input
                    type="checkbox"
                    checked={preferenceFields.workModes.includes(option.value)}
                    onChange={(event) =>
                      setPreferenceFields((current) => ({
                        ...current,
                        workModes: toggleOrderedChoice(
                          workModeValues,
                          current.workModes,
                          option.value,
                          event.target.checked,
                        ),
                      }))
                    }
                  />
                  {option.label}
                </label>
              ))}
            </div>
          </fieldset>
        </div>
        <button type="submit" className="secondary-button" disabled={preferenceControlsDisabled}>
          {loadingPreferences ? "Loading…" : saving ? "Saving…" : "Save preferences"}
        </button>
        {message && <output aria-live="polite">{message}</output>}
        {preferenceLoadFailed && !loadingPreferences && (
          <button
            type="button"
            onClick={() => void loadPreferences(preferenceSessionGeneration.current)}
          >
            Try again
          </button>
        )}
      </form>
    </>
  );

  return (
    <ProfileArea
      authenticated={authenticated}
      name={name}
      email={email}
      preferences={preferencesPanel}
    />
  );
}
