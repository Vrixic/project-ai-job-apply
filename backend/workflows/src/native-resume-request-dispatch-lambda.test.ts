import { expect, it } from "vitest";
import { createNativeResumeRequestDispatchLambda } from "./native-resume-request-dispatch-lambda.js";

const account = "123456789012";
const prefix = `arn:aws:lambda:us-east-2:${account}:function:`;
const target = `${prefix}resume-dispatch:7`;
const environment = (linger?: string) => ({
  NATIVE_RESUME_REQUEST_DISPATCH_ENABLED: "true",
  AWS_REGION: "us-east-2",
  PLATFORM_AWS_ACCOUNT_ID: account,
  AWS_LAMBDA_FUNCTION_NAME: "resume-dispatch",
  AWS_LAMBDA_FUNCTION_VERSION: "7",
  AWS_SESSION_TOKEN: "synthetic",
  NATIVE_RESUME_PREPARATION_WORKFLOW_ARN: `${prefix}resume-durable:3`,
  DATABASE_SECRET_ID: `arn:aws:secretsmanager:us-east-2:${account}:secret:synthetic`,
  NATIVE_RESUME_DEPLOYMENT_JSON: JSON.stringify({
    clusterArn: `arn:aws:ecs:us-east-2:${account}:cluster/native`,
    taskDefinitionArn: `arn:aws:ecs:us-east-2:${account}:task-definition/native:1`,
    containerName: "resume",
  }),
  ...(linger === undefined ? {} : { NATIVE_RESUME_DISPATCH_LINGER_SECONDS: linger }),
});
const sweep = { schemaVersion: 1, action: "sweep" };
function harness(linger?: string) {
  let clock = 0;
  let sweeps = 0;
  const handler = createNativeResumeRequestDispatchLambda({
    environment: () => environment(linger),
    resolveDatabaseUrl: async () => "postgres://synthetic",
    createRuntime: (() => ({
      run: async () => {
        sweeps++;
        return {
          schemaVersion: 1 as const,
          examined: 1,
          started: sweeps === 3 ? 1 : 0,
          noResume: 0,
          coverLetterActive: 0,
          pending: 0,
          deliveryFailed: 0,
        };
      },
      close: async () => undefined,
    })) as never,
    now: () => clock,
    sleep: async (milliseconds) => {
      clock += milliseconds;
    },
  });
  const context = { invokedFunctionArn: target, getRemainingTimeInMillis: () => 60_000 - clock };
  return { handler, context, sweeps: () => sweeps };
}

it("sweeps once when no linger is configured", async () => {
  const x = harness();
  await expect(x.handler(sweep, x.context)).resolves.toMatchObject({ examined: 1, started: 0 });
  expect(x.sweeps()).toBe(1);
});

it("repeats the sweep every two seconds inside the configured linger and adds the counts", async () => {
  const x = harness("10");
  await expect(x.handler(sweep, x.context)).resolves.toMatchObject({ examined: 5, started: 1 });
  expect(x.sweeps()).toBe(5);
});

it("stops lingering before the function timeout and refuses a linger above the limit", async () => {
  const x = harness("50");
  await x.handler(sweep, { ...x.context, getRemainingTimeInMillis: () => 9_000 });
  expect(x.sweeps()).toBe(1);
  const y = harness("51");
  await expect(y.handler(sweep, y.context)).rejects.toThrow("NativeResumeDispatchUnavailable");
  expect(y.sweeps()).toBe(0);
});
