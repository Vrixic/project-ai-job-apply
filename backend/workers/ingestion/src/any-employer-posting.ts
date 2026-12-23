import { AshbyJobBoardAdapter } from "./ashby.js";
import type { SourceJobObservation, SourceRegistration } from "./contract.js";
import { GreenhouseJobBoardAdapter } from "./greenhouse.js";
import { LeverPostingsAdapter } from "./lever.js";
import { SourceRegistry } from "./registry.js";

export const ANY_EMPLOYER_SOURCE_POLICY_VERSION = "any-employer-posting-v1";

/** Greenhouse names the employer itself. Without that name the listing has none, and is refused. */
const UNNAMED_EMPLOYER = "Unknown";

export interface AnyEmployerPosting {
  provider: "greenhouse" | "lever" | "ashby";
  /** The board part of the shared address, exactly as written there. */
  board: string;
  hostname: string;
  sourceUrl: string;
  /** What the shared page called the employer. Lever and Ashby do not publish a name. */
  pageCompanyName?: string;
}

function words(value: string): string {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase("en-US")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** The v1 page reader can fall back to the label of the employer's logo. */
export function pageEmployerName(value: string | undefined): string | undefined {
  const name = value
    ?.normalize("NFC")
    .trim()
    .replace(/\s+(?:company\s+)?logo$/iu, "")
    .trim();
  return name || undefined;
}

const LEGAL_SUFFIX = /\s+(?:inc|llc|ltd|limited|corp|corporation|gmbh|plc|co)$/u;
/** What employers add to their own name in a board address, as in `acme-careers` or `acmehq`. */
const BOARD_SUFFIX =
  /^(?:inc|llc|ltd|corp|gmbh|co|hq|io|ai|app|labs|tech|careers|jobs|hiring|team)$/u;

/**
 * Lever and Ashby publish no employer name, so the shared page's name must be borne out by what
 * the provider does publish: the board's own address, or the official posting speaking as that
 * employer. A passing mention is not enough, or a posting that names a customer or competitor
 * could be published under that company's name.
 */
export function employerNameIsBorneOut(
  board: string,
  observation: Pick<SourceJobObservation, "companyName" | "description">,
): boolean {
  const name = words(observation.companyName).replace(LEGAL_SUFFIX, "");
  const compactName = name.replaceAll(" ", "");
  const compactBoard = words(board).replaceAll(" ", "");
  if (compactName.length < 2) return false;
  if (compactName === compactBoard) return true;
  if (
    compactBoard.startsWith(compactName) &&
    BOARD_SUFFIX.test(compactBoard.slice(compactName.length))
  )
    return true;
  // "Acme Robotics" on the board `acme`: the address is the leading whole words of the name.
  const nameWords = name.split(" ");
  if (
    compactBoard.length >= 4 &&
    nameWords.some((_, index) => nameWords.slice(0, index).join("") === compactBoard)
  )
    return true;
  const text = ` ${words(observation.description)} `;
  return [`about ${name}`, `join ${name}`, `at ${name} we`, `${name} is`].some((phrase) =>
    text.includes(` ${phrase} `),
  );
}

/**
 * One enabled source for one posting on a provider's own public API. The host is fixed by the
 * adapter; only the board, already matched against the provider's address pattern, varies.
 */
export function anyEmployerRegistration(
  posting: AnyEmployerPosting,
  fetch?: typeof globalThis.fetch,
): Readonly<SourceRegistration> {
  const sourceId = `${posting.provider}-any-employer`;
  const shared = { sourceId, ...(fetch ? { fetch } : {}) };
  const companyName = posting.pageCompanyName ?? UNNAMED_EMPLOYER;
  const adapter =
    posting.provider === "greenhouse"
      ? new GreenhouseJobBoardAdapter({
          ...shared,
          boardToken: posting.board,
          companyName: UNNAMED_EMPLOYER,
          postingUrl: posting.sourceUrl,
        })
      : posting.provider === "lever"
        ? new LeverPostingsAdapter({
            ...shared,
            site: posting.board,
            region: posting.hostname === "jobs.eu.lever.co" ? "eu" : "global",
            companyName,
            singlePosting: true,
          })
        : new AshbyJobBoardAdapter({
            ...shared,
            jobBoardName: posting.board,
            companyName,
            singlePosting: true,
          });
  return new SourceRegistry(
    [{ sourceId, provider: posting.provider, provenance: "permitted_api", enabled: true, adapter }],
    () => true,
    { providerActivationAllowed: true },
  ).requireEnabled(sourceId);
}
