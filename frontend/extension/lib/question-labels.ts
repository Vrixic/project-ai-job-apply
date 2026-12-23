const MAXIMUM_LABELS = 5;
const MAXIMUM_LENGTH = 120;

/**
 * The employer's wording of the first few questions still waiting for the candidate, made safe to
 * show: plain text on one line, no control, zero-width or direction-changing characters, bounded.
 * These are question labels from the page, never anything the candidate entered.
 */
export function questionLabels(labels: readonly string[]): string[] {
  return labels.slice(0, MAXIMUM_LABELS).map(questionLabel);
}

/** One label of {@link questionLabels}, made safe to show the same way. */
export function questionLabel(label: string): string {
  // Control and format characters (zero-width, direction marks) go; line and paragraph
  // separators are whitespace and collapse with the rest.
  const plain = label
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\s+/gu, " ")
    // The required-star some boards put inside the label.
    .replace(/\s*\*+$/u, "")
    .trim();
  if (!plain) return "(an unnamed question)";
  if ([...plain].length > MAXIMUM_LENGTH) {
    // A long legal text ends in what it actually asks: show that sentence when it fits.
    const asked = /(?:^|[.!:;?]\s+)([^.!?]{12,118}\?)[^?]*$/u.exec(plain)?.[1];
    if (asked) return asked;
  }
  const characters = [...plain];
  return characters.length > MAXIMUM_LENGTH
    ? `${characters.slice(0, MAXIMUM_LENGTH - 1).join("")}…`
    : plain;
}
