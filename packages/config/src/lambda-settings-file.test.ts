import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  applyLambdaSettingsFile,
  LAMBDA_SETTINGS_FILE_PATH,
  LambdaSettingsFileError,
} from "./lambda-settings-file.js";

function file(value: unknown): { bytes: Uint8Array; pin: string } {
  const bytes = new TextEncoder().encode(typeof value === "string" ? value : JSON.stringify(value));
  return { bytes, pin: createHash("sha256").update(bytes).digest("hex") };
}

function reader(bytes: Uint8Array) {
  return (path: string) => {
    expect(path).toBe(LAMBDA_SETTINGS_FILE_PATH);
    return bytes;
  };
}

describe("applyLambdaSettingsFile", () => {
  it("reads nothing when the environment does not pin a file", () => {
    const environment: NodeJS.ProcessEnv = { OIDC_ISSUER: "https://identity.example.test/" };
    const applied = applyLambdaSettingsFile(environment, () => {
      throw new Error("must not be read");
    });
    expect(applied).toEqual([]);
    expect(environment).toEqual({ OIDC_ISSUER: "https://identity.example.test/" });
  });

  it("adds the pinned settings and can be called again", () => {
    const { bytes, pin } = file({ D2_TRUST_REVIEWER_ASSIGNMENTS_JSON: "[]", LIST: '["a"]' });
    const environment: NodeJS.ProcessEnv = { SETTINGS_FILE_SHA256: pin, INLINE: "kept" };
    expect(applyLambdaSettingsFile(environment, reader(bytes))).toEqual([
      "D2_TRUST_REVIEWER_ASSIGNMENTS_JSON",
      "LIST",
    ]);
    expect(environment).toEqual({
      SETTINGS_FILE_SHA256: pin,
      INLINE: "kept",
      D2_TRUST_REVIEWER_ASSIGNMENTS_JSON: "[]",
      LIST: '["a"]',
    });
    expect(applyLambdaSettingsFile(environment, reader(bytes))).toHaveLength(2);
  });

  it("refuses a pinned file that is missing", () => {
    const environment: NodeJS.ProcessEnv = { SETTINGS_FILE_SHA256: file({}).pin };
    expect(() =>
      applyLambdaSettingsFile(environment, () => {
        throw new Error("ENOENT");
      }),
    ).toThrow(LambdaSettingsFileError);
  });

  it("refuses a file that differs from its pin and adds nothing", () => {
    const expected = file({ A: "1" });
    const other = file({ A: "2" });
    const environment: NodeJS.ProcessEnv = { SETTINGS_FILE_SHA256: expected.pin };
    expect(() => applyLambdaSettingsFile(environment, reader(other.bytes))).toThrow(
      "does not match its pin",
    );
    expect(environment.A).toBeUndefined();
  });

  it("refuses a malformed pin", () => {
    const { bytes } = file({ A: "1" });
    expect(() => applyLambdaSettingsFile({ SETTINGS_FILE_SHA256: "ABC" }, reader(bytes))).toThrow(
      "not a SHA-256 digest",
    );
  });

  it.each([
    ["not JSON", "{"],
    ["an array", "[]"],
    ["a non-string value", '{"A":1}'],
    ["a nested value", '{"A":{"b":"c"}}'],
    ["a lower-case name", '{"path":"x"}'],
    ["the pin itself", `{"SETTINGS_FILE_SHA256":"${"0".repeat(64)}"}`],
  ])("refuses a file that is %s", (_name, text) => {
    const { bytes, pin } = file(text);
    const environment: NodeJS.ProcessEnv = { SETTINGS_FILE_SHA256: pin };
    expect(() => applyLambdaSettingsFile(environment, reader(bytes))).toThrow(
      LambdaSettingsFileError,
    );
    expect(Object.keys(environment)).toEqual(["SETTINGS_FILE_SHA256"]);
  });

  it("refuses to contradict an inline setting, without echoing either value", () => {
    const { bytes, pin } = file({ B: "from-file", A: "file-secret" });
    const environment: NodeJS.ProcessEnv = { SETTINGS_FILE_SHA256: pin, A: "inline-secret" };
    let message = "";
    try {
      applyLambdaSettingsFile(environment, reader(bytes));
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("contradicts the inline setting A");
    expect(message).not.toContain("secret");
    expect(environment.B).toBeUndefined();
  });
});
