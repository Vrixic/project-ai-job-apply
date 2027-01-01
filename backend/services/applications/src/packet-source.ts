import type { TemporaryMaterialReference } from "@ai-job-apply/domain";
import {
  FactGraph,
  factConfidence,
  type GraphFact,
  profileEntryReference,
} from "@ai-job-apply/domain";
import { canonicalHash } from "./canonical.js";
import type { ProposedField } from "./field-policy.js";
import { type FieldDefinition, isDirectActionField } from "./field-policy.js";
import type { ArtifactHashes } from "./packet.js";
import { PacketInvariantError } from "./packet.js";
import type { PacketPreparation, PacketPreparationSource, UserEntry } from "./service.js";
import { ApplicationsUnavailableError } from "./service.js";
import type { ApplicationRecord } from "./store.js";
import { StalePacketError } from "./store.js";
import {
  UPLOADED_RESUME_MAXIMUM_BYTES,
  UploadedResumeNotFoundError,
  type UploadedResumeSource,
  UploadedResumeTooLargeError,
} from "./uploaded-resume.js";
import {
  decodeVaultValue,
  type VaultReader,
  type VaultSelection,
  validVaultReference,
} from "./vault.js";

export type FactValueType = "string" | "date" | "integer" | "decimal" | "boolean" | "enum";

export interface FactFieldMapping {
  /** Profile fact kind, an exact match. */
  kind: string;
  /** Profile fact key, an exact match. */
  key: string;
  /** Application field the fact fills. */
  fieldKey: string;
  /** The field's value type; a fact whose value does not fit it is left for the candidate. */
  valueType: FactValueType;
}

const row = (
  kind: string,
  key: string,
  fieldKey: string,
  valueType: FactValueType = "string",
): FactFieldMapping => ({ kind, key, fieldKey, valueType });

/**
 * The only automatic mappings from confirmed Profile facts to application field keys, approved by the
 * owner (2026-09-19). Each is an exact fact kind and key: `identity` facts for name, contact, and links,
 * `employment`, `education`, and `preference` facts for the rest. Restricted answers (authorization,
 * disclosures, demographics, attestations, signatures), narrative questions, and documents are never
 * mapped here; they need the candidate, the answer vault, or a document artifact. Everything else
 * reaches a packet only when the candidate enters it.
 */
export const FACT_FIELD_MAP: ReadonlyArray<FactFieldMapping> = [
  row("identity", "legal_name.first", "identity.legal_name.first"),
  row("identity", "legal_name.middle", "identity.legal_name.middle"),
  row("identity", "legal_name.last", "identity.legal_name.last"),
  row("identity", "preferred_name", "identity.preferred_name"),
  row("identity", "pronouns", "identity.pronouns"),
  row("identity", "email", "contact.email"),
  row("identity", "phone", "contact.phone"),
  row("identity", "address.line1", "contact.address.line1"),
  row("identity", "address.city", "contact.address.city"),
  row("identity", "address.region", "contact.address.region"),
  row("identity", "address.postal_code", "contact.address.postal_code"),
  row("identity", "address.country", "contact.address.country"),
  row("identity", "linkedin", "links.linkedin"),
  row("identity", "portfolio", "links.portfolio"),
  row("identity", "github", "links.github"),
  row("identity", "website", "links.website"),
  row("identity", "x", "links.x"),
  row("employment", "current_company", "employment.current_company"),
  row("employment", "current_title", "employment.current_title"),
  row("employment", "start_date", "employment.start_date", "date"),
  row("employment", "end_date", "employment.end_date", "date"),
  row("employment", "years_experience", "employment.years_experience", "integer"),
  row("education", "school", "education.school"),
  row("education", "degree", "education.degree"),
  row("education", "field", "education.field"),
  row("education", "graduation_date", "education.graduation_date", "date"),
  row("preference", "notice_period", "job.notice_period"),
  row("preference", "available_start_date", "job.available_start_date", "date"),
  row("preference", "salary_expectation", "job.salary_expectation", "decimal"),
  row("preference", "relocation", "job.relocation", "boolean"),
  row("preference", "remote_preference", "job.remote_preference", "enum"),
];

const MAXIMUM_TEXT_CHARACTERS = 500;

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

/** True only when the fact's value has exactly the shape the field expects; arrays never fit. */
export function factValueFits(value: GraphFact["value"], valueType: FactValueType): boolean {
  switch (valueType) {
    case "string":
    case "enum":
      return (
        typeof value === "string" &&
        value.trim().length > 0 &&
        value.length <= MAXIMUM_TEXT_CHARACTERS
      );
    case "date":
      return typeof value === "string" && isCalendarDate(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value) && value >= 0;
    case "decimal":
      return typeof value === "number" && Number.isFinite(value) && value >= 0;
    case "boolean":
      return typeof value === "boolean";
  }
}

export type WorkMode = "remote" | "hybrid" | "on_site";
const WORK_MODES: ReadonlySet<string> = new Set<WorkMode>(["remote", "hybrid", "on_site"]);

/** The work modes the candidate saved on the Job preferences page (ADR-060). */
export interface WorkModePreference {
  /** The saved preference record; cited as the source of every derived answer. */
  id: string;
  workModes: readonly string[];
  /** Saved on the same page (ADR-062); absent until the candidate answers them. */
  relocation?: boolean;
  noticePeriod?: string;
  availableStartDate?: string;
}

/**
 * Answers the candidate saved on the Job preferences page about moving and starting (ADR-062):
 * relocation, notice period and earliest start date. Their field policy is `explicit_each_time`, so
 * each is shown for confirmation. A value that does not have the field's exact shape is left out.
 */
export function preferenceAnswerFields(preference: WorkModePreference): ProposedField[] {
  if (!uuidShape.test(preference.id)) return [];
  const answers: Array<readonly [string, string | boolean]> = [];
  if (typeof preference.relocation === "boolean")
    answers.push(["job.relocation", preference.relocation]);
  if (factValueFits(preference.noticePeriod ?? "", "string"))
    answers.push(["job.notice_period", (preference.noticePeriod as string).trim()]);
  if (factValueFits(preference.availableStartDate ?? "", "date"))
    answers.push(["job.available_start_date", preference.availableStartDate as string]);
  return answers.map(([fieldKey, value]) => ({
    fieldKey,
    value,
    origin: "confirmed_fact" as const,
    sourceFactIds: [preference.id],
    sourceConfirmed: true,
    confidence: 1,
  }));
}

/**
 * Yes/No answers to work-location questions, derived only from the work modes the candidate chose
 * (ADR-060). Remote asks for Remote; hybrid for Hybrid or On-site, since someone who accepts the
 * office full time accepts some office days; on-site for On-site. The field policy is
 * `explicit_each_time`, so every one is shown for the candidate's confirmation before it is used.
 * Locations and relocation are not read here: a location list does not say where the candidate lives
 * or whether they would move, so those questions stay the candidate's.
 */
export function workModeFields(preference: WorkModePreference): ProposedField[] {
  const known = preference.workModes.filter((mode) => WORK_MODES.has(mode));
  if (
    !uuidShape.test(preference.id) ||
    known.length === 0 ||
    known.length !== preference.workModes.length
  )
    return [];
  const modes = new Set(known);
  const answers: ReadonlyArray<readonly [string, boolean]> = [
    ["job.remote_willingness", modes.has("remote")],
    ["job.hybrid_willingness", modes.has("hybrid") || modes.has("on_site")],
    ["job.onsite_willingness", modes.has("on_site")],
  ];
  return answers.map(([fieldKey, value]) => ({
    fieldKey,
    value,
    origin: "confirmed_fact" as const,
    sourceFactIds: [preference.id],
    sourceConfirmed: true,
    confidence: 1,
  }));
}

const uuidShape = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** One saved job of the candidate's Profile work history, in their display order. */
export interface WorkHistoryEntry {
  id: string;
  company: string;
  title: string;
  location?: string;
  startDate?: string;
  endDate?: string;
  /** The job's saved bullet points, one per line, as a form's role description takes them. */
  description?: string;
}

/** One saved school of the candidate's Profile education, in their display order. */
export interface EducationHistoryEntry {
  id: string;
  school: string;
  degree?: string;
  fieldOfStudy?: string;
  startDate?: string;
  endDate?: string;
}

/** How many saved jobs and schools a packet carries; the taxonomy has a key for each. */
export const HISTORY_LIMITS = { work: 10, education: 5 } as const;

/** The longest role description a packet carries: whole bullet points up to this length. */
export const HISTORY_DESCRIPTION_CHARACTERS = 4_000;

/**
 * The candidate's saved work history and education as packet fields (ADR-063 amendment
 * 2026-12-14), one field per detail: `history.work.<n>.<detail>` and
 * `history.education.<n>.<detail>`, numbered from 1 in the candidate's own order. Each cites the
 * saved entry it came from; an empty detail is left out, never guessed.
 */
export function historyFields(history: {
  work: readonly WorkHistoryEntry[];
  education: readonly EducationHistoryEntry[];
}): ProposedField[] {
  const fields: ProposedField[] = [];
  const add = (
    fieldKey: string,
    value: string | undefined,
    entryId: string,
    maximum: number = MAXIMUM_TEXT_CHARACTERS,
  ) => {
    const text = value?.trim();
    if (!text || text.length > maximum) return;
    fields.push({
      fieldKey,
      value: text,
      origin: "confirmed_fact",
      sourceFactIds: [entryId],
      sourceConfirmed: true,
      confidence: 1,
    });
  };
  history.work.slice(0, HISTORY_LIMITS.work).forEach((entry, index) => {
    const key = `history.work.${index + 1}`;
    add(`${key}.title`, entry.title, entry.id);
    add(`${key}.company`, entry.company, entry.id);
    add(`${key}.location`, entry.location, entry.id);
    add(`${key}.start_date`, entry.startDate, entry.id);
    add(`${key}.end_date`, entry.endDate, entry.id);
    add(`${key}.description`, entry.description, entry.id, HISTORY_DESCRIPTION_CHARACTERS);
  });
  history.education.slice(0, HISTORY_LIMITS.education).forEach((entry, index) => {
    const key = `history.education.${index + 1}`;
    add(`${key}.school`, entry.school, entry.id);
    add(`${key}.degree`, entry.degree, entry.id);
    add(`${key}.field`, entry.fieldOfStudy, entry.id);
    add(`${key}.start_date`, entry.startDate, entry.id);
    add(`${key}.end_date`, entry.endDate, entry.id);
  });
  return fields;
}

export interface FactBackedPacketSourceDependencies {
  /** The owner's current Profile facts, read through the Profile owner API. */
  facts(ownerUserId: string): Promise<readonly GraphFact[]>;
  /** The owner's saved work history and education, in their display order. */
  history?(ownerUserId: string): Promise<{
    work: readonly WorkHistoryEntry[];
    education: readonly EducationHistoryEntry[];
  } | null>;
  /** The work modes saved on the owner's Job preferences page, with the record they came from. */
  workModes?(ownerUserId: string): Promise<WorkModePreference | null>;
  /** SHA-256 of the public job facts the packet is prepared against. */
  jobRevision(application: ApplicationRecord): Promise<string>;
  /** Hashes of the resume and cover-letter versions the candidate chose. */
  artifacts(ownerUserId: string, application: ApplicationRecord): Promise<ArtifactHashes>;
  /** The candidate's own current uploaded resume, for packets built with `resume: "uploaded"`. */
  uploadedResume?: UploadedResumeSource["descriptor"];
  temporaryMaterials?: (
    ownerUserId: string,
    application: ApplicationRecord,
  ) => Promise<readonly TemporaryMaterialReference[]>;
  vault?: VaultReader;
  definitions?: ReadonlyMap<string, FieldDefinition>;
  clock?: () => Date;
}

/** Stable revision of the job facts an approval depends on (title, company, location, URL, ...). */
export function jobRevisionHash(jobFacts: unknown): string {
  return canonicalHash({ schema: "job-revision.v1", job: jobFacts });
}

function scalar(value: GraphFact["value"]): string | number | boolean {
  return Array.isArray(value) ? value.join(", ") : (value as string | number | boolean);
}

/**
 * Builds packet proposals from confirmed facts only. A fact is usable only when it is confirmed,
 * available, and effective; when several usable facts compete for one field none is chosen, so
 * the candidate decides. Candidate entries always win and are marked as candidate supplied.
 */
export class FactBackedPacketSource implements PacketPreparationSource {
  private readonly clock: () => Date;

  constructor(private readonly dependencies: FactBackedPacketSourceDependencies) {
    this.clock = dependencies.clock ?? (() => new Date());
  }

  async prepare(input: {
    ownerUserId: string;
    application: ApplicationRecord;
    userEntries: readonly UserEntry[];
    vaultSelections?: readonly VaultSelection[];
    form: PacketPreparation["form"];
    resume?: "generate" | "uploaded";
    resumeDocumentId?: string;
  }): Promise<PacketPreparation> {
    input = structuredClone(input);
    if (input.resumeDocumentId !== undefined && input.resume !== "uploaded")
      throw new PacketInvariantError("A chosen resume needs the uploaded resume option");
    const selections = input.vaultSelections ?? [];
    if (
      selections.length > 20 ||
      new Set(selections.map((selection) => selection.fieldKey)).size !== selections.length
    ) {
      throw new PacketInvariantError("Invalid saved-answer selections");
    }
    for (const selection of selections) {
      const definition = this.dependencies.definitions?.get(selection.fieldKey);
      if (
        !input.form ||
        !validVaultReference({ ...selection, validUntilEpochMs: null }) ||
        !definition ||
        definition.sensitivity === "standard" ||
        isDirectActionField(selection.fieldKey) ||
        input.userEntries.some((entry) => entry.fieldKey === selection.fieldKey)
      ) {
        throw new PacketInvariantError("Invalid saved-answer selection");
      }
    }
    if (selections.length && !this.dependencies.vault) throw new ApplicationsUnavailableError();
    const graph = FactGraph.build(await this.dependencies.facts(input.ownerUserId), this.clock());
    const entered = new Set([
      ...input.userEntries.map((entry) => entry.fieldKey),
      ...selections.map((selection) => selection.fieldKey),
    ]);
    const fields: ProposedField[] = [];

    for (const mapping of FACT_FIELD_MAP) {
      if (entered.has(mapping.fieldKey)) continue;
      const candidates = graph.usable(mapping.kind, mapping.key);
      const [only] = candidates;
      if (candidates.length !== 1 || !only || !factValueFits(only.value, mapping.valueType))
        continue;
      fields.push({
        fieldKey: mapping.fieldKey,
        value: scalar(only.value),
        origin: "confirmed_fact",
        // A Profile-derived fact cites its saved record (ADR-052); other facts cite themselves.
        sourceFactIds: [profileEntryReference(only)?.entryId ?? only.id],
        sourceConfirmed: true,
        confidence: factConfidence(only),
      });
    }
    // Derived from the Job preferences page. A candidate entry or selected saved answer for the
    // same field wins, and a failed read only means the candidate answers these questions.
    let workMode: WorkModePreference | null = null;
    try {
      workMode = (await this.dependencies.workModes?.(input.ownerUserId)) ?? null;
    } catch {
      workMode = null;
    }
    for (const field of workMode
      ? [...workModeFields(workMode), ...preferenceAnswerFields(workMode)]
      : []) {
      if (!entered.has(field.fieldKey)) fields.push(field);
    }
    // Saved work history and education, for forms that ask for each job and school. A failed
    // read only means the candidate enters them on the employer's page.
    let history: Awaited<ReturnType<NonNullable<FactBackedPacketSourceDependencies["history"]>>> =
      null;
    try {
      history = (await this.dependencies.history?.(input.ownerUserId)) ?? null;
    } catch {
      history = null;
    }
    for (const field of history ? historyFields(history) : []) {
      if (!entered.has(field.fieldKey)) fields.push(field);
    }
    for (const selection of selections) {
      const vault = this.dependencies.vault;
      const definition = this.dependencies.definitions?.get(selection.fieldKey);
      if (!vault || !definition) throw new ApplicationsUnavailableError();
      let saved: Awaited<ReturnType<VaultReader["readSelectedValue"]>>;
      try {
        saved = await vault.readSelectedValue(input.ownerUserId, selection);
      } catch {
        throw new ApplicationsUnavailableError();
      }
      if (
        !saved ||
        saved.id !== selection.id ||
        saved.version !== selection.version ||
        saved.fieldKey !== selection.fieldKey ||
        saved.context !== selection.context
      ) {
        throw new StalePacketError(["vault_answer_changed"]);
      }
      const reference = {
        id: saved.id,
        version: saved.version,
        context: saved.context,
        questionHash: selection.questionHash,
        meaningConfirmed: true as const,
        validUntilEpochMs: saved.validUntilEpochMs,
      };
      const value = decodeVaultValue(definition, saved);
      const selectedAt = this.clock().getTime();
      if (
        !Number.isFinite(selectedAt) ||
        value === undefined ||
        !validVaultReference(reference) ||
        (reference.validUntilEpochMs !== null && selectedAt >= reference.validUntilEpochMs)
      ) {
        throw new PacketInvariantError("Unsupported saved answer");
      }
      fields.push({
        fieldKey: selection.fieldKey,
        value,
        origin: "answer_vault",
        sourceFactIds: [saved.id],
        sourceConfirmed: true,
        confidence: 1,
        vaultReference: reference,
      });
    }
    for (const entry of input.userEntries) {
      fields.push({
        fieldKey: entry.fieldKey,
        value: entry.value,
        origin: "user_entered",
        sourceFactIds: [],
        sourceConfirmed: true,
        confidence: 1,
      });
    }
    let artifactHashes: ArtifactHashes;
    if (input.resume === "uploaded") {
      // The candidate's own file, byte for byte. It is never tailored or generated, so nothing
      // temporary is bound and the hash is the digest of the original bytes.
      if (!this.dependencies.uploadedResume) throw new ApplicationsUnavailableError();
      let uploaded: Awaited<ReturnType<UploadedResumeSource["descriptor"]>>;
      try {
        uploaded = await (input.resumeDocumentId === undefined
          ? this.dependencies.uploadedResume(input.ownerUserId)
          : this.dependencies.uploadedResume(input.ownerUserId, input.resumeDocumentId));
      } catch {
        throw new ApplicationsUnavailableError();
      }
      // A chosen resume is that exact one or nothing: never the newest, never no resume at all.
      if (input.resumeDocumentId !== undefined && uploaded?.documentId !== input.resumeDocumentId)
        throw new UploadedResumeNotFoundError();
      if (uploaded && uploaded.sizeBytes > UPLOADED_RESUME_MAXIMUM_BYTES)
        throw new UploadedResumeTooLargeError();
      artifactHashes = uploaded ? { resume: uploaded.sha256 } : {};
      if (uploaded && !entered.has("documents.resume"))
        fields.push({
          fieldKey: "documents.resume",
          value: uploaded.sha256,
          origin: "confirmed_fact",
          sourceFactIds: [uploaded.documentId],
          sourceConfirmed: true,
          confidence: 1,
        });
    } else {
      artifactHashes = await this.dependencies.artifacts(input.ownerUserId, input.application);
    }
    return {
      jobRevision: await this.dependencies.jobRevision(input.application),
      form: input.form,
      fields,
      artifactHashes,
      ...(this.dependencies.temporaryMaterials
        ? {
            temporaryMaterials: await this.dependencies.temporaryMaterials(
              input.ownerUserId,
              input.application,
            ),
          }
        : {}),
    };
  }
}
