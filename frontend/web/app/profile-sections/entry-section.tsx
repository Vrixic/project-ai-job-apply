"use client";

import type { ProfileImportDraft } from "@ai-job-apply/api-contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { inDateOrder } from "../../lib/profile-order";
import {
  alignStoredOrder,
  createEntry,
  deleteEntry,
  discardDraft,
  loadEntries,
  ProfileSectionRequestError,
  saveDraft,
  updateEntry,
} from "./api";
import { EntryForm } from "./entry-form";
import { FoundSkills } from "./found-skills";
import {
  createBody,
  emptyValues,
  type FormValues,
  type ProfileEntryRecord,
  type ProfileSectionConfig,
  patchBody,
  valuesFrom,
} from "./sections";
import { partHeadingId } from "./tabs";
import { useAskFirst } from "./unsaved";

type Editing =
  | { kind: "new" }
  | { kind: "record"; record: ProfileEntryRecord }
  | { kind: "draft"; draft: ProfileImportDraft };

function errorText(error: unknown): string {
  return error instanceof ProfileSectionRequestError
    ? error.message
    : "Your profile is temporarily unavailable.";
}

/**
 * Saved entries of one Profile section, with add, edit, delete and resume-import review. Work
 * and education are always newest first.
 */
export function EntrySection({
  section,
  authenticated,
  drafts,
  onDraftsChanged,
  part = false,
}: {
  section: ProfileSectionConfig;
  authenticated: boolean;
  drafts: readonly ProfileImportDraft[];
  onDraftsChanged: () => void | Promise<void>;
  /** True when the section shares its page with others, under a heading of their own. */
  part?: boolean;
}) {
  const [entries, setEntries] = useState<ProfileEntryRecord[]>([]);
  const [loading, setLoading] = useState(authenticated);
  // Until the saved entries are known, the section never looks empty or offers to add to them.
  const [loaded, setLoaded] = useState(false);
  const [editing, setEditing] = useState<Editing>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  const [formError, setFormError] = useState<string>();
  const mounted = useRef(true);
  const askFirst = useAskFirst();
  const root = useRef<HTMLElement>(null);
  // Where focus goes once the form is gone: the entry it was opened from, or the Add button.
  const openedFrom = useRef<string | undefined>(undefined);
  const focusOwed = useRef(false);
  useEffect(() => {
    if (editing) focusOwed.current = true;
    // While something is being saved the buttons cannot take focus.
    if (editing || busy || !focusOwed.current) return;
    focusOwed.current = false;
    // Someone who has gone on to something else meanwhile is left there.
    if (document.activeElement && document.activeElement !== document.body) return;
    const from = openedFrom.current;
    (
      root.current?.querySelector<HTMLElement>(`[data-edit="${from}"], [data-open="${from}"]`) ??
      root.current?.querySelector<HTMLElement>("[data-add]")
    )?.focus();
  }, [editing, busy]);

  function open(next: Editing) {
    askFirst(`entry-${section.key}`, () => {
      setFormError(undefined);
      setMessage(undefined);
      openedFrom.current =
        next.kind === "record" ? next.record.id : next.kind === "draft" ? next.draft.id : undefined;
      setEditing(next);
    });
  }

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    try {
      const records = await loadEntries(section);
      if (mounted.current) {
        setEntries(
          section.dated
            ? inDateOrder(records)
            : records.filter(
                (record) =>
                  !section.shown || section.shown(record as unknown as Record<string, unknown>),
              ),
        );
        setLoaded(true);
      }
      void alignStoredOrder(section, records);
    } catch (error) {
      if (mounted.current) setMessage(errorText(error));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [section]);

  useEffect(() => {
    if (!authenticated) {
      setEntries([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoaded(false);
    setMessage(undefined);
    void refresh();
  }, [authenticated, refresh]);

  async function run(
    action: () => Promise<void>,
    failureStaysInForm = false,
  ): Promise<true | string> {
    setBusy(true);
    setMessage(undefined);
    setFormError(undefined);
    try {
      await action();
      return true;
    } catch (error) {
      const text = errorText(error);
      if (!mounted.current) return text;
      if (failureStaysInForm) setFormError(text);
      else setMessage(text);
      return text;
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  async function submit(values: FormValues): Promise<true | string> {
    const current = editing;
    if (!current) return true;
    return run(async () => {
      if (current.kind === "new") {
        await createEntry(section, createBody(section, values));
        setMessage(`Saved ${section.singular}.`);
      } else if (current.kind === "record") {
        const patch = patchBody(
          section,
          current.record as unknown as Record<string, unknown>,
          values,
        );
        if (Object.keys(patch).length > 0) await updateEntry(section, current.record, patch);
        setMessage(`Saved ${section.singular}.`);
      } else {
        const saved = await saveDraft(current.draft.id, { values: createBody(section, values) });
        if ("entryId" in saved) openedFrom.current = saved.entryId;
        void onDraftsChanged();
        setMessage(`Saved ${section.singular} from your resume.`);
      }
      if (!mounted.current) return;
      setEditing(undefined);
      await refresh();
    }, true);
  }

  function remove(record: ProfileEntryRecord) {
    void run(async () => {
      await deleteEntry(section, record);
      if (!mounted.current) return;
      // Reading goes on where the entry was: at the one after it, or before it if it was the last.
      const at = entries.findIndex((entry) => entry.id === record.id);
      openedFrom.current = (entries[at + 1] ?? entries[at - 1])?.id;
      setEditing(undefined);
      setMessage(`Deleted ${section.singular}.`);
      await refresh();
    }, true);
  }

  function saveAsIs(draft: ProfileImportDraft) {
    void run(async () => {
      await saveDraft(draft.id, {});
      void onDraftsChanged();
      setMessage(`Saved ${section.singular} from your resume.`);
      await refresh();
    });
  }

  /** Saves every suggestion that still fits. One that is refused, such as a duplicate, is left in the list. */
  function saveAll() {
    void run(async () => {
      let saved = 0;
      let refused = 0;
      try {
        for (const draft of drafts.slice(0, section.limit - entries.length)) {
          try {
            await saveDraft(draft.id, {});
            saved += 1;
          } catch (error) {
            const status = error instanceof ProfileSectionRequestError ? error.status : 0;
            if (![400, 409, 422].includes(status)) throw error;
            refused += 1;
          }
        }
        setMessage(
          refused === 0
            ? `Saved ${saved} from your resume.`
            : `Saved ${saved} from your resume. ${refused} could not be saved, for example because you already have it. Edit or discard what is left.`,
        );
      } finally {
        if (saved > 0) {
          void onDraftsChanged();
          await refresh();
        }
      }
    });
  }

  function discard(draft: ProfileImportDraft) {
    void run(async () => {
      await discardDraft(draft.id);
      void onDraftsChanged();
      setMessage("Removed the imported suggestion.");
    });
  }

  if (!authenticated) return null;
  const full = entries.length >= section.limit;

  const Heading = part ? "h3" : "h2";
  const Subheading = part ? "h4" : "h3";
  const nameOf = (values: unknown) =>
    section.summary(values as Record<string, unknown>).primary || `untitled ${section.singular}`;
  /** The form stands where its entry, its suggestion or the Add button was. */
  const form = (current: Editing) => (
    <EntryForm
      section={section}
      heading={Subheading}
      title={
        current.kind === "new"
          ? `Add ${/^[aeiou]/u.test(section.singular) ? "an" : "a"} ${section.singular}`
          : `Edit ${nameOf(current.kind === "record" ? current.record : current.draft.values)}`
      }
      initialValues={
        current.kind === "new"
          ? emptyValues(section)
          : valuesFrom(
              section,
              (current.kind === "record"
                ? current.record
                : current.draft.values) as unknown as Record<string, unknown>,
            )
      }
      submitLabel={current.kind === "new" ? `Add ${section.singular}` : "Save"}
      busy={busy}
      error={formError}
      onSubmit={submit}
      onCancel={() => setEditing(undefined)}
      onDelete={
        current.kind === "record"
          ? { name: nameOf(current.record), run: () => remove(current.record) }
          : undefined
      }
    />
  );

  return (
    <section
      ref={root}
      className={part ? "profile-part" : undefined}
      aria-labelledby={partHeadingId(section.key)}
      data-loading={loading || undefined}
    >
      <div className="section-heading">
        <Heading id={partHeadingId(section.key)} tabIndex={-1}>
          {section.title}
        </Heading>
      </div>

      {loaded && drafts.length > 0 && section.key === "skill" && (
        <FoundSkills
          drafts={drafts}
          room={section.limit - entries.length}
          heading={Subheading}
          onSettled={async (text) => {
            await onDraftsChanged();
            await refresh();
            if (!mounted.current) return;
            setMessage(text);
            document.getElementById(partHeadingId(section.key))?.focus({ preventScroll: true });
          }}
        />
      )}
      {loaded && drafts.length > 0 && section.key !== "skill" && (
        <section className="profile-drafts" aria-label={`${section.title} found in your resume`}>
          <Subheading>Found in your resume</Subheading>
          <p className="field-help">
            These are suggestions. Nothing is part of your profile until you save it.
          </p>
          {drafts.length > 1 && (
            <button type="button" onClick={saveAll} disabled={busy || full}>
              {busy ? "Saving…" : `Save all ${drafts.length}`}
            </button>
          )}
          <ul>
            {drafts.map((draft) => {
              if (editing?.kind === "draft" && editing.draft.id === draft.id)
                return <li key={draft.id}>{form(editing)}</li>;
              const summary = section.summary(draft.values as Record<string, unknown>);
              return (
                <li className="profile-entry" key={draft.id}>
                  <div>
                    <strong>{summary.primary || `Untitled ${section.singular}`}</strong>
                    {summary.secondary && <span>{summary.secondary}</span>}
                  </div>
                  <div className="profile-entry-actions">
                    <button type="button" onClick={() => saveAsIs(draft)} disabled={busy || full}>
                      Save
                    </button>
                    <button
                      type="button"
                      data-open={draft.id}
                      onClick={() => open({ kind: "draft", draft })}
                      disabled={busy || full}
                    >
                      Edit first
                    </button>
                    <button type="button" onClick={() => discard(draft)} disabled={busy}>
                      Discard
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {loading ? (
        <p>Loading {section.title.toLowerCase()}…</p>
      ) : !loaded ? (
        <>
          <p role="alert">{message}</p>
          <button
            type="button"
            onClick={() => {
              setMessage(undefined);
              setLoading(true);
              void refresh();
            }}
          >
            Try again
          </button>
        </>
      ) : entries.length === 0 ? (
        <p>{section.empty}</p>
      ) : (
        <ul className="profile-entry-list">
          {entries.map((entry) => {
            if (editing?.kind === "record" && editing.record.id === entry.id)
              return <li key={entry.id}>{form(editing)}</li>;
            const summary = section.summary(entry as unknown as Record<string, unknown>);
            return (
              <li className="profile-entry" key={entry.id}>
                <div>
                  <strong>{summary.primary}</strong>
                  {summary.secondary && <span>{summary.secondary}</span>}
                </div>
                <div className="profile-entry-actions">
                  <button
                    type="button"
                    data-edit={entry.id}
                    aria-label={`Edit ${summary.primary}`}
                    onClick={() => open({ kind: "record", record: entry })}
                    disabled={busy}
                  >
                    Edit
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {!loaded ? null : editing?.kind === "new" ? (
        form(editing)
      ) : (
        <button
          type="button"
          data-add
          className={part || editing ? "secondary-button" : undefined}
          onClick={() => open({ kind: "new" })}
          disabled={busy || full || loading}
        >
          Add {section.singular}
        </button>
      )}
      {full && <p className="field-help">This section is full. Delete an entry to add another.</p>}
      {loaded && message && <output aria-live="polite">{message}</output>}
    </section>
  );
}
