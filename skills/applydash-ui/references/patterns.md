# ApplyDash UI patterns

Copy the closest pattern. Paths are under `frontend/web/app/`. The linked component is the real
example; read it when behavior matters, not only looks.

## A new part of a page

Settings parts are sections in one panel, divided by a line. See `notification-settings.tsx`.

```tsx
<section className="weekly-summary" aria-labelledby="weekly-summary-heading">
  <h2 id="weekly-summary-heading">Weekly summary</h2>
  <p className="field-help">One email each Monday with the jobs you saved.</p>
  <div className="button-row">
    <button type="button">Turn on</button>
    <button type="button">Send a test</button>
  </div>
</section>
```

In `.button-row` the first button is the main one and the rest turn quiet without a class. The
dividing lines and spacing between Settings parts come from a list of class names in
`styles/pages.css`; add the new part's class there.

## A field

See `open-questions.tsx` and `profile-sections/entry-form.tsx`.

```tsx
<form onSubmit={save}>
  <label>
    Preferred job title
    <span>Shown first when we look for matches.</span>
    <input value={title} onChange={(event) => setTitle(event.target.value)} />
  </label>
  <label>
    <input type="checkbox" checked={remote} onChange={toggle} />
    Remote jobs only
  </label>
  <button type="submit" disabled={saving}>
    {saving ? "Saving…" : "Save preferences"}
  </button>
  {message ? <output aria-live="polite">{message}</output> : null}
</form>
```

- Two short related fields share a line inside `.paired-fields`; they stack on a phone by themselves.
- A few fixed choices: checkboxes, or a `<select>` whose first option is "Choose your answer".
- Mark what is optional, not what is required.

## A list with actions

See `resume-upload-form.tsx` and `profile-sections/entry-section.tsx`. Rows are divided by a line,
not drawn as cards.

```tsx
<ul className="fact-list">
  {items.map((item) => (
    <li key={item.id}>
      <div>
        <strong>{item.name}</strong>
        <small>{item.detail}</small>
      </div>
      <button type="button" className="secondary-button" aria-label={`Remove ${item.name}`}>
        Remove
      </button>
    </li>
  ))}
</ul>
```

Lists of jobs always use `JobColumns` and `JobRow` from `job-row.tsx`.

## Deleting

Ask in place, in the same row, with the button that started it replaced by the question. See
`resume-upload-form.tsx`.

```tsx
<fieldset aria-label={`Confirm deleting ${item.name}`}>
  <p>Delete {item.name}? This cannot be undone.</p>
  <button type="button" className="danger-button" disabled={deleting}>
    {deleting ? "Deleting…" : "Confirm delete"}
  </button>
  <button type="button" className="secondary-button" disabled={deleting}>
    Cancel
  </button>
</fieldset>
```

Say what is lost and what stays. Move focus to Cancel when it opens and back to Delete when it closes.

## Loading, empty and failed

```tsx
{view.status === "loading" ? <p role="status">Loading saved jobs…</p> : null}
{view.status === "error" ? (
  <p role="alert">
    Saved jobs could not be loaded.{" "}
    <button type="button" className="secondary-button" onClick={retry}>
      Try again
    </button>
  </p>
) : null}
{view.status === "ready" && view.items.length === 0 ? <p>No jobs saved yet.</p> : null}
```

## A card inside a panel

A tint background, `--radius-card`, about 16px by 18px of padding and no border. Use `.result` for a
result or a note, and a step of its own in `.apply-flow` for part of an application.

## A dialog

Use one only when a person must decide before going on. Prefer asking in place. Use the native
`<dialog>` with `showModal()`, which handles focus and Escape. See `application-basics-gate.tsx`.

```tsx
<dialog
  ref={dialog}
  className="screening-dialog"
  aria-labelledby="finish-heading"
  onClose={onClose}
>
  <h3 id="finish-heading">Finish your profile to apply</h3>
  <p>Every application asks for these.</p>
  <div className="screening-actions">
    <a className="button-link" href="/profile">
      Open profile
    </a>
    <button type="button" className="screening-close" onClick={onClose}>
      Close
    </button>
  </div>
</dialog>
```

Large content to read beside the page, such as a comparison, slides in from the right. See
`resume-compare-sheet.tsx`.

## Tabs

Use tabs only for equal parts of one page. See `profile-sections/profile-area.tsx`: `role="tablist"`,
`tab` and `tabpanel`, arrow keys to move, and `tabIndex={-1}` on the tabs that are not chosen. The
chosen tab is emerald in Profile, and white on mint in the top bar of Jobs.

## New styles, when nothing fits

```css
/* The weekly summary: its two choices share a line when there is room. */
.weekly-summary-choices {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  padding: 16px 18px;
  border-radius: var(--radius-card);
  background: var(--tint);
}
```

- Put it in the stylesheet of the page it belongs to, or in `base.css` if two pages share it.
- Name it after what it is, in lower case with dashes. Say in a comment why the rule is needed.
- Write for every width first; add `@media (max-width: 999px)` only for what differs.
