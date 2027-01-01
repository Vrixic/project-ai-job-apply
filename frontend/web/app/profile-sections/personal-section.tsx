"use client";

import type { ProfileImportDraft, ProfilePersonal } from "@ai-job-apply/api-contracts";
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { countries } from "../../lib/countries";
import {
  LANGUAGE_OPTIONS,
  OTHER,
  PRONOUN_OPTIONS,
  regionOptions,
  withSaved,
} from "../../lib/profile-options";
import {
  discardDraft,
  loadPersonal,
  ProfileSectionRequestError,
  saveDraft,
  savePersonal,
} from "./api";
import { partHeadingId } from "./tabs";
import { useUnsaved } from "./unsaved";

type LinkKind = "linkedin" | "github" | "portfolio" | "x" | "other";
const LINK_FIELDS: ReadonlyArray<{ kind: LinkKind; label: string; short: string }> = [
  { kind: "linkedin", label: "LinkedIn address", short: "LinkedIn" },
  { kind: "github", label: "GitHub address", short: "GitHub" },
  { kind: "portfolio", label: "Portfolio address", short: "Portfolio" },
  { kind: "x", label: "X (Twitter) address", short: "X" },
  { kind: "other", label: "Personal website or other link", short: "Website" },
];
type Proficiency = "native" | "fluent" | "professional" | "conversational" | "basic";
const PROFICIENCIES: ReadonlyArray<{ value: Proficiency; label: string }> = [
  { value: "native", label: "Native" },
  { value: "fluent", label: "Fluent" },
  { value: "professional", label: "Professional working" },
  { value: "conversational", label: "Conversational" },
  { value: "basic", label: "Basic" },
];
const MAXIMUM_LANGUAGES = 20;
type AddressName = "street" | "city" | "region" | "postalCode" | "country";
/** The country is asked with the details every employer needs, not here. */
const ADDRESS_FIELDS: ReadonlyArray<{
  name: Exclude<AddressName, "country">;
  label: string;
  maxLength: number;
}> = [
  { name: "street", label: "Street address", maxLength: 200 },
  { name: "city", label: "City", maxLength: 120 },
  { name: "region", label: "State or region", maxLength: 120 },
  { name: "postalCode", label: "Postal code", maxLength: 32 },
];
const PRONOUN_CHOICES: readonly string[] = PRONOUN_OPTIONS;

interface PersonalValues {
  fullName: string;
  email: string;
  phone: string;
  address: Record<AddressName, string>;
  links: Record<LinkKind, string>;
  pronouns: string;
  languages: Array<{ language: string; proficiency: Proficiency }>;
}

type Source = Partial<{
  fullName: string;
  email: string;
  phone: string;
  address: Partial<Record<string, string>>;
  links: Array<{ kind: LinkKind; url: string }>;
  pronouns: string;
  languages: Array<{ language: string; proficiency: Proficiency }>;
}>;

function toValues(
  source: Source | undefined,
  fallback?: { name?: string | undefined; email?: string | undefined },
): PersonalValues {
  const links: Record<LinkKind, string> = {
    linkedin: "",
    github: "",
    portfolio: "",
    x: "",
    other: "",
  };
  for (const link of source?.links ?? []) links[link.kind] ||= link.url;
  return {
    fullName: source?.fullName ?? (source ? "" : (fallback?.name ?? "")),
    email: source?.email ?? (source ? "" : (fallback?.email ?? "")),
    phone: source?.phone ?? "",
    address: {
      street: source?.address?.street ?? "",
      city: source?.address?.city ?? "",
      region: source?.address?.region ?? "",
      postalCode: source?.address?.postalCode ?? "",
      country: (source?.address?.country ?? "").toUpperCase(),
    },
    links,
    pronouns: source?.pronouns ?? "",
    languages: (source?.languages ?? []).map((entry) => ({ ...entry })),
  };
}

/**
 * What the resume says, on top of what is already saved. Saving replaces the whole record, so
 * anything the resume does not mention keeps its saved value instead of being cleared.
 */
function mergedValues(saved: PersonalValues, draft: PersonalValues): PersonalValues {
  const moved = Boolean(
    draft.address.city &&
      saved.address.city &&
      draft.address.city.trim().toLowerCase() !== saved.address.city.trim().toLowerCase(),
  );
  const address = {
    ...saved.address,
    country: draft.address.country || saved.address.country,
  };
  for (const { name } of ADDRESS_FIELDS) {
    // An old street, region or postal code never joins a new city.
    address[name] = draft.address[name] || (moved ? "" : saved.address[name]);
  }
  const links = { ...saved.links };
  for (const { kind } of LINK_FIELDS) links[kind] = draft.links[kind] || saved.links[kind];
  const spoken = new Set(saved.languages.map((entry) => entry.language.trim().toLowerCase()));
  return {
    fullName: draft.fullName || saved.fullName,
    email: draft.email || saved.email,
    phone: draft.phone || saved.phone,
    address,
    links,
    pronouns: draft.pronouns || saved.pronouns,
    languages: [
      ...saved.languages,
      ...draft.languages.filter((entry) => !spoken.has(entry.language.trim().toLowerCase())),
    ],
  };
}

/** The same, but what the candidate typed and has not saved yet wins over what the resume says. */
function withTyped(
  merged: PersonalValues,
  typed: PersonalValues,
  saved: PersonalValues,
): PersonalValues {
  const keep = <T extends string>(
    into: Record<T, string>,
    now: Record<T, string>,
    before: Record<T, string>,
  ): Record<T, string> => {
    const result = { ...into };
    for (const key of Object.keys(now) as T[]) if (now[key] !== before[key]) result[key] = now[key];
    return result;
  };
  const own = (key: "fullName" | "email" | "phone" | "pronouns") =>
    typed[key] !== saved[key] ? typed[key] : merged[key];
  return {
    fullName: own("fullName"),
    email: own("email"),
    phone: own("phone"),
    pronouns: own("pronouns"),
    address: keep(merged.address, typed.address, saved.address),
    links: keep(merged.links, typed.links, saved.links),
    languages:
      JSON.stringify(typed.languages) !== JSON.stringify(saved.languages)
        ? typed.languages
        : merged.languages,
  };
}

/** The whole record sent on save; fields left empty are cleared. */
function toFields(values: PersonalValues): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  if (values.fullName.trim()) fields.fullName = values.fullName.trim();
  if (values.email.trim()) fields.email = values.email.trim();
  if (values.phone.trim()) fields.phone = values.phone.trim();
  const address = Object.fromEntries(
    Object.entries(values.address)
      .map(([name, value]) => [
        name,
        name === "country" ? value.trim().toUpperCase() : value.trim(),
      ])
      .filter(([, value]) => value),
  );
  if (Object.keys(address).length > 0) fields.address = address;
  const links = LINK_FIELDS.map(({ kind }) => ({ kind, url: values.links[kind].trim() })).filter(
    (link) => link.url,
  );
  if (links.length > 0) fields.links = links;
  if (values.pronouns.trim()) fields.pronouns = values.pronouns.trim();
  const seen = new Set<string>();
  const languages = values.languages
    .map((entry) => ({ language: entry.language.trim(), proficiency: entry.proficiency }))
    .filter((entry) => {
      const key = entry.language.toLowerCase();
      if (!entry.language || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  if (languages.length > 0) fields.languages = languages;
  return fields;
}

function errorText(error: unknown): string {
  return error instanceof ProfileSectionRequestError
    ? error.message
    : "Your profile is temporarily unavailable.";
}

/** Details that are asked now and then: one line until it is pressed. */
function Fold({
  title,
  detail,
  disabled,
  children,
}: {
  title: string;
  detail: string;
  disabled: boolean;
  children: ReactNode;
}) {
  return (
    <details className="profile-fold">
      <summary>
        <strong>{title}</strong>
        <span>{detail}</span>
      </summary>
      <fieldset aria-label={title} disabled={disabled}>
        {children}
      </fieldset>
    </details>
  );
}

export function PersonalSection({
  authenticated,
  name,
  email,
  drafts,
  onDraftsChanged,
}: {
  authenticated: boolean;
  name?: string | undefined;
  email?: string | undefined;
  drafts: readonly ProfileImportDraft[];
  onDraftsChanged: () => void;
}) {
  const [saved, setSaved] = useState<ProfilePersonal>();
  const [values, setValues] = useState<PersonalValues>(() => toValues(undefined, { name, email }));
  const [reviewingDraft, setReviewingDraft] = useState<ProfileImportDraft>();
  const [loading, setLoading] = useState(authenticated);
  // A blank form after a failed read could be saved over the real details, so none is shown.
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  const [pronounsOther, setPronounsOther] = useState(false);
  // A saved value that is not one of the choices is shown in the text box.
  const pronounsTyped =
    pronounsOther || (values.pronouns !== "" && !PRONOUN_CHOICES.includes(values.pronouns));
  const mounted = useRef(true);
  const form = useRef<HTMLFormElement>(null);
  const idPrefix = useId();

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    try {
      const loaded = await loadPersonal();
      if (!mounted.current) return;
      setSaved(loaded);
      setLoadedOnce(true);
      setValues(toValues(loaded as Source | undefined, { name, email }));
    } catch (error) {
      if (mounted.current) setMessage(errorText(error));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [name, email]);

  useEffect(() => {
    if (!authenticated) {
      setLoading(false);
      return;
    }
    void refresh();
  }, [authenticated, refresh]);

  const savedValues = toValues(saved as Source | undefined, { name, email });
  const dirty =
    loadedOnce && JSON.stringify(toFields(values)) !== JSON.stringify(toFields(savedValues));
  useUnsaved("personal", "personal", dirty, save);

  async function save(): Promise<true | string> {
    // The browser cannot point at a field inside a closed part, so that part is opened first.
    const wrong = Array.from(form.current?.elements ?? []).find(
      (element): element is HTMLInputElement =>
        element instanceof HTMLInputElement && !element.validity.valid,
    );
    if (wrong) {
      const fold = wrong.closest("details");
      if (fold) fold.open = true;
      wrong.reportValidity();
      const text =
        wrong.type === "url"
          ? "A link must be a full address that starts with https://"
          : wrong.type === "email"
            ? "Enter a full email address."
            : "Check the marked field.";
      setMessage(text);
      return text;
    }
    setBusy(true);
    setMessage(undefined);
    try {
      const fields = toFields(values);
      if (reviewingDraft) {
        await saveDraft(reviewingDraft.id, {
          values: fields,
          expectedPersonalVersion: saved?.version ?? 0,
        });
        setReviewingDraft(undefined);
        onDraftsChanged();
      } else {
        await savePersonal(saved?.version ?? 0, fields);
      }
      if (!mounted.current) return true;
      setMessage("Saved your personal details.");
      await refresh();
      return true;
    } catch (error) {
      if (mounted.current) setMessage(errorText(error));
      return errorText(error);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void save();
  }

  async function discard(draft: ProfileImportDraft) {
    setBusy(true);
    try {
      await discardDraft(draft.id);
      if (reviewingDraft?.id === draft.id) {
        setReviewingDraft(undefined);
        setValues(savedValues);
      }
      onDraftsChanged();
      setMessage("Removed the imported suggestion.");
    } catch (error) {
      if (mounted.current) setMessage(errorText(error));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  if (!authenticated) return null;

  const field = (key: string) => `${idPrefix}-${key}`;
  const neededName = values.fullName.trim().split(/\s+/u).filter(Boolean).length < 2;
  /** Marks a field an application cannot do without while it is empty. */
  const needed = (key: string, missing: boolean, words = "Needed to apply") =>
    missing && (
      <span className="field-help" id={`${field(key)}-needed`}>
        {words}
      </span>
    );
  const neededBy = (key: string, missing: boolean) =>
    missing ? `${field(key)}-needed` : undefined;
  const region =
    values.address.country === "CA"
      ? "Province or territory"
      : values.address.country === "US"
        ? "State"
        : undefined;
  const listed = (items: readonly string[], otherwise: string) =>
    items.filter((item) => item.trim()).join(", ") || otherwise;

  return (
    <section aria-labelledby={partHeadingId("personal")} data-loading={loading || undefined}>
      <div className="section-heading">
        <h2 id={partHeadingId("personal")} tabIndex={-1}>
          Personal
        </h2>
      </div>

      {(loadedOnce ? drafts : []).map((draft) => (
        <section
          className="profile-drafts"
          aria-label="Personal details found in your resume"
          key={draft.id}
        >
          <h3>Found in your resume</h3>
          <p className="field-help">
            Review these details in the form below, then save. Nothing changes until you do, and
            anything your resume does not mention stays as it is.
          </p>
          <div className="profile-entry-actions">
            <button
              type="button"
              onClick={() => {
                setReviewingDraft(draft);
                setValues(
                  withTyped(
                    mergedValues(savedValues, toValues(draft.values as Source)),
                    values,
                    savedValues,
                  ),
                );
              }}
              disabled={busy}
            >
              Review and use these details
            </button>
            <button type="button" onClick={() => void discard(draft)} disabled={busy}>
              Discard
            </button>
          </div>
        </section>
      ))}

      {loading ? (
        <p>Loading your personal details…</p>
      ) : !loadedOnce ? (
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
      ) : (
        <form
          ref={form}
          className="profile-entry-form"
          aria-label="Personal details"
          noValidate
          onSubmit={submit}
        >
          <p className="profile-intro">Employers ask for these four every time.</p>
          <div className="profile-entry-field">
            <label htmlFor={field("fullName")}>Full name</label>
            {needed("fullName", neededName, "First and last name are needed to apply")}
            {!saved?.fullName && !neededName && values.fullName === name && (
              <span className="field-help">From your sign-in. Save to use it.</span>
            )}
            <input
              id={field("fullName")}
              data-needs="name"
              aria-describedby={neededBy("fullName", neededName)}
              value={values.fullName}
              maxLength={200}
              disabled={busy}
              onChange={(event) => setValues({ ...values, fullName: event.target.value })}
            />
          </div>
          <div className="profile-entry-field">
            <label htmlFor={field("email")}>Email</label>
            {needed("email", !values.email.trim())}
            {!saved?.email && values.email !== "" && values.email === email && (
              <span className="field-help">From your sign-in. Save to use it.</span>
            )}
            <input
              id={field("email")}
              data-needs="email"
              aria-describedby={neededBy("email", !values.email.trim())}
              type="email"
              value={values.email}
              maxLength={254}
              disabled={busy}
              onChange={(event) => setValues({ ...values, email: event.target.value })}
            />
          </div>
          <div className="profile-entry-field">
            <label htmlFor={field("phone")}>Phone</label>
            {needed("phone", !values.phone.trim())}
            <input
              id={field("phone")}
              data-needs="phone"
              aria-describedby={neededBy("phone", !values.phone.trim())}
              type="tel"
              value={values.phone}
              maxLength={40}
              disabled={busy}
              onChange={(event) => setValues({ ...values, phone: event.target.value })}
            />
          </div>
          <div className="profile-entry-field">
            <label htmlFor={field("country")}>Country</label>
            {needed("country", !values.address.country)}
            <select
              id={field("country")}
              data-needs="country"
              aria-describedby={neededBy("country", !values.address.country)}
              value={values.address.country}
              disabled={busy}
              onChange={(event) =>
                setValues({
                  ...values,
                  address: { ...values.address, country: event.target.value },
                })
              }
            >
              <option value="">Choose a country</option>
              {countries().map((country) => (
                <option key={country.code} value={country.code}>
                  {country.name}
                </option>
              ))}
            </select>
          </div>
          <Fold
            title="Address"
            detail={listed(
              [values.address.city, values.address.region],
              "Street, city, state, postal code",
            )}
            disabled={busy}
          >
            {ADDRESS_FIELDS.map((item) => {
              const setAddress = (value: string) =>
                setValues({ ...values, address: { ...values.address, [item.name]: value } });
              const regions =
                item.name === "region" ? regionOptions(values.address.country) : undefined;
              return (
                <div className="profile-entry-field" key={item.name}>
                  <label htmlFor={field(item.name)}>
                    {(item.name === "region" && region) || item.label}
                  </label>
                  {regions ? (
                    <select
                      id={field(item.name)}
                      value={values.address.region}
                      onChange={(event) => setAddress(event.target.value)}
                    >
                      <option value="">Choose one</option>
                      {withSaved(regions, values.address.region).map((option) => (
                        <option key={option} value={option}>
                          {option}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      id={field(item.name)}
                      value={values.address[item.name]}
                      maxLength={item.maxLength}
                      onChange={(event) => setAddress(event.target.value)}
                    />
                  )}
                </div>
              );
            })}
          </Fold>
          <Fold
            title="Links"
            detail={listed(
              LINK_FIELDS.filter(({ kind }) => values.links[kind].trim()).map(({ short }) => short),
              "LinkedIn, GitHub, portfolio",
            )}
            disabled={busy}
          >
            {LINK_FIELDS.map((item) => (
              <div className="profile-entry-field" key={item.kind}>
                <label htmlFor={field(item.kind)}>{item.label}</label>
                <input
                  id={field(item.kind)}
                  type="url"
                  inputMode="url"
                  placeholder="https://"
                  value={values.links[item.kind]}
                  maxLength={500}
                  onChange={(event) =>
                    setValues({
                      ...values,
                      links: { ...values.links, [item.kind]: event.target.value },
                    })
                  }
                />
              </div>
            ))}
          </Fold>
          <Fold
            title="Languages and pronouns"
            detail={listed(
              [...values.languages.map((entry) => entry.language), values.pronouns],
              "Asked now and then",
            )}
            disabled={busy}
          >
            <p className="profile-fold-label">Languages you speak</p>
            <span className="field-help">
              Used for questions such as "Are you fluent in French?".
            </span>
            {values.languages.map((entry, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity until saved
              <div className="paired-fields" key={index}>
                <label>
                  Language
                  <select
                    value={entry.language}
                    onChange={(event) =>
                      setValues({
                        ...values,
                        languages: values.languages.map((row, at) =>
                          at === index ? { ...row, language: event.target.value } : row,
                        ),
                      })
                    }
                  >
                    <option value="">Choose a language</option>
                    {withSaved(LANGUAGE_OPTIONS, entry.language).map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Level
                  <select
                    value={entry.proficiency}
                    onChange={(event) =>
                      setValues({
                        ...values,
                        languages: values.languages.map((row, at) =>
                          at === index
                            ? { ...row, proficiency: event.target.value as Proficiency }
                            : row,
                        ),
                      })
                    }
                  >
                    {PROFICIENCIES.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  className="secondary-button"
                  aria-label={`Remove ${entry.language || "this language"}`}
                  onClick={() =>
                    setValues({
                      ...values,
                      languages: values.languages.filter((_, at) => at !== index),
                    })
                  }
                >
                  Remove
                </button>
              </div>
            ))}
            {values.languages.length < MAXIMUM_LANGUAGES && (
              <button
                type="button"
                className="secondary-button"
                onClick={() =>
                  setValues({
                    ...values,
                    languages: [...values.languages, { language: "", proficiency: "fluent" }],
                  })
                }
              >
                Add a language
              </button>
            )}
            <div className="profile-entry-field">
              <label htmlFor={field("pronouns")}>Pronouns</label>
              <span className="field-help">Optional.</span>
              <select
                id={field("pronouns")}
                value={pronounsTyped ? OTHER : values.pronouns}
                disabled={busy}
                onChange={(event) => {
                  const choice = event.target.value;
                  setPronounsOther(choice === OTHER);
                  setValues({ ...values, pronouns: choice === OTHER ? "" : choice });
                }}
              >
                <option value="">Not answered</option>
                {PRONOUN_CHOICES.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
                <option value={OTHER}>Other</option>
              </select>
              {pronounsTyped && (
                <input
                  aria-label="Your pronouns"
                  value={values.pronouns}
                  maxLength={40}
                  disabled={busy}
                  onChange={(event) => setValues({ ...values, pronouns: event.target.value })}
                />
              )}
            </div>
          </Fold>
          <div className="profile-entry-actions">
            <button type="submit" className="secondary-button" disabled={busy}>
              {busy ? "Saving…" : reviewingDraft ? "Save these details" : "Save personal details"}
            </button>
          </div>
        </form>
      )}
      {loadedOnce && message && <output aria-live="polite">{message}</output>}
    </section>
  );
}
