import taxonomy from "./application-fields.v1.json" with { type: "json" };

export interface ApplicationFieldDefinition {
  key: string;
  label: string;
  valueType: string;
}

/**
 * The application field ontology bundled with the web app, for readable question labels.
 * `data/taxonomies/application-fields.v1.json` is the source of truth; a test fails if this copy
 * drifts from it.
 */
const DEFINITIONS: ReadonlyMap<string, ApplicationFieldDefinition> = new Map(
  (taxonomy.fields as ApplicationFieldDefinition[]).map((field) => [field.key, field]),
);

export function applicationFieldDefinition(
  fieldKey: string,
): ApplicationFieldDefinition | undefined {
  return DEFINITIONS.get(fieldKey);
}

/**
 * The question a packet field stands for, in words: the ontology label, or for a key the ontology
 * does not know, its last part with separators as spaces ("custom.start_date" is "Start date").
 */
export function applicationFieldLabel(fieldKey: string): string {
  const known = DEFINITIONS.get(fieldKey)?.label;
  if (known) return known;
  const words = (fieldKey.split(".").pop() ?? fieldKey).replace(/[_-]+/gu, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : fieldKey;
}
