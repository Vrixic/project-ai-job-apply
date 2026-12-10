import {
  AccessDeniedException,
  DescribeTaskDefinitionCommand,
  DescribeTasksCommand,
  InvalidParameterException,
  RunTaskCommand,
} from "@aws-sdk/client-ecs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  NativeMaterialLaunchRecord,
  NativeMaterialLaunchScope,
} from "./native-material-registry.js";
import type { NativeResumeGenerationRecord } from "./native-resume-generation-store.js";
import { createNativeResumeTaskLaunch } from "./native-resume-task-launch.js";
import type { NativeTaskAllocation } from "./native-task-allocation.js";
import {
  createNativeTaskLaunch,
  type NativeTaskLaunchConfiguration,
} from "./native-task-launch.js";

const configuration: NativeTaskLaunchConfiguration = {
  clusterArn: "arn:aws:ecs:us-east-2:123456789012:cluster/synthetic-materials",
  taskDefinitionArn: "arn:aws:ecs:us-east-2:123456789012:task-definition/synthetic-materials:7",
  containerName: "materials",
  image: `123456789012.dkr.ecr.us-east-2.amazonaws.com/synthetic-materials@sha256:${"a".repeat(64)}`,
  executionRoleArn: "arn:aws:iam::123456789012:role/synthetic-execution",
  taskRoleArn: "arn:aws:iam::123456789012:role/synthetic-materials",
  cpu: "256",
  memory: "512",
  subnets: ["subnet-12345678901234567"],
  securityGroups: ["sg-12345678901234567"],
  assignPublicIp: "ENABLED",
};
function required<T>(value: T): NonNullable<T> {
  if (value === undefined || value === null) throw Error("MissingSyntheticFixture");
  return value;
}
const id = (suffix: string) => `019d04cf-1f80-7000-8000-${suffix.padStart(12, "0")}`;
const scope: NativeMaterialLaunchScope = {
  allocationId: id("1"),
  ownerUserId: id("2"),
  applicationId: id("3"),
  generationId: id("4"),
  epochId: id("5"),
};
const taskArn =
  "arn:aws:ecs:us-east-2:123456789012:task/synthetic-materials/12345678901234567890123456789012";
function definition() {
  return {
    taskDefinition: {
      taskDefinitionArn: configuration.taskDefinitionArn,
      status: "ACTIVE",
      networkMode: "awsvpc",
      requiresCompatibilities: ["FARGATE"],
      runtimePlatform: { operatingSystemFamily: "LINUX", cpuArchitecture: "X86_64" },
      cpu: configuration.cpu,
      memory: configuration.memory,
      executionRoleArn: configuration.executionRoleArn,
      taskRoleArn: configuration.taskRoleArn,
      containerDefinitions: [
        {
          name: configuration.containerName,
          image: configuration.image,
          essential: true,
          readonlyRootFilesystem: true,
          user: "65532:65532",
          workingDirectory: "/materials",
          entryPoint: ["/usr/local/bin/node"],
          command: ["native-material/main.mjs"],
          linuxParameters: { initProcessEnabled: true, capabilities: { drop: ["ALL"] } },
          ulimits: [{ name: "core", softLimit: 0, hardLimit: 0 }],
        },
      ],
    },
  };
}
function task() {
  return {
    tasks: [
      {
        taskArn,
        clusterArn: configuration.clusterArn,
        taskDefinitionArn: configuration.taskDefinitionArn,
        startedBy: scope.allocationId,
        launchType: "FARGATE",
        platformVersion: "1.4.0",
        enableExecuteCommand: false,
        lastStatus: "PENDING",
        containers: [{ name: configuration.containerName, taskArn }],
        overrides: {
          containerOverrides: [
            {
              name: configuration.containerName,
              environment: [
                { name: "NATIVE_MATERIAL_ALLOCATION_ID", value: scope.allocationId },
                { name: "NATIVE_MATERIAL_OWNER_USER_ID", value: scope.ownerUserId },
                { name: "NATIVE_MATERIAL_APPLICATION_ID", value: scope.applicationId },
                { name: "NATIVE_MATERIAL_GENERATION_ID", value: scope.generationId },
                { name: "NATIVE_MATERIAL_EPOCH_ID", value: scope.epochId },
                { name: "NATIVE_MATERIAL_WORK_ID", value: id("6") },
                { name: "NATIVE_MATERIAL_REQUEST_SHA256", value: "b".repeat(64) },
              ],
            },
          ],
        },
      },
    ],
    failures: [],
  };
}
function fixture() {
  let enabled = true;
  let record: NativeMaterialLaunchRecord = {
    intent: { ...scope, state: "pending", allocation: null },
    original: {
      id: id("6"),
      documentId: scope.generationId,
      purpose: "provider_dispatch",
      requestSha256: "b".repeat(64),
    },
    deployment: {
      clusterArn: configuration.clusterArn,
      taskDefinitionArn: configuration.taskDefinitionArn,
      containerName: configuration.containerName,
    },
    configurationSha256: null,
    claimedAtEpochMs: null,
  };
  const registry = {
    claimLaunch: vi.fn(async (_input: NativeMaterialLaunchScope, digest: string) => {
      const claimed = record.claimedAtEpochMs === null;
      if (!claimed && digest !== record.configurationSha256) throw Error("SyntheticConfigConflict");
      record = {
        ...record,
        configurationSha256: digest,
        claimedAtEpochMs: record.claimedAtEpochMs ?? Date.now(),
      };
      return { claimed, record: structuredClone(record) };
    }),
    readLaunch: vi.fn(async (_input: NativeMaterialLaunchScope, digest: string) => {
      if (digest !== record.configurationSha256) throw Error("SyntheticUnknownClaim");
      return structuredClone(record);
    }),
    bindTask: vi.fn(async (allocation: NativeTaskAllocation) => {
      record = { ...record, intent: { ...record.intent, state: "bound", allocation } };
      return structuredClone(record.intent);
    }),
    recordLaunchRefusal: vi.fn(
      async (
        _input: NativeMaterialLaunchScope,
        _digest: string,
        _requestId: string,
        _age?: number,
      ) => {
        record = { ...record, intent: { ...record.intent, state: "abandoned" } };
      },
    ),
    recordOperatorLaunchRefusal: vi.fn(
      async (_applicationId: string, _requestId: string, _age: number) => undefined,
    ),
  };
  const send = vi.fn(
    async (command: DescribeTaskDefinitionCommand | DescribeTasksCommand | RunTaskCommand) =>
      command instanceof DescribeTaskDefinitionCommand ? definition() : task(),
  );
  const options = {
    configuration: structuredClone(configuration),
    registry,
    enabled: () => enabled,
    launchEnabled: () => enabled,
    testClient: { send },
  };
  return {
    options,
    registry,
    send,
    enable: (value: boolean) => {
      enabled = value;
    },
    get record() {
      return record;
    },
    set record(value: NativeMaterialLaunchRecord) {
      record = value;
    },
  };
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});
describe("private one-attempt native ECS launch", () => {
  it("defaults off before any registry/AWS effect", async () => {
    const f = fixture();
    const launch = createNativeTaskLaunch({
      registry: f.registry,
      configuration,
      testClient: { send: f.send },
      launchEnabled: () => true,
    });
    await expect(launch.launch(scope)).rejects.toThrow("NativeTaskLaunchUnavailable");
    expect(f.send).not.toHaveBeenCalled();
    expect(f.registry.claimLaunch).not.toHaveBeenCalled();
  });
  it("checks the exact immutable task envelope before committing one claim and launching one task", async () => {
    const f = fixture();
    const launcher = createNativeTaskLaunch(f.options);
    const allocation = await launcher.launch(scope);
    expect(allocation.taskArn).toBe(taskArn);
    expect(f.send.mock.calls.map(([c]) => c.constructor.name)).toEqual([
      "DescribeTaskDefinitionCommand",
      "RunTaskCommand",
    ]);
    expect(f.registry.claimLaunch.mock.invocationCallOrder[0]).toBeLessThan(
      f.send.mock.invocationCallOrder[1] as number,
    );
    expect(f.registry.bindTask).toHaveBeenCalledWith(allocation);
    const request = (required(f.send.mock.calls[1]?.[0]) as RunTaskCommand).input;
    expect(request).toMatchObject({
      count: 1,
      startedBy: scope.allocationId,
      clientToken: scope.allocationId,
      launchType: "FARGATE",
      platformVersion: "1.4.0",
      enableExecuteCommand: false,
      enableECSManagedTags: false,
    });
    expect(request).not.toHaveProperty("propagateTags");
    expect(Object.keys(request.overrides ?? {})).toEqual(["containerOverrides"]);
    expect(request.overrides?.containerOverrides?.[0]?.environment).toHaveLength(7);
    expect(request.overrides?.containerOverrides?.[0]?.command).toBeUndefined();
    expect(JSON.stringify(request)).not.toMatch(/Bearer|provider_secret|candidate text/iu);
  });
  it("replays the bound exact task without another RunTask", async () => {
    const f = fixture();
    const launch = createNativeTaskLaunch(f.options);
    const first = await launch.launch(scope);
    await expect(launch.launch(scope)).resolves.toEqual(first);
    expect(f.send.mock.calls.filter(([c]) => c instanceof RunTaskCommand)).toHaveLength(1);
  });
  it.each([
    "success",
    "definitive",
    "timeout",
    "generic",
    "retry",
    "unknown attempts",
    "unknown request",
    "server error",
  ])("native resume original launch: %s", async (outcome) => {
    const f = fixture();
    let record: NativeResumeGenerationRecord = {
      reservation: {
        identity: {
          generationId: scope.generationId,
          ownerUserId: scope.ownerUserId,
          applicationId: scope.applicationId,
          version: 1,
          baseDocumentId: id("7"),
          baseVersion: 1,
          baseSha256: "a".repeat(64),
          jobContextSha256: "b".repeat(64),
        },
        application: {
          ownerUserId: scope.ownerUserId,
          applicationId: scope.applicationId,
          canonicalJobId: id("8"),
          expectedRevision: 1,
          packetId: id("9"),
          packetHash: "c".repeat(64),
          jobRevision: "synthetic",
        },
        normalizedSha256: "d".repeat(64),
        previousEpochId: null,
        deployment: f.record.deployment,
      },
      allocationId: scope.allocationId,
      epochId: scope.epochId,
      state: "pending",
      allocation: null,
      configurationSha256: null,
      reference: null,
      ready: false,
    };
    const send = vi.fn(
      async (command: DescribeTaskDefinitionCommand | DescribeTasksCommand | RunTaskCommand) => {
        if (command instanceof DescribeTaskDefinitionCommand) {
          const result = definition();
          required(result.taskDefinition.containerDefinitions[0]).command = [
            "native-resume/main.mjs",
          ];
          return result;
        }
        if (!(command instanceof RunTaskCommand)) throw Error("UnexpectedSyntheticEcsCommand");
        // The live regional API rejected explicit NONE. Omission is the documented no-propagation default.
        if (Object.hasOwn(command.input, "propagateTags"))
          throw Error("Invalid value for propagateTags");
        if (outcome !== "success") {
          if (outcome === "timeout")
            throw Object.assign(Error("synthetic timeout"), { name: "TimeoutError" });
          const metadata = {
            httpStatusCode: outcome === "server error" ? 500 : 400,
            ...(outcome === "unknown attempts" ? {} : { attempts: outcome === "retry" ? 2 : 1 }),
            totalRetryDelay: 0,
            ...(outcome === "unknown request"
              ? {}
              : { requestId: "11111111-2222-4333-8444-555555555555" }),
          };
          if (outcome === "generic")
            throw Object.assign(Error("synthetic"), {
              name: "InvalidParameterException",
              $metadata: metadata,
            });
          throw new InvalidParameterException({
            message: "synthetic private rejection",
            $metadata: metadata,
          });
        }
        const result = task();
        required(result.tasks[0]).overrides = command.input.overrides as NonNullable<
          (typeof result.tasks)[0]
        >["overrides"];
        return result;
      },
    );
    const rejected = vi.fn();
    const launcher = createNativeResumeTaskLaunch({
      ...f.options,
      testClient: { send },
      registry: {
        recordLaunchRejection: rejected,
        claimLaunch: vi.fn(async (_scope, configurationSha256) => {
          const claimed = record.configurationSha256 === null;
          record = { ...record, configurationSha256 };
          return { claimed, record };
        }),
        readLaunch: vi.fn(async () => record),
        bindTask: vi.fn(async (_scope, _sha, originalTaskArn) => {
          record = {
            ...record,
            state: "bound",
            allocation: { ...scope, ...record.reservation.deployment, taskArn: originalTaskArn },
          };
          return record;
        }),
      },
    });
    if (outcome === "success")
      await expect(launcher.launch(scope)).resolves.toMatchObject({ taskArn });
    else await expect(launcher.launch(scope)).rejects.toThrow(/^NativeTaskLaunchUnavailable$/);
    if (outcome === "definitive")
      expect(rejected).toHaveBeenCalledWith(
        scope,
        launcher.configurationSha256,
        expect.stringMatching(/^[a-f0-9]{64}$/u),
        "11111111-2222-4333-8444-555555555555",
      );
    else expect(rejected).not.toHaveBeenCalled();
    // Even when rejection persistence loses its ACK, the original claimed generation never relaunches.
    if (outcome !== "success") {
      await expect(launcher.launch(scope)).rejects.toThrow(/^NativeTaskLaunchUnavailable$/);
    }
    expect(send.mock.calls.filter(([command]) => command instanceof RunTaskCommand)).toHaveLength(
      1,
    );
  });
  it.each(["lostRunAck", "failedCapture", "lostClaimAck"])(
    "%s remains pending and never reissues RunTask",
    async (failure) => {
      const f = fixture();
      if (failure === "lostRunAck")
        f.send.mockImplementation(async (c) => {
          if (c instanceof RunTaskCommand) throw Error("SyntheticLostAck");
          return definition();
        });
      if (failure === "failedCapture")
        f.registry.bindTask.mockRejectedValue(Error("SyntheticFailedCapture"));
      if (failure === "lostClaimAck") {
        const original = required(f.registry.claimLaunch.getMockImplementation());
        f.registry.claimLaunch.mockImplementation(async (...args) => {
          await original(...args);
          throw Error("SyntheticLostClaimAck");
        });
      }
      const launch = createNativeTaskLaunch(f.options);
      await expect(launch.launch(scope)).rejects.toThrow("NativeTaskLaunchUnavailable");
      expect(f.record.intent.state).toBe("pending");
      expect(f.record.claimedAtEpochMs).not.toBeNull();
      const before = f.send.mock.calls.filter(([c]) => c instanceof RunTaskCommand).length;
      vi.spyOn(Date, "now").mockReturnValue(Date.now() + 48 * 60 * 60 * 1000);
      await expect(createNativeTaskLaunch(f.options).launch(scope)).rejects.toThrow(
        "NativeTaskLaunchUnavailable",
      );
      expect(f.send.mock.calls.filter(([c]) => c instanceof RunTaskCommand)).toHaveLength(before);
    },
  );
  it("positively recovers the exact original stopped task with no new launch or retirement receipt", async () => {
    const f = fixture();
    const launch = createNativeTaskLaunch(f.options);
    f.send
      .mockImplementationOnce(async () => definition())
      .mockRejectedValueOnce(Error("SyntheticLostAck"));
    await expect(launch.launch(scope)).rejects.toThrow("NativeTaskLaunchUnavailable");
    f.send.mockImplementation(async () => {
      const response = task();
      required(response.tasks[0]).lastStatus = "STOPPED";
      return response;
    });
    const result = await launch.recover(scope, taskArn);
    expect(result.taskArn).toBe(taskArn);
    expect(f.record.intent.state).toBe("bound");
    expect(f.send.mock.lastCall?.[0]).toBeInstanceOf(DescribeTasksCommand);
    expect(f.send.mock.calls.filter(([c]) => c instanceof RunTaskCommand)).toHaveLength(1);
  });
  it("captures a fulfilled late RunTask before returning timeout refusal and retains call admission", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const f = fixture();
    let resolve!: (value: ReturnType<typeof task>) => void;
    let started!: () => void;
    const dispatched = new Promise<void>((r) => {
      started = r;
    });
    f.send.mockImplementation(async (c) =>
      c instanceof RunTaskCommand
        ? new Promise<ReturnType<typeof task>>((r) => {
            resolve = r;
            started();
          })
        : definition(),
    );
    const launch = createNativeTaskLaunch({ ...f.options, timeoutMs: 10 });
    const pending = launch.launch(scope);
    const assertion = expect(pending).rejects.toThrow("NativeTaskLaunchUnavailable");
    await dispatched;
    expect(resolve).toBeTypeOf("function");
    await vi.advanceTimersByTimeAsync(20);
    await expect(launch.launch(scope)).rejects.toThrow("NativeTaskLaunchUnavailable");
    expect(f.registry.claimLaunch).toHaveBeenCalledTimes(1);
    resolve(task());
    await assertion;
    expect(f.record.intent.state).toBe("bound");
    expect(f.send.mock.calls.filter(([c]) => c instanceof RunTaskCommand)).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("captures an actually fulfilled task after withdrawal without granting new work", async () => {
    const f = fixture();
    f.send.mockImplementation(async (c) => {
      if (c instanceof RunTaskCommand) {
        f.enable(false);
        return task();
      }
      return definition();
    });
    await expect(createNativeTaskLaunch(f.options).launch(scope)).rejects.toThrow(
      "NativeTaskLaunchUnavailable",
    );
    expect(f.record.intent.state).toBe("bound");
  });
  it("refuses RunTask if authority is withdrawn after the SQL claim", async () => {
    const f = fixture();
    const original = required(f.registry.claimLaunch.getMockImplementation());
    f.registry.claimLaunch.mockImplementation(async (...args) => {
      const result = await original(...args);
      f.enable(false);
      return result;
    });
    await expect(createNativeTaskLaunch(f.options).launch(scope)).rejects.toThrow(
      "NativeTaskLaunchUnavailable",
    );
    expect(f.send.mock.calls.filter(([c]) => c instanceof RunTaskCommand)).toHaveLength(0);
    expect(f.record.intent.state).toBe("pending");
  });
  it("settles the claim when ECS itself refuses the one RunTask, and only then", async () => {
    const requestId = "1e917104-e13c-4ee2-af6e-6baba958cbf7";
    const refused = (metadata: object) =>
      new AccessDeniedException({
        message: "synthetic",
        $metadata: { httpStatusCode: 400, attempts: 1, totalRetryDelay: 0, requestId, ...metadata },
      });
    const f = fixture();
    f.send.mockImplementation(async (command) => {
      if (command instanceof RunTaskCommand) throw refused({});
      return definition();
    });
    await expect(createNativeTaskLaunch(f.options).launch(scope)).rejects.toThrow(
      "NativeTaskLaunchUnavailable",
    );
    expect(f.registry.recordLaunchRefusal).toHaveBeenCalledTimes(1);
    expect(f.registry.recordLaunchRefusal.mock.calls[0]?.slice(2)).toEqual([requestId]);
    expect(f.record.intent.state).toBe("abandoned");
    for (const error of [refused({ attempts: 2 }), refused({ httpStatusCode: 500 }), Error("x")]) {
      const other = fixture();
      other.send.mockImplementation(async (command) => {
        if (command instanceof RunTaskCommand) throw error;
        return definition();
      });
      await expect(createNativeTaskLaunch(other.options).launch(scope)).rejects.toThrow(
        "NativeTaskLaunchUnavailable",
      );
      expect(other.registry.recordLaunchRefusal).not.toHaveBeenCalled();
      expect(other.record.intent.state).toBe("pending");
    }
  });
  it("records an operator refusal only through the registry, with the minimum claim age", async () => {
    const f = fixture();
    const requestId = "1e917104-e13c-4ee2-af6e-6baba958cbf7";
    await createNativeTaskLaunch(f.options).refuse(scope.applicationId, requestId);
    expect(f.send).not.toHaveBeenCalled();
    expect(f.registry.recordOperatorLaunchRefusal.mock.calls[0]).toEqual([
      scope.applicationId,
      requestId,
      2_100_000,
    ]);
  });
  it.each(["owner", "work", "epoch", "extra", "missing", "command", "role", "memory"])(
    "refuses mismatched observed %s overrides before capture",
    async (kind) => {
      const f = fixture();
      const launch = createNativeTaskLaunch(f.options);
      f.send
        .mockImplementationOnce(async () => definition())
        .mockRejectedValueOnce(Error("SyntheticLostAck"));
      await expect(launch.launch(scope)).rejects.toThrow("NativeTaskLaunchUnavailable");
      f.send.mockImplementation(async () => {
        const r = task();
        const overrides = required(r.tasks[0]).overrides;
        const c = required(overrides.containerOverrides[0]);
        if (kind === "owner")
          required(c.environment.find((e) => e.name === "NATIVE_MATERIAL_OWNER_USER_ID")).value =
            id("99");
        if (kind === "work")
          required(c.environment.find((e) => e.name === "NATIVE_MATERIAL_WORK_ID")).value =
            id("99");
        if (kind === "epoch")
          required(c.environment.find((e) => e.name === "NATIVE_MATERIAL_EPOCH_ID")).value =
            id("99");
        if (kind === "extra") c.environment.push({ name: "UNEXPECTED", value: "synthetic" });
        if (kind === "missing") c.environment.pop();
        if (kind === "command") Object.assign(c, { command: ["shell"] });
        if (kind === "role")
          Object.assign(overrides, { taskRoleArn: "arn:aws:iam::123456789012:role/foreign" });
        if (kind === "memory") Object.assign(overrides, { memory: "4096" });
        return r;
      });
      await expect(launch.recover(scope, taskArn)).rejects.toThrow("NativeTaskLaunchUnavailable");
      expect(f.registry.bindTask).not.toHaveBeenCalled();
      expect(f.record.intent.state).toBe("pending");
      expect(f.send.mock.calls.filter(([c]) => c instanceof RunTaskCommand)).toHaveLength(1);
    },
  );
  it.each([
    "mutable image",
    "exec",
    "wrong task",
    "wrong allocation",
    "extra task",
    "missing task",
    "foreign cluster",
  ])("refuses %s capture", async (kind) => {
    const f = fixture();
    f.send.mockImplementation(async (c) => {
      if (c instanceof DescribeTaskDefinitionCommand) return definition();
      const r = task();
      if (kind === "mutable image")
        required(r.tasks[0]).taskDefinitionArn = configuration.taskDefinitionArn.replace(
          ":7",
          ":8",
        );
      if (kind === "exec") required(r.tasks[0]).enableExecuteCommand = true;
      if (kind === "wrong task")
        required(r.tasks[0]).taskArn =
          "arn:aws:ecs:us-east-2:123456789012:task/foreign/12345678901234567890123456789012";
      if (kind === "wrong allocation") required(r.tasks[0]).startedBy = id("9");
      if (kind === "extra task") r.tasks.push({ ...required(r.tasks[0]) });
      if (kind === "missing task") r.tasks = [];
      if (kind === "foreign cluster")
        required(r.tasks[0]).clusterArn = configuration.clusterArn.replace("materials", "foreign");
      return r;
    });
    await expect(createNativeTaskLaunch(f.options).launch(scope)).rejects.toThrow(
      "NativeTaskLaunchUnavailable",
    );
    expect(f.registry.bindTask).not.toHaveBeenCalled();
  });
  it.each([
    "image",
    "logs",
    "secret",
    "environment",
    "volume",
    "sidecar",
    "core",
    "root",
    "architecture",
    "init missing",
    "init disabled",
    "command",
  ])("refuses unsafe %s envelope before claiming", async (kind) => {
    const f = fixture();
    f.send.mockImplementation(async () => {
      const r = definition();
      const c = required(r.taskDefinition.containerDefinitions[0]);
      if (kind === "image") c.image = "synthetic:latest";
      if (kind === "logs") Object.assign(c, { logConfiguration: { logDriver: "awslogs" } });
      if (kind === "secret")
        Object.assign(c, { secrets: [{ name: "UNSAFE", valueFrom: "synthetic" }] });
      if (kind === "environment")
        Object.assign(c, { environment: [{ name: "UNSAFE", value: "synthetic" }] });
      if (kind === "volume")
        Object.assign(c, { mountPoints: [{ sourceVolume: "scratch", containerPath: "/tmp" }] });
      if (kind === "sidecar") r.taskDefinition.containerDefinitions.push({ ...c });
      if (kind === "core") required(c.ulimits[0]).softLimit = 1;
      if (kind === "root") c.readonlyRootFilesystem = false;
      if (kind === "architecture") r.taskDefinition.runtimePlatform.cpuArchitecture = "ARM64";
      if (kind === "init missing") Reflect.deleteProperty(c.linuxParameters, "initProcessEnabled");
      if (kind === "init disabled") c.linuxParameters.initProcessEnabled = false;
      if (kind === "command") c.command = ["shell"];
      return r;
    });
    await expect(createNativeTaskLaunch(f.options).launch(scope)).rejects.toThrow(
      "NativeTaskLaunchUnavailable",
    );
    expect(f.registry.claimLaunch).not.toHaveBeenCalled();
  });
  it("detaches configuration and treats reordered keys/subnets identically", async () => {
    const f = fixture();
    const launch = createNativeTaskLaunch(f.options);
    f.options.configuration.image = "synthetic:latest";
    await launch.launch(scope);
    const reordered = Object.fromEntries(
      Object.entries(configuration).reverse(),
    ) as unknown as NativeTaskLaunchConfiguration;
    await expect(
      createNativeTaskLaunch({ ...f.options, configuration: reordered }).launch(scope),
    ).resolves.toMatchObject({ taskArn });
  });
  it("rejects a caller-supplied command or body before any effect", async () => {
    const f = fixture();
    const launch = createNativeTaskLaunch(f.options);
    await expect(
      launch.launch({ ...scope, body: "synthetic" } as NativeMaterialLaunchScope),
    ).rejects.toThrow("NativeTaskLaunchUnavailable");
    expect(f.send).not.toHaveBeenCalled();
    expect(f.registry.claimLaunch).not.toHaveBeenCalled();
  });
  it.each([
    "duplicate subnet",
    "sparse subnet",
    "array extra",
    "array getter",
    "foreign role",
    "mutable image",
    "invalid cpu",
    "extra option",
    "hidden option",
    "option getter",
    "latest revision",
  ])("rejects %s configuration without evaluating accessors", (kind) => {
    const f = fixture();
    const config = structuredClone(configuration);
    let reads = 0;
    if (kind === "duplicate subnet")
      config.subnets = [config.subnets[0] as string, config.subnets[0] as string];
    if (kind === "sparse subnet") config.subnets = new Array(1) as string[];
    if (kind === "array extra") Object.assign(config.subnets, { extra: "synthetic" });
    if (kind === "array getter")
      Object.defineProperty(config.subnets, "0", {
        enumerable: true,
        get() {
          reads++;
          return "subnet-12345678901234567";
        },
      });
    if (kind === "foreign role") config.taskRoleArn = "arn:aws:iam::987654321012:role/foreign";
    if (kind === "mutable image") config.image = "synthetic:latest";
    if (kind === "invalid cpu") config.cpu = "4096" as "256";
    if (kind === "extra option") Object.assign(config, { command: "shell" });
    if (kind === "hidden option") Object.defineProperty(config, "hidden", { value: "synthetic" });
    if (kind === "option getter")
      Object.defineProperty(config, "image", {
        enumerable: true,
        get() {
          reads++;
          return configuration.image;
        },
      });
    if (kind === "latest revision")
      config.taskDefinitionArn = configuration.taskDefinitionArn.replace(":7", ":latest");
    expect(() => createNativeTaskLaunch({ ...f.options, configuration: config })).toThrow(
      "NativeTaskLaunchUnavailable",
    );
    expect(reads).toBe(0);
    expect(f.send).not.toHaveBeenCalled();
    expect(f.registry.claimLaunch).not.toHaveBeenCalled();
  });
  it("keeps positive recovery available with new launches off", async () => {
    const f = fixture();
    const launch = createNativeTaskLaunch(f.options);
    await launch.launch(scope);
    const recovery = createNativeTaskLaunch({ ...f.options, launchEnabled: () => false });
    const before = f.send.mock.calls.length;
    await expect(recovery.launch(scope)).rejects.toThrow("NativeTaskLaunchUnavailable");
    expect(f.send.mock.calls).toHaveLength(before);
    await expect(recovery.recover(scope, taskArn)).resolves.toMatchObject({ taskArn });
    expect(f.send.mock.lastCall?.[0]).toBeInstanceOf(DescribeTasksCommand);
  });
  it("refuses injected transport outside test mode", () => {
    const f = fixture();
    vi.stubEnv("NODE_ENV", "production");
    try {
      expect(() => createNativeTaskLaunch(f.options)).toThrow("NativeTaskLaunchUnavailable");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
