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

/** The boxes a resume can fill: reading one finds a name, an email, a phone number and links. */
type BoxKey = "fullName" | "email" | "phone" | LinkKind;
const BOXES: readonly BoxKey[] = ["fullName", "email", "phone", ...LINK_FIELDS.map((l) => l.kind)];
const isText = (key: BoxKey): key is "fullName" | "email" | "phone" =>
  key === "fullName" || key === "email" || key === "phone";
const boxOf = (values: PersonalValues, key: BoxKey): string =>
  isText(key) ? values[key] : values.links[key];
const withBox = (values: PersonalValues, key: BoxKey, text: string): PersonalValues =>
  isText(key) ? { ...values, [key]: text } : { ...values, links: { ...values.links, [key]: text } };

/** Whether two entries say the same, however they are written. */
function sameEntry(key: BoxKey, first: string, second: string): boolean {
  const plain = (text: string) =>
    key === "phone"
      ? text.replace(/\D/gu, "")
      : text
          .trim()
          .toLowerCase()
          .replace(/\s+/gu, " ")
          .replace(/^https?:\/\/(?:www\.)?/u, "")
          .replace(/\/$/u, "");
  return plain(first) === plain(second);
}

/** True when the resume says nothing for this box, or the same. */
const agrees = (key: BoxKey, found: PersonalValues, values: PersonalValues): boolean =>
  !boxOf(found, key) || sameEntry(key, boxOf(found, key), boxOf(values, key));

/** What the boxes show, and which of them hold a suggestion nobody has touched. */
interface Form {
  values: PersonalValues;
  filled: Partial<Record<BoxKey, string>>;
  /** The suggestion the empty boxes were filled from. */
  from?: string | undefined;
}

/** The boxes as the candidate left them, with no untouched suggestion in them. */
function ownValues({ values, filled }: Form): PersonalValues {
  let own = values;
  for (const key of BOXES)
    if (filled[key] && boxOf(values, key) === filled[key]) own = withBox(own, key, "");
  return own;
}

/** Puts what a resume says into boxes that are empty and have nothing saved, and into no others. */
function withSuggestions(
  form: Form,
  saved: PersonalValues,
  draft: ProfileImportDraft | undefined,
): Form {
  let values = ownValues(form);
  const filled: Form["filled"] = {};
  if (draft) {
    const found = toValues(draft.values as Source);
    for (const key of BOXES) {
      const text = boxOf(found, key);
      if (!text || boxOf(values, key).trim() || boxOf(saved, key)) continue;
      values = withBox(values, key, text);
      filled[key] = text;
    }
  }
  return { values, filled, from: draft?.id };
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
  startsOpen = false,
  children,
}: {
  title: string;
  detail: string;
  disabled: boolean;
  /** True while it holds something Save would keep that nobody has been shown. */
  startsOpen?: boolean;
  children: ReactNode;
}) {
  return (
    <details className="profile-fold" open={startsOpen}>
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
  const [form, setForm] = useState<Form>(() => ({
    values: toValues(undefined, { name, email }),
    filled: {},
  }));
  const { values } = form;
  const setValues = (next: PersonalValues) => setForm((before) => ({ ...before, values: next }));
  /** The suggestion that was just saved or discarded, until the list is read again. */
  const [settled, setSettled] = useState<string>();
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
  const formElement = useRef<HTMLFormElement>(null);
  const idPrefix = useId();

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** `done` is the suggestion a save has just settled, which goes with the values it was for. */
  const refresh = useCallback(
    async (done?: string) => {
      try {
        const loaded = await loadPersonal();
        if (!mounted.current) return false;
        setSaved(loaded);
        if (done) setSettled(done);
        setLoadedOnce(true);
        setForm({ values: toValues(loaded as Source | undefined, { name, email }), filled: {} });
        return true;
      } catch (error) {
        if (mounted.current) setMessage(errorText(error));
        return false;
      } finally {
        if (mounted.current) setLoading(false);
      }
    },
    [name, email],
  );

  useEffect(() => {
    if (!authenticated) {
      setLoading(false);
      return;
    }
    void refresh();
  }, [authenticated, refresh]);

  const savedValues = toValues(saved as Source | undefined, { name, email });
  // The newest resume is asked about first.
  const draft = drafts.filter((item) => item.id !== settled).at(-1);
  if (loadedOnce && form.from !== draft?.id) setForm(withSuggestions(form, savedValues, draft));
  const found = draft && toValues(draft.values as Source);
  // A suggestion nobody touched is not a change: leaving does not ask about it, and only saving
  // this form keeps it.
  const dirty =
    loadedOnce &&
    JSON.stringify(toFields(ownValues(form))) !== JSON.stringify(toFields(savedValues));
  useUnsaved("personal", "personal", dirty, save);

  async function save(): Promise<true | string> {
    // The browser cannot point at a field inside a closed part, so that part is opened first.
    const wrong = Array.from(formElement.current?.elements ?? []).find(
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
      // A save that settles what the resume says takes the suggestion off the list with it.
      const settles =
        found &&
        (Object.keys(form.filled).length > 0 ||
          BOXES.every((key) => agrees(key, found, values)) ||
          BOXES.some((key) => agrees(key, found, values) && !agrees(key, found, savedValues)));
      if (!draft || !settles) await savePersonal(saved?.version ?? 0, fields);
      else {
        try {
          await saveDraft(draft.id, {
            values: fields,
            expectedPersonalVersion: saved?.version ?? 0,
          });
        } catch (error) {
          // The suggestion is gone, for example with its resume. What is in the form still counts.
          if (!(error instanceof ProfileSectionRequestError && error.status === 404)) throw error;
          await savePersonal(saved?.version ?? 0, fields);
        }
      }
      if (!mounted.current) return true;
      setMessage("Saved your personal details.");
      // After a failed read the boxes keep what was just saved, so the suggestion stays as well.
      if ((await refresh(settles ? draft?.id : undefined)) && settles) onDraftsChanged();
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

  async function discard(id: string) {
    setBusy(true);
    try {
      await discardDraft(id);
      setSettled(id);
      onDraftsChanged();
      setMessage("Removed what your resume suggested.");
      document.getElementById(partHeadingId("personal"))?.focus({ preventScroll: true });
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
  const describedBy = (key: BoxKey, missing = false) =>
    [
      missing && `${field(key)}-needed`,
      found && !agrees(key, found, savedValues) && `${field(key)}-resume`,
    ]
      .filter(Boolean)
      .join(" ") || undefined;
  /** Says that a box holds what the resume says, or what the resume says instead. */
  const fromResume = (key: BoxKey, label: string) => {
    const text = found && boxOf(found, key);
    if (!found || !text || agrees(key, found, savedValues)) return null;
    if (agrees(key, found, values))
      return (
        <span className="field-help" id={`${field(key)}-resume`}>
          From your resume. Save to use it.
        </span>
      );
    return (
      <span className="field-help resume-says" id={`${field(key)}-resume`}>
        Your resume says {text}.{" "}
        <button
          type="button"
          className="link-button"
          aria-label={`Use it: ${label} from your resume`}
          disabled={busy}
          onClick={() => {
            setValues(withBox(values, key, text));
            document.getElementById(field(key))?.focus();
          }}
        >
          Use it
        </button>
      </span>
    );
  };
  const linksNew = LINK_FIELDS.filter(({ kind }) => found && !agrees(kind, found, savedValues));
  const linksNote =
    !found || linksNew.length === 0
      ? ""
      : linksNew.every(({ kind }) => agrees(kind, found, values))
        ? ". From your resume"
        : ". Your resume says something else";
  const nothingNew = found && BOXES.every((key) => agrees(key, found, savedValues));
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
          ref={formElement}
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
            {fromResume("fullName", "full name")}
            <input
              id={field("fullName")}
              data-needs="name"
              aria-describedby={describedBy("fullName", neededName)}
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
            {fromResume("email", "email")}
            <input
              id={field("email")}
              data-needs="email"
              aria-describedby={describedBy("email", !values.email.trim())}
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
            {fromResume("phone", "phone")}
            <input
              id={field("phone")}
              data-needs="phone"
              aria-describedby={describedBy("phone", !values.phone.trim())}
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
              aria-describedby={values.address.country ? undefined : `${field("country")}-needed`}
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
            detail={`${listed(
              LINK_FIELDS.filter(({ kind }) => values.links[kind].trim()).map(({ short }) => short),
              "LinkedIn, GitHub, portfolio",
            )}${linksNote}`}
            startsOpen={LINK_FIELDS.some(({ kind }) => form.filled[kind])}
            disabled={busy}
          >
            {LINK_FIELDS.map((item) => (
              <div className="profile-entry-field" key={item.kind}>
                <label htmlFor={field(item.kind)}>{item.label}</label>
                {fromResume(item.kind, item.label)}
                <input
                  id={field(item.kind)}
                  aria-describedby={describedBy(item.kind)}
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
          {nothingNew && <p className="field-help">Your resume adds nothing new here.</p>}
          <div className="profile-entry-actions">
            <button type="submit" className="secondary-button" disabled={busy}>
              {busy ? "Saving…" : "Save personal details"}
            </button>
            {draft && (
              <button type="button" disabled={busy} onClick={() => void discard(draft.id)}>
                Discard resume details
              </button>
            )}
          </div>
        </form>
      )}
      {loadedOnce && message && <output aria-live="polite">{message}</output>}
    </section>
  );
}
