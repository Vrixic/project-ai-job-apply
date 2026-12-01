/**
 * The original page cannot be edited in place (an unsupported structure, or an edit that would have
 * to move text onto another page). The caller draws the resume the other way instead. The code is a
 * fixed word: it never carries any resume text.
 */
export type OriginalEditReason =
  | "CONTENT_TOO_LARGE"
  | "CONTENT_MALFORMED"
  | "ENCRYPTED"
  | "ROTATED_OR_OFFSET_PAGE"
  | "PAGE_COUNT"
  | "UNSUPPORTED_CONTENT_FILTER"
  | "TEXT_IN_FORM_OR_PATTERN"
  | "UNSUPPORTED_TEXT_STATE"
  | "TEXT_NOT_MATCHED"
  | "LINE_NOT_FOUND"
  | "AMBIGUOUS_GRAPHIC"
  | "MOVES_BETWEEN_PAGES"
  | "MOVES_BETWEEN_ZONES"
  | "STATE_DIFFERS"
  | "UNSAFE_OBJECT"
  | "RESOURCE_UNSUPPORTED"
  | "OUTPUT_TOO_LARGE"
  | "REWRITE_UNFIT";

export class OriginalEditUnsupported extends Error {
  constructor(readonly reasonCode: OriginalEditReason) {
    super("The original resume page cannot be edited in place");
    this.name = "OriginalEditUnsupported";
  }
}

/**
 * New wording for these blocks cannot be put on the original page (it needs more lines than the bullet
 * had, a letter no usable font has, or text the page writes together with other lines). The caller
 * takes those wordings back, so the bullets keep the candidate's own words, and edits again.
 */
export class RewriteUnfit extends OriginalEditUnsupported {
  constructor(readonly nodeIds: readonly string[]) {
    super("REWRITE_UNFIT");
    this.name = "RewriteUnfit";
  }
}
