import { createHash } from "node:crypto";

/** A one-way key of the signed-in account, so a choice kept in this browser is only ever theirs. */
export function setupAccountKey(subject: string): string {
  return createHash("sha256").update(`applydash/setup/v1\0${subject}`).digest("hex").slice(0, 32);
}
