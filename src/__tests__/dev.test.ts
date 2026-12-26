import { spawn } from "child_process";
import * as http from "http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import * as path from "path";
import {
  buildFunctionsBaseUrl,
  buildFunctionsStartArgs,
  buildFunctionsCoreToolsCommand,
  buildNextDevArgs,
  buildSwaStartArgs,
  buildDevCommand,
  buildFunctionsCosmosEnvironment,
  buildPythonFunctionsEnv,
  compareVersionNumbers,
  DevOptions,
  getDurableAzuritePorts,
  getFunctionsReadinessTimeoutMs,
  getCSharpFunctionsBuildArtifactPaths,
  getPythonVirtualEnvPaths,
  getSwaCliInstallCommand,
  parseCoreToolsVersion,
  isCoreToolsPythonVersionRace,
  waitForDevServer,
  waitForHttpServerReady,
} from "../cli/commands/dev";
import { CLI_VERSION, createProgram, normalizeDevCommandArgv } from "../cli/index";

const packageVersion = JSON.parse(
  readFileSync(path.resolve(__dirname, "../../package.json"), "utf8")
).version as string;

describe("dev command helpers", () => {
  it("requires Azurite endpoints only for Durable Azure Storage with the development shortcut", () => {
    const root = mkdtempSync(path.join(process.cwd(), ".tmp-durable-storage-"));
    try {
      writeFileSync(path.join(root, "local.settings.json"), JSON.stringify({
        Values: { AzureWebJobsStorage: "UseDevelopmentStorage=true", TasksStorage: "UseDevelopmentStorage=true" },
      }));
      expect(getDurableAzuritePorts(root, {})).toEqual([]);
      writeFileSync(path.join(root, "App.csproj"), '<PackageReference Include="Microsoft.Azure.Functions.Worker.Extensions.DurableTask" />');
      expect(getDurableAzuritePorts(root, {})).toEqual([10000, 10001, 10002]);
      expect(getDurableAzuritePorts(root, { AzureWebJobsStorage: "AccountName=cloud" })).toEqual([]);
      writeFileSync(path.join(root, "host.json"), JSON.stringify({
        extensions: { durableTask: { storageProvider: { type: "Netherite" } } },
      }));
      expect(getDurableAzuritePorts(root, {})).toEqual([]);
      writeFileSync(path.join(root, "host.json"), JSON.stringify({
        extensions: { durableTask: { storageProvider: { connectionName: "TasksStorage" } } },
      }));
      expect(getDurableAzuritePorts(root, { AzureWebJobsStorage: "AccountName=cloud" })).toEqual([10000, 10001, 10002]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps the CLI version in sync with package.json", () => {
    expect(CLI_VERSION).toBe(packageVersion);
  });

  it("passes the requested port to Azure Functions Core Tools", () => {
    expect(buildFunctionsStartArgs("7076")).toEqual(["start", "--port", "7076"]);
    expect(buildFunctionsStartArgs("7076", "csharp")).toEqual(["--port", "7076"]);
  });

  it("parses the Core Tools version from CLI output", () => {
    expect(parseCoreToolsVersion("4.6.0+ab90faafcab539d63cd3d0ce5faf1bca4395fccc")).toBe("4.6.0");
  });

  it("compares Core Tools versions numerically", () => {
    expect(compareVersionNumbers("4.0.5198", "4.6.0")).toBeLessThan(0);
    expect(compareVersionNumbers("4.6.0", "4.6.0")).toBe(0);
    expect(compareVersionNumbers("4.10.0", "4.6.0")).toBeGreaterThan(0);
  });

  it("falls back to npm Core Tools for older C# isolated hosts", () => {
    expect(buildFunctionsCoreToolsCommand("csharp", "4.0.5198")).toEqual({
      command: "npm",
      argsPrefix: ["exec", "--yes", "--package", "azure-functions-core-tools@4", "--", "dotnet", "run", "--no-launch-profile", "--"],
      label: "dotnet run with npm azure-functions-core-tools@4 (installed func 4.0.5198 is too old for C# isolated)",
    });
  });

  it("uses the .NET SDK launch target for C# so extensions load from the output directory", () => {
    expect(buildFunctionsCoreToolsCommand("csharp", "4.6.0")).toEqual({
      command: "dotnet",
      argsPrefix: ["run", "--no-launch-profile", "--"],
      label: "dotnet run",
    });
  });

  it.each(["typescript", "python"] as const)("keeps func start for %s", language => {
    expect(buildFunctionsCoreToolsCommand(language, "4.14.0")).toEqual({
      command: "func", argsPrefix: [], label: "func 4.14.0",
    });
  });

  it("uses webpack mode for npm-based Next.js dev", () => {
    expect(buildNextDevArgs("npm", "3012")).toEqual(["next", "dev", "--port", "3012", "--webpack"]);
  });

  it("uses pnpm exec for pnpm-based Next.js dev", () => {
    expect(buildNextDevArgs("pnpm", "3012")).toEqual(["exec", "next", "dev", "--port", "3012", "--webpack"]);
  });

  it("builds the Azure Functions base URL from host and port", () => {
    expect(buildFunctionsBaseUrl(undefined, "7071")).toBe("http://localhost:7071");
    expect(buildFunctionsBaseUrl("127.0.0.1", "7072")).toBe("http://127.0.0.1:7072");
  });

  it("points the SWA CLI API at the Next.js server, whose routes are the BFF", () => {
    expect(buildSwaStartArgs(undefined, "3000", "4280")).toEqual([
      "start",
      "http://localhost:3000",
      "--swa-config-location",
      ".",
      "--port",
      "4280",
      "--api-devserver-url",
      "http://localhost:3000",
    ]);
  });

  it("provides a project-local SWA CLI install command", () => {
    expect(getSwaCliInstallCommand("pnpm")).toBe("pnpm add -Dw @azure/static-web-apps-cli");
    expect(getSwaCliInstallCommand("npm")).toBe("npm install -D @azure/static-web-apps-cli");
  });

  it("gives C# more startup time before reporting readiness timeout", () => {
    expect(getFunctionsReadinessTimeoutMs("csharp")).toBeGreaterThan(getFunctionsReadinessTimeoutMs("typescript"));
    expect(getFunctionsReadinessTimeoutMs("csharp")).toBeGreaterThan(getFunctionsReadinessTimeoutMs("python"));
  });

  it("recognizes the intermittent Core Tools Python version check failure only for Python", () => {
    const line = "System.ArgumentException: Destination is too short. (Parameter 'destination')";
    expect(isCoreToolsPythonVersionRace("python", line)).toBe(true);
    expect(isCoreToolsPythonVersionRace("typescript", line)).toBe(false);
    expect(isCoreToolsPythonVersionRace("python", "Found Python version 3.12.1")).toBe(false);
  });

  it("reports what it is waiting for until a slow first response arrives", async () => {
    // Like a first Next.js compile: the connection is accepted but the answer is slow.
    const server = http.createServer((_request, response) => { setTimeout(() => response.end("ok"), 1_300); });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as { port: number };
    const log = jest.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const url = `http://127.0.0.1:${port}`;
      await waitForDevServer(url, { label: "Next.js", timeoutMs: 10_000, progressIntervalMs: 300, hint: "first compile" });
      expect(log.mock.calls.flat().join("\n")).toMatch(/Still waiting for Next\.js at http:\/\/127\.0\.0\.1:\d+ \(\d+s elapsed\) — first compile/);
    } finally {
      log.mockRestore();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("fails at once when the awaited process exits, and names the server on timeout", async () => {
    const url = "http://127.0.0.1:1";
    const child = spawn(process.execPath, ["-e", "setTimeout(() => process.exit(3), 100)"]);
    const startedAt = Date.now();
    await expect(waitForDevServer(url, { label: "Next.js", timeoutMs: 60_000, process: child }))
      .rejects.toThrow("Next.js exited before it was ready (exit code: 3)");
    expect(Date.now() - startedAt).toBeLessThan(20_000);
    await expect(waitForDevServer(url, { label: "Next.js", timeoutMs: 60_000, process: child })).rejects.toThrow("exit code: 3");
    await expect(waitForDevServer(url, { label: "Next.js", timeoutMs: 200, intervalMs: 20 }))
      .rejects.toThrow(`Next.js did not become ready at ${url}`);
  });

  it("waits until an HTTP server responds before reporting ready", async () => {
    const server = http.createServer((_request, response) => {
      response.writeHead(404);
      response.end("not found");
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });

    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Failed to determine ephemeral port.");
    }

    try {
      await expect(
        waitForHttpServerReady(`http://127.0.0.1:${address.port}`, 2_000, 50)
      ).resolves.toBe(true);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
    }
  });

  it("builds Python virtual environment paths under functions/.venv", () => {
    const functionsDir = path.join("C:\\repo", "functions");
    const paths = getPythonVirtualEnvPaths(functionsDir);

    expect(paths.venvDir).toBe(path.join(functionsDir, ".venv"));
    expect(paths.binDir.endsWith(process.platform === "win32" ? path.join(".venv", "Scripts") : path.join(".venv", "bin"))).toBe(true);
    expect(paths.pythonExecutable.endsWith(process.platform === "win32" ? path.join("Scripts", "python.exe") : path.join("bin", "python"))).toBe(true);
  });

  it("targets C# bin and obj directories for build cleanup", () => {
    const functionsDir = path.join("C:\\repo", "functions");

    expect(getCSharpFunctionsBuildArtifactPaths(functionsDir)).toEqual([
      path.join(functionsDir, "bin"),
      path.join(functionsDir, "obj"),
    ]);
  });

  it("injects Python virtual environment settings for Functions", () => {
    const functionsDir = path.join("C:\\repo", "functions");
    const env = buildPythonFunctionsEnv({ PATH: "C:\\Windows\\System32" }, functionsDir);
    const expectedBinDir = getPythonVirtualEnvPaths(functionsDir).binDir;

    expect(env.VIRTUAL_ENV).toBe(path.join(functionsDir, ".venv"));
    expect(env.languageWorkers__python__defaultExecutablePath).toBe(
      getPythonVirtualEnvPaths(functionsDir).pythonExecutable
    );
    expect(env.PATH?.startsWith(`${expectedBinDir}${path.delimiter}`)).toBe(true);
  });

  it("passes the resolved Cosmos database name to Azure Functions", () => {
    const baseEnv = { PATH: "test-path", COSMOS_DB_DATABASE_NAME: "BaseDatabase" };
    const env = buildFunctionsCosmosEnvironment(baseEnv, "BaseDatabase_a31f92c4");

    expect(env.COSMOS_DB_DATABASE_NAME).toBe("BaseDatabase_a31f92c4");
    expect(baseEnv.COSMOS_DB_DATABASE_NAME).toBe("BaseDatabase");
  });
});

describe("dev CLI parser", () => {
  it("exposes the Static Web Apps plan option on init", () => {
    const init = createProgram().commands.find((command) => command.name() === "init");
    const option = init?.options.find((candidate) => candidate.long === "--swa-plan");

    expect(option).toBeDefined();
    expect(option?.description).toContain("free | standard");
  });

  async function parseDevOptions(argv: string[]): Promise<DevOptions> {
    let capturedOptions: DevOptions | undefined;
    const logSpy = jest.spyOn(console, "log").mockImplementation(() => undefined);
    const program = createProgram(buildDevCommand(async (options) => {
      capturedOptions = options;
    }, () => undefined));

    program.exitOverride();

    try {
      await program.parseAsync(normalizeDevCommandArgv(argv));
    } finally {
      logSpy.mockRestore();
    }

    expect(capturedOptions).toBeDefined();
    return capturedOptions!;
  }

  it("normalizes dev options placed before the subcommand", () => {
    expect(
      normalizeDevCommandArgv([
        "node",
        "swallowkit",
        "--seed-env",
        "local",
        "--mock-connectors",
        "dev",
        "--port",
        "3001",
      ])
    ).toEqual([
      "node",
      "swallowkit",
      "dev",
      "--seed-env",
      "local",
      "--mock-connectors",
      "--port",
      "3001",
    ]);
  });

  it("keeps non-dev commands unchanged", () => {
    const argv = ["node", "swallowkit", "create-model", "dev", "--connector", "external"];
    expect(normalizeDevCommandArgv(argv)).toEqual(argv);
  });

  it("parses the same dev options regardless of whether they appear before or after the subcommand", async () => {
    const expected = {
      port: "3001",
      functionsPort: "7072",
      host: "127.0.0.1",
      open: true,
      verbose: true,
      noFunctions: true,
      seedEnv: "local",
      mockConnectors: true,
      swaPort: "4290",
      noSwa: true,
    };

    const optionsAfterCommand = await parseDevOptions([
      "node",
      "swallowkit",
      "dev",
      "--port",
      "3001",
      "--functions-port",
      "7072",
      "--host",
      "127.0.0.1",
      "--open",
      "--verbose",
      "--no-functions",
      "--seed-env",
      "local",
      "--mock-connectors",
      "--swa-port",
      "4290",
      "--no-swa",
    ]);

    const optionsBeforeCommand = await parseDevOptions([
      "node",
      "swallowkit",
      "--verbose",
      "--host",
      "127.0.0.1",
      "--seed-env",
      "local",
      "--mock-connectors",
      "--swa-port",
      "4290",
      "--no-swa",
      "--no-functions",
      "--port",
      "3001",
      "--functions-port",
      "7072",
      "--open",
      "dev",
    ]);

    expect(optionsAfterCommand).toMatchObject(expected);
    expect(optionsBeforeCommand).toMatchObject(expected);
    expect({ ...optionsBeforeCommand }).toMatchObject({ ...optionsAfterCommand });
  });

  it("keeps Azure Functions enabled by default", async () => {
    const options = await parseDevOptions([
      "node",
      "swallowkit",
      "dev",
    ]);

    expect(options.noFunctions).toBe(false);
  });
});
