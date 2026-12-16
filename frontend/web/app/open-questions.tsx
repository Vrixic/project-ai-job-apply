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
 * The answer control for a question's value type. The server keeps an answer only when it has the
 * field's exact type, so a number is sent as a number and a date as YYYY-MM-DD (what a date input
 * gives). An answer of the wrong type would leave the question open with no word of why.
 */
function questionKind(fieldKey: string): "boolean" | "integer" | "decimal" | "date" | "text" {
  if (booleanQuestion(fieldKey)) return "boolean";
  const valueType = applicationFieldDefinition(fieldKey)?.valueType;
  return valueType === "integer" || valueType === "decimal" || valueType === "date"
    ? valueType
    : "text";
}

/** The typed answer, or nothing while the draft is not yet a value of the question's type. */
function answerFor(fieldKey: string, draft: string): string | number | boolean | undefined {
  const text = draft.trim();
  if (!text) return undefined;
  const kind = questionKind(fieldKey);
  if (kind === "boolean") return text === "true";
  if (kind === "integer" || kind === "decimal") {
    const number = Number(text);
    if (!Number.isFinite(number) || (kind === "integer" && !Number.isInteger(number)))
      return undefined;
    return number;
  }
  if (kind === "date") return /^\d{4}-\d{2}-\d{2}$/u.test(text) ? text : undefined;
  return text;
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
  onSave(entries: Record<string, string | number | boolean>): Promise<void> | void;
}) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const answers = fields.flatMap((field) => {
    const answer = answerFor(field.fieldKey, drafts[field.fieldKey] ?? "");
    return answer === undefined ? [] : [[field.fieldKey, answer] as const];
  });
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
          if (!answers.length) return;
          void onSave(Object.fromEntries(answers));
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
              const kind = questionKind(field.fieldKey);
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
                  {file ? null : kind === "boolean" ? (
                    <select id={inputId} value={value} onChange={(e) => change(e.target.value)}>
                      <option value="">Choose your answer</option>
                      <option value="true">Yes</option>
                      <option value="false">No</option>
                    </select>
                  ) : (
                    <input
                      id={inputId}
                      {...(kind === "date"
                        ? { type: "date" }
                        : kind === "integer" || kind === "decimal"
                          ? {
                              type: "number",
                              inputMode: kind === "integer" ? "numeric" : "decimal",
                              step: kind === "integer" ? 1 : "any",
                            }
                          : {})}
                      value={value}
                      onChange={(e) => change(e.target.value)}
                      autoComplete="off"
                    />
                  )}
                </li>
              );
            })}
          </ol>
          <button type="submit" disabled={!answers.length}>
            {answers.length > 1 ? `Save ${answers.length} answers` : "Save answer"}
          </button>
        </fieldset>
      </form>
    </section>
  );
}
