import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";

// Packages that carried a local patch until every consumer dropped them. They may not come back
// unnoticed: metro 0.84.5 reads image sizes itself, so image-size (GHSA-5p2g-fcmc-qvqq and
// GHSA-w3rx-r6r6-pgpr) is no longer installed at all.
export const RETIRED_PACKAGES = Object.freeze(["image-size"]);
export const ADDITIONAL_REMEDIATIONS = Object.freeze([
  Object.freeze({
    package: "braces",
    version: "3.0.3",
    main: "index.js",
    cve: "CVE-2026-93687",
    advisory: "GHSA-vfj7-8cjw-p6xm",
    severity: "high",
    // Where the installed copy may sit, and how the registry reports its path.
    parents: Object.freeze(["micromatch"]),
    firstHops: Object.freeze(["expo"]),
    auditSuffix: ">micromatch>braces",
    patchPath: "patches/braces@3.0.3.patch",
    patchSha256: "816530fe94f297f2ae23f1d98d9c4795b4898b9720e81fa900f0a89b84a1d707",
    treeSha256: "185e0a8b074390a55748d7ec0965da52d2c69b821cb3cdbfb0ee033efd156fda",
  }),
  // No upstream release fixes this (4.3.1 is the latest). mergeObject copied an own `__proto__` key
  // of the target through the prototype setter, so a merged result could take an attacker's
  // prototype. The patch defines every merged key as an own data property instead.
  Object.freeze({
    package: "deepmerge",
    version: "4.3.1",
    main: "dist/cjs.js",
    cve: "CVE-2026-93753",
    advisory: "GHSA-gcqx-w48m-w2h4",
    severity: "low",
    parents: Object.freeze(["@expo/config"]),
    firstHops: Object.freeze(["expo", "react-native-auth0"]),
    auditSuffix: ">@expo/config>deepmerge",
    patchPath: "patches/deepmerge@4.3.1.patch",
    patchSha256: "13b2e96c286a41d7b4259bfdb34d125622736e7dfd6271a2d64d541caef621e6",
    treeSha256: "7fad449baa2bfea8eedc07f46d58caf1d5a90f7a0ce8776eb0cf944f00bd78b5",
  }),
]);
// Exact upstream releases that fix an advisory, installed as published with no local patch.
// node-forge 1.4.3 (2026-11-04) re-encodes and compares the RSASSA-PKCS1-v1_5 DigestInfo, which
// is the fix the earlier local 1.4.0 patch backported (CVE-2026-85393). 1.4.4 (2026-11-23) keeps
// that fix and is the first release outside GHSA-w73w-hhm4-q25p, so it is outside every affected
// range in the registry audit. The mobile build tooling is the only importer that reaches
// it; the installed tree is pinned by digest, and any registry advisory for it fails the audit.
export const UPSTREAM_PINS = Object.freeze([
  Object.freeze({
    package: "node-forge",
    version: "1.4.4",
    main: "lib/index.js",
    treeSha256: "8f31edea285752d3bbba8f6d2286361d04b216eed3d361b67c8f32de4789c767",
    parents: Object.freeze(["@expo/cli", "@expo/code-signing-certificates"]),
    firstHops: Object.freeze(["expo", "react-native-auth0"]),
  }),
]);
const dependencySections = ["dependencies", "devDependencies", "optionalDependencies"];
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const fail = () => {
  throw new Error("Dependency remediation verification failed.");
};

export function parseToolJson(result, acceptedStatuses) {
  if (
    result.error ||
    result.signal ||
    !acceptedStatuses.includes(result.status) ||
    typeof result.stdout !== "string"
  ) {
    fail();
  }
  try {
    const value = JSON.parse(result.stdout);
    if (isRecord(value) && (Object.hasOwn(value, "error") || Object.hasOwn(value, "message")))
      fail();
    return value;
  } catch {
    fail();
  }
}

export function installedPackageTreeSha256(directory) {
  const entries = [];
  let bytes = 0;
  function visit(relative) {
    const fullPath = path.join(directory, relative);
    const stat = lstatSync(fullPath);
    if (stat.isSymbolicLink()) fail();
    if (stat.isDirectory()) {
      for (const name of readdirSync(fullPath).sort())
        visit(relative ? `${relative}/${name}` : name);
    } else if (stat.isFile()) {
      bytes += stat.size;
      if (entries.length >= 256 || bytes > 4 * 1024 * 1024) fail();
      entries.push([relative, digest(readFileSync(fullPath))]);
    } else {
      fail();
    }
  }
  visit("");
  if (entries.length === 0) fail();
  return digest(JSON.stringify(entries));
}

/** Proves that no retired package is patched, locked or reachable from any workspace. */
export function verifyRetiredPackages({ repositoryRoot, dependencyRoots }) {
  if (!Array.isArray(dependencyRoots)) fail();
  const metadata = JSON.parse(readFileSync(path.join(repositoryRoot, "package.json"), "utf8"));
  if (metadata.pnpm?.auditConfig !== undefined) fail();
  const lock = readFileSync(path.join(repositoryRoot, "pnpm-lock.yaml"), "utf8");
  if (lock.split(/^snapshots:\r?\n/mu).length !== 2) fail();
  for (const name of RETIRED_PACKAGES) {
    if (
      Object.keys(metadata.pnpm?.patchedDependencies ?? {}).some((key) =>
        key.startsWith(`${name}@`),
      ) ||
      // A package key ("image-size@1.2.1:"), a reference ("image-size: 1.2.1") or an alias to it.
      lock.split("\n").some((line) => new RegExp(`(?:^|[\\s'":>])${name}[@:'"]`, "u").test(line))
    )
      fail();
  }
  let visited = 0;
  function visit(dependencies, depth) {
    if (dependencies === undefined) return;
    if (!isRecord(dependencies) || depth > 64) fail();
    for (const [name, dependency] of Object.entries(dependencies)) {
      if (!isRecord(dependency) || ++visited > 50_000) fail();
      if (RETIRED_PACKAGES.includes(name) || RETIRED_PACKAGES.includes(dependency.from)) fail();
      for (const section of dependencySections) visit(dependency[section], depth + 1);
    }
  }
  for (const root of dependencyRoots) {
    if (!isRecord(root)) fail();
    for (const section of dependencySections) visit(root[section], 0);
  }
  return { retiredPackages: RETIRED_PACKAGES.length };
}

export function verifyAdditionalDependencyRemediations({ repositoryRoot, dependencyRoots }) {
  if (!Array.isArray(dependencyRoots) || dependencyRoots.length === 0) fail();
  const metadata = JSON.parse(readFileSync(path.join(repositoryRoot, "package.json"), "utf8"));
  if (metadata.pnpm?.auditConfig !== undefined) fail();
  const lock = readFileSync(path.join(repositoryRoot, "pnpm-lock.yaml"), "utf8").replace(
    /\r\n/gu,
    "\n",
  );
  const patchSections = [...lock.matchAll(/^patchedDependencies:\n((?:[ \t].*\n|\n)*)/gmu)];
  const snapshots = lock.split(/^snapshots:\n/mu);
  if (patchSections.length !== 1 || snapshots.length !== 2) fail();
  const moduleBoundary = realpathSync(path.join(repositoryRoot, "node_modules"));
  let dependencyPaths = 0;
  let installationsVerified = 0;
  for (const remediation of ADDITIONAL_REMEDIATIONS) {
    const { package: name, version, patchPath, patchSha256 } = remediation;
    const key = `${name}@${version}`;
    const patch = path.join(repositoryRoot, patchPath);
    const patchedVersion = `${version}(patch_hash=${patchSha256})`;
    if (
      metadata.pnpm?.patchedDependencies?.[key] !== patchPath ||
      lstatSync(patch).isSymbolicLink() ||
      digest(readFileSync(patch)) !== patchSha256 ||
      !patchSections[0][1].includes(
        `  ${key}:\n    hash: ${patchSha256}\n    path: ${patchPath}\n`,
      ) ||
      patchSections[0][1].split("\n").filter((line) => line.startsWith(`  ${name}@`)).length !==
        1 ||
      JSON.stringify(
        snapshots[1]
          .split("\n")
          .filter((line) => line.startsWith(`  ${name}@`))
          .map((line) => line.replace(/ \{\}$/u, "")),
      ) !== JSON.stringify([`  ${name}@${patchedVersion}:`]) ||
      !lock.includes(`      ${name}: ${patchedVersion}\n`) ||
      lock
        .split("\n")
        .some(
          (line) =>
            line.trimStart().startsWith(`${name}: `) &&
            line.trim() !== `${name}: ${patchedVersion}`,
        )
    )
      fail();
    const installations = new Set();
    let visited = 0;
    function visit(dependencies, trail, root) {
      if (dependencies === undefined) return;
      if (!isRecord(dependencies) || trail.length > 64) fail();
      for (const [dependencyName, dependency] of Object.entries(dependencies)) {
        if (!isRecord(dependency) || ++visited > 50_000) fail();
        const next = [...trail, dependencyName];
        if (dependencyName === name || dependency.from === name) {
          if (
            root.name !== "@ai-job-apply/mobile" ||
            typeof root.path !== "string" ||
            path.resolve(root.path) !== path.resolve(repositoryRoot, "frontend/mobile") ||
            !remediation.firstHops.includes(next[0]) ||
            dependencyName !== name ||
            dependency.version !== version ||
            !remediation.parents.includes(next.at(-2)) ||
            typeof dependency.path !== "string" ||
            !path.isAbsolute(dependency.path)
          )
            fail();
          const resolved = realpathSync(dependency.path);
          const relative = path.relative(moduleBoundary, resolved);
          if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) fail();
          installations.add(resolved);
          dependencyPaths++;
        }
        for (const section of dependencySections) visit(dependency[section], next, root);
      }
    }
    for (const root of dependencyRoots) {
      if (!isRecord(root)) fail();
      for (const section of dependencySections) visit(root[section], [], root);
    }
    if (installations.size === 0) fail();
    for (const directory of installations) {
      const installed = JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8"));
      if (
        installed.name !== name ||
        installed.version !== version ||
        installed.main !== remediation.main ||
        installedPackageTreeSha256(directory) !== remediation.treeSha256
      )
        fail();
      installationsVerified++;
    }
  }
  return { dependencyPaths, installationsVerified };
}

export function verifyUpstreamPins({ repositoryRoot, dependencyRoots }) {
  if (!Array.isArray(dependencyRoots) || dependencyRoots.length === 0) fail();
  const metadata = JSON.parse(readFileSync(path.join(repositoryRoot, "package.json"), "utf8"));
  if (metadata.pnpm?.auditConfig !== undefined) fail();
  const lock = readFileSync(path.join(repositoryRoot, "pnpm-lock.yaml"), "utf8").replace(
    /\r\n/gu,
    "\n",
  );
  const snapshots = lock.split(/^snapshots:\n/mu);
  if (snapshots.length !== 2) fail();
  const moduleBoundary = realpathSync(path.join(repositoryRoot, "node_modules"));
  let dependencyPaths = 0;
  let installationsVerified = 0;
  for (const pin of UPSTREAM_PINS) {
    const { package: name, version } = pin;
    // Installed as published: no local patch for it, and the override that forces the release.
    const patchSection = lock.match(/^patchedDependencies:\n((?:[ \t].*\n|\n)*)/mu)?.[1] ?? "";
    if (
      Object.keys(metadata.pnpm?.patchedDependencies ?? {}).some((key) =>
        key.startsWith(`${name}@`),
      ) ||
      patchSection.split("\n").some((line) => line.startsWith(`  ${name}@`)) ||
      metadata.pnpm?.overrides?.[`${name}@<${version}`] !== version
    )
      fail();
    // One installation of the package in the lockfile, at exactly this version, referenced only so.
    if (
      JSON.stringify(
        snapshots[1]
          .split("\n")
          .filter((line) => line.startsWith(`  ${name}@`))
          .map((line) => line.replace(/ \{\}$/u, "")),
      ) !== JSON.stringify([`  ${name}@${version}:`]) ||
      lock
        .split("\n")
        .some(
          (line) =>
            line.trimStart().startsWith(`${name}: `) && line.trim() !== `${name}: ${version}`,
        )
    )
      fail();
    const installations = new Set();
    let visited = 0;
    function visit(dependencies, trail, root) {
      if (dependencies === undefined) return;
      if (!isRecord(dependencies) || trail.length > 64) fail();
      for (const [dependencyName, dependency] of Object.entries(dependencies)) {
        if (!isRecord(dependency) || ++visited > 50_000) fail();
        const next = [...trail, dependencyName];
        if (dependencyName === name || dependency.from === name) {
          if (
            root.name !== "@ai-job-apply/mobile" ||
            typeof root.path !== "string" ||
            path.resolve(root.path) !== path.resolve(repositoryRoot, "frontend/mobile") ||
            !pin.firstHops.includes(next[0]) ||
            dependencyName !== name ||
            dependency.version !== version ||
            !pin.parents.includes(next.at(-2)) ||
            typeof dependency.path !== "string" ||
            !path.isAbsolute(dependency.path)
          )
            fail();
          const resolved = realpathSync(dependency.path);
          const relative = path.relative(moduleBoundary, resolved);
          if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) fail();
          installations.add(resolved);
          dependencyPaths++;
        }
        for (const section of dependencySections) visit(dependency[section], next, root);
      }
    }
    for (const root of dependencyRoots) {
      if (!isRecord(root)) fail();
      for (const section of dependencySections) visit(root[section], [], root);
    }
    if (installations.size === 0) fail();
    for (const directory of installations) {
      const installed = JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8"));
      if (
        installed.name !== name ||
        installed.version !== version ||
        installed.main !== pin.main ||
        installedPackageTreeSha256(directory) !== pin.treeSha256
      )
        fail();
      installationsVerified++;
    }
  }
  return { dependencyPaths, installationsVerified };
}

export function evaluateInstalledDependencyAudit({ repositoryRoot, dependencyRoots, report }) {
  const remediation = verifyAdditionalDependencyRemediations({ repositoryRoot, dependencyRoots });
  const pins = verifyUpstreamPins({ repositoryRoot, dependencyRoots });
  return {
    ...evaluateAudit(report, true),
    dependencyPaths: remediation.dependencyPaths + pins.dependencyPaths,
    installationsVerified: remediation.installationsVerified + pins.installationsVerified,
  };
}

export function evaluateAuditReport(report) {
  return evaluateAudit(report, false);
}

function evaluateAudit(report, additionalVerified) {
  if (
    !isRecord(report) ||
    !isRecord(report.advisories) ||
    !isRecord(report.metadata?.vulnerabilities) ||
    Object.hasOwn(report, "error")
  ) {
    fail();
  }
  const severities = ["info", "low", "moderate", "high", "critical"];
  const expectedCounts = Object.fromEntries(severities.map((severity) => [severity, 0]));
  const observed = new Set();
  for (const advisory of Object.values(report.advisories)) {
    if (!isRecord(advisory) || !Array.isArray(advisory.findings) || advisory.findings.length === 0)
      fail();
    const cve =
      Array.isArray(advisory.cves) && advisory.cves.length === 1 ? advisory.cves[0] : undefined;
    const additional =
      additionalVerified && ADDITIONAL_REMEDIATIONS.find((item) => item.cve === cve);
    if (additional) {
      if (
        observed.has(cve) ||
        advisory.github_advisory_id !== additional.advisory ||
        advisory.module_name !== additional.package ||
        advisory.severity !== additional.severity ||
        advisory.patched_versions !== "<0.0.0" ||
        advisory.findings.some(
          (finding) =>
            !isRecord(finding) ||
            finding.version !== additional.version ||
            !Array.isArray(finding.paths) ||
            finding.paths.length === 0 ||
            finding.paths.some(
              (entry) =>
                typeof entry !== "string" ||
                !entry.startsWith("frontend__mobile>expo>") ||
                !entry.endsWith(additional.auditSuffix),
            ),
        )
      )
        fail();
      observed.add(cve);
      expectedCounts[additional.severity]++;
      continue;
    }
    fail();
  }
  for (const severity of severities) {
    if (report.metadata.vulnerabilities[severity] !== expectedCounts[severity]) fail();
  }
  return {
    remediatedAdvisories: observed.size,
    registryOmittedAdvisories:
      (additionalVerified ? ADDITIONAL_REMEDIATIONS.length : 0) - observed.size,
  };
}
