import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

/** Where the settings layer is extracted in the Lambda runtime (ADR-065). */
export const LAMBDA_SETTINGS_FILE_PATH = "/opt/settings/settings.json";
/** The environment setting that pins the file. Absent means every setting is inline. */
export const LAMBDA_SETTINGS_FILE_SHA256_VARIABLE = "SETTINGS_FILE_SHA256";

const settingName = /^[A-Z][A-Z0-9_]{0,127}$/u;
const sha256 = /^[0-9a-f]{64}$/u;

/** Raised when a pinned settings file cannot be trusted. Messages never contain setting values. */
export class LambdaSettingsFileError extends Error {
  override readonly name = "LambdaSettingsFileError";
}

/**
 * Adds the settings delivered in the settings file to the environment, before any configuration is
 * read. Structured settings that no longer fit a Lambda environment (about 4 KB) arrive in one JSON
 * file whose SHA-256 the function's environment pins.
 *
 * Without the pin nothing is read and nothing changes. With it the function fails closed: the file
 * must exist, match the pin exactly, be a flat object of strings, and must not contradict a setting
 * that is already present. Calling it again is harmless.
 */
export function applyLambdaSettingsFile(
  environment: NodeJS.ProcessEnv = process.env,
  read: (path: string) => Uint8Array = readFileSync,
): readonly string[] {
  const pin = environment[LAMBDA_SETTINGS_FILE_SHA256_VARIABLE];
  if (pin === undefined) return [];
  if (!sha256.test(pin)) {
    throw new LambdaSettingsFileError("The settings file pin is not a SHA-256 digest");
  }

  let bytes: Uint8Array;
  try {
    bytes = read(LAMBDA_SETTINGS_FILE_PATH);
  } catch {
    throw new LambdaSettingsFileError("The pinned settings file cannot be read");
  }
  if (createHash("sha256").update(bytes).digest("hex") !== pin) {
    throw new LambdaSettingsFileError("The settings file does not match its pin");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new LambdaSettingsFileError("The settings file is not valid JSON");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new LambdaSettingsFileError("The settings file must be one object");
  }

  const settings = Object.entries(parsed);
  for (const [name, value] of settings) {
    if (!settingName.test(name) || name === LAMBDA_SETTINGS_FILE_SHA256_VARIABLE) {
      throw new LambdaSettingsFileError("The settings file names a setting that is not allowed");
    }
    if (typeof value !== "string") {
      throw new LambdaSettingsFileError(`The settings file value of ${name} is not a string`);
    }
    const inline = environment[name];
    if (inline !== undefined && inline !== value) {
      throw new LambdaSettingsFileError(`The settings file contradicts the inline setting ${name}`);
    }
  }
  for (const [name, value] of settings) environment[name] = value as string;
  return settings.map(([name]) => name);
}
