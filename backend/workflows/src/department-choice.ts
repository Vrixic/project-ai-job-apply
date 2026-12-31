import { DepartmentChoiceGateway, OpenAiDepartmentProvider } from "@ai-job-apply/ai-sdk";
import {
  catchAllJobDepartment,
  chooseJobDepartments,
  type DepartmentChoicePass,
  jobDepartments,
  type PostgresDepartmentChoiceStore,
} from "@ai-job-apply/jobs-service";

/** Postings asked about in one scheduled run; the rest wait for the next one. */
const CHOICES_PER_RUN = 10;

/**
 * Composition for AI-chosen departments (ADR-072). It runs after publication and shares only the
 * provider key with the AI review: its prompt, its switch and its failures are its own.
 */
export function createDepartmentChoice(options: {
  store: Pick<PostgresDepartmentChoiceStore, "claim" | "settle">;
  readKey: () => Promise<string>;
  enabled: () => boolean;
  now: () => Date;
  fetch?: typeof fetch | undefined;
}): { run(mayContinue: () => boolean): Promise<DepartmentChoicePass> } {
  let key: string | undefined;
  const gateway = new DepartmentChoiceGateway(
    new OpenAiDepartmentProvider(jobDepartments, {
      enabled: options.enabled,
      apiKey: () => key,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    }),
    { enabled: options.enabled, departments: jobDepartments, catchAll: catchAllJobDepartment },
  );
  return {
    async run(mayContinue) {
      // Without a key no question can be asked, so no posting loses one of its attempts.
      key = await options.readKey();
      return chooseJobDepartments({
        store: options.store,
        chooser: {
          async choose(posting) {
            const { department, model, promptVersion } = await gateway.choose(posting);
            return { department, model: model.model, promptVersion };
          },
        },
        limit: CHOICES_PER_RUN,
        mayContinue: () => options.enabled() && mayContinue(),
        now: options.now,
      });
    },
  };
}
