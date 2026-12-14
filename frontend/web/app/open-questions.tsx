"use client";

import type { Application } from "@ai-job-apply/api-contracts";
import { useState } from "react";
import { applicationFieldDefinition, applicationFieldLabel } from "../lib/application-field-labels";
import { restrictedAnswerField } from "../lib/restricted-answer-fields";

type PacketField = NonNullable<Application["currentPacket"]>["fields"][number];

/** The id of an open question's answer control, so the Apply card can move focus to it. */
export function openQuestionInputId(prefix: string, index: number): string {
  return `${prefix}-q${index}`;
}

function booleanQuestion(fieldKey: string): boolean {
  return (
    applicationFieldDefinition(fieldKey)?.valueType === "boolean" ||
    restrictedAnswerField(fieldKey)?.valueType === "boolean"
  );
}

/**
 * The answers only the candidate can give, listed by question in the Apply card so each can be
 * answered where it is counted. Every answer typed here is saved together in one update; Apply
 * enables by itself once none is left.
 */
export function OpenQuestions({
  fields,
  idPrefix,
  disabled,
  onSave,
}: {
  fields: readonly PacketField[];
  idPrefix: string;
  disabled: boolean;
  onSave(entries: Record<string, string | boolean>): Promise<void> | void;
}) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const filled = fields.filter((field) => drafts[field.fieldKey]?.trim());
  const headingId = `${idPrefix}-heading`;
  return (
    <section aria-labelledby={headingId} className="open-questions">
      <h4 id={headingId}>
        {fields.length === 1 ? "1 open question" : `${fields.length} open questions`}
      </h4>
      <p>Answer each one here. Apply turns on when none is left.</p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!filled.length) return;
          void onSave(
            Object.fromEntries(
              filled.map((field) => {
                const draft = (drafts[field.fieldKey] ?? "").trim();
                return [field.fieldKey, booleanQuestion(field.fieldKey) ? draft === "true" : draft];
              }),
            ),
          );
        }}
      >
        <fieldset disabled={disabled} aria-labelledby={headingId}>
          <ol>
            {fields.map((field, index) => {
              const inputId = openQuestionInputId(idPrefix, index);
              const label = applicationFieldLabel(field.fieldKey);
              const value = drafts[field.fieldKey] ?? "";
              const change = (next: string) =>
                setDrafts((current) => ({ ...current, [field.fieldKey]: next }));
              const file = applicationFieldDefinition(field.fieldKey)?.valueType === "file";
              return (
                <li key={field.fieldKey}>
                  {file ? (
                    <p id={inputId} tabIndex={-1}>
                      <strong>{label}</strong>: this is a file. Add it with the resume and cover
                      letter options above.
                    </p>
                  ) : (
                    <label htmlFor={inputId}>{label}</label>
                  )}
                  {file ? null : booleanQuestion(field.fieldKey) ? (
                    <select id={inputId} value={value} onChange={(e) => change(e.target.value)}>
                      <option value="">Choose your answer</option>
                      <option value="true">Yes</option>
                      <option value="false">No</option>
                    </select>
                  ) : (
                    <input
                      id={inputId}
                      value={value}
                      onChange={(e) => change(e.target.value)}
                      autoComplete="off"
                    />
                  )}
                </li>
              );
            })}
          </ol>
          <button type="submit" disabled={!filled.length}>
            {filled.length > 1 ? `Save ${filled.length} answers` : "Save answer"}
          </button>
        </fieldset>
      </form>
    </section>
  );
}
