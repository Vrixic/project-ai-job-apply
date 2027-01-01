---
name: applydash-ui
description: The rules of ApplyDash's own visual design (the Floating dock layout in Emerald). Read before adding or changing anything a candidate sees in the web app or browser extension, including buttons, options, fields, lists, dialogs, tabs, messages, pages, colors, spacing and wording.
---

# Build UI in the ApplyDash design

The owner chose this design on 2026-12-23: the Floating dock layout in Emerald. New UI must look as
if it was always there. Do not restyle, add a theme or try a new direction unless the owner asks for
a redesign. If a request cannot be met inside these rules, say so and ask before breaking one.

The stylesheets are the source of truth. If this file and the code disagree, follow the code and
correct this file in the same change.

## Before writing any UI

1. Read `frontend/web/app/styles/base.css` completely. It holds every color, radius and shared
   control.
2. Find the closest existing screen or control and read its component and its styles.
3. Read [references/patterns.md](references/patterns.md) for the markup of the pattern you need.
4. Reuse what exists. Add a class only when no shared one fits.

| File in `frontend/web/app/styles/` | Holds |
|---|---|
| `base.css` | Colors, radii, text, buttons, fields, dialogs, focus |
| `shell.css` | Top bar, white page panel, floating dock |
| `jobs.css` | Search, job lists, the open job |
| `apply.css` | Resume, cover letter, open questions, applying, resume comparison |
| `pages.css` | Resume, Profile, Inbox, Settings, public pages |
| `landing.css` | Signed-out home page |

The app uses plain CSS. Do not add a component library, CSS framework, icon package or web font.

## What the owner wants

- **Little clutter, above all on phones.** Show what the current step needs and nothing else.
- **Practical before decorative on desktop.** No gradients, illustrations, glows or ornaments.
- **One clear next action.** A person should see at a glance what to press.

Before adding an element, try to do without it: remove, merge, or put it where it is needed.

## Color: 60-30-10

| Share | Token | Use |
|---|---|---|
| 60% | `--surface` white | Panels that hold content |
| 30% | `--page` mint | The page around the panels, and phone headers |
| 10% | `--accent` emerald | The dock, the main action, the selected item, links |

- Use only the tokens in `base.css`. Never write a color value in another file or in a `style`
  attribute. A new color needs the owner's approval and is added as a token.
- `--tint` marks a card inside a white panel, a hover, or a quiet highlight.
- Text is `--text`, with `--text-muted` for supporting text and `--text-on-page` for supporting text
  on mint. Text on emerald is `--on-accent`. Never put muted, red or link-colored text on emerald.
- `--line` only divides. The edge of a field or quiet button is `--field-border`, which is dark
  enough to be seen as a control.
- `--danger` is only for errors and for deleting something. `--warning` marks a change to check.
- Never let color alone carry meaning. Add words, an icon or a different outline.
- There is one light theme. Do not add dark mode.
- A large emerald area is rare: the dock and the landing page's steps. Do not add another beside one
  of them. The Apply step is a tint card with one emerald button.

## Shape and depth

- Panel `--radius-panel`, card inside a panel `--radius-card`, field `--radius-field`, button, tab
  and tag `--radius-pill`.
- Separate things with space first, then a `--line` divider, then a tint card. Do not put a border
  around a panel, and avoid a card inside a card.
- Only things that float above the page (dialogs, the comparison sheet) use `--shadow-float`.

## Text

- The font is Outfit, already loaded. Weights are 400 for text, 500 for labels and quiet emphasis,
  600 for headings and buttons. Do not set a heavier weight in CSS. `<strong>` is fine for the name
  of a row.
- Use the shared heading sizes. Supporting text is `0.875rem`; nothing on the web app goes below
  `0.8125rem`.
- Sentence case everywhere: "Save preferences", not "Save Preferences" or "SAVE".
- Running text is at most about 72 characters wide.

## Layout

- The dock has the five sections: Jobs, Inbox, Resume, Profile, Settings. Do not add a sixth
  without the owner's approval. A new option goes inside the section it belongs to.
- A signed-in page is one `<section>` in `.dashboard-content`, which makes it a white panel at most
  900px wide. Do not build another page frame.
- Gap between panels: 14px. Between buttons in a row: 10px. Padding inside a panel: 32px, or 20px
  at the sides on a phone. Inside a card: about 16px by 18px.
- The one main breakpoint is 1000px (`min-width: 1000px` and `max-width: 999px`). Use it unless the
  content itself breaks elsewhere.
- Wide screens may show a table or two panes side by side. Phones show one thing at a time: a row
  becomes two short lines, an open item takes the whole screen with a way back.
- Nothing may scroll sideways at 390px wide except a tab strip or a document.
- The dock floats over the page. Keep the existing space at the bottom of a page, so its last
  control can be scrolled clear of the dock.
- Long names, titles and links must wrap or be cut with an ellipsis: set `min-width: 0` and
  `overflow-wrap: anywhere` on what holds them.

## Buttons

| Kind | How | When |
|---|---|---|
| Main | plain `<button>`, or `.button-link` on a link | The one action that moves the person forward |
| Quiet | `.secondary-button` | Every other action, and any action repeated on each row |
| Text | `.link-button` | A small action inside or under a sentence |
| Delete | `.danger-button` | Only the final confirmation of deleting something |

- One main button per panel or dialog. If two compete, one is quiet.
- Some containers already turn their buttons quiet (see the selector list in `base.css`). Check it
  before adding a class or an override.
- Name the button with a verb and what it acts on: "Save answer", "Download PDF". Avoid "OK",
  "Submit" and "Click here".
- Going to another page is a link. Doing something is a button, with `type="button"` outside a form.
- Controls are at least 44px high. Only the Jobs table, tabs and search bar are more compact, and
  only on wide screens.
- While it works, disable the button and change its words: "Saving…". Do not add a spinner to it.
- Do not disable a button without words nearby saying what is missing.

## States: every one is designed

Anything that loads or saves needs all of these:

- **Loading:** one line, "Loading saved jobs…".
- **Empty:** say so plainly and, if there is one, the way forward.
- **Failed:** say what failed and offer "Try again". Never show a failed load as empty or as zero.
- **Done:** a short message next to the control that caused it.
- **Unknown:** leave a count or status out until it is known.

Never lose what a person typed because a save failed.

## Wording

- Short, plain sentences. No internal words such as packet, revision, operation, entitlement or
  provider, and no codes.
- Say "you" and "your". An error says what happened and what to do next.
- Never promise what the product has not confirmed. "Submitted" is only for a confirmed submission.
- Use the ellipsis character "…" for work in progress. No em dashes, emoji or exclamation marks.
- Never invent a candidate's facts, and never answer a sensitive question for them.

## Accessibility: must not get worse

- Everything works by keyboard, and the focus outline stays visible. On emerald, set the outline to
  `--on-accent`.
- Every field has a visible `<label>`. A placeholder is not a label. (Job search on a phone is the
  one exception: its label is there for screen readers only.)
- Every icon is decorative (`aria-hidden="true"`) beside words. An icon without words needs an
  accessible name; prefer words.
- Repeated buttons need distinct names, for example `aria-label={`Delete ${name}`}`.
- Announce results with `<output>` or `role="status"`, and errors with `role="alert"`.
- A dialog takes focus when it opens, closes on Escape and gives focus back. After removing an item,
  move focus somewhere sensible.
- Movement is short (120ms for color, 220ms for a sheet) and stops with
  `prefers-reduced-motion: reduce`.
- Text needs a contrast of 4.5:1 and a control's edge 3:1.

## Icons

Icons are simple line drawings written as inline SVG: `viewBox="0 0 24 24"`, 20px, no fill,
`stroke: currentcolor`, `stroke-width: 1.8`, round ends. Copy the style in
`frontend/web/app/(dashboard)/dashboard-shell.tsx`. Use one only where it helps people find
something.

## Browser extension

`frontend/extension/static/popup.css` repeats the same colors, some under other names (`--canvas`
is the page, `--ink` the text). If a color changes, change both files. The panel is narrow, so text
is 12px to 14px and cards have a 20px radius; its existing bold labels use weight 700. Quiet buttons
are `button.secondary` or `button.quiet`. Reuse its `.card`, `.actions` and `.status`.

The admin app and the mobile app do not use this design yet. Do not restyle them as a side effect.

## Before finishing

- [ ] No new color value, font, library or radius.
- [ ] One main button, in the shared style.
- [ ] Loading, empty, failed and done all handled.
- [ ] Looked at in a browser at 1440px and 390px wide, or said plainly that it was not.
- [ ] Tab through it: focus is visible and in order.
- [ ] Typecheck, lint and the touched package's quick tests pass.

Use made-up people, companies and jobs in previews. A merge to main puts the web app live.
