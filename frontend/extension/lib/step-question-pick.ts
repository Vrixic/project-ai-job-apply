/** A question the candidate picked in the panel, to be shown on the employer page. */
export interface StepQuestionPick {
  /** Its place in the list the panel shows; two questions may read the same. */
  index: number;
  /** The question as the panel shows it. */
  label: string;
}

/** The pick a message holds, or undefined. */
export function parseStepQuestionPick(
  value: Record<string, unknown>,
): StepQuestionPick | undefined {
  const { index, label } = value;
  return typeof index === "number" &&
    Number.isSafeInteger(index) &&
    index >= 0 &&
    index < 100 &&
    typeof label === "string" &&
    label.length > 0 &&
    label.length <= 300
    ? { index, label }
    : undefined;
}
