import { JobSkillsGateway, OpenAiJobSkillsProvider } from "@ai-job-apply/ai-sdk";
import {
  type JobSkillsPass,
  type PostgresJobSkillsStore,
  readJobSkills,
} from "@ai-job-apply/jobs-service";

/** Postings read in one scheduled run; the rest wait for the next one. */
const READINGS_PER_RUN = 10;

/**
 * Composition for skills read from postings (ADR-075). It runs after publication and shares only the
 * provider key with the AI review: its prompt, its switch and its failures are its own.
 */
export function createJobSkillsReading(options: {
  store: Pick<PostgresJobSkillsStore, "claim" | "settle">;
  readKey: () => Promise<string>;
  enabled: () => boolean;
  now: () => Date;
  fetch?: typeof fetch | undefined;
}): { run(mayContinue: () => boolean): Promise<JobSkillsPass> } {
  let key: string | undefined;
  const gateway = new JobSkillsGateway(
    new OpenAiJobSkillsProvider({
      enabled: options.enabled,
      apiKey: () => key,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    }),
    { enabled: options.enabled },
  );
  return {
    async run(mayContinue) {
      // Without a key no question can be asked, so no posting loses one of its attempts.
      key = await options.readKey();
      return readJobSkills({
        store: options.store,
        reader: {
          async read(posting) {
            const { skills, model, promptVersion } = await gateway.read(posting);
            return { skills, model: model.model, promptVersion };
          },
        },
        limit: READINGS_PER_RUN,
        mayContinue: () => options.enabled() && mayContinue(),
        now: options.now,
      });
    },
  };
}
