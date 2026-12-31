import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build, context } from "esbuild";
import {
  applicationExecutionForBuild,
  applicationExecutionHostPermissions,
  applicationExecutionOptionalHostPermissions,
  applicationExecutionProvidersForBuild,
  applicationHandoffOriginForBuild,
  applicationImplementationHash,
  capabilityPolicyPublicKeysForBuild,
  developmentContributionProvidersForBuild,
  localExtensionEnvironment,
  parseDevelopmentContributions,
  workdayFixtureAuthorizationForBuild,
} from "./build-settings.mjs";

const extensionRoot = dirname(fileURLToPath(import.meta.url));
const outputDirectory = join(extensionRoot, "dist");
const packageMetadata = JSON.parse(await readFile(join(extensionRoot, "package.json"), "utf8"));
const iconPaths = {
  16: "icon-16.png",
  32: "icon-32.png",
  48: "icon-48.png",
  128: "icon-128.png",
};

const fileEnvironment = await localExtensionEnvironment(extensionRoot);
const handoffWebOrigin = applicationHandoffOriginForBuild(process.env, fileEnvironment);
const applicationExecution = applicationExecutionForBuild(
  process.env,
  fileEnvironment,
  handoffWebOrigin,
);
const applicationExecutionProviders = applicationExecutionProvidersForBuild(
  process.env,
  fileEnvironment,
  applicationExecution,
);
const workdayFixtureAuthorization = workdayFixtureAuthorizationForBuild(
  process.env,
  fileEnvironment,
  applicationExecutionProviders,
);
const implementationSha256 = await applicationImplementationHash(extensionRoot);
const developmentContributions = parseDevelopmentContributions(
  process.env.EXTENSION_DEVELOPMENT_CONTRIBUTIONS ??
    fileEnvironment.EXTENSION_DEVELOPMENT_CONTRIBUTIONS,
);
const developmentContributionProviders = developmentContributionProvidersForBuild(
  process.env,
  fileEnvironment,
  developmentContributions,
);
const domain = (
  process.env.EXTENSION_AUTH0_DOMAIN ??
  fileEnvironment.EXTENSION_AUTH0_DOMAIN ??
  ""
).trim();
const clientId = (
  process.env.EXTENSION_AUTH0_CLIENT_ID ??
  fileEnvironment.EXTENSION_AUTH0_CLIENT_ID ??
  ""
).trim();
const audience = (
  process.env.EXTENSION_AUTH0_AUDIENCE ??
  fileEnvironment.EXTENSION_AUTH0_AUDIENCE ??
  "ai-job-apply-api"
).trim();
const apiOriginValue = (
  process.env.EXTENSION_API_ORIGIN ??
  fileEnvironment.EXTENSION_API_ORIGIN ??
  ""
).trim();
const pendingRetentionHoursValue = (
  process.env.EXTENSION_PENDING_RETENTION_HOURS ??
  fileEnvironment.EXTENSION_PENDING_RETENTION_HOURS ??
  ""
).trim();
const ugcContributionPolicyVersion = (
  process.env.EXTENSION_UGC_CONTRIBUTION_POLICY_VERSION ??
  fileEnvironment.EXTENSION_UGC_CONTRIBUTION_POLICY_VERSION ??
  ""
).trim();
const detectorActivationPolicyValue = (
  process.env.EXTENSION_DETECTOR_ACTIVATION_JSON ??
  fileEnvironment.EXTENSION_DETECTOR_ACTIVATION_JSON ??
  ""
).trim();
let detectorActivationPolicy = {};
try {
  if (detectorActivationPolicyValue.length <= 8_192) {
    const parsed = JSON.parse(detectorActivationPolicyValue);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      detectorActivationPolicy = parsed;
    }
  }
} catch {
  detectorActivationPolicy = {};
}
const detectorActivationSupplied = Object.keys(detectorActivationPolicy).length > 0;
const capabilityPolicyPublicKeys = capabilityPolicyPublicKeysForBuild(
  process.env,
  fileEnvironment,
  developmentContributions,
);
const safeUgcContributionPolicyVersion = /^[a-z0-9][a-z0-9._-]{2,99}$/u.test(
  ugcContributionPolicyVersion,
)
  ? ugcContributionPolicyVersion
  : "";
const pendingRetentionHours = Number(pendingRetentionHoursValue);
const pendingRetentionMilliseconds =
  Number.isInteger(pendingRetentionHours) &&
  pendingRetentionHours >= 1 &&
  pendingRetentionHours <= 720
    ? pendingRetentionHours * 60 * 60 * 1_000
    : 0;
let apiOrigin = "";
try {
  const parsed = new URL(apiOriginValue);
  if (
    parsed.protocol === "https:" &&
    !parsed.username &&
    !parsed.password &&
    parsed.pathname === "/" &&
    !parsed.search &&
    !parsed.hash
  ) {
    apiOrigin = parsed.origin;
  }
} catch {
  apiOrigin = "";
}
const configured =
  domain.length > 0 &&
  !domain.includes("://") &&
  !domain.includes("/") &&
  !/\s/u.test(domain) &&
  clientId.length > 0 &&
  audience === "ai-job-apply-api";
if (handoffWebOrigin && (!configured || !apiOrigin))
  throw new Error("Application handoff requires public Auth0 and API configuration");

const popupTemplate = await readFile(join(extensionRoot, "static", "popup.html"), "utf8");
const diagnosticsStart = "<!-- DEVELOPMENT_DIAGNOSTICS_START -->";
const diagnosticsEnd = "<!-- DEVELOPMENT_DIAGNOSTICS_END -->";
const startIndex = popupTemplate.indexOf(diagnosticsStart);
const endIndex = popupTemplate.indexOf(diagnosticsEnd);
if (
  startIndex < 0 ||
  endIndex <= startIndex ||
  popupTemplate.indexOf(diagnosticsStart, startIndex + 1) !== -1 ||
  popupTemplate.indexOf(diagnosticsEnd, endIndex + 1) !== -1
) {
  throw new Error("The development diagnostics template boundary is invalid");
}
const productHtml =
  popupTemplate.slice(0, startIndex) + popupTemplate.slice(endIndex + diagnosticsEnd.length);
const diagnosticsHtml = popupTemplate.slice(startIndex, endIndex);
for (const id of ["queue-panel", "contributions-panel", "appeal-dialog"]) {
  const idAttribute = new RegExp(`\\bid\\s*=\\s*(?:["']${id}["']|${id}(?=[\\s>]))`, "iu");
  if (!idAttribute.test(diagnosticsHtml) || idAttribute.test(productHtml)) {
    throw new Error("Development diagnostics must stay inside their template boundary");
  }
}
const popupHtml = developmentContributions ? popupTemplate : productHtml;

await rm(outputDirectory, { force: true, recursive: true });
await mkdir(outputDirectory, { recursive: true });

const buildOptions = {
  bundle: true,
  ...(developmentContributions
    ? { banner: { js: "// UNPACKED_DEVELOPMENT_CONTRIBUTIONS_ONLY" } }
    : {}),
  define: {
    __APPLICATION_EXECUTION_ENABLED__: JSON.stringify(applicationExecution),
    __APPLICATION_EXECUTION_PROVIDERS__: JSON.stringify(applicationExecutionProviders),
    __APPLICATION_EXECUTION_BUILT_AT_MS__: JSON.stringify(Date.now()),
    __APPLICATION_IMPLEMENTATION_SHA256__: JSON.stringify(implementationSha256),
    __WORKDAY_FIXTURE_AUTHORIZATION_ID__: JSON.stringify(workdayFixtureAuthorization ?? ""),
    __APPLICATION_HANDOFF_WEB_ORIGIN__: JSON.stringify(handoffWebOrigin),
    __AUTH0_AUDIENCE__: JSON.stringify(configured ? audience : ""),
    __AUTH0_CLIENT_ID__: JSON.stringify(configured ? clientId : ""),
    __AUTH0_DOMAIN__: JSON.stringify(configured ? domain : ""),
    __CAPABILITY_POLICY_PUBLIC_KEYS__: JSON.stringify(
      developmentContributions ? {} : capabilityPolicyPublicKeys,
    ),
    __DETECTOR_ACTIVATION_POLICY__: JSON.stringify(detectorActivationPolicy),
    __EXTENSION_API_ORIGIN__: JSON.stringify(apiOrigin),
    __DEVELOPMENT_CONTRIBUTIONS__: JSON.stringify(developmentContributions),
    __DEVELOPMENT_CONTRIBUTION_PROVIDERS__: JSON.stringify(developmentContributionProviders),
    __PENDING_RETENTION_MILLISECONDS__: JSON.stringify(pendingRetentionMilliseconds),
    __UGC_CONTRIBUTION_POLICY_VERSION__: JSON.stringify(safeUgcContributionPolicyVersion),
  },
  entryPoints: {
    background: join(extensionRoot, "entrypoints", "background.ts"),
    popup: join(extensionRoot, "entrypoints", "popup.ts"),
    ...(applicationExecution
      ? {
          "application-execution": join(extensionRoot, "entrypoints", "application-execution.ts"),
          "narrative-answer": join(extensionRoot, "entrypoints", "narrative-answer.ts"),
        }
      : {}),
  },
  format: "esm",
  logLevel: "info",
  outdir: outputDirectory,
  platform: "browser",
  sourcemap: false,
  target: "chrome120",
};

// Scripts put into one page share one global scope, so the watch keeps its names to itself: as a
// plain bundle it would replace helpers of the same name inside the fill script.
const buildTargets = [
  buildOptions,
  ...(applicationExecution
    ? [
        {
          ...buildOptions,
          entryPoints: {
            "submission-watch": join(extensionRoot, "entrypoints", "submission-watch.ts"),
          },
          format: "iife",
        },
      ]
    : []),
];

// Identity and API origins, plus (execution builds only) the exact sites of the switched-on
// providers. Nothing else: provider pages otherwise open only through the toolbar icon (activeTab).
const hostPermissions = [
  ...(configured ? [`https://${domain}/*`] : []),
  ...(apiOrigin ? [`${apiOrigin}/*`] : []),
  ...applicationExecutionHostPermissions(applicationExecutionProviders),
];
const optionalHostPermissions = applicationExecutionOptionalHostPermissions(
  applicationExecutionProviders,
);

const manifest = {
  manifest_version: 3,
  name: developmentContributions
    ? "ApplyDash Job Capture (Development)"
    : handoffWebOrigin
      ? "ApplyDash Application Handoff (Development)"
      : "ApplyDash Job Capture (Default Dark)",
  version: packageMetadata.version,
  ...(developmentContributions || handoffWebOrigin
    ? {
        version_name: developmentContributions
          ? `${packageMetadata.version}-development-contributions`
          : `${packageMetadata.version}-application-handoff-development`,
      }
    : {}),
  description: developmentContributions
    ? "Unpacked development-only contribution preview; not for store distribution."
    : "Synthetic-only current-tab job capture and explicit contribution preview.",
  permissions: [
    "activeTab",
    "alarms",
    "identity",
    "scripting",
    "sidePanel",
    "storage",
    ...(handoffWebOrigin ? ["clipboardWrite"] : []),
  ],
  ...(applicationExecution
    ? { externally_connectable: { matches: [`${handoffWebOrigin}/*`] } }
    : {}),
  ...(hostPermissions.length > 0 ? { host_permissions: hostPermissions } : {}),
  ...(optionalHostPermissions.length > 0
    ? { optional_host_permissions: optionalHostPermissions }
    : {}),
  background: {
    service_worker: "background.js",
    type: "module",
  },
  // No popup: the icon opens the side panel (see lib/side-panel.ts).
  action: {
    default_icon: iconPaths,
    default_title: "Open ApplyDash",
  },
  content_security_policy: {
    extension_pages: "script-src 'self'; object-src 'self'",
  },
  icons: iconPaths,
  side_panel: { default_path: "sidepanel.html" },
};

await writeFile(join(outputDirectory, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
if (!popupHtml.includes('data-extension-surface="side-panel"')) {
  throw new Error("The side-panel surface marker is missing");
}
await writeFile(join(outputDirectory, "sidepanel.html"), popupHtml);
await copyFile(join(extensionRoot, "static", "popup.css"), join(outputDirectory, "popup.css"));
await Promise.all(
  Object.entries(iconPaths).map(([, fileName]) =>
    copyFile(join(extensionRoot, "static", "icons", fileName), join(outputDirectory, fileName)),
  ),
);

if (process.argv.includes("--watch")) {
  for (const target of buildTargets) await (await context(target)).watch();
  console.log(
    developmentContributions
      ? "Watching the unpacked development extension."
      : "Watching the default-dark extension product shell.",
  );
} else {
  await Promise.all(buildTargets.map((target) => build(target)));
  const inspectionStatus = detectorActivationSupplied
    ? "Built with machine-local current-page detector activation."
    : "Current-page inspection remains default-dark.";
  const deliveryStatus =
    configured && apiOrigin
      ? "Authenticated API delivery is configured."
      : configured
        ? "Identity is configured, but API delivery remains disabled."
        : "Adding a job remains disabled until public Auth0 and API settings are configured.";
  const contributionMode = developmentContributions
    ? " Unpacked development contributions use fixed opt-in provider readiness without signed-policy renewal; store packaging is prohibited."
    : "";
  console.log(`${inspectionStatus} ${deliveryStatus}${contributionMode}`);
}
