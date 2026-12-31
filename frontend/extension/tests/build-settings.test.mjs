import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  applicationExecutionForBuild,
  applicationExecutionHostPermissions,
  applicationExecutionProvidersForBuild,
  applicationHandoffOriginForBuild,
  applicationImplementationHash,
  assertStoreContributionMode,
  capabilityPolicyPublicKeysForBuild,
  developmentContributionProvidersForBuild,
  parseDevelopmentContributions,
  workdayFixtureAuthorizationForBuild,
} from "../build-settings.mjs";

describe("separate application execution build boundary", () => {
  it("defaults off and cannot reuse an absent manual handoff origin", () => {
    expect(applicationExecutionForBuild({}, {}, "")).toBe(false);
    expect(
      applicationExecutionForBuild(
        { EXTENSION_APPLICATION_EXECUTION_ENABLED: "false" },
        {},
        "https://candidate.example",
      ),
    ).toBe(false);
    expect(() =>
      applicationExecutionForBuild({ EXTENSION_APPLICATION_EXECUTION_ENABLED: "true" }, {}, ""),
    ).toThrow();
    expect(
      applicationExecutionForBuild(
        {},
        { EXTENSION_APPLICATION_EXECUTION_ENABLED: "true" },
        "https://candidate.example",
      ),
    ).toBe(true);
  });
  it.each(["", "TRUE", "enabled", true])("rejects invalid execution opt-in %j", (value) => {
    expect(() =>
      applicationExecutionForBuild(
        { EXTENSION_APPLICATION_EXECUTION_ENABLED: value },
        {},
        "https://candidate.example",
      ),
    ).toThrow();
  });
  it("rejects store execution even when the other source masks enablement", () => {
    const enabled = {
      EXTENSION_APPLICATION_EXECUTION_ENABLED: "true",
      EXTENSION_APPLICATION_HANDOFF_ENABLED: "true",
      EXTENSION_APPLICATION_HANDOFF_WEB_ORIGIN: "https://candidate.example",
    };
    expect(() =>
      assertStoreContributionMode({ EXTENSION_APPLICATION_EXECUTION_ENABLED: "false" }, enabled),
    ).toThrow("unpacked-only");
    expect(() => assertStoreContributionMode(enabled, {})).toThrow("unpacked-only");
  });
});

describe("manual application handoff build boundary", () => {
  const enabled = {
    EXTENSION_APPLICATION_HANDOFF_ENABLED: "true",
    EXTENSION_APPLICATION_HANDOFF_WEB_ORIGIN: "https://candidate.example",
  };
  it("defaults off and requires an exact explicit HTTPS origin", () => {
    expect(applicationHandoffOriginForBuild({}, {})).toBe("");
    expect(applicationHandoffOriginForBuild(enabled, {})).toBe("https://candidate.example");
    expect(applicationHandoffOriginForBuild({}, enabled)).toBe("https://candidate.example");
    for (const origin of [
      "http://candidate.example",
      "https://user@candidate.example",
      "https://candidate.example/jobs",
      "https://candidate.example?x=1",
      "https://candidate.example#x",
      "",
    ]) {
      expect(() =>
        applicationHandoffOriginForBuild(
          { ...enabled, EXTENSION_APPLICATION_HANDOFF_WEB_ORIGIN: origin },
          {},
        ),
      ).toThrow();
    }
    for (const value of ["", "TRUE", "enabled", true]) {
      expect(() =>
        applicationHandoffOriginForBuild(
          { ...enabled, EXTENSION_APPLICATION_HANDOFF_ENABLED: value },
          {},
        ),
      ).toThrow();
    }
  });
  it("rejects store packaging even when the other source overrides enabled configuration", () => {
    const disabled = { EXTENSION_APPLICATION_HANDOFF_ENABLED: "false" };
    for (const [environment, file] of [
      [enabled, {}],
      [{}, enabled],
      [disabled, enabled],
      [enabled, disabled],
    ]) {
      expect(() => assertStoreContributionMode(environment, file)).toThrow("unpacked-only");
    }
  });
});

describe("development contribution build and store boundary", () => {
  it("retains Greenhouse by default only in explicit development mode", () => {
    expect(developmentContributionProvidersForBuild({}, {}, true)).toEqual(["greenhouse"]);
    expect(developmentContributionProvidersForBuild({}, {}, false)).toEqual([]);
    expect(Object.isFrozen(developmentContributionProvidersForBuild({}, {}, true))).toBe(true);
  });
  it.each([
    [],
    ["greenhouse"],
    ["lever"],
    ["ashby"],
    ["greenhouse", "lever", "ashby"],
    ["ashby", "greenhouse", "lever", "other", "workday"],
  ])("parses and freezes exact opt-in selection %j from either source", (...providers) => {
    const configured = {
      EXTENSION_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON: JSON.stringify(providers),
    };
    for (const [environment, file] of [
      [configured, {}],
      [{}, configured],
    ]) {
      const parsed = developmentContributionProvidersForBuild(environment, file, true);
      expect(parsed).toEqual([...providers].sort());
      expect(Object.isFrozen(parsed)).toBe(true);
    }
  });
  it("allows an explicit empty process selection to deny all despite local configuration", () => {
    expect(
      developmentContributionProvidersForBuild(
        { EXTENSION_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON: "[]" },
        { EXTENSION_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON: '["greenhouse"]' },
        true,
      ),
    ).toEqual([]);
  });
  it.each([
    "",
    " ",
    "null",
    "{}",
    '"greenhouse"',
    '["lever","lever"]',
    '["unknown"]',
    '["Greenhouse"]',
    '[" lever"]',
    '["lever",false]',
    '["lever",null]',
    "[1]",
    '["__proto__"]',
    '["greenhouse","lever","ashby","greenhouse"]',
    "[",
    "[]".padEnd(129),
  ])("rejects malformed explicit provider selection %s", (value) => {
    for (const [environment, file] of [
      [{ EXTENSION_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON: value }, {}],
      [{}, { EXTENSION_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON: value }],
    ]) {
      expect(() => developmentContributionProvidersForBuild(environment, file, true)).toThrow(
        "must be a JSON array",
      );
    }
  });
  it("rejects any configured provider selection outside development and during store packaging", () => {
    for (const value of ["[]", '["greenhouse"]', '["lever"]', '["ashby"]', "", "malformed"]) {
      const configured = { EXTENSION_DEVELOPMENT_CONTRIBUTION_PROVIDERS_JSON: value };
      for (const [environment, file] of [
        [configured, {}],
        [{}, configured],
      ]) {
        expect(() => developmentContributionProvidersForBuild(environment, file, false)).toThrow(
          "require explicit unpacked development mode",
        );
        expect(() => assertStoreContributionMode(environment, file)).toThrow(
          "require explicit unpacked development mode",
        );
      }
    }
  });
  it("does not access or parse retired signing keys in development, even when malformed", () => {
    const inaccessible = Object.defineProperty({}, "EXTENSION_CAPABILITY_POLICY_PUBLIC_KEYS_JSON", {
      get() {
        throw new Error("Retired keys must not be accessed");
      },
    });
    expect(capabilityPolicyPublicKeysForBuild(inaccessible, inaccessible, true)).toEqual({});
    for (const value of ["{malformed", "retired-placeholder", "[1]", "null", "", " "]) {
      expect(
        capabilityPolicyPublicKeysForBuild(
          { EXTENSION_CAPABILITY_POLICY_PUBLIC_KEYS_JSON: value },
          {},
          true,
        ),
      ).toEqual({});
      expect(
        capabilityPolicyPublicKeysForBuild(
          {},
          { EXTENSION_CAPABILITY_POLICY_PUBLIC_KEYS_JSON: value },
          true,
        ),
      ).toEqual({});
    }
  });
  it("preserves key parsing and fail-closed malformed-key behavior for default signed builds", () => {
    const keys = { "synthetic-key-v1": "A".repeat(48) };
    expect(
      capabilityPolicyPublicKeysForBuild(
        { EXTENSION_CAPABILITY_POLICY_PUBLIC_KEYS_JSON: JSON.stringify(keys) },
        {},
        false,
      ),
    ).toEqual(keys);
    expect(
      capabilityPolicyPublicKeysForBuild(
        {},
        { EXTENSION_CAPABILITY_POLICY_PUBLIC_KEYS_JSON: JSON.stringify(keys) },
        false,
      ),
    ).toEqual(keys);
    expect(
      capabilityPolicyPublicKeysForBuild(
        { EXTENSION_CAPABILITY_POLICY_PUBLIC_KEYS_JSON: "{malformed" },
        {},
        false,
      ),
    ).toEqual({});
    expect(capabilityPolicyPublicKeysForBuild({}, {}, false)).toEqual({});
  });
  it("defaults to signed mode and accepts only exact string booleans", () => {
    expect(parseDevelopmentContributions(undefined)).toBe(false);
    expect(parseDevelopmentContributions("false")).toBe(false);
    expect(parseDevelopmentContributions("true")).toBe(true);
    for (const invalid of ["", "TRUE", "False", "1", "yes", " true ", true, false, null]) {
      expect(() => parseDevelopmentContributions(invalid)).toThrow("must be exactly true or false");
    }
  });
  it("refuses store packaging with active development config from either source, even if overridden", () => {
    const enabled = { EXTENSION_DEVELOPMENT_CONTRIBUTIONS: "true" };
    const disabled = { EXTENSION_DEVELOPMENT_CONTRIBUTIONS: "false" };
    for (const [environment, file] of [
      [enabled, {}],
      [{}, enabled],
      [disabled, enabled],
      [enabled, disabled],
    ]) {
      expect(() => assertStoreContributionMode(environment, file)).toThrow("unpacked-only");
    }
    expect(() => assertStoreContributionMode({}, {})).not.toThrow();
    expect(() => assertStoreContributionMode(disabled, disabled)).not.toThrow();
    expect(() =>
      assertStoreContributionMode({ EXTENSION_DEVELOPMENT_CONTRIBUTIONS: "yes" }, {}),
    ).toThrow();
  });
});

describe("execution host permissions (ADR-045 amendment 2026-11-06)", () => {
  it("is empty unless a provider is switched on", () => {
    expect(applicationExecutionHostPermissions([])).toEqual([]);
  });
  it("lists exactly the sites of the switched-on providers, over HTTPS, with no wildcard host", () => {
    expect(applicationExecutionHostPermissions(["greenhouse"])).toEqual([
      "https://boards.greenhouse.io/*",
      "https://job-boards.greenhouse.io/*",
    ]);
    expect(applicationExecutionHostPermissions(["ashby"])).toEqual(["https://jobs.ashbyhq.com/*"]);
    expect(applicationExecutionHostPermissions(["greenhouse", "ashby"])).toHaveLength(3);
  });
  it("never produces a broad pattern, and ignores a name it does not know", () => {
    for (const pattern of applicationExecutionHostPermissions(["greenhouse", "ashby", "lever"])) {
      expect(pattern).toMatch(/^https:\/\/[a-z.-]+\/\*$/u);
      expect(pattern).not.toContain("*.");
    }
    expect(applicationExecutionHostPermissions(["lever"])).toEqual(["https://jobs.lever.co/*"]);
    expect(applicationExecutionHostPermissions(["icims"])).toEqual([]);
    // The general filler works where the icon was clicked, and nowhere else (ADR-071).
    expect(applicationExecutionHostPermissions(["website"])).toEqual([]);
  });
  it("names Workday's one candidate-site domain, the only pattern with a subdomain wildcard (ADR-063)", () => {
    expect(applicationExecutionHostPermissions(["workday"])).toEqual([
      "https://*.myworkdayjobs.com/*",
    ]);
    const all = applicationExecutionHostPermissions(["greenhouse", "ashby", "lever", "workday"]);
    expect(all.filter((pattern) => pattern.includes("*."))).toEqual([
      "https://*.myworkdayjobs.com/*",
    ]);
  });
});

describe("execution provider selection (ADR-053)", () => {
  it("defaults to no provider and needs the execution build to name one", () => {
    expect(applicationExecutionProvidersForBuild({}, {}, false)).toEqual([]);
    expect(applicationExecutionProvidersForBuild({}, {}, true)).toEqual([]);
    expect(() =>
      applicationExecutionProvidersForBuild(
        { EXTENSION_APPLICATION_EXECUTION_PROVIDERS_JSON: '["ashby"]' },
        {},
        false,
      ),
    ).toThrow();
    expect(
      applicationExecutionProvidersForBuild(
        { EXTENSION_APPLICATION_EXECUTION_PROVIDERS_JSON: '["greenhouse","ashby"]' },
        {},
        true,
      ),
    ).toEqual(["greenhouse", "ashby"]);
    expect(
      applicationExecutionProvidersForBuild(
        {},
        { EXTENSION_APPLICATION_EXECUTION_PROVIDERS_JSON: '["ashby"]' },
        true,
      ),
    ).toEqual(["ashby"]);
  });
  it("accepts the general filler by name, beside the others (ADR-071)", () => {
    const all = ["greenhouse", "ashby", "lever", "workday", "website"];
    expect(
      applicationExecutionProvidersForBuild(
        { EXTENSION_APPLICATION_EXECUTION_PROVIDERS_JSON: JSON.stringify(all) },
        {},
        true,
      ),
    ).toEqual(all);
  });
  it("accepts workday by name, and its authorization record only with it (ADR-063)", () => {
    const providers = applicationExecutionProvidersForBuild(
      { EXTENSION_APPLICATION_EXECUTION_PROVIDERS_JSON: '["workday"]' },
      {},
      true,
    );
    expect(providers).toEqual(["workday"]);
    expect(workdayFixtureAuthorizationForBuild({}, {}, providers)).toBeUndefined();
    const id = "d4-012-owner-authorization-20261201";
    for (const [environment, file] of [
      [{ EXTENSION_WORKDAY_FIXTURE_AUTHORIZATION_ID: id }, {}],
      [{}, { EXTENSION_WORKDAY_FIXTURE_AUTHORIZATION_ID: id }],
    ])
      expect(workdayFixtureAuthorizationForBuild(environment, file, providers)).toBe(id);
    // Not without workday named, and never a value that is not a plain record id.
    expect(() =>
      workdayFixtureAuthorizationForBuild({ EXTENSION_WORKDAY_FIXTURE_AUTHORIZATION_ID: id }, {}, [
        "lever",
      ]),
    ).toThrow();
    for (const value of ["", "short", "Has Spaces And Capitals", "x".repeat(101)])
      expect(() =>
        workdayFixtureAuthorizationForBuild(
          { EXTENSION_WORKDAY_FIXTURE_AUTHORIZATION_ID: value },
          {},
          providers,
        ),
      ).toThrow();
  });
  it.each(['["icims"]', '["ashby","ashby"]', '"ashby"', "ashby", "[1]", "{}", ""])(
    "rejects the selection %j",
    (value) => {
      expect(() =>
        applicationExecutionProvidersForBuild(
          { EXTENSION_APPLICATION_EXECUTION_PROVIDERS_JSON: value },
          {},
          true,
        ),
      ).toThrow();
    },
  );
  it("derives a stable implementation hash from the provider source", async () => {
    const root = fileURLToPath(new URL("../", import.meta.url));
    const first = await applicationImplementationHash(root);
    expect(first).toMatch(/^[a-f0-9]{64}$/u);
    expect(await applicationImplementationHash(root)).toBe(first);
  });
});
