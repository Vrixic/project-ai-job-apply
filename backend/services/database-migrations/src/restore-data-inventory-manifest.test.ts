import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { resolveRestoreDataManifest } from "./restore-data-inventory-manifest.js";
import { loadCurrentRestoreManifest, loadPackagedRestoreManifest } from "./restore-verifier.js";

const source = loadCurrentRestoreManifest();
// The compressed carrier is exercised with the smallest version the package holds, so these tests
// do not depend on how large the current manifest has grown.
const archive = new URL("../restore-manifests/", import.meta.url);
const smallest = readdirSync(archive)
  .map((name) => ({ name, size: readFileSync(new URL(name, archive)).byteLength }))
  .sort((left, right) => left.size - right.size || left.name.localeCompare(right.name))[0];
const sample = loadPackagedRestoreManifest(smallest?.name.replace(".json", "") ?? "");
if (!sample) throw new Error("no packaged manifest");
const json = JSON.stringify(sample.manifest);
const hash = createHash("sha256").update(json).digest("hex");
// One ECS container override holds 8,192 characters (the AWS limit), and migration checksums do not
// compress, so a whole manifest stopped fitting beside the rest of an override. The package now
// carries every manifest version that was ever current, named by the hash of its bytes, and an
// override names a version by that hash. The compressed carrier remains for a manifest the package
// does not hold, while such a manifest still fits.
const terraform = readFileSync(
  new URL("../../../../infrastructure/terraform/modules/platform/main.tf", import.meta.url),
  "utf8",
);
const containerName = /^\s+name\s+=\s+"(database-migration)"$/mu.exec(terraform)?.[1] ?? "";
const largestHost =
  "ai-job-apply-development-restore-20261112180334.abcdefghijkl.us-east-2.rds.amazonaws.com";
const compressed = gzipSync(json, { level: 9 }).toString("base64");
describe("explicit restore data snapshot contract", () => {
  it("defaults only when both override inputs are absent", () => {
    expect(resolveRestoreDataManifest({})).toEqual(source);
  });
  it("requires exact checksum-bound structural bytes", () => {
    expect(
      resolveRestoreDataManifest({
        RESTORE_DATA_MANIFEST_GZIP_BASE64: compressed,
        RESTORE_DATA_MANIFEST_SHA256: hash,
      }),
    ).toEqual({ manifest: sample.manifest, sha256: hash });
  });
  it("carries the current manifest under its own hash, so an override names it in 64 characters", () => {
    expect(resolveRestoreDataManifest({ RESTORE_DATA_MANIFEST_SHA256: source.sha256 })).toEqual(
      source,
    );
    const override = JSON.stringify({
      containerOverrides: [
        {
          name: containerName,
          command: ["node", "runner/dist/src/restore-data-inventory-cli.js"],
          environment: [
            { name: "RESTORE_DATA_MANIFEST_SHA256", value: source.sha256 },
            { name: "RESTORE_HOST", value: largestHost },
          ],
        },
      ],
    });
    expect(containerName).toBe("database-migration");
    // The carrier no longer grows with the schema: it stays far inside the 8,192-character limit.
    expect(override.length).toBeLessThanOrEqual(1_024);
  });
  it("keeps every packaged version under the hash of its exact bytes, and ships the directory", () => {
    const directory = new URL("../restore-manifests/", import.meta.url);
    const names = readdirSync(directory).sort();
    expect(names.length).toBeGreaterThanOrEqual(47);
    expect(names).toContain(`${source.sha256}.json`);
    for (const name of names) {
      const sha256 = /^([a-f0-9]{64})\.json$/u.exec(name)?.[1] ?? "";
      const bytes = readFileSync(new URL(name, directory));
      expect(createHash("sha256").update(bytes).digest("hex"), name).toBe(sha256);
      expect(loadPackagedRestoreManifest(sha256)?.sha256, name).toBe(sha256);
    }
    const packageJson = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    ) as { files: string[] };
    expect(packageJson.files).toContain("restore-manifests");
    // Every archived version is read and parsed; the release gate runs four suites at once.
  }, 60_000);
  it("refuses a hash the package does not carry, or one that is not a hash", () => {
    for (const value of ["a".repeat(64), "../restore-manifest.v1", source.sha256.toUpperCase(), ""])
      expect(() => resolveRestoreDataManifest({ RESTORE_DATA_MANIFEST_SHA256: value })).toThrow(
        "Restore data manifest input is invalid",
      );
    expect(loadPackagedRestoreManifest("a".repeat(64))).toBeUndefined();
  });
  it("keeps the compressed carrier for a manifest small enough to fit it", () => {
    expect(compressed.length).toBeLessThanOrEqual(7_700);
  });
  it("rejects compressed expansion beyond the structural byte budget", () => {
    const oversized = "x".repeat(65_537);
    expect(() =>
      resolveRestoreDataManifest({
        RESTORE_DATA_MANIFEST_GZIP_BASE64: gzipSync(oversized).toString("base64"),
        RESTORE_DATA_MANIFEST_SHA256: createHash("sha256").update(oversized).digest("hex"),
      }),
    ).toThrow("Restore data manifest input is invalid");
  });
  it.each(["!!!!", "eA==", "H4sIAAAAAAAA", `${compressed}=`])(
    "rejects malformed gzip/base64",
    (value) => {
      expect(() =>
        resolveRestoreDataManifest({
          RESTORE_DATA_MANIFEST_GZIP_BASE64: value,
          RESTORE_DATA_MANIFEST_SHA256: hash,
        }),
      ).toThrow("Restore data manifest input is invalid");
    },
  );
  it.each([
    { RESTORE_DATA_MANIFEST_GZIP_BASE64: compressed },
    { RESTORE_DATA_MANIFEST_SHA256: hash },
    { RESTORE_DATA_MANIFEST_GZIP_BASE64: "", RESTORE_DATA_MANIFEST_SHA256: "" },
    { RESTORE_DATA_MANIFEST_GZIP_BASE64: compressed, RESTORE_DATA_MANIFEST_SHA256: "a".repeat(64) },
    { RESTORE_DATA_MANIFEST_GZIP_BASE64: `${compressed}\n`, RESTORE_DATA_MANIFEST_SHA256: hash },
    { RESTORE_DATA_MANIFEST_GZIP_BASE64: "x".repeat(65_537), RESTORE_DATA_MANIFEST_SHA256: hash },
  ])("rejects incomplete, oversized or mismatched input", (environment) => {
    expect(() => resolveRestoreDataManifest(environment)).toThrow(
      "Restore data manifest input is invalid",
    );
  });
  it.each(["candidate-secret", '{"candidate":"candidate-secret"}', "null", "[]"])(
    "redacts malformed checksum-bound content",
    (value) => {
      expect(() =>
        resolveRestoreDataManifest({
          RESTORE_DATA_MANIFEST_GZIP_BASE64: gzipSync(value).toString("base64"),
          RESTORE_DATA_MANIFEST_SHA256: createHash("sha256").update(value).digest("hex"),
        }),
      ).toThrow(new Error("Restore data manifest input is invalid"));
    },
  );
});
