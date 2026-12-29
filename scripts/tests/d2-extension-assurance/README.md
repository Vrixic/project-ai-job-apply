# D2 Extension Release Assurance

## End-user artifact check

Run `node scripts/tests/d2-extension-assurance/product.mjs` from the repository root for D2-073.
It copies only build sources into a bounded temporary directory, excludes workstation `.env.local`
and `EXTENSION_*` values, builds the real nondevelopment artifact, validates two identical
default-dark packages, then runs the Edge/Chrome-for-Testing matrix against that isolated output.
The installed development `dist` and browser profiles are not changed. Temporary artifacts are
removed after completion. This proves UI/package behavior with synthetic responses, not managed
identity, publication or store approval.

The matrix accepts `D2_EXTENSION_DIST` for an exact artifact directory and
`D2_EXTENSION_UI_MODE=product|development` to require the expected manifest/UI boundary. Without
an explicit mode it derives the mode only from one of the two known generated manifest names.
Product output must omit queue/history/appeal diagnostics from both HTML and the rendered DOM;
six add-outcome scenarios cover acknowledged, pending and rejected feedback across both surfaces.
Development-only keyboard/disclosure regressions remain automated, not a manual launch gate.
Development artifacts also exercise the real appeal dialog on popup and side panel with synthetic
success and conflict responses. They check digest-only single submission and preservation of the
appeal-specific result after Refresh status. This does not contact Trust or prove live appeal acceptance.

This source-side verifier inspects the exact unpacked Manifest V3 output produced by the extension
build. It fails closed on undeclared or excessive permissions, persistent content scripts, broad
page access, remote executable-code hooks, unsafe CSP, source maps, credential-like material, and a
missing default-dark capability marker.

Run from the repository root:

```powershell
pnpm test:d2-extension-assurance
```

`pnpm --filter @ai-job-apply/extension test:browser` launches the unpacked extension in fresh
persistent Microsoft Edge and Google Chrome for Testing profiles against loopback-only malicious
synthetic provider pages. The
harness aborts every external request, distinguishes an expected configured signed-policy fetch
from unexpected external or telemetry traffic, deletes its profile, and emits aggregate metrics
only.

The matrix discovers Edge from its standard Windows install and the newest local Playwright Chrome
for Testing binary. `D2_EXTENSION_EDGE_BROWSER` and `D2_EXTENSION_CHROME_FOR_TESTING` may pin exact
executables. The single-browser harness remains available as `test:browser:single` with
`D2_EXTENSION_BROWSER` and optional aggregate label `D2_EXTENSION_BROWSER_NAME`. Branded Chrome is
reserved for manual installed testing because current branded releases reject command-line unpacked
extension loading.

The installed-browser profile executes MV3 loading, background-worker startup, exact permission
denial, and three malicious loopback fixtures. It also renders the real popup module against
synthetic configured, unconfigured, long-value, and missing-value responses. Browser assertions
cover 320, 360, and 480 CSS-pixel side-panel layouts, 200% zoom/reflow, required-marker and control
geometry, semantic control names, keyboard focus and disclosures, selection and delivery live
regions, a fixed 448-pixel popup width (twice the original 224-pixel target), direct public-add delivery gating, absence
of private-save and redundant-consent controls, expandable long values, explicit unavailable
values, storage leakage, axe WCAG 2.0/2.1 A/AA scans on the popup and side panel, and
zero-allowed-network/zero-telemetry checks. Deterministic extension unit tests separately cover worker
restart cache restoration, offline queue/retry, cancellation and logout/account fencing, signed
kill-switch isolation, sanitization, and provider/variant/domain rejection. Those source-level
tests are not reported as browser-executed behavior.

The verifier retains aggregate counts and file names only. It does not print configured Auth0/API
hosts, inspect `.env.local`, contact a provider, install the extension, or claim Chrome Web Store,
human accessibility, managed-OIDC, provider-fixture, or deployed acceptance. Those remain separate
D2 gates.

## Generated provider-pairing regression

Run `pnpm test:d2-provider-pairing` for a separate generated-only browser-to-verifier check. It
uses the actual inspector/detector, selected public payload, Jobs normalizer, real provider
adapters with injected responses, and independent verifier. All browser requests are intercepted
or blocked and no provider, login, deployment, or workstation secret is used. This complements
the installed-extension matrix; it does not replace representative provider fixtures, live
account lifecycle, or activated end-to-end publication acceptance.

The same pairing runner includes a browser-free intake seam. Run it independently with
`pnpm test:d2-contribution-intake` (also included in `pnpm check` and
`scripts/verify-phase0.ps1`). It composes the current
sanitizer, selected-field request mapper, OpenAPI validator, and Jobs intake service with generated
consent/persistence ports. D2-061 covers complete descriptions beyond 12,000 characters through the
existing 50,000 UTF-16-code-unit bound, final-tail preservation, and explicit oversize/markup refusal
without accepting a shortened prefix. It also checks the complete serialized contribution against
the unchanged 65,536-byte UTF-8 Gateway budget, including Unicode and JSON escaping. Client
preflight rejects oversize before queue insertion or consent creation; the preview retains editable
optional-field selection for an explicit retry. Both accepted inert Lever fixture variants still
reach the unchanged server checks. Unsafe optional fields are omitted before preview approval;
already queued payloads/approvals remain unchanged and invalid requests refuse before persistence.
The independent provider-pairing/ingestion suites retain both historical 12,000-character aliases
and complete current aliases, with full text checked before heading removal and a twelve-digest
response-bound ceiling. These are not arbitrary prefixes or candidate-supplied equivalence claims.
Source bundling stays in memory, emits aggregate results only,
and makes no network request or application-artifact write. This is local compatibility evidence,
not an installed-browser, live contribution, independent provider, or publication acceptance.
D2-061's compatible development worker release and configured-client rebuild are separately
verified at state `339` from `edf0194`; installed full-description acceptance remains under D2-035.
The earlier D2-060 evidence remains historical. No API/SQL, provider scope or runtime authority
change is part of these regressions.
