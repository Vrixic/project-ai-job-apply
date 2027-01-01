import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { fieldName, inFormOrder } from "../lib/field-names";

const { fields } = JSON.parse(
  await readFile(
    new URL("../../../data/taxonomies/application-fields.v1.json", import.meta.url),
    "utf8",
  ),
) as { fields: { key: string }[] };

describe("the names of the approved answers", () => {
  it("gives every known answer a plain name of its own", () => {
    const names = fields.map(({ key }) => fieldName(key));
    for (const name of names) expect(name).not.toMatch(/[._]|^$/u);
    expect(new Set(names).size).toBe(names.length);
  });

  it("names jobs, schools and answers it does not know", () => {
    expect(fieldName("history.work.2.start_date")).toBe("Job 2: start date");
    expect(fieldName("history.education.1.field")).toBe("School 1: field");
    expect(fieldName("custom.shift_work")).toBe("Shift work");
  });

  it("lists them in the order a form asks them, and leaves none out", () => {
    const keys = [
      "custom.shift_work",
      "authorization.us_authorized",
      "history.work.10.title",
      "history.work.2.company",
      "history.work.2.title",
      "contact.email",
      "identity.legal_name.last",
      "identity.legal_name.first",
    ];
    expect(inFormOrder(keys.map((fieldKey) => ({ fieldKey }))).map((one) => one.fieldKey)).toEqual([
      "identity.legal_name.first",
      "identity.legal_name.last",
      "contact.email",
      "history.work.2.title",
      "history.work.2.company",
      "history.work.10.title",
      "authorization.us_authorized",
      "custom.shift_work",
    ]);
  });
});
