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
  const wasEditing = useRef(false);
  useEffect(() => {
    if (wasEditing.current && !editing)
      (
        root.current?.querySelector<HTMLElement>(`[data-edit="${openedFrom.current}"]`) ??
        root.current?.querySelector<HTMLElement>("[data-add]")
      )?.focus();
    wasEditing.current = editing !== undefined;
  }, [editing]);

  function open(next: Editing) {
    askFirst(`entry-${section.key}`, () => {
      setFormError(undefined);
      setMessage(undefined);
      openedFrom.current = next.kind === "record" ? next.record.id : undefined;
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
        await saveDraft(current.draft.id, { values: createBody(section, values) });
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

      {!loaded ? null : editing ? (
        <EntryForm
          key={
            editing.kind === "new"
              ? "new"
              : editing.kind === "record"
                ? editing.record.id
                : editing.draft.id
          }
          section={section}
          initialValues={
            editing.kind === "record"
              ? valuesFrom(section, editing.record as unknown as Record<string, unknown>)
              : editing.kind === "draft"
                ? valuesFrom(section, editing.draft.values as Record<string, unknown>)
                : emptyValues(section)
          }
          submitLabel={editing.kind === "new" ? `Add ${section.singular}` : "Save"}
          busy={busy}
          error={formError}
          onSubmit={submit}
          onCancel={() => setEditing(undefined)}
          onDelete={
            editing.kind === "record"
              ? {
                  name: section.summary(editing.record as unknown as Record<string, unknown>)
                    .primary,
                  run: () => remove(editing.record),
                }
              : undefined
          }
        />
      ) : (
        <button
          type="button"
          data-add
          className={part ? "secondary-button" : undefined}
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
