import { EventEmitter } from "events";
import * as fs from "fs";
import * as net from "net";
import * as path from "path";

const mockSpawn = jest.fn<(...args: any[]) => any>();
const mockCreateDatabase = jest.fn<(...args: any[]) => any>();
const mockCreateContainer = jest.fn<(...args: any[]) => any>();
const mockApplySeeds = jest.fn<(...args: any[]) => any>();
let mockIsolated = true;

jest.mock("child_process", () => ({ ...(jest.requireActual("child_process") as object), spawn: (...args: unknown[]) => mockSpawn(...args) }));
jest.mock("@azure/cosmos", () => ({
  PartitionKeyKind: { Hash: "Hash" },
  CosmosClient: class { databases = { createIfNotExists: mockCreateDatabase }; },
}));
jest.mock("../cli/commands/cosmos-worktree-isolation", () => ({
  resolveCosmosDatabaseNameForWorktree: (name: string) => ({
    databaseName: mockIsolated ? `${name}_a31f92c4` : name,
    worktreeIsolationEnabled: mockIsolated,
  }),
}));
jest.mock("../cli/commands/dev-seeds", () => ({
  ...(jest.requireActual("../cli/commands/dev-seeds") as object),
  applyDevSeedEnvironment: (...args: unknown[]) => mockApplySeeds(...args),
}));

import { DevOptions, formatDevFailure, startDevEnvironment } from "../cli/commands/dev";
import { MachineCommandError } from "../machine/errors";

const CONNECTION = "AccountEndpoint=http://localhost:8081/;AccountKey=dGVzdA==;";
const EMULATOR_HINT = "Make sure Cosmos DB Emulator is running";
const MODEL = "import { z } from 'zod/v4';\nexport const Stat = z.object({ id: z.string(), EXTRA });\nexport const partitionKey = '/id';\n";

class Exit extends Error {}

describe("dev Cosmos DB startup", () => {
  const originalCwd = process.cwd();
  let root: string;
  let output: string[];
  let sigintListeners: NodeJS.SignalsListener[];
  let exitListeners: NodeJS.ExitListener[];

  const writeModel = (extra: string) =>
    fs.writeFileSync(path.join(root, "shared/models/stat.ts"), MODEL.replace("EXTRA", extra));
  const writeSettings = (values: Record<string, string>) =>
    fs.writeFileSync(path.join(root, "functions/local.settings.json"), JSON.stringify({ Values: values }));

  /** Runs dev until it exits or starts Functions. The fake Functions process stops the run. */
  async function run(options: DevOptions = {}) {
    let functionsEnv: NodeJS.ProcessEnv | undefined;
    mockSpawn.mockImplementation((_command: string, args: string[], spawnOptions: { env?: NodeJS.ProcessEnv }) => {
      if (args.includes("start")) {
        functionsEnv = spawnOptions.env;
        throw new Error("functions-started");
      }
      const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
      setImmediate(() => {
        child.stdout.emit("data", "4.6.0");
        child.emit("close", 0);
      });
      return child;
    });
    const exit = jest.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw Object.assign(new Exit(), { exitCode: code });
    }) as never);
    try {
      const error = await startDevEnvironment(options).then(() => undefined, (reason: unknown) => reason);
      expect(error).toBeInstanceOf(Exit);
      return { exitCode: (error as { exitCode?: number }).exitCode, functionsEnv, output: output.join("\n") };
    } finally {
      exit.mockRestore();
    }
  }

  beforeEach(() => {
    sigintListeners = process.listeners("SIGINT");
    exitListeners = process.listeners("exit");
    root = fs.mkdtempSync(path.join(originalCwd, ".tmp-dev-cosmos-"));
    fs.mkdirSync(path.join(root, "shared/models"), { recursive: true });
    fs.mkdirSync(path.join(root, "functions/node_modules"), { recursive: true });
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "app" }));
    fs.writeFileSync(path.join(root, "functions/package.json"), "{}");
    writeSettings({ CosmosDBConnection: CONNECTION, COSMOS_DB_DATABASE_NAME: "AppDb" });
    writeModel("count: z.number()");
    process.chdir(root);

    output = [];
    for (const method of ["log", "warn", "error"] as const) {
      jest.spyOn(console, method).mockImplementation((...args: unknown[]) => { output.push(args.join(" ")); });
    }
    jest.spyOn(net.Socket.prototype, "connect").mockImplementation(function (this: net.Socket) {
      setImmediate(() => this.emit("connect"));
      return this;
    } as never);
    mockIsolated = true;
    mockApplySeeds.mockReset().mockResolvedValue(true);
    mockCreateContainer.mockReset().mockResolvedValue({ statusCode: 201 });
    mockCreateDatabase.mockReset().mockResolvedValue({ database: { containers: { createIfNotExists: mockCreateContainer } } });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.chdir(originalCwd);
    fs.rmSync(root, { recursive: true, force: true });
    for (const listener of process.listeners("SIGINT")) if (!sigintListeners.includes(listener)) process.off("SIGINT", listener);
    for (const listener of process.listeners("exit")) if (!exitListeners.includes(listener)) process.off("exit", listener);
  });

  it("starts Functions against the isolated database", async () => {
    const result = await run({ seedEnv: "local" });
    expect(result.functionsEnv?.COSMOS_DB_DATABASE_NAME).toBe("AppDb_a31f92c4");
    expect(mockApplySeeds).toHaveBeenCalledWith(expect.objectContaining({ databaseName: "AppDb_a31f92c4", environment: "local" }));
  });

  it("aborts with model guidance and creates no database when model analysis fails", async () => {
    fs.writeFileSync(path.join(root, "shared/models/stat.ts"), "import { z } from 'zod/v4';\nexport const Stat = z.object({ id: z.number() });\n");
    const result = await run({ seedEnv: "local" });
    expect(result.exitCode).toBe(1);
    expect(result.functionsEnv).toBeUndefined();
    expect(mockCreateDatabase).not.toHaveBeenCalled();
    expect(mockApplySeeds).not.toHaveBeenCalled();
    expect(result.output).toContain("Field: id");
    expect(result.output).toContain("How to fix: Declare the field as id: z.string().");
    expect(result.output).not.toContain(EMULATOR_HINT);
    expect(result.output).not.toContain("Stack trace");
  });

  it("only warns about unsupported fields because containers do not need them", async () => {
    writeModel("totals: z.record(z.string(), z.number()).optional()");
    const result = await run();
    expect(result.functionsEnv?.COSMOS_DB_DATABASE_NAME).toBe("AppDb_a31f92c4");
    expect(result.output).toContain("stat.ts Stat.totals (record)");
    expect(mockCreateContainer).toHaveBeenCalledWith(expect.objectContaining({ id: "Stats" }));
  });

  it("aborts before Functions for unsupported fields when connector mocks need them", async () => {
    writeModel("totals: z.record(z.string(), z.number()).optional()");
    const result = await run({ mockConnectors: true });
    expect(result.exitCode).toBe(1);
    expect(result.functionsEnv).toBeUndefined();
    for (const text of ["stat.ts", "Schema: Stat", "Field: totals", "Reason: ZodRecord", "How to fix: Change totals"]) {
      expect(result.output).toContain(text);
    }
    expect(result.output).not.toContain(EMULATOR_HINT);
  });

  it("aborts when a container cannot be created", async () => {
    mockCreateContainer.mockRejectedValue(Object.assign(new Error("bad partition key"), { code: 400 }));
    const result = await run({ seedEnv: "local" });
    expect(result.exitCode).toBe(1);
    expect(result.functionsEnv).toBeUndefined();
    expect(mockApplySeeds).not.toHaveBeenCalled();
    expect(result.output).toContain('Failed to create container "Stats" (code: 400): bad partition key');
    expect(result.output).not.toContain(EMULATOR_HINT);
  });

  it.each(["database", "container"])("suggests the Emulator when the %s request cannot connect", async (target) => {
    const refused = Object.assign(new Error("connect failed"), { code: "ECONNREFUSED" });
    (target === "database" ? mockCreateDatabase : mockCreateContainer).mockRejectedValue(refused);
    const result = await run();
    expect(result.exitCode).toBe(1);
    expect(result.functionsEnv).toBeUndefined();
    expect(result.output).toContain(EMULATOR_HINT);
  });

  it("aborts when seeding fails", async () => {
    mockApplySeeds.mockRejectedValue(new Error("invalid seed"));
    const result = await run({ seedEnv: "local" });
    expect(result.exitCode).toBe(1);
    expect(result.functionsEnv).toBeUndefined();
  });

  it("aborts on an invalid connection string without printing it", async () => {
    writeSettings({ CosmosDBConnection: "secret-value" });
    const result = await run();
    expect(result.exitCode).toBe(1);
    expect(result.functionsEnv).toBeUndefined();
    expect(result.output).toContain("Invalid CosmosDBConnection format");
    expect(result.output).not.toContain("secret-value");
  });

  it.each([true, false])("still starts without a connection setting (isolated: %s)", async (isolated) => {
    mockIsolated = isolated;
    writeSettings({ COSMOS_DB_DATABASE_NAME: "AppDb" });
    const result = await run({ seedEnv: "local" });
    expect(result.functionsEnv).toBeDefined();
    expect(result.functionsEnv?.COSMOS_DB_DATABASE_NAME).toBe(isolated ? "AppDb_a31f92c4" : process.env.COSMOS_DB_DATABASE_NAME);
    expect(mockCreateDatabase).not.toHaveBeenCalled();
    expect(result.output).toContain('Seed environment "local" was not applied');
  });

  it("still starts without local.settings.json", async () => {
    fs.rmSync(path.join(root, "functions/local.settings.json"));
    expect((await run()).functionsEnv?.COSMOS_DB_DATABASE_NAME).toBe("AppDatabase_a31f92c4");
  });

  it("prints stack traces only in verbose mode", () => {
    const error = new MachineCommandError("model-schema-not-found", "missing", { filePath: "a.ts", model: "A" });
    expect(formatDevFailure(error).join("\n")).not.toContain("Stack trace");
    expect(formatDevFailure(error, true).join("\n")).toContain("Stack trace");

    const childFailure = new Error("Command failed\nTypeError: broken\n    at file:///model.mjs:1:1");
    expect(formatDevFailure(childFailure).join("\n")).toContain("TypeError: broken");
    expect(formatDevFailure(childFailure).join("\n")).not.toContain("model.mjs:1:1");
  });
});
