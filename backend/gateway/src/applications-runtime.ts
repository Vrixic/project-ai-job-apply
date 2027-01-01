import { createHash } from "node:crypto";
import { coverLetterContext } from "@ai-job-apply/ai-sdk/context";
import { activeJobRevisionDigestInput } from "@ai-job-apply/api-contracts/job-revision-canonical";
import {
  type ApplicationChoiceAnswers,
  type ApplicationCoverLetters,
  type ApplicationJobGate,
  type ApplicationNarrativeAnswers,
  type ApplicationRecord,
  type ApplicationStoreOptions,
  type ApplicationsApi,
  ApplicationsService,
  ApplicationsUnavailableError,
  type ApplicationTemporaryMaterials,
  type ArtifactHashes,
  type CurrentBindings,
  type EducationHistoryEntry,
  FactBackedPacketSource,
  type FieldDefinition,
  HISTORY_DESCRIPTION_CHARACTERS,
  jobRevisionHash,
  type LiveBindingsSource,
  type MetricSink,
  PostgresApplicationStore,
  packetUploadedResumeId,
  packetUsesUploadedResume,
  type ResumeFileBody,
  type ResumePreviewBody,
  type ResumePreviewSource,
  type UploadedResumeSource,
  type VaultCurrentReference,
  type VaultReader,
  type WorkHistoryEntry,
} from "@ai-job-apply/applications-service";
import {
  RESUME_TAILORING_REQUEST_KIND,
  type ResumeTailoringResult,
} from "@ai-job-apply/documents-service";
import type { GraphFact, TemporaryMaterialReference } from "@ai-job-apply/domain";
import { validateTemporaryMaterialReference } from "@ai-job-apply/domain/temporary-material";
import type { JobCatalogReader } from "@ai-job-apply/jobs-service";
import type postgres from "postgres";
import type { ResumeTailoringClient } from "./resume-tailoring-client.js";

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value : undefined;

/**
 * The candidate's saved work history and education from their Profile entries, in their own
 * order, for packets (ADR-063 amendment 2026-12-14). Entries without a company and title, or a
 * school, are skipped.
 */
/**
 * A saved job's bullet points as one role description, one "- " line each, in the saved order.
 * Only whole bullet points are taken, up to the packet's limit.
 */
export function roleDescription(bullets: unknown): string | undefined {
  if (!Array.isArray(bullets)) return undefined;
  const lines: string[] = [];
  let length = 0;
  for (const bullet of bullets) {
    const found = text(bullet);
    if (!found) continue;
    const line = `- ${found}`;
    const next = length + (lines.length ? 1 : 0) + line.length;
    if (next > HISTORY_DESCRIPTION_CHARACTERS) break;
    lines.push(line);
    length = next;
  }
  return lines.length ? lines.join("\n") : undefined;
}

export async function profileHistory(
  listEntries: (
    userId: string,
    section: "workExperience" | "education",
  ) => Promise<readonly unknown[]>,
  userId: string,
): Promise<{ work: WorkHistoryEntry[]; education: EducationHistoryEntry[] }> {
  const [work, education] = await Promise.all([
    listEntries(userId, "workExperience"),
    listEntries(userId, "education"),
  ]);
  const record = (value: unknown) => (value ?? {}) as Record<string, unknown>;
  const optional = (key: string, value: unknown) => {
    const found = text(value);
    return found ? { [key]: found } : {};
  };
  return {
    work: work.flatMap((raw) => {
      const entry = record(raw);
      const id = text(entry.id);
      const company = text(entry.company);
      const title = text(entry.title);
      return id && company && title
        ? [
            {
              id,
              company,
              title,
              ...optional("location", entry.location),
              ...optional("startDate", entry.startDate),
              ...optional("endDate", entry.endDate),
              ...optional("description", roleDescription(entry.bullets)),
            },
          ]
        : [];
    }),
    education: education.flatMap((raw) => {
      const entry = record(raw);
      const id = text(entry.id);
      const school = text(entry.school);
      return id && school
        ? [
            {
              id,
              school,
              ...optional("degree", entry.degree),
              ...optional("fieldOfStudy", entry.fieldOfStudy),
              ...optional("startDate", entry.startDate),
              ...optional("endDate", entry.endDate),
            },
          ]
        : [];
    }),
  };
}

/** The owner APIs the Applications runtime reads through. It never touches another owner's tables. */
export interface ApplicationsRuntimeOptions {
  client: postgres.Sql;
  /** Default absent; private exact-key storage capabilities require separate release acceptance. */
  restrictedPackets?: ApplicationStoreOptions["restrictedPackets"];
  legacyReceipts?: ApplicationStoreOptions["legacyReceipts"];
  /** The candidate's saved Profile records as grounding evidence (ADR-052). */
  profile: {
    listGroundingFacts(userId: string): Promise<readonly GraphFact[]>;
    /** The saved work history and education, in the candidate's order (ADR-063, 2026-12-14). */
    listHistory?(userId: string): Promise<{
      work: readonly WorkHistoryEntry[];
      education: readonly EducationHistoryEntry[];
    }>;
    /** The saved Job preferences, for work-location answers (ADR-060). */
    getPreferences?(userId: string): Promise<{
      id: string;
      workModes: readonly string[];
      relocation?: boolean;
      noticePeriod?: string;
      availableStartDate?: string;
    } | null>;
  };
  /** Drafts short free-text answers (ADR-057). Absent: the route reports unavailable. */
  narrativeAnswers?: ApplicationNarrativeAnswers;
  /** Decides choice questions (ADR-061). Absent: the route reports unavailable. */
  choiceAnswers?: ApplicationChoiceAnswers;
  /** The Documents runtime; without it packets carry no resume and the preview is unavailable. */
  tailoring?: ResumeTailoringClient;
  /** The candidate's own uploaded resume, read from its Documents owner. Absent: fallback off. */
  uploadedResumes?: UploadedResumeSource;
  nativeResumePreparationEnabled?: () => boolean;
  /** Owned Documents context/read port only; no live provider is composed inside the Gateway. */
  coverLetters?: ApplicationCoverLetters;
  /** Owned memory availability only. No generation, persistence or refreshed reference. */
  temporaryMaterials?: ApplicationTemporaryMaterials;
  nativeMaterialDisposal?: Pick<ApplicationTemporaryMaterials, "discardApplication">;
  /** Default false. Enable only with compatible migrations and the owned dispatch/recovery runtime. */
  coverLetterPreparationEnabled?: boolean;
  nativeCoverLetterPreparationEnabled?: () => boolean;
  nativeReadAuthorizationsEnabled?: () => boolean;
  nativeMaterialLocations?: {
    resolve(reference: TemporaryMaterialReference, signal: AbortSignal): Promise<string | null>;
  };
  nativeResumeLocations?: {
    resolve(reference: TemporaryMaterialReference, signal: AbortSignal): Promise<string | null>;
  };
  catalog: Pick<JobCatalogReader, "resolveActiveJobSummaries" | "getActiveJob">;
  definitions: ReadonlyMap<string, FieldDefinition>;
  restrictedAnswers?: VaultReader;
  restrictedAnswerReuseEnabled?: boolean;
  clock?: () => Date;
  metrics?: MetricSink;
}

/** Field definitions from `data/taxonomies/application-fields.v1.json`. */
export function loadFieldDefinitions(taxonomy: {
  fields: FieldDefinition[];
}): ReadonlyMap<string, FieldDefinition> {
  return new Map(taxonomy.fields.map((field) => [field.key, field]));
}

/**
 * Wires the Applications API from Profile, Documents, and Jobs owner APIs. The job revision hashes
 * only fields that matter to an application (identity, company, title, locations, department) and
 * deliberately not verification/expiry timestamps, so a routine re-verification does not invalidate
 * an approval while a changed posting does. An inactive job hashes to a distinct revision, so a job
 * that disappears invalidates approval instead of being submitted against.
 */
export function createApplicationsRuntime(options: ApplicationsRuntimeOptions): ApplicationsApi {
  const clock = options.clock ?? (() => new Date());
  const store = new PostgresApplicationStore(options.client, clock, {
    definitions: options.definitions,
    ...(options.nativeResumePreparationEnabled
      ? { nativeResumePreparationEnabled: options.nativeResumePreparationEnabled }
      : {}),
    ...(options.restrictedPackets ? { restrictedPackets: options.restrictedPackets } : {}),
    ...(options.legacyReceipts ? { legacyReceipts: options.legacyReceipts } : {}),
    ...(options.restrictedAnswerReuseEnabled === true &&
    options.restrictedAnswers?.lockCurrentReferences
      ? {
          lockVaultReferences: options.restrictedAnswers.lockCurrentReferences.bind(
            options.restrictedAnswers,
          ),
        }
      : {}),
  });

  const nativeCoverLetterEnabled = options.nativeCoverLetterPreparationEnabled;
  const preparationContext: ApplicationCoverLetters["context"] = async ({
    ownerUserId,
    applicationId,
  }) => {
    if (!nativeCoverLetterEnabled?.()) throw new ApplicationsUnavailableError();
    return store.readPreparationContext(ownerUserId, applicationId, async (application) => {
      if (!nativeCoverLetterEnabled()) throw new ApplicationsUnavailableError();
      const at = new Date(clock().getTime());
      if (!Number.isFinite(at.getTime())) throw new ApplicationsUnavailableError();
      const job = await options.catalog.getActiveJob(application.canonicalJobId, at);
      if (
        job?.status !== "active" ||
        !Number.isFinite(job.expiresAt.getTime()) ||
        job.expiresAt.getTime() <= at.getTime()
      )
        throw new ApplicationsUnavailableError();
      const facts = await options.profile.listGroundingFacts(ownerUserId);
      const context = coverLetterContext({
        facts: facts.filter((fact) => fact.sensitivity !== "restricted"),
        now: at,
        job: { title: job.title, company: job.company.name, description: job.description },
      });
      const finishedAt = clock().getTime();
      if (
        !nativeCoverLetterEnabled() ||
        !Number.isFinite(finishedAt) ||
        finishedAt < at.getTime() ||
        finishedAt >= job.expiresAt.getTime()
      ) {
        throw new ApplicationsUnavailableError();
      }
      return context;
    });
  };

  async function jobRevision(jobId: string, at: Date): Promise<string> {
    const resolved = await options.catalog.resolveActiveJobSummaries([jobId], at);
    const item = resolved.items.find((candidate) => candidate.requestedJobId === jobId);
    if (!item) return jobRevisionHash({ id: jobId, active: false });
    const { job } = item;
    return createHash("sha256").update(activeJobRevisionDigestInput(job)).digest("hex");
  }

  /**
   * Asks the Documents runtime to tailor the owner's own resume to the job (ADR-031). A transport
   * failure is a 503, never a silent "no resume", so an approval is never invalidated or created
   * against a resume that was merely unreachable.
   */
  async function tailoringFor(
    ownerUserId: string,
    jobId: string,
    mode: "hash" | "preview",
  ): Promise<ResumeTailoringResult | undefined> {
    if (options.nativeResumePreparationEnabled?.() || !options.tailoring) return undefined;
    const job = await options.catalog.getActiveJob(jobId, clock());
    if (!job) return undefined;
    try {
      return await options.tailoring.tailor({
        kind: RESUME_TAILORING_REQUEST_KIND,
        mode,
        ownerUserId,
        job: { title: job.title.slice(0, 300), description: job.description.slice(0, 60_000) },
      });
    } catch {
      throw new ApplicationsUnavailableError();
    }
  }

  async function artifacts(ownerUserId: string, jobId: string): Promise<ArtifactHashes> {
    const result = await tailoringFor(ownerUserId, jobId, "hash");
    return result?.status === "ready" ? { resume: result.contentSha256 } : {};
  }

  const resumes: ResumePreviewSource = {
    async file({ ownerUserId, jobId, format }): Promise<ResumeFileBody | undefined> {
      if (options.nativeResumePreparationEnabled?.() || !options.tailoring) return undefined;
      const job = await options.catalog.getActiveJob(jobId, clock());
      if (!job) return undefined;
      let result: ResumeTailoringResult;
      try {
        result = await options.tailoring.tailor({
          kind: RESUME_TAILORING_REQUEST_KIND,
          mode: "artifact",
          ownerUserId,
          format,
          job: { title: job.title.slice(0, 300), description: job.description.slice(0, 60_000) },
        });
      } catch {
        throw new ApplicationsUnavailableError();
      }
      if (result.status !== "ready" || !result.artifact) return undefined;
      return {
        format: result.artifact.format,
        mediaType: result.artifact.mediaType,
        sha256: result.artifact.sha256,
        sizeBytes: result.artifact.sizeBytes,
        contentSha256: result.contentSha256,
        contentBase64: result.artifact.contentBase64,
        baseFileName: result.baseDocument.fileName,
      };
    },
    async preview({ ownerUserId, jobId }): Promise<ResumePreviewBody> {
      const result = await tailoringFor(ownerUserId, jobId, "preview");
      if (!result) return { status: "unavailable", unavailableReason: "service_unavailable" };
      if (result.status === "no_resume") return { status: "no_resume" };
      if (result.status === "unavailable") {
        return {
          status: "unavailable",
          unavailableReason:
            result.reason === "invalid_request" ? "service_unavailable" : result.reason,
        };
      }
      return {
        status: "ready",
        baseDocument: { id: result.baseDocument.id, fileName: result.baseDocument.fileName },
        tailoringVersion: result.tailoringVersion,
        contentSha256: result.contentSha256,
        matchedTerms: result.matchedTerms ?? [],
        sections: (result.sections ?? []).map((section) => ({
          kind: section.kind,
          ...(section.heading ? { heading: section.heading } : {}),
          entries: section.entries.map((entry) => ({
            lines: entry.lines,
            bullets: entry.bullets.map((bullet) => ({
              text: bullet.text,
              change: bullet.change,
              ...(bullet.matchedTerms ? { matchedTerms: bullet.matchedTerms } : {}),
            })),
          })),
        })),
      };
    },
  };

  const jobs: ApplicationJobGate = {
    async activeJob(jobId, at) {
      const resolved = await options.catalog.resolveActiveJobSummaries([jobId], at);
      const job = resolved.items.find((candidate) => candidate.requestedJobId === jobId)?.job;
      return job ? { title: job.title, company: job.company.name } : null;
    },
  };

  const bindings: LiveBindingsSource = {
    async resolve({ ownerUserId, application, formHash }): Promise<CurrentBindings> {
      const view = await store.getApplication(ownerUserId, application.id);
      const expectedMaterials = view.currentPacket?.temporaryMaterials ?? [];
      const temporaryMaterials: TemporaryMaterialReference[] = [];
      for (const reference of expectedMaterials) {
        const at = clock().getTime();
        if (!Number.isFinite(at) || at < reference.completedAtMs || at >= reference.expiresAtMs)
          continue;
        if (!options.temporaryMaterials) throw new ApplicationsUnavailableError();
        try {
          const live = await options.temporaryMaterials.current(
            ownerUserId,
            application.id,
            structuredClone(reference),
          );
          if (live !== null) {
            if (
              !validateTemporaryMaterialReference(live) ||
              live.ownerUserId !== ownerUserId ||
              live.applicationId !== application.id
            )
              throw new ApplicationsUnavailableError();
            temporaryMaterials.push(structuredClone(live));
          }
        } catch {
          throw new ApplicationsUnavailableError();
        }
      }
      const packetLetterHash = view.currentPacket?.artifactHashes.coverLetter;
      let coverLetterHash: string | undefined;
      if (expectedMaterials.some((reference) => reference.kind === "cover_letter")) {
        coverLetterHash = temporaryMaterials.find(
          (reference) => reference.kind === "cover_letter",
        )?.contentSha256;
      } else if (packetLetterHash) {
        if (!options.coverLetters) throw new ApplicationsUnavailableError();
        try {
          coverLetterHash = await options.coverLetters.binding(
            ownerUserId,
            application.id,
            packetLetterHash,
          );
        } catch {
          // An unreachable Documents/evidence owner is not proof the artifact changed.
          throw new ApplicationsUnavailableError();
        }
      }
      const vaultReferences: VaultCurrentReference[] = [];
      const selectedFields =
        view.currentPacket?.fields.filter((field) => field.vaultReference) ?? [];
      if (
        selectedFields.length &&
        (options.restrictedAnswerReuseEnabled !== true || !options.restrictedAnswers)
      ) {
        throw new ApplicationsUnavailableError();
      }
      for (const field of selectedFields) {
        const expected = field.vaultReference;
        if (!expected || !options.restrictedAnswers) throw new ApplicationsUnavailableError();
        try {
          const current = await options.restrictedAnswers.readCurrentReference(ownerUserId, {
            ...expected,
            fieldKey: field.fieldKey,
          });
          if (current) vaultReferences.push(current);
        } catch {
          throw new ApplicationsUnavailableError();
        }
      }
      let resume: string | undefined;
      if (expectedMaterials.some((reference) => reference.kind === "tailored_resume")) {
        resume = temporaryMaterials.find(
          (reference) => reference.kind === "tailored_resume",
        )?.contentSha256;
      } else if (packetUsesUploadedResume(view.currentPacket)) {
        // The candidate's own file, by the document the packet carries: current while that upload is
        // still theirs with the same bytes, whether or not it is their newest (ADR-076).
        const documentId = packetUploadedResumeId(view.currentPacket);
        if (!options.uploadedResumes || !documentId) throw new ApplicationsUnavailableError();
        try {
          resume = (await options.uploadedResumes.descriptor(ownerUserId, documentId))?.sha256;
        } catch {
          throw new ApplicationsUnavailableError();
        }
      } else {
        resume = (await artifacts(ownerUserId, application.canonicalJobId)).resume;
      }
      return {
        jobRevision: await jobRevision(application.canonicalJobId, clock()),
        formHash,
        ...(expectedMaterials.length ? { temporaryMaterials } : {}),
        ...(selectedFields.length ? { vaultReferences } : {}),
        ...(resume ? { resumeHash: resume } : {}),
        ...(coverLetterHash ? { coverLetterHash } : {}),
      };
    },
  };

  const packets = new FactBackedPacketSource({
    definitions: options.definitions,
    ...(options.restrictedAnswerReuseEnabled === true && options.restrictedAnswers
      ? { vault: options.restrictedAnswers }
      : {}),
    facts: async (ownerUserId) => [...(await options.profile.listGroundingFacts(ownerUserId))],
    ...(options.profile.listHistory
      ? {
          history: async (ownerUserId: string) =>
            (await options.profile.listHistory?.(ownerUserId)) ?? null,
        }
      : {}),
    ...(options.profile.getPreferences
      ? {
          workModes: async (ownerUserId: string) => {
            const saved = await options.profile.getPreferences?.(ownerUserId);
            return saved
              ? {
                  id: saved.id,
                  workModes: saved.workModes,
                  ...(saved.relocation === undefined ? {} : { relocation: saved.relocation }),
                  ...(saved.noticePeriod ? { noticePeriod: saved.noticePeriod } : {}),
                  ...(saved.availableStartDate
                    ? { availableStartDate: saved.availableStartDate }
                    : {}),
                }
              : null;
          },
        }
      : {}),
    jobRevision: (application: ApplicationRecord) =>
      jobRevision(application.canonicalJobId, clock()),
    artifacts: (ownerUserId, application) => artifacts(ownerUserId, application.canonicalJobId),
    ...(options.uploadedResumes
      ? { uploadedResume: options.uploadedResumes.descriptor.bind(options.uploadedResumes) }
      : {}),
    clock,
  });

  return new ApplicationsService({
    store,
    restrictedPackets: store,
    ...(nativeCoverLetterEnabled
      ? {
          preparationContext,
          preparations: {
            replayPreparation: store.replayPreparation.bind(store),
            getPreparation: store.getPreparation.bind(store),
            queuePreparation: (command) => {
              if (!nativeCoverLetterEnabled()) throw new ApplicationsUnavailableError();
              return store.queuePreparation(command);
            },
          },
        }
      : options.coverLetterPreparationEnabled === true
        ? { preparations: store }
        : {}),
    packets,
    bindings,
    jobs,
    resumes,
    ...(options.uploadedResumes ? { uploadedResumes: options.uploadedResumes } : {}),
    ...(options.coverLetters ? { coverLetters: options.coverLetters } : {}),
    ...(options.narrativeAnswers ? { narrativeAnswers: options.narrativeAnswers } : {}),
    ...(options.choiceAnswers ? { choiceAnswers: options.choiceAnswers } : {}),
    ...(options.temporaryMaterials || options.nativeMaterialDisposal
      ? {
          temporaryMaterials: {
            // Read withdrawal must not withdraw cleanup for already-admitted work.
            // A disposal-only composition has no material availability authority.
            current: async () => {
              throw new ApplicationsUnavailableError();
            },
            ...options.temporaryMaterials,
            ...options.nativeMaterialDisposal,
          },
        }
      : {}),
    ...(options.nativeReadAuthorizationsEnabled
      ? { nativeReadAuthorizationsEnabled: options.nativeReadAuthorizationsEnabled }
      : {}),
    ...(options.nativeMaterialLocations
      ? { nativeMaterialLocations: options.nativeMaterialLocations }
      : {}),
    ...(options.nativeResumeLocations
      ? { nativeResumeLocations: options.nativeResumeLocations }
      : {}),
    ...(options.metrics ? { metrics: options.metrics } : {}),
    clock,
  });
}
