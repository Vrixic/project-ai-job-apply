"use client";

import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { type FormValues, type ProfileSectionConfig, validateValues } from "./sections";
import { TAB_OF } from "./tabs";
import { useUnsaved } from "./unsaved";

/** One add or edit form for a Profile entry; the caller decides what saving means. */
export function EntryForm({
  section,
  initialValues,
  submitLabel,
  busy,
  error,
  onSubmit,
  onCancel,
  onDelete,
}: {
  section: ProfileSectionConfig;
  initialValues: FormValues;
  submitLabel: string;
  busy: boolean;
  error?: string | undefined;
  /** Saves the values; resolves to true, or to why they were not saved. */
  onSubmit: (values: FormValues) => Promise<true | string>;
  onCancel: () => void;
  /** Given for a saved entry, with the words that name it. */
  onDelete?: { name: string; run: () => void } | undefined;
}) {
  const [values, setValues] = useState<FormValues>(initialValues);
  const [localError, setLocalError] = useState<string>();
  const idPrefix = useId();
  const form = useRef<HTMLFormElement>(null);

  // The form opens below the list, often out of sight of the button that opened it.
  useEffect(() => {
    form.current?.querySelector<HTMLElement>("input, select, textarea")?.focus();
  }, []);

  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const keepButton = useRef<HTMLButtonElement>(null);
  const asked = useRef(false);
  const dirty = section.fields.some(
    (field) => (values[field.name] ?? "") !== (initialValues[field.name] ?? ""),
  );

  async function save(): Promise<true | string> {
    const problem = validateValues(section, values);
    setLocalError(problem);
    return problem ?? onSubmit(values);
  }
  useUnsaved(`entry-${section.key}`, TAB_OF[section.key], dirty, save);

  // The question takes the place of the button that asked it, so focus moves with it.
  useEffect(() => {
    if (confirmingDelete) keepButton.current?.focus();
    else if (asked.current) deleteButton.current?.focus();
    asked.current = confirmingDelete;
  }, [confirmingDelete]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void save();
  }

  return (
    <form
      ref={form}
      className="profile-entry-form"
      aria-label={`${submitLabel} ${section.singular}`}
      onSubmit={submit}
    >
      {section.fields.map((field) => {
        const id = `${idPrefix}-${field.name}`;
        const helpId = field.help ? `${id}-help` : undefined;
        const common = {
          id,
          name: field.name,
          value: values[field.name] ?? "",
          required: field.required === true,
          disabled: busy,
          "aria-describedby": helpId,
          onChange: (
            event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>,
          ) => setValues((current) => ({ ...current, [field.name]: event.target.value })),
        };
        return (
          <div className="profile-entry-field" key={field.name}>
            <label htmlFor={id}>{field.label}</label>
            {field.help && (
              <span className="field-help" id={helpId}>
                {field.help}
              </span>
            )}
            {field.type === "select" ? (
              <select {...common}>
                <option value="">Choose…</option>
                {/* A value saved or imported before this list existed stays selectable. */}
                {common.value && !field.options?.includes(common.value) ? (
                  <option value={common.value}>{common.value} (saved)</option>
                ) : null}
                {(field.options ?? []).map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            ) : field.type === "textarea" || field.type === "bullets" ? (
              <textarea
                {...common}
                rows={field.type === "bullets" ? 6 : 4}
                maxLength={field.type === "bullets" ? undefined : field.maxLength}
              />
            ) : (
              <input
                {...common}
                type={field.type === "date" ? "date" : "text"}
                maxLength={field.maxLength}
              />
            )}
          </div>
        );
      })}
      {(localError ?? error) && <output role="alert">{localError ?? error}</output>}
      <div className="profile-entry-actions">
        <button type="submit" disabled={busy}>
          {busy ? "Saving…" : submitLabel}
        </button>
        <button type="button" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        {onDelete && !confirmingDelete && (
          <button
            type="button"
            ref={deleteButton}
            aria-label={`Delete ${onDelete.name}`}
            onClick={() => setConfirmingDelete(true)}
            disabled={busy}
          >
            Delete
          </button>
        )}
      </div>
      {onDelete && confirmingDelete && (
        <fieldset
          className="profile-entry-delete"
          aria-label={`Confirm deleting ${onDelete.name}`}
          disabled={busy}
        >
          <p>Delete {onDelete.name}? This cannot be undone.</p>
          <div className="profile-entry-actions">
            <button
              type="button"
              className="danger-button"
              aria-label={`Confirm delete ${onDelete.name}`}
              onClick={onDelete.run}
            >
              Confirm delete
            </button>
            <button type="button" ref={keepButton} onClick={() => setConfirmingDelete(false)}>
              Keep it
            </button>
          </div>
        </fieldset>
      )}
    </form>
  );
}
