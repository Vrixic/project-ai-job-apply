# Permission rationale — draft

Status: repository source for a synthetic/default-dark candidate; accountable and store approval
pending.

| Permission | User-facing purpose | Trigger and boundary |
|---|---|---|
| `activeTab` | Temporarily read the public job page the user selected. | Granted only by a click on the toolbar icon on that page; no persistent host access. |
| `scripting` | Run the bundled structured-field reader in that selected tab. | Executes only on the active tab, after the user clicks the toolbar icon there or presses **Read this page**, and never because a tab or page changed; no persistent content script or remote code. |
| `identity` | Open the system-browser Auth0 authorization-code + PKCE flow. | Used only for explicit sign-in, refresh, revocation, and sign-out actions. The extension is a public client and has no client secret. |
| `storage` | Keep trusted-session authentication state and a bounded sanitized delivery queue. | Tokens and last capture use trusted `storage.session`; pending sanitized intents use `storage.local` so a worker restart does not lose them. |
| `alarms` | Resume bounded retry after Manifest V3 worker suspension. | Schedules only the next pending delivery attempt; it does not inspect pages or run periodic browsing collection. |
| `sidePanel` | Show the review and approval interface docked beside the page; it is the extension's only surface. | No additional data access. |

The unpacked application-execution build (never store-packaged) additionally holds the exact HTTPS
sites of its switched-on providers so the employer page can be filled without an icon click
(ADR-045, amendment 2026-11-06). The release packager refuses any host permission, so none of this
reaches the store archive.

The generated default-dark archive must contain no host permission. A future configured candidate
would need only the exact reviewed HTTPS Auth0 tenant and API origin. Any such candidate is a new
release artifact and must repeat review; wildcard providers, `<all_urls>`, `history`, `cookies`,
`webRequest`, persistent content scripts, and remote executable code are prohibited.

`tabs` is not requested. The temporary active-tab grant provides the selected tab context needed by
the explicit reading action.
