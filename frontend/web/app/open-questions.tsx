"use client";

import type { Application } from "@ai-job-apply/api-contracts";
import { type ReactNode, type Ref, useState } from "react";
import { applicationFieldDefinition, applicationFieldLabel } from "../lib/application-field-labels";
import { restrictedAnswerField } from "../lib/restricted-answer-fields";

type PacketField = NonNullable<Application["currentPacket"]>["fields"][number];
export type QuestionAnswers = Record<string, string | number | boolean>;

/** The id of an open question's answer control, so focus can move to it. */
export function openQuestionInputId(prefix: string, index: number): string {
  return `${prefix}-q${index}`;
}

type QuestionKind = "boolean" | "choice" | "integer" | "decimal" | "date" | "line" | "written";

/**
 * The answer control for a question's value type. The server keeps an answer only when it has the
 * field's exact type, so a number is sent as a number and a date as YYYY-MM-DD (what a date input
 * gives). An answer of the wrong type would leave the question open with no word of why. Yes and No
 * are offered only where they are the only two answers; a question with its own list keeps that list.
 */
function questionKind(fieldKey: string): QuestionKind {
  const known = applicationFieldDefinition(fieldKey);
  const restricted = restrictedAnswerField(fieldKey);
  if (restricted?.options) return "choice";
  if (known?.valueType === "boolean" || restricted?.valueType === "boolean") return "boolean";
  const valueType = known?.valueType;
  if (valueType === "integer" || valueType === "decimal" || valueType === "date") return valueType;
  // Written answers get room. A question we do not know may ask for anything, so it gets room too.
  return valueType === "text" || !known ? "written" : "line";
}

const isFile = (fieldKey: string) => applicationFieldDefinition(fieldKey)?.valueType === "file";

/** The typed answer, or nothing while the draft is not yet a value of the question's type. */
function answerFor(fieldKey: string, draft: string): string | number | boolean | undefined {
  const text = draft.trim();
  if (!text || isFile(fieldKey)) return undefined;
  const kind = questionKind(fieldKey);
  if (kind === "boolean") return text === "true" ? true : text === "false" ? false : undefined;
  if (kind === "integer" || kind === "decimal") {
    const number = Number(text);
    if (!Number.isFinite(number) || (kind === "integer" && !Number.isInteger(number)))
      return undefined;
    return number;
  }
  if (kind === "date") return /^\d{4}-\d{2}-\d{2}$/u.test(text) ? text : undefined;
  return text;
}

function missingCopy(fieldKey: string, draft: string): string {
  const kind = questionKind(fieldKey);
  if (kind === "integer" && draft.trim()) return "Enter a whole number.";
  if (kind === "decimal" && draft.trim()) return "Enter a number.";
  return kind === "boolean" || kind === "choice" ? "Choose an answer." : "Answer this to go on.";
}

/**
 * The answers only the candidate can give, asked once, with one button that saves them together and
 * applies. What is typed belongs to the caller, so it is still there after leaving and coming back.
 */
export function OpenQuestions({
  fields,
  idPrefix,
  headingRef,
  disabled,
  canSubmit = true,
  submitLabel = "Save and apply",
  drafts,
  onDraftsChange,
  onSubmit,
  children,
}: {
  fields: readonly PacketField[];
  idPrefix: string;
  headingRef?: Ref<HTMLHeadingElement>;
  disabled: boolean;
  /** False while something other than these answers stands in the way; the caller says what. */
  canSubmit?: boolean;
  submitLabel?: string;
  drafts: Readonly<Record<string, string>>;
  onDraftsChange(next: Readonly<Record<string, string>>): void;
  /** Called only with an answer for every question. */
  onSubmit(answers: QuestionAnswers): void;
  /** What the button does, shown under it. */
  children?: ReactNode;
}) {
  const [asked, setAsked] = useState(false);
  const answers = fields.map(
    (field) => [field.fieldKey, answerFor(field.fieldKey, drafts[field.fieldKey] ?? "")] as const,
  );
  const headingId = `${idPrefix}-heading`;
  const change = (fieldKey: string, next: string) =>
    onDraftsChange({ ...drafts, [fieldKey]: next });

  function submit() {
    const firstMissing = answers.findIndex(([, answer]) => answer === undefined);
    if (firstMissing >= 0) {
      setAsked(true);
      document.getElementById(openQuestionInputId(idPrefix, firstMissing))?.focus();
      return;
    }
    onSubmit(
      Object.fromEntries(
        answers.flatMap(([fieldKey, answer]) =>
          answer === undefined ? [] : [[fieldKey, answer] as const],
        ),
      ),
    );
  }

  return (
    <section aria-labelledby={headingId} className="open-questions">
      <h4 id={headingId} ref={headingRef} tabIndex={-1}>
        {fields.length === 1
          ? "1 question before you apply"
          : `${fields.length} questions before you apply`}
      </h4>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <fieldset disabled={disabled} aria-labelledby={headingId}>
          <ol>
            {fields.map((field, index) => {
              const { fieldKey } = field;
              const inputId = openQuestionInputId(idPrefix, index);
              const label = applicationFieldLabel(fieldKey);
              const value = drafts[fieldKey] ?? "";
              if (isFile(fieldKey))
                return (
                  <li key={fieldKey}>
                    <p id={inputId} tabIndex={-1}>
                      <strong>{label}</strong>: this is a file. Add it with the resume and cover
                      letter choices above.
                    </p>
                  </li>
                );
              const kind = questionKind(fieldKey);
              const missing = asked && answers[index]?.[1] === undefined;
              const errorId = `${inputId}-error`;
              const described = missing
                ? { "aria-invalid": true as const, "aria-describedby": errorId }
                : {};
              const error = missing ? (
                <p id={errorId} className="question-error">
                  {missingCopy(fieldKey, value)}
                </p>
              ) : null;
              if (kind === "boolean")
                return (
                  <li key={fieldKey}>
                    <fieldset
                      className="yes-no"
                      {...(missing ? { "aria-describedby": errorId } : {})}
                    >
                      <legend>{label}</legend>
                      {(["true", "false"] as const).map((option) => (
                        <label key={option}>
                          <input
                            {...(option === "true" ? { id: inputId } : {})}
                            type="radio"
                            name={inputId}
                            value={option}
                            checked={value === option}
                            onChange={() => change(fieldKey, option)}
                          />
                          {option === "true" ? "Yes" : "No"}
                        </label>
                      ))}
                    </fieldset>
                    {error}
                  </li>
                );
              const shared = {
                id: inputId,
                value,
                ...described,
                onChange: (event: { target: { value: string } }) =>
                  change(fieldKey, event.target.value),
              };
              return (
                <li key={fieldKey}>
                  <label htmlFor={inputId}>{label}</label>
                  {kind === "choice" ? (
                    <select {...shared}>
                      <option value="">Choose your answer</option>
                      {restrictedAnswerField(fieldKey)?.options?.map((option) => (
                        <option key={option} value={option}>
                          {option}
                        </option>
                      ))}
                    </select>
                  ) : kind === "written" ? (
                    <textarea {...shared} rows={4} />
                  ) : (
                    <input
                      {...shared}
                      autoComplete="off"
                      {...(kind === "date"
                        ? { type: "date" }
                        : kind === "integer" || kind === "decimal"
                          ? {
                              type: "number",
                              inputMode: kind === "integer" ? ("numeric" as const) : "decimal",
                              step: kind === "integer" ? 1 : "any",
                            }
                          : {})}
                    />
                  )}
                  {error}
                </li>
              );
            })}
          </ol>
          <button type="submit" className="apply-main" disabled={!canSubmit}>
            {submitLabel}
          </button>
        </fieldset>
      </form>
      {children}
    </section>
  );
}
