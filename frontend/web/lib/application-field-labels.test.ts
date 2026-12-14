import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applicationFieldLabel } from "./application-field-labels";
import bundled from "./application-fields.v1.json" with { type: "json" };

describe("application field labels", () => {
  it("bundles the ontology unchanged from data/taxonomies", () => {
    const source = JSON.parse(
      readFileSync(
        new URL("../../../data/taxonomies/application-fields.v1.json", import.meta.url),
        "utf8",
      ),
    );
    expect(bundled).toEqual(source);
  });

  it("names a known field by its ontology label and an unknown one by its last part", () => {
    expect(applicationFieldLabel("identity.legal_name.first")).toBe("Legal first name");
    expect(applicationFieldLabel("custom.preferred_start-date")).toBe("Preferred start date");
  });
});
