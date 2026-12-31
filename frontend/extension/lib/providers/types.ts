import type { extractGenericForm } from "@ai-job-apply/ats-sdk/extract";
import type { PacketValue } from "@ai-job-apply/ats-sdk/plan";
import type { AdapterRegistry } from "@ai-job-apply/ats-sdk/registry";

export type ApplicationProviderId = "greenhouse" | "ashby" | "lever" | "workday" | "website";

/** Structure-only view of one employer application page. Never holds entered values. */
export interface ApplicationInspection {
  identity: { tenant: string; jobId: string };
  form: ReturnType<typeof extractGenericForm>;
  structure: string;
  /** A changed URL, root, structure, challenge or control identity invalidates all handles. */
  resolve(ref: string): readonly Element[];
  dispose(): void;
}

/** Only reviewed adapter source supplies this profile. Page data never chooses selectors. */
export interface ExecutionProfile {
  variantId: string;
  adapterVersion: string;
  implementationSha256: string;
  submitSelector: string;
  /** Candidate nodes for the provider's confirmation message. */
  confirmationSelector: string;
  /** Case-insensitive pattern a candidate node's text must match, when the page has no reference. */
  confirmationText?: string;
  /** Only elements with no child elements count, so a wrapper's inherited text never matches. */
  confirmationLeafOnly?: boolean;
  /** Attribute holding the provider's reference; empty when the page shows none. */
  confirmationReferenceAttribute: string;
}

export interface FillAuthority {
  registry: AdapterRegistry;
  variantId: string;
  deadline: number;
  signal: AbortSignal;
  revalidateApproval(): Promise<void>;
  /** The furthest the deadline may be from now: the short lease unless a fill-only run has more. */
  maximumMs?: number;
  /** Submission composition must distinguish a stopped fill from candidate-only review. */
  throwOnFailure?: boolean;
  /** Names the field being filled, for a refusal message and live progress. Never any value. */
  onField?(fieldKey: string, ref: string): void;
  /** The field was written and checked. Never any value. */
  onFilled?(ref: string): void;
  /** The field was tried and is left to the candidate. Never any value. */
  onLeft?(ref: string): void;
  /** Scrolls the control about to be filled into view for the candidate. Moves the view only. */
  reveal?(control: Element): Promise<void>;
}

/**
 * One ATS provider's page knowledge (ADR-053). The executor owns every guard (dispatch, one-shot
 * click, deadlines, file binding); a provider only says what the page is and how to drive it.
 */
/** What may be chosen for one of the employer's own questions. */
export interface StepQuestion {
  answers: "one" | "several";
  options: readonly string[];
}

/** A file an employer page already lists beside its upload control. */
export interface ListedUpload {
  name: string;
  /** The page says it could not take this file. */
  failed: boolean;
  /** The list it stands in: files of the same upload share it. */
  list: Element | null;
  remove?: HTMLElement;
}

export interface ApplicationProvider {
  readonly id: ApplicationProviderId;
  /** Registry declaration id, e.g. `greenhouse-application-v1`. */
  readonly adapterId: string;
  /** Variant the extension selects when it arms an application page of this provider. */
  readonly variantId: string;
  /**
   * The extension fills and attaches but never presses this provider's submit control: pressing it
   * starts a challenge only the candidate may answer. Every run stops for the candidate to submit.
   */
  readonly candidateSubmits?: true;
  /** Exact supported host and path metadata only. This is not fixture acceptance. */
  identity(url: string): { tenant: string; jobId: string } | undefined;
  /** An interactive challenge or credential prompt. An invisible badge is not one (ADR-053). */
  challengePresent(document: Document): boolean;
  inspect(document: Document, expectedUrl: string): ApplicationInspection;
  fill(
    inspection: ApplicationInspection,
    packet: readonly PacketValue[],
    authority: FillAuthority,
  ): Promise<{
    filled: readonly string[];
    selected?: readonly string[];
    notes?: readonly string[];
    reviewRequired: boolean;
  }>;
  /**
   * Chooses one option of a choice question the candidate left unanswered (ADR-061). It acts only on
   * a question that is still unanswered, on an option equal to exactly one on the page, and says
   * whether the page now shows that option chosen. Absent: the provider's questions stay the
   * candidate's.
   */
  chooseOption?(
    inspection: ApplicationInspection,
    ref: string,
    option: string,
    authority: Pick<FillAuthority, "signal" | "deadline">,
  ): Promise<boolean>;
  /**
   * The option labels of a required single-choice question the candidate has not answered yet, for
   * a provider whose choice controls are not all radios (a native select, or a custom dropdown whose
   * options are not in the page until it opens). Reads only; never opens a control. Undefined: not
   * such a question. Absent: only unanswered radio questions are offered (ADR-061).
   */
  unansweredChoice?(
    inspection: ApplicationInspection,
    ref: string,
  ): Promise<readonly string[] | undefined>;
  /**
   * Whether `option` is now the one chosen option among these controls, for a provider whose
   * choices are buttons or radios rather than one `<select>`. Answers yes or no only. When absent
   * the executor verifies a choice by reading a single `<select>` element.
   */
  selectionWritten?(controls: readonly Element[], option: string): boolean;
  /** The one element that contains the application's controls and submit control. */
  root(document: Document): Element;
  /** The one submit control inside the root for the profile's selector. */
  submitControl(root: Element, profile: Readonly<ExecutionProfile>): HTMLElement;
  /** Whether every required control in the root currently satisfies the page's own validation. */
  rootValid(root: Element): boolean;
  /**
   * Whether the candidate has completed a control the extension may not fill. Answers only yes or
   * no (a required control must also be non-empty); the entered value is never kept or sent.
   */
  controlsSatisfied(controls: readonly Element[], required: boolean): boolean;
  /**
   * Whether the page shows an answer in these controls, for what the candidate is told. For a
   * provider whose `controlsSatisfied` cannot see a custom dropdown's choice and leaves it to the
   * page's own validation; when absent, `controlsSatisfied` says it.
   */
  answered?(controls: readonly Element[]): boolean;
  /**
   * A provider that confirms by moving the same document to another URL (client-side navigation)
   * says which one. Only honored after the one click; any other URL change stops the run.
   */
  isConfirmationUrl?(employerUrl: string, currentUrl: string): boolean;
  /**
   * A board that swaps its upload control for its own "attached" display once it accepts a file says
   * whether it now shows this file name. The replaced control is not looked up again.
   */
  attachmentAccepted?(root: Element, fileName: string): boolean;
  /**
   * An application that is several steps in one document (ADR-063). One run follows the steps: it
   * fills the step on screen and moves to the next one, up to the provider's last step, which it
   * never touches. Such a provider always has `candidateSubmits`, and `inspect` and `root` describe
   * the step on screen.
   */
  readonly steps?: {
    /**
     * The step on screen: a key that names it within the application, and whether the extension
     * fills it ("fill"), never fills it ("candidate"), or the run is over ("end"). Undefined while
     * the page shows no step.
     */
    current(document: Document):
      | {
          key: string;
          kind: "fill" | "candidate" | "end";
          /** A fixed short name for notes, lowercase letters and underscores. Never page text. */
          code?: string;
          /** The employer's own name for the step, shown to the candidate as text only. */
          name?: string;
          /** The step's place among the application's steps, from 0, and how many there are. */
          index?: number;
          total?: number;
        }
      | undefined;
    /**
     * Reads the step on screen for a run to start on it (ADR-063 amendment 2026-12-23). A step the
     * extension does not fill is read as one with no questions. Throws where no run may start: the
     * sign-in step and the last step. Absent: a run starts only where `inspect` reads the page.
     */
    start?(document: Document, expectedUrl: string): ApplicationInspection;
    /**
     * What stands between the step on screen and the next one (ADR-063 amendment 2026-12-11).
     * `open` counts the required questions that visibly have no answer. `names` are the employer's
     * words for those, and for questions the page says are wrong; `controls` holds the first control
     * of each, in the same order. `control` is the one
     * control that moves on, present only where pressing it can never submit. Undefined: a step
     * the run never moves on from (sign-in, the last step). Absent: the candidate moves between
     * steps.
     */
    advance?(document: Document):
      | {
          open: number;
          names?: readonly string[];
          controls?: readonly Element[];
          control?: HTMLElement;
        }
      | undefined;
    /**
     * Whether nothing on the page leads to another step, for a provider with no known last step
     * (ADR-071). The run ends once such a page is filled. Absent: it waits for the next one.
     */
    last?(document: Document): boolean;
    /** Whether the page shows that it did not accept the step, after `control` was pressed. */
    advanceRefused?(document: Document): boolean;
    /**
     * Fills the step's repeating sections (work history, education) from the approved packet,
     * after its own questions and uploads (ADR-063 amendment 2026-12-14). Each entry is reported
     * as it starts and ends, by the employer's own panel name; notes never carry a value.
     */
    history?(
      document: Document,
      packet: readonly PacketValue[],
      hooks: {
        current(): boolean;
        wait(ms: number): Promise<void>;
        revalidate(): Promise<void>;
        reveal?(control: Element): Promise<void>;
      },
      onEntry: (entry: {
        id: string;
        label: string;
        status: "filling" | "filled" | "left";
      }) => void,
    ): Promise<{ notes: readonly string[] }>;
    /**
     * Fills the candidate's approved name and today's date where one of the employer's own
     * questions asks for exactly that. Answers the refs that now hold it. Used on the pages of
     * `choices` only.
     */
    details?(
      inspection: ApplicationInspection,
      packet: readonly PacketValue[],
      hooks: {
        current(): boolean;
        wait(ms: number): Promise<void>;
        revalidate(): Promise<void>;
        reveal?(control: Element): Promise<void>;
      },
    ): Promise<readonly string[]>;
    /**
     * The step codes on which the run moves on by itself once the candidate has answered what was
     * left to them. On any other step it waits for them to move on.
     */
    readonly resumes?: readonly string[];
    /**
     * The employer's own questions, which AI may answer once the fill has left them
     * open (ADR-061). `pages` are the step codes this applies to; no other step is ever asked about.
     */
    readonly choices?: {
      readonly pages: readonly string[];
      /**
       * Pages of sensitive questions, which `inspect` refuses. Nothing on them is filled: an answer
       * is only proposed, from what the candidate saved on that topic, and chosen once they confirm
       * that one. This `inspect` reads such a page for that and nothing else.
       */
      readonly proposed?: {
        readonly pages: readonly string[];
        inspect(document: Document, expectedUrl: string): ApplicationInspection;
      };
      /** A required question that has no answer. May open and close its list to read it. */
      unanswered(
        inspection: ApplicationInspection,
        ref: string,
        hooks: { current(): boolean; wait(ms: number): Promise<void> },
      ): Promise<StepQuestion | undefined>;
      /**
       * Chooses one option of a question that holds nothing but this run's own answers to it
       * (`given`); whether the page shows it.
       */
      choose(
        inspection: ApplicationInspection,
        ref: string,
        option: string,
        given: readonly string[],
        hooks: { current(): boolean; wait(ms: number): Promise<void> },
      ): Promise<boolean>;
      /** The one answer a required single-choice question shows, whoever gave it. */
      answered(inspection: ApplicationInspection, ref: string): string | undefined;
    };
    /** Whether `currentUrl` is still a page of the application at `employerUrl`. */
    sameApplication(employerUrl: string, currentUrl: string): boolean;
    /**
     * The control the candidate would use for an upload input the page never shows. Its usability
     * is judged in place of the input's. Absent or undefined: the input itself.
     */
    uploadSurface?(control: Element): Element | undefined;
    /**
     * The files the step on screen already lists, such as those an earlier run attached: all of
     * them, or only those of one upload control. `remove` is the page's own delete button for it.
     */
    uploads?(document: Document, control?: Element): readonly ListedUpload[];
  };
  /**
   * How to tell that this provider accepted an application the candidate submitted themselves
   * (ADR-053 amendment 2026-12-23). It only reads the page. Anything short of the provider's own
   * accepted state (a validation error, a challenge, a changed page) is not accepted, and the
   * candidate records the outcome.
   */
  readonly submission: {
    /** Whether the address is a page of the same posting, where its form may be submitted. */
    samePosting(employerUrl: string, currentUrl: string): boolean;
    /** The controls that submit the application on the page as it is now. None: nothing submits. */
    submitControls(document: Document): readonly Element[];
    /** Whether the provider shows its accepted state for this posting at this address. */
    confirmationUrl(employerUrl: string, currentUrl: string): boolean;
    /** Whether the page shows the provider's accepted state, and no form any more. */
    accepted(document: Document): boolean;
  };
  profile(variantId: string, adapterVersion: string): Readonly<ExecutionProfile> | undefined;
}
