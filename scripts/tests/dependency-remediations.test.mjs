import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  evaluateAuditReport,
  parseToolJson,
  RETIRED_PACKAGES,
  verifyRetiredPackages,
} from "../lib/dependency-remediations.mjs";

const repository = fileURLToPath(new URL("../../", import.meta.url));
test("pins the affected OpenTelemetry gRPC dependency to the maintainer security patch", () => {
  const metadata = JSON.parse(readFileSync(path.join(repository, "package.json"), "utf8"));
  assert.equal(metadata.pnpm.overrides["@grpc/grpc-js@>=1.14.0 <1.14.6"], "1.14.6");
  const lock = readFileSync(path.join(repository, "pnpm-lock.yaml"), "utf8");
  assert.doesNotMatch(lock, /@grpc\/grpc-js@1\.14\.[45]|['"]?@grpc\/grpc-js['"]?: 1\.14\.[45]/u);
  for (const workspace of ["packages/observability", "backend/gateway", "backend/workflows"]) {
    const workspaceRequire = createRequire(path.join(repository, workspace, "package.json"));
    // Inspect installed dependency boundaries without requiring workspace dist builds.
    const observabilityRequire =
      workspace === "packages/observability"
        ? workspaceRequire
        : createRequire(
            workspaceRequire.resolve("./node_modules/@ai-job-apply/observability/package.json"),
          );
    const sdkRequire = createRequire(observabilityRequire.resolve("@opentelemetry/sdk-node"));
    const exporterRequire = createRequire(
      sdkRequire.resolve("@opentelemetry/otlp-grpc-exporter-base"),
    );
    assert.equal(exporterRequire("@grpc/grpc-js/package.json").version, "1.14.6");
  }
});
function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), "dependency-remediation-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const file of ["package.json", "pnpm-lock.yaml"])
    cpSync(path.join(repository, file), path.join(root, file));
  const edit = (file, change) => {
    const target = path.join(root, file);
    const before = readFileSync(target, "utf8");
    const after = change(before);
    assert.notEqual(after, before);
    writeFileSync(target, after);
  };
  return { root, edit };
}
const mobile = (dependencies) => [
  { name: "@ai-job-apply/mobile", path: path.join(repository, "frontend/mobile"), dependencies },
];

test("accepts the repository only while image-size is gone from it", (t) => {
  const { root } = fixture(t);
  assert.deepEqual(RETIRED_PACKAGES, ["image-size"]);
  for (const dependencyRoots of [[], mobile({ expo: { version: "57.0.11" } })])
    assert.deepEqual(verifyRetiredPackages({ repositoryRoot: root, dependencyRoots }), {
      retiredPackages: 1,
    });
});

for (const [name, mutate] of [
  [
    "a patch for it",
    ({ edit }) =>
      edit("package.json", (text) => {
        const metadata = JSON.parse(text);
        metadata.pnpm.patchedDependencies["image-size@1.2.1"] = "patches/image-size@1.2.1.patch";
        return JSON.stringify(metadata);
      }),
  ],
  [
    "hidden audit suppression configuration",
    ({ edit }) =>
      edit("package.json", (text) => {
        const metadata = JSON.parse(text);
        metadata.pnpm.auditConfig = { ignoreCves: ["CVE-2026-99999"] };
        return JSON.stringify(metadata);
      }),
  ],
  ...["  image-size@2.0.2:", "      image-size: 1.2.1", "      sizes: image-size@1.2.1"].map(
    (line) => [
      `the lockfile line "${line.trim()}"`,
      ({ edit }) =>
        edit("pnpm-lock.yaml", (text) => text.replace(/^snapshots:$/mu, `snapshots:\n${line}`)),
    ],
  ),
]) {
  test(`fails on ${name}, independently of the registry report`, (t) => {
    const data = fixture(t);
    mutate(data);
    assert.throws(() => verifyRetiredPackages({ repositoryRoot: data.root, dependencyRoots: [] }));
  });
}

test("fails when any workspace reaches it, in any section, nested or under another name", (t) => {
  const { root } = fixture(t);
  const found = { from: "image-size", version: "2.0.3", path: "/x" };
  for (const dependencyRoots of [
    mobile({ "image-size": found }),
    mobile({ expo: { dependencies: { metro: { dependencies: { "image-size": found } } } } }),
    mobile({ expo: { optionalDependencies: { "aliased-image": found } } }),
    [{ name: "@ai-job-apply/gateway", devDependencies: { "image-size": { version: "2.0.3" } } }],
    null,
    {},
    [null],
  ])
    assert.throws(() => verifyRetiredPackages({ repositoryRoot: root, dependencyRoots }));
});

test("accepts no advisory for it, however small, and no hidden count", () => {
  const vulnerabilities = { info: 0, low: 0, moderate: 0, high: 0, critical: 0 };
  assert.deepEqual(evaluateAuditReport({ advisories: {}, metadata: { vulnerabilities } }), {
    remediatedAdvisories: 0,
    registryOmittedAdvisories: 0,
  });
  for (const severity of ["low", "high"])
    for (const [cve, id] of [
      ["CVE-2025-71329", "GHSA-5p2g-fcmc-qvqq"],
      ["CVE-2025-71330", "GHSA-w3rx-r6r6-pgpr"],
    ])
      assert.throws(() =>
        evaluateAuditReport({
          advisories: {
            1: {
              cves: [cve],
              github_advisory_id: id,
              module_name: "image-size",
              severity,
              patched_versions: ">=2.0.3",
              findings: [{ version: "1.2.1", paths: ["frontend__mobile>expo>metro>image-size"] }],
            },
          },
          metadata: { vulnerabilities: { ...vulnerabilities, [severity]: 1 } },
        }),
      );
  for (const report of [
    { advisories: {}, metadata: { vulnerabilities: { ...vulnerabilities, high: 1 } } },
    { advisories: {}, metadata: { vulnerabilities }, error: "registry failure" },
    { advisories: {}, metadata: {} },
    {},
    [],
    null,
  ])
    assert.throws(() => evaluateAuditReport(report));
});

test("never accepts registry/tool errors, invalid JSON, timeouts, or unexpected exit codes", () => {
  assert.deepEqual(parseToolJson({ status: 0, stdout: "[]" }, [0]), []);
  for (const result of [
    { status: 2, stdout: "{}" },
    { status: null, signal: "SIGTERM", stdout: "{}" },
    { status: 0, error: new Error("timeout"), stdout: "{}" },
    { status: 0, stdout: "{invalid" },
    { status: 0, stdout: '{"error":"registry unavailable"}' },
    { status: 1, stdout: '{"message":"registry unavailable"}' },
  ]) {
    assert.throws(() => parseToolJson(result, [0, 1]));
  }
});

test("the central CLI verifies remediation before audit and retains the high-severity gate", () => {
  const source = readFileSync(new URL("../audit-dependencies.mjs", import.meta.url), "utf8");
  assert.ok(source.indexOf("verifyRetiredPackages({") < source.indexOf('["audit",'));
  assert.match(source, /"--audit-level", "high"/u);
  assert.doesNotMatch(source, /ignore-unfixable|ignoreCves|ignoreGhsas|exceptionExpiry|Date\.now/u);
});
