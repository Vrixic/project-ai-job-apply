"use client";

import { type FormEvent, Fragment, useEffect, useId, useRef, useState } from "react";
import {
  CURRENT,
  dateFrom,
  type FieldConfig,
  type FormValues,
  monthYearOf,
  type ProfileSectionConfig,
  validateValues,
} from "./sections";
import { TAB_OF } from "./tabs";
import { useUnsaved } from "./unsaved";

const MONTHS = Array.from({ length: 12 }, (_, index) => ({
  value: String(index + 1).padStart(2, "0"),
  name: new Date(Date.UTC(2000, index, 1)).toLocaleDateString("en-US", {
    month: "long",
    timeZone: "UTC",
  }),
}));
const EARLIEST_YEAR = 1950;

/** Newest first, and always with the year that is saved. */
function yearChoices(ahead: number, saved: string): string[] {
  const last = new Date().getFullYear() + ahead;
  const years = Array.from({ length: last - EARLIEST_YEAR + 1 }, (_, back) => String(last - back));
  if (saved && !years.includes(saved)) years.push(saved);
  return years.sort((first, second) => Number(second) - Number(first));
}

/** A date asked as its month and year. Few people remember the day, so it is not asked for. */
function MonthYear({
  field,
  value,
  saved,
  disabled,
  onChange,
}: {
  field: FieldConfig;
  value: string;
  saved: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const chosen = monthYearOf(value);
  const choose = (part: Partial<typeof chosen>) =>
    onChange(dateFrom({ ...chosen, ...part }, field.ends ? "end" : "start", saved));
  return (
    <fieldset className="month-year" disabled={disabled}>
      <legend>{field.label}</legend>
      <select
        name={`${field.name}-month`}
        aria-label="Month"
        value={chosen.month}
        required={field.required === true}
        onChange={(event) => choose({ month: event.target.value })}
      >
        <option value="">Month</option>
        {MONTHS.map((month) => (
          <option key={month.value} value={month.value}>
            {month.name}
          </option>
        ))}
      </select>
      <select
        name={`${field.name}-year`}
        aria-label="Year"
        value={chosen.year}
        required={field.required === true}
        onChange={(event) => choose({ year: event.target.value })}
      >
        <option value="">Year</option>
        {yearChoices(field.ends?.yearsAhead ?? 1, monthYearOf(saved).year).map((year) => (
          <option key={year} value={year}>
            {year}
          </option>
        ))}
      </select>
    </fieldset>
  );
}

/** One add or edit form for a Profile entry; the caller decides what saving means. */
export function EntryForm({
  section,
  title,
  heading: Heading,
  initialValues,
  submitLabel,
  busy,
  error,
  onSubmit,
  onCancel,
  onDelete,
}: {
  section: ProfileSectionConfig;
  /** Names the form: what is being added or edited. */
  title: string;
  heading: "h3" | "h4";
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
  const headingId = `${idPrefix}-heading`;
  const heading = useRef<HTMLHeadingElement>(null);

  // The form takes the place of the button that opened it, so reading goes on at its name.
  useEffect(() => heading.current?.focus(), []);

  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const keepButton = useRef<HTMLButtonElement>(null);
  const asked = useRef(false);
  const dirty = [...section.fields.map((field) => field.name), CURRENT].some(
    (name) => (values[name] ?? "") !== (initialValues[name] ?? ""),
  );
  const current = values[CURRENT] === "yes";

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
      className="profile-entry-form profile-entry-open"
      aria-labelledby={headingId}
      onSubmit={submit}
    >
      <Heading id={headingId} ref={heading} tabIndex={-1}>
        {title}
      </Heading>
      {section.fields.map((field) => {
        if (field.type === "date") {
          const saved = initialValues[field.name] ?? "";
          const date = (
            <MonthYear
              key={field.name}
              field={field}
              value={values[field.name] ?? ""}
              saved={saved}
              disabled={busy}
              onChange={(value) => setValues((before) => ({ ...before, [field.name]: value }))}
            />
          );
          if (!field.ends) return date;
          return (
            <Fragment key={field.name}>
              <label>
                <input
                  type="checkbox"
                  name={CURRENT}
                  checked={current}
                  disabled={busy}
                  onChange={(event) => {
                    const ticked = event.target.checked;
                    setValues((before) => ({
                      ...before,
                      [CURRENT]: ticked ? "yes" : "",
                      [field.name]: ticked ? "" : saved,
                    }));
                  }}
                />
                {field.ends.current}
              </label>
              {!current && date}
              {!current && !field.ends.needed && values.startDate && !values[field.name] && (
                <p className="field-help">Without an end date, this shows as present.</p>
              )}
            </Fragment>
          );
        }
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
              <input {...common} type="text" maxLength={field.maxLength} />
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
