import { Command } from 'commander';
import { spawn, spawnSync, ChildProcess } from 'child_process';
import * as http from 'http';
import * as https from 'https';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import * as net from 'net';
import { CosmosClient, Database, PartitionKeyKind } from '@azure/cosmos';
import { ensureSwallowKitProject, getBackendLanguage, getFrontendFramework, getAuthConfig, normalizeAuthConfig } from '../../core/config';
import { ModelInfo } from '../../core/scaffold/model-parser';
import {
  applyDevSeedEnvironment,
  getContainerNameForModel,
  getDefaultCosmosDatabaseName,
  loadProjectModels,
  resolveLocalCosmosConnectionInfo,
} from './dev-seeds';
import { BackendLanguage } from '../../types';
import { detectFromProject, getCommands } from '../../utils/package-manager';
import {
  buildProjectLocalUvInstallerEnv,
  buildUvPipInstallArgs,
  ensureUvVirtualEnvironment,
  getProjectLocalUvInstallerCommand,
  getProjectLocalUvPaths,
  getPythonProjectRoot,
} from '../../utils/python-uv';
import { ConnectorMockServer } from '../../core/mock/connector-mock-server';
import { createReactDevConfig } from '../../utils/react-dev';
import { MachineCommandError } from '../../machine/errors';

export interface DevOptions {
  port?: string;
  functionsPort?: string;
  bffPort?: string;
  host?: string;
  open?: boolean;
  verbose?: boolean;
  noFunctions?: boolean;
  seedEnv?: string;
  mockConnectors?: boolean;
  swaPort?: string;
  noSwa?: boolean;
}

type ParsedDevActionOptions = DevOptions & {
  functions?: boolean;
  swa?: boolean;
};

interface FunctionsCoreToolsCommand {
  command: string;
  argsPrefix: string[];
  label: string;
}

const MINIMUM_CSHARP_CORE_TOOLS_VERSION = '4.6.0';
/** The first Next.js compile without .next can take minutes on a slow machine. A dead process fails at once. */
const FRONTEND_READINESS_TIMEOUT_MS = 300_000;
const SWA_READINESS_TIMEOUT_MS = 60_000;
const NPM_CORE_TOOLS_PACKAGE = 'azure-functions-core-tools@4';

function normalizeParsedDevOptions(options: ParsedDevActionOptions): DevOptions {
  return {
    ...options,
    noFunctions: options.noFunctions ?? options.functions === false,
    noSwa: options.noSwa ?? options.swa === false,
  };
}

export function buildFunctionsStartArgs(functionsPort: string, backendLanguage: BackendLanguage = 'typescript'): string[] {
  return [...(backendLanguage === 'csharp' ? [] : ['start']), '--port', functionsPort];
}

export function parseCoreToolsVersion(output: string): string | null {
  const match = output.match(/\d+\.\d+\.\d+/);
  return match ? match[0] : null;
}

export function compareVersionNumbers(left: string, right: string): number {
  const leftParts = left.split('.').map((value) => Number.parseInt(value, 10));
  const rightParts = right.split('.').map((value) => Number.parseInt(value, 10));
  const length = Math.max(leftParts.length, rightParts.length);

  for (let index = 0; index < length; index += 1) {
    const leftPart = leftParts[index] ?? 0;
    const rightPart = rightParts[index] ?? 0;

    if (leftPart !== rightPart) {
      return leftPart - rightPart;
    }
  }

  return 0;
}

export function buildFunctionsCoreToolsCommand(
  backendLanguage: BackendLanguage,
  installedVersion: string | null
): FunctionsCoreToolsCommand {
  if (
    backendLanguage === 'csharp' &&
    (!installedVersion || compareVersionNumbers(installedVersion, MINIMUM_CSHARP_CORE_TOOLS_VERSION) < 0)
  ) {
    const reason = installedVersion
      ? `installed func ${installedVersion} is too old for C# isolated`
      : 'func is not installed';

    return {
      command: 'npm',
      argsPrefix: ['exec', '--yes', '--package', NPM_CORE_TOOLS_PACKAGE, '--', 'dotnet', 'run', '--no-launch-profile', '--'],
      label: `dotnet run with npm ${NPM_CORE_TOOLS_PACKAGE} (${reason})`,
    };
  }

  return {
    command: backendLanguage === 'csharp' ? 'dotnet' : 'func',
    argsPrefix: backendLanguage === 'csharp' ? ['run', '--no-launch-profile', '--'] : [],
    label: backendLanguage === 'csharp' ? 'dotnet run' : installedVersion ? `func ${installedVersion}` : 'func',
  };
}

export function buildNextDevArgs(pm: string, port: string): string[] {
  const baseArgs = ['next', 'dev', '--port', port, '--webpack'];
  return pm === 'pnpm' ? ['exec', ...baseArgs] : baseArgs;
}

export function buildFunctionsBaseUrl(host: string | undefined, functionsPort: string): string {
  return `http://${host || 'localhost'}:${functionsPort}`;
}

/**
 * SWA CLI answers /api/* itself (404) unless it is told where the API runs. React has a separate
 * managed Functions BFF; Next.js serves its BFF routes from the frontend server.
 */
export function buildSwaStartArgs(host: string | undefined, frontendPort: string, swaPort: string, bffPort = frontendPort): string[] {
  return [
    'start',
    `http://${host || 'localhost'}:${frontendPort}`,
    '--swa-config-location',
    '.',
    '--port',
    swaPort,
    '--api-devserver-url',
    buildFunctionsBaseUrl(host, bffPort),
  ];
}

export function buildReactDevArgs(pm: string, port: string, host = 'localhost', configPath?: string): string[] {
  const args = ['vite', '--port', port, '--host', host, '--strictPort', ...(configPath ? ['--config', configPath] : [])];
  return pm === 'pnpm' ? ['exec', ...args] : args;
}

export function getSwaCliInstallCommand(pm: string): string {
  return pm === 'pnpm'
    ? 'pnpm add -Dw @azure/static-web-apps-cli'
    : 'npm install -D @azure/static-web-apps-cli';
}

export function getFunctionsReadinessTimeoutMs(backendLanguage: BackendLanguage): number {
  return backendLanguage === 'csharp' ? 90_000 : 30_000;
}

export async function waitForHttpServerReady(
  url: string,
  timeoutMs = 30_000,
  intervalMs = 500
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() <= deadline) {
    if (await probeHttpServer(url)) {
      return true;
    }

    if (Date.now() + intervalMs > deadline) {
      break;
    }

    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }

  return probeHttpServer(url);
}

export interface DevServerWaitOptions {
  /** Name shown while waiting and in errors. */
  label: string;
  timeoutMs: number;
  /** Fail as soon as this process exits instead of waiting for the timeout. */
  process?: ChildProcess;
  /** Extra explanation appended to progress messages. */
  hint?: string;
  intervalMs?: number;
  probeTimeoutMs?: number;
  progressIntervalMs?: number;
}

/** Wait for a dev server that may compile on its first request, reporting progress while it does. */
export async function waitForDevServer(url: string, options: DevServerWaitOptions): Promise<void> {
  const { label, timeoutMs, process: child, hint, intervalMs = 500, probeTimeoutMs = 10_000, progressIntervalMs = 10_000 } = options;
  const startedAt = Date.now();
  const elapsedSeconds = () => Math.round((Date.now() - startedAt) / 1000);
  const exitError = (code: number | null, signal: NodeJS.Signals | null) =>
    new Error(`${label} exited before it was ready (${signal ? `signal: ${signal}` : `exit code: ${code}`})`);
  if (child && (child.exitCode !== null || child.signalCode !== null)) throw exitError(child.exitCode, child.signalCode);

  let finished = false;
  let onExit: ((code: number | null, signal: NodeJS.Signals | null) => void) | undefined;
  const exited = new Promise<never>((_resolve, reject) => {
    onExit = (code, signal) => reject(exitError(code, signal));
    child?.once('exit', onExit);
  });
  const progress = setInterval(() => {
    console.log(`⏳ Still waiting for ${label} at ${url} (${elapsedSeconds()}s elapsed)${hint ? ` — ${hint}` : ''}`);
  }, progressIntervalMs);

  const poll = async (): Promise<void> => {
    while (!finished) {
      const remainingMs = timeoutMs - (Date.now() - startedAt);
      if (remainingMs <= 0) throw new Error(`${label} did not become ready at ${url} within ${Math.round(timeoutMs / 1000)}s`);
      if (await probeHttpServer(url, Math.min(probeTimeoutMs, remainingMs))) return;
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  };

  try {
    await Promise.race([poll(), exited]);
  } finally {
    finished = true;
    clearInterval(progress);
    if (onExit) child?.removeListener('exit', onExit);
  }
}

/**
 * Core Tools collects `python --version` from stdout and stderr on two threads into one unsynchronized
 * buffer (PythonHelpers.VerifyVersion), which occasionally fails with this message. Starting again works.
 */
const CORE_TOOLS_PYTHON_VERSION_RACE = 'Destination is too short';

export function isCoreToolsPythonVersionRace(backendLanguage: BackendLanguage, outputLine: string): boolean {
  return backendLanguage === 'python' && outputLine.includes(CORE_TOOLS_PYTHON_VERSION_RACE);
}

export function getPythonVirtualEnvPaths(functionsDir: string): {
  venvDir: string;
  binDir: string;
  pythonExecutable: string;
} {
  const venvDir = path.join(functionsDir, '.venv');
  const binDir = process.platform === 'win32'
    ? path.join(venvDir, 'Scripts')
    : path.join(venvDir, 'bin');
  const pythonExecutable = process.platform === 'win32'
    ? path.join(binDir, 'python.exe')
    : path.join(binDir, 'python');

  return { venvDir, binDir, pythonExecutable };
}

export function getCSharpFunctionsBuildArtifactPaths(functionsDir: string): string[] {
  return [
    path.join(functionsDir, 'bin'),
    path.join(functionsDir, 'obj'),
  ];
}

export function buildPythonFunctionsEnv(baseEnv: NodeJS.ProcessEnv, functionsDir: string): NodeJS.ProcessEnv {
  const { venvDir, binDir, pythonExecutable } = getPythonVirtualEnvPaths(functionsDir);
  const pathKey = getPathEnvKey(baseEnv);
  const currentPath = baseEnv[pathKey] || '';

  return {
    ...baseEnv,
    [pathKey]: currentPath ? `${binDir}${path.delimiter}${currentPath}` : binDir,
    VIRTUAL_ENV: venvDir,
    languageWorkers__python__defaultExecutablePath: pythonExecutable,
  };
}

export function buildFunctionsCosmosEnvironment(
  baseEnv: NodeJS.ProcessEnv,
  databaseName: string
): NodeJS.ProcessEnv {
  return {
    ...baseEnv,
    COSMOS_DB_DATABASE_NAME: databaseName,
  };
}

function getPathEnvKey(env: NodeJS.ProcessEnv): string {
  return Object.keys(env).find((key) => key.toUpperCase() === 'PATH') || 'PATH';
}

function prependToPathEnv(env: NodeJS.ProcessEnv, entry: string): NodeJS.ProcessEnv {
  const pathKey = getPathEnvKey(env);
  const currentPath = env[pathKey] || '';

  return {
    ...env,
    [pathKey]: currentPath ? `${entry}${path.delimiter}${currentPath}` : entry,
  };
}

/**
 * Check if Azure Functions Core Tools is installed
 */
async function checkCoreTools(): Promise<boolean> {
  return checkCommand('func', ['--version']);
}

async function checkCommand(
  command: string,
  args: string[] = ['--version'],
  options?: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    shell?: boolean;
  }
): Promise<boolean> {
  return new Promise((resolve) => {
    const checkProcess = spawn(command, args, {
      cwd: options?.cwd,
      env: options?.env ?? process.env,
      shell: options?.shell ?? true,
      stdio: 'pipe',
    });

    checkProcess.on('close', (code) => {
      resolve(code === 0);
    });

    checkProcess.on('error', () => {
      resolve(false);
    });
  });
}

async function resolveProjectLocalUvCommand(projectRoot: string): Promise<{ command: string; env: NodeJS.ProcessEnv }> {
  const uvEnv = { ...process.env };
  const { localUvExecutable } = getProjectLocalUvPaths(projectRoot);

  if (await checkCommand('uv', ['--version'], { shell: false })) {
    return { command: 'uv', env: uvEnv };
  }

  if (fs.existsSync(localUvExecutable) && await checkCommand(localUvExecutable, ['--version'], { shell: false })) {
    return { command: localUvExecutable, env: uvEnv };
  }

  console.log('📦 Installing project-local uv...');
  const installer = getProjectLocalUvInstallerCommand();
  await runCommand(
    installer.command,
    installer.args,
    projectRoot,
    'uv installation',
    buildProjectLocalUvInstallerEnv(process.env, projectRoot),
    false
  );

  if (!(fs.existsSync(localUvExecutable) && await checkCommand(localUvExecutable, ['--version'], { shell: false }))) {
    throw new Error('Failed to install project-local uv.');
  }

  return { command: localUvExecutable, env: uvEnv };
}

async function getCommandPath(command: string): Promise<string | null> {
  const locator = process.platform === 'win32' ? 'where' : 'which';
  const result = await captureCommandOutput(locator, [command]);
  const firstLine = result
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);

  return firstLine || null;
}

async function resolveInstalledCoreToolsVersion(): Promise<string | null> {
  if (!(await checkCoreTools())) {
    return null;
  }

  try {
    return parseCoreToolsVersion(await captureCommandOutput('func', ['--version']));
  } catch {
    return null;
  }
}

async function captureCommandOutput(
  command: string,
  args: string[],
  cwd?: string,
  env?: NodeJS.ProcessEnv
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';

    child.stdout?.on('data', (data) => {
      stdout += data.toString();
    });

    child.stderr?.on('data', (data) => {
      stderr += data.toString();
    });

    child.on('close', (code) => {
      if (code === 0) {
        resolve(stdout);
      } else {
        reject(new Error(stderr || stdout || `${command} exited with code ${code}`));
      }
    });

    child.on('error', reject);
  });
}

async function probeHttpServer(url: string, timeoutMs = 1000): Promise<boolean> {
  return new Promise((resolve) => {
    const target = new URL(url);
    const requestFactory = target.protocol === 'https:' ? https.request : http.request;
    let settled = false;
    const finish = (value: boolean) => {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };

    const request = requestFactory(
      {
        hostname: target.hostname,
        port: target.port,
        path: target.pathname || '/',
        method: 'GET',
        timeout: timeoutMs,
      },
      (response) => {
        response.resume();
        finish(true);
      }
    );

    request.on('timeout', () => {
      request.destroy();
      finish(false);
    });
    request.on('error', () => finish(false));
    request.end();
  });
}

async function resolvePythonRuntimeDetails(
  functionsDir: string,
  env: NodeJS.ProcessEnv
): Promise<{ version: string; architecture: string }> {
  const { pythonExecutable } = getPythonVirtualEnvPaths(functionsDir);
  const output = await captureCommandOutput(
    pythonExecutable,
    [
      '-c',
      'import platform; import sys; print(str(sys.version_info.major) + "." + str(sys.version_info.minor)); print(platform.machine())',
    ],
    functionsDir,
    env
  );
  const [version, architecture] = output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);

  if (!version || !architecture) {
    throw new Error('Failed to determine Python runtime details.');
  }

  return { version, architecture };
}

async function bridgePythonCoreToolsForWindowsArm64(
  functionsDir: string,
  env: NodeJS.ProcessEnv
): Promise<NodeJS.ProcessEnv> {
  if (process.platform !== 'win32' || process.arch !== 'arm64') {
    return env;
  }

  const funcPath = await getCommandPath('func');
  if (!funcPath) {
    return env;
  }

  const { version, architecture } = await resolvePythonRuntimeDetails(functionsDir, env);
  if (architecture.toUpperCase() !== 'AMD64') {
    return env;
  }

  const coreToolsRoot = path.dirname(funcPath);
  const armWorkerDir = path.join(coreToolsRoot, 'workers', 'python', version, 'WINDOWS', 'Arm64');
  if (fs.existsSync(armWorkerDir)) {
    return env;
  }

  const x64WorkerDir = path.join(coreToolsRoot, 'workers', 'python', version, 'WINDOWS', 'X64');
  if (!fs.existsSync(x64WorkerDir)) {
    return env;
  }

  const patchedRoot = path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
    'SwallowKit',
    'azure-functions-core-tools-python-bridge'
  );

  if (!fs.existsSync(path.join(patchedRoot, 'func.exe'))) {
    console.log('🩹 Creating a local Azure Functions Core Tools bridge for Windows Arm64 Python...');
    fs.mkdirSync(path.dirname(patchedRoot), { recursive: true });
    fs.cpSync(coreToolsRoot, patchedRoot, { recursive: true });
  }

  const patchedArmWorkerDir = path.join(patchedRoot, 'workers', 'python', version, 'WINDOWS', 'Arm64');
  const patchedX64WorkerDir = path.join(patchedRoot, 'workers', 'python', version, 'WINDOWS', 'X64');
  if (!fs.existsSync(patchedArmWorkerDir) && fs.existsSync(patchedX64WorkerDir)) {
    fs.cpSync(patchedX64WorkerDir, patchedArmWorkerDir, { recursive: true });
  }

  console.log(`🩹 Using bridged Azure Functions Core Tools from ${patchedRoot}`);
  return prependToPathEnv(env, patchedRoot);
}

async function preparePythonFunctionsEnvironment(functionsDir: string): Promise<NodeJS.ProcessEnv> {
  const projectRoot = getPythonProjectRoot(functionsDir);
  const { command: uvCommand, env: uvEnv } = await resolveProjectLocalUvCommand(projectRoot);
  const { venvDir } = getPythonVirtualEnvPaths(functionsDir);
  const pythonExecutable = await ensureUvVirtualEnvironment(uvCommand, venvDir, functionsDir, uvEnv);

  console.log('📦 Installing Python Azure Functions dependencies with uv...');
  await runCommand(
    uvCommand,
    buildUvPipInstallArgs(pythonExecutable, 'requirements.txt'),
    functionsDir,
    'python dependency installation',
    uvEnv,
    false
  );

  const pythonEnv = buildPythonFunctionsEnv(uvEnv, functionsDir);
  return bridgePythonCoreToolsForWindowsArm64(functionsDir, pythonEnv);
}

/**
 * Check if Cosmos DB Emulator is running by checking if port 8081 is open
 */
async function checkCosmosDBEmulator(): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    
    const timeout = setTimeout(() => {
      socket.destroy();
      resolve(false);
    }, 2000);
    
    socket.on('connect', () => {
      clearTimeout(timeout);
      socket.destroy();
      resolve(true);
    });
    
    socket.on('error', () => {
      clearTimeout(timeout);
      resolve(false);
    });
    
    socket.connect(8081, 'localhost');
  });
}

/** Standard Azurite endpoints for a Durable Azure Storage connection using the development shortcut. */
export function getDurableAzuritePorts(functionsDir: string, env: NodeJS.ProcessEnv): number[] {
  const read = (file: string) => {
    try { return fs.readFileSync(path.join(functionsDir, file), 'utf-8'); }
    catch { return ''; }
  };
  const readJson = (file: string) => {
    try { return JSON.parse(read(file)); }
    catch { return {}; } // Core Tools reports invalid local configuration itself.
  };
  const durable = readJson('host.json').extensions?.durableTask;
  const projectFile = fs.readdirSync(functionsDir).find(file => file.endsWith('.csproj'));
  const dependencies = [read('package.json'), read('requirements.txt'), projectFile ? read(projectFile) : ''];
  if (!durable && !dependencies.some(value => /durable[-.]?functions|azure-functions-durable|extensions\.durabletask/i.test(value))) return [];
  const values = readJson('local.settings.json').Values ?? {};
  const setting = (name: string) => env[name] ?? values[name];
  const storage = durable?.storageProvider;
  const prefix = 'AzureFunctionsJobHost__extensions__durableTask__storageProvider__';
  const provider = setting(prefix + 'type') ?? storage?.type ?? 'azureStorage';
  if (typeof provider !== 'string' || provider.toLowerCase() !== 'azurestorage') return [];
  const connection = setting(prefix + 'connectionName') ?? storage?.connectionName ??
    storage?.connectionStringName ?? 'AzureWebJobsStorage';
  const value = setting(connection);
  return typeof value === 'string' && /^UseDevelopmentStorage=true;?$/i.test(value.trim()) ? [10000, 10001, 10002] : [];
}

async function warnIfDurableAzuriteUnavailable(functionsDir: string, env: NodeJS.ProcessEnv): Promise<void> {
  const ports = getDurableAzuritePorts(functionsDir, env);
  const reachable = await Promise.all(ports.map(port => new Promise<boolean>(resolve => {
    const socket = net.connect(port, '127.0.0.1');
    const finish = (connected: boolean) => { socket.destroy(); resolve(connected); };
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.setTimeout(500, () => finish(false));
  })));
  const missing = ports.filter((_, index) => !reachable[index]);
  if (missing.length) {
    console.warn(`⚠️  Durable Functions uses UseDevelopmentStorage=true. Start Azurite manually (unreachable ports: ${missing.join(', ')}).`);
  }
}

export async function assertDevPortAvailable(port: number, host: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const server = net.createServer();
    server.once('error', error => reject(new Error(`Development port ${port} on ${host} is unavailable: ${error.message}`)));
    server.listen({ port, host, exclusive: true }, () => server.close(error => error ? reject(error) : resolve()));
  });
}

function stopDevProcesses(processes: ChildProcess[]): void {
  const active = processes.filter(child => child.pid && !child.killed && child.exitCode === null && child.signalCode === null);
  if (process.platform === 'win32' && active.length) {
    // Windows shell termination alone leaves Vite, Core Tools, and SWA running.
    const ids = active.map(child => child.pid).join(',');
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `$all = @(Get-CimInstance Win32_Process); function Stop-OwnedTree([int]$id) { foreach ($child in ($all | Where-Object ParentProcessId -eq $id)) { Stop-OwnedTree $child.ProcessId }; Stop-Process -Id $id -Force -ErrorAction SilentlyContinue }; foreach ($id in @(${ids})) { Stop-OwnedTree $id }`,
    ], { windowsHide: true, encoding: 'utf8' });
    if (result.error || result.status !== 0) {
      console.error('❌ Could not stop all development subprocesses:', result.error?.message || result.stderr);
    }
  } else {
    for (const child of active) child.kill();
  }
}

export function buildDevCommand(
  runDevEnvironment: (options: DevOptions) => Promise<void> = startDevEnvironment,
  verifyProject: (commandName: string, projectRoot?: string) => void = ensureSwallowKitProject
): Command {
  return new Command()
    .name('dev')
    .description('Start SwallowKit frontend, BFF, and standalone Azure Functions')
    .option('-p, --port <port>', 'Frontend dev server port', '3000')
    .option('-f, --functions-port <port>', 'Azure Functions port', '7071')
    .option('--bff-port <port>', 'React managed BFF Functions port', '7073')
    .option('--host <host>', 'Host name', 'localhost')
    .option('--open', 'Open browser automatically', false)
    .option('--verbose', 'Show verbose logs', false)
    .option('--no-functions', 'Skip Azure Functions startup')
    .option('--seed-env <environment>', 'Replace Cosmos DB Emulator data from dev-seeds/<environment> before startup')
    .option('--mock-connectors', 'Start mock server for connector models (serves Zod-generated data)', false)
    .option('--swa-port <port>', 'SWA routing/authentication emulator port', '4280')
    .option('--no-swa', 'Skip SWA routing/authentication emulation (React direct access has no same-origin API)')
    .action(async (options: ParsedDevActionOptions) => {
      const normalizedOptions = normalizeParsedDevOptions(options);

      // SwallowKit プロジェクトディレクトリかどうかを検証
      verifyProject("dev");

      console.log('🚀 Starting SwallowKit development environment...');
      if (normalizedOptions.verbose) {
        console.log('⚙️  Options:', normalizedOptions);
      }

      await runDevEnvironment(normalizedOptions);
    });
}

export const devCommand = buildDevCommand();

type CosmosInitializationResult =
  | { status: 'initialized'; endpoint: string; key: string; databaseName: string; models: ModelInfo[] }
  /** No local Cosmos DB connection is configured. Failures throw instead of returning a result. */
  | { status: 'skipped'; isolatedDatabaseName?: string };

const CONNECTION_ERROR_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'EPIPE',
  'REQUEST_SEND_ERROR', 'TimeoutError',
]);

function isConnectionError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const { code, cause } = error as Error & { code?: unknown; cause?: unknown };
  return (typeof code === 'string' && CONNECTION_ERROR_CODES.has(code)) || isConnectionError(cause);
}

/** Lines that explain why `dev` stopped, with guidance that matches the cause. */
export function formatDevFailure(error: unknown, verbose = false): string[] {
  const message = error instanceof Error
    ? error.message || String((error as NodeJS.ErrnoException).code ?? error.name)
    : String(error);
  // Messages from failed child processes can embed the child's stack trace.
  const shownMessage = verbose ? message : message.split('\n').filter((line) => !/^\s+at /.test(line)).join('\n');
  const lines = [`❌ Failed to start development environment: ${shownMessage}`];

  if (error instanceof MachineCommandError) {
    const details = (error.details ?? {}) as Record<string, unknown>;
    const entries: Array<[string, unknown]> = [
      ['File', details.filePath ?? details.modelPath],
      ['Schema', details.schemaName ?? details.model],
      ['Field', details.field],
      ['Reason', [details.reason, details.explanation].filter(Boolean).join(': ') || error.code],
      ['How to fix', details.nextAction],
    ];
    for (const [label, value] of entries) {
      if (typeof value === 'string' && value) lines.push(`   ${label}: ${value}`);
    }
  } else if (isConnectionError(error)) {
    lines.push('💡 Make sure Cosmos DB Emulator is running');
  }

  if (verbose && error instanceof Error && error.stack) {
    lines.push(`Stack trace: ${error.stack}`);
    const cause = (error as Error & { cause?: unknown }).cause;
    if (cause instanceof Error && cause.stack) lines.push(`Caused by: ${cause.stack}`);
  }
  return lines;
}

async function createModelContainer(database: Database, model: ModelInfo): Promise<void> {
  const containerName = getContainerNameForModel(model);
  // Try the full partition key definition first, then the simple one.
  try {
    console.log(`🔧 Creating container "${containerName}" with partition key ${model.partitionKey}...`);
    const containerResponse = await database.containers.createIfNotExists({
      id: containerName,
      partitionKey: { paths: [model.partitionKey], kind: PartitionKeyKind.Hash, version: 2 },
    });
    console.log(`✅ Container "${containerName}" ready (status: ${containerResponse.statusCode})`);
    return;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.log(`⚠️  Failed with full partition key definition: ${message}`);
    console.log(`🔄 Retrying with simple partition key...`);
  }

  try {
    const containerResponse = await database.containers.createIfNotExists({
      id: containerName,
      partitionKey: { paths: [model.partitionKey] },
    });
    console.log(`✅ Container "${containerName}" ready (status: ${containerResponse.statusCode})`);
  } catch (error: unknown) {
    const { message, code } = error as { message?: string; code?: unknown };
    throw Object.assign(
      new Error(`Failed to create container "${containerName}"${code === undefined ? '' : ` (code: ${code})`}: ${message ?? error}`),
      { cause: error }
    );
  }
}

async function initializeCosmosDB(databaseName: string, options: DevOptions): Promise<CosmosInitializationResult> {
  const connectionInfoResult = resolveLocalCosmosConnectionInfo(databaseName);
  if (!connectionInfoResult.ok) {
    if (connectionInfoResult.reason === 'invalid-connection-string') {
      throw new Error(
        `Invalid CosmosDBConnection format in ${connectionInfoResult.localSettingsPath}. Expected AccountEndpoint=...;AccountKey=...;`
      );
    }
    console.log(connectionInfoResult.reason === 'missing-local-settings'
      ? '⚠️  local.settings.json not found. Skipping Cosmos DB initialization.'
      : '⚠️  CosmosDBConnection not found in local.settings.json. Skipping Cosmos DB initialization.');
    return { status: 'skipped', isolatedDatabaseName: connectionInfoResult.isolatedDatabaseName };
  }

  console.log('🗄️  Initializing Cosmos DB...');
  const { endpoint, key, databaseName: dbName, worktreeIsolationEnabled } = connectionInfoResult.value;
  console.log(`📦 Cosmos DB database: ${dbName}`);
  if (worktreeIsolationEnabled) {
    console.log('🌳 Worktree isolation: enabled');
  }

  // Analyze models before touching Cosmos DB so a failure leaves nothing behind. Containers need only
  // the model name and partition key, but the connector mock server generates data from every field.
  const models = await loadProjectModels(undefined, { tolerateUnsupportedFields: !options.mockConnectors });
  for (const warning of models.flatMap((model) => model.parserWarnings)) {
    if (warning.startsWith('schema-field-unsupported:')) console.warn(`⚠️  ${warning}`);
  }

  const client = new CosmosClient({ endpoint, key });
  const { database } = await client.databases.createIfNotExists({ id: dbName });
  console.log(`✅ Database "${dbName}" ready`);
  for (const model of models) {
    await createModelContainer(database, model);
  }

  console.log('✅ Cosmos DB initialization complete\n');
  return { status: 'initialized', endpoint, key, databaseName: dbName, models };
}

/**
 * Initialize and optionally seed Cosmos DB. Returns the database name Functions must use, or undefined
 * to keep the configured one. Throws when Functions must not start.
 */
async function prepareCosmosForFunctions(options: DevOptions): Promise<string | undefined> {
  const result = await initializeCosmosDB(getDefaultCosmosDatabaseName(), options);
  if (result.status === 'skipped') {
    if (options.seedEnv) {
      console.warn(`⚠️  Seed environment "${options.seedEnv}" was not applied because no Cosmos DB connection is configured.`);
    }
    return result.isolatedDatabaseName;
  }

  if (options.seedEnv) {
    await applyDevSeedEnvironment({
      client: new CosmosClient({ endpoint: result.endpoint, key: result.key }),
      databaseName: result.databaseName,
      environment: options.seedEnv,
      models: result.models,
    });
  }
  return result.databaseName;
}

export async function startDevEnvironment(options: DevOptions) {
  const port = options.port || '3000';
  const functionsPort = options.functionsPort || '7071';
  const swaPort = options.swaPort || '4280';
  const bffPort = options.bffPort || '7073';
  
  // Detect package manager from project lockfile
  const pm = detectFromProject();
  const pmCmd = getCommands(pm);
  const backendLanguage = getBackendLanguage();
  const react = getFrontendFramework() === 'react';
  const frontendLabel = react ? 'React/Vite' : 'Next.js';
  const authConfig = getAuthConfig();
  const normalizedAuth = normalizeAuthConfig(authConfig);
  const authSchemes = Object.values(normalizedAuth?.schemes ?? {});
  const swaScheme = authSchemes.find(scheme => scheme.provider === 'swa');
  const useSwaEmulator = (react || Boolean(swaScheme)) && !options.noSwa;
  const swaCommand = useSwaEmulator ? await resolveSwaCliCommand(process.cwd()) : null;

  if (useSwaEmulator && !swaCommand) {
    const installCommand = getSwaCliInstallCommand(pm);
    console.error('❌ SWA routing/authentication requires Azure Static Web Apps CLI for local development.');
    console.error('   Install it in this project and retry:');
    console.error(`\n   ${installCommand}\n`);
    process.exitCode = 1;
    return;
  }
  
  // プロセスを管理する配列
  const processes: ChildProcess[] = [];
  let functionsEnv: NodeJS.ProcessEnv = process.env;
  let mockServer: ConnectorMockServer | null = null;
  let envLocalPath = '';
  let envLocalDefaultUrl = ''; // default Functions URL to restore on shutdown
  const functionsBaseUrl = buildFunctionsBaseUrl(options.host, functionsPort);
  let functionsReadinessPromise: Promise<boolean> | null = null;
  let functionsReady = !!options.noFunctions;
  let reactDevConfigCleanup: (() => void) | undefined;
  const cleanupReactDevConfig = () => {
    reactDevConfigCleanup?.();
    reactDevConfigCleanup = undefined;
  };
  process.once('exit', cleanupReactDevConfig);

  // Cleanup processes on Ctrl+C
  process.on('SIGINT', async () => {
    console.log('\n🛑 Stopping development servers...');
    // Restore .env.local to default Functions port on shutdown
    if (envLocalPath && envLocalDefaultUrl) {
      try {
        if (fs.existsSync(envLocalPath)) {
          const content = fs.readFileSync(envLocalPath, 'utf-8');
          if (content.includes('BACKEND_FUNCTIONS_BASE_URL=') &&
              !content.includes(`BACKEND_FUNCTIONS_BASE_URL=${envLocalDefaultUrl}`)) {
            const restored = content.replace(
              /^BACKEND_FUNCTIONS_BASE_URL=.*/m,
              `BACKEND_FUNCTIONS_BASE_URL=${envLocalDefaultUrl}`
            );
            fs.writeFileSync(envLocalPath, restored, 'utf-8');
          }
        }
      } catch { /* ignore */ }
    }
    if (mockServer) {
      await mockServer.stop();
    }
    stopDevProcesses(processes);
    process.exit(0);
  });

  try {
    if (react) {
      const ports = [port, bffPort, ...(!options.noFunctions ? [functionsPort] : []), ...(useSwaEmulator ? [swaPort] : []), ...(options.mockConnectors ? [String(Number(functionsPort) + 1)] : [])];
      if (ports.some(value => !/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 65535) || new Set(ports).size !== ports.length) {
        throw new Error('Frontend, BFF, standalone Functions, mock, and SWA ports must be valid and distinct');
      }
      for (const value of ports) await assertDevPortAvailable(Number(value), options.host || 'localhost');
      const coreToolsVersion = await resolveInstalledCoreToolsVersion();
      if (!coreToolsVersion || compareVersionNumbers(coreToolsVersion, '4.0.0') < 0) {
        throw new Error('React BFF requires Azure Functions Core Tools v4. Install it explicitly before running dev.');
      }
    }
    // 1. Check for Next.js project
    const packageJsonPath = path.join(process.cwd(), 'package.json');
    const nextConfigPathJs = path.join(process.cwd(), 'next.config.js');
    const nextConfigPathTs = path.join(process.cwd(), 'next.config.ts');
    const nextConfigPathMjs = path.join(process.cwd(), 'next.config.mjs');
    
    if (!fs.existsSync(packageJsonPath)) {
      console.log('❌ package.json not found.');
      console.log('💡 Please run this command in the root directory of a SwallowKit project.');
      process.exit(1);
    }

    if (!react && !fs.existsSync(nextConfigPathJs) && !fs.existsSync(nextConfigPathTs) && !fs.existsSync(nextConfigPathMjs)) {
      console.log('⚠️  next.config file not found. Is this a Next.js project?');
    }

    // 2. Check if Azure Functions exists
    const functionsDir = path.join(process.cwd(), 'functions');
    const hasFunctions = fs.existsSync(functionsDir) && hasFunctionsProject(functionsDir, backendLanguage);

    let functionsCoreToolsCommand: FunctionsCoreToolsCommand | null = null;
    let installedCoreToolsVersion: string | null = null;

    if (hasFunctions && !options.noFunctions) {
      installedCoreToolsVersion = await resolveInstalledCoreToolsVersion();
      functionsCoreToolsCommand = buildFunctionsCoreToolsCommand(backendLanguage, installedCoreToolsVersion);

      if (functionsCoreToolsCommand.command === 'func' && !installedCoreToolsVersion) {
        console.log('');
        console.log('⚠️  Azure Functions Core Tools not found.');
        console.log('');
        
        // Prompt user for installation
        const readline = await import('readline');
        const rl = readline.createInterface({
          input: process.stdin,
          output: process.stdout
        });
        
        const answer = await new Promise<string>((resolve) => {
          rl.question('Would you like to install Azure Functions Core Tools? (y/n): ', resolve);
        });
        rl.close();
        
        if (answer.toLowerCase() === 'y' || answer.toLowerCase() === 'yes') {
          console.log('📦 Installing Azure Functions Core Tools...');
          console.log('   This may take a few minutes.');
          
          const installProcess = spawn(pm, pm === 'pnpm' ? ['add', '-g', 'azure-functions-core-tools@4'] : ['install', '-g', 'azure-functions-core-tools@4'], {
            shell: true,
            stdio: 'inherit',
          });
          
          await new Promise<void>((resolve, reject) => {
            installProcess.on('close', (code) => {
              if (code === 0) {
                console.log('✅ Azure Functions Core Tools installed successfully.');
                resolve();
              } else {
                console.error('❌ Installation failed.');
                console.log('💡 Please install manually:');
                console.log(`   ${pmCmd.addGlobal} azure-functions-core-tools@4`);
                reject(new Error(`Installation failed with code ${code}`));
              }
            });
            installProcess.on('error', reject);
          });
        } else {
          console.log('');
          console.log('ℹ️  Skipping Azure Functions startup.');
          console.log('💡 To install later:');
          console.log(`   ${pmCmd.addGlobal} azure-functions-core-tools@4`);
          console.log('');
          // Skip Azure Functions startup
          options.noFunctions = true;
        }
      } else if (functionsCoreToolsCommand.command !== 'func') {
        console.log(`ℹ️  Using ${functionsCoreToolsCommand.label}.`);
      }
      
      if (!options.noFunctions) {
        // Check if Cosmos DB Emulator is running
        const cosmosRunning = await checkCosmosDBEmulator();
        
        if (!cosmosRunning) {
          console.log('');
          console.log('❌ Cosmos DB Emulator is not running.');
          console.log('');
          console.log('💡 Please start Cosmos DB Emulator manually:');
          console.log('   C:\\Program Files\\Azure Cosmos DB Emulator\\CosmosDB.Emulator.exe');
          console.log('');
          console.log('   Or search for "Azure Cosmos DB Emulator" in the Start menu.');
          console.log('');
          process.exit(1);
        }
        
        // Initialize Cosmos DB before starting Functions
        const functionsDatabaseName = await prepareCosmosForFunctions(options);

        console.log('');
        console.log('🚀 Starting Azure Functions...');

        if (backendLanguage === 'typescript') {
          const functionsNodeModules = path.join(functionsDir, 'node_modules');
          if (!fs.existsSync(functionsNodeModules)) {
            console.log('📦 Installing Azure Functions dependencies...');
            await runCommand(pm, ['install'], functionsDir, `${pm} install`);
          }
        } else if (backendLanguage === 'csharp') {
          console.log('ℹ️  C# Azure Functions can take longer on cold start while the worker builds.');
        } else {
          functionsEnv = await preparePythonFunctionsEnvironment(functionsDir);
        }

        if (functionsDatabaseName) {
          functionsEnv = buildFunctionsCosmosEnvironment(functionsEnv, functionsDatabaseName);
        }
      }
    }

    if (hasFunctions && !options.noFunctions) {
      await warnIfDurableAzuriteUnavailable(functionsDir, functionsEnv);
      // Build shared package before starting Functions
      const sharedDir = path.join(process.cwd(), 'shared');
      const sharedPkgPath = path.join(sharedDir, 'package.json');
      if (fs.existsSync(sharedDir) && fs.existsSync(sharedPkgPath)) {
        const sharedPkg = JSON.parse(fs.readFileSync(sharedPkgPath, 'utf-8'));
        if (sharedPkg.scripts?.build) {
          console.log('📦 Building shared package...');
          const filterArgs = pm === 'pnpm'
            ? ['run', '--filter', 'shared', 'build']
            : ['run', '--workspace=shared', 'build'];
          const sharedBuild = spawn(pm, filterArgs, {
            cwd: process.cwd(),
            shell: true,
            stdio: 'inherit',
          });

          await new Promise<void>((resolve, reject) => {
            sharedBuild.on('close', (code) => {
              if (code === 0) {
                console.log('✅ Shared package built successfully');
                resolve();
              } else {
                reject(new Error(`Shared package build failed with code ${code}`));
              }
            });
            sharedBuild.on('error', reject);
          });
        } else {
          console.log('⚠️  Shared package has no build script — skipping build. Run "swallowkit add-auth" to fix.');
        }
      }

      // Build TypeScript functions after shared package (functions import from shared)
      if (backendLanguage === 'typescript') {
        const functionsPkgPath = path.join(functionsDir, 'package.json');
        if (fs.existsSync(functionsPkgPath)) {
          const functionsPkg = JSON.parse(fs.readFileSync(functionsPkgPath, 'utf-8'));
          if (functionsPkg.scripts?.build) {
            console.log('📦 Building TypeScript Azure Functions...');
            await runCommand(pm, ['run', 'build'], functionsDir, `${pm} run build`);
          }
        }
      }

      // Azure Functions を起動
      const functionsCommand = functionsCoreToolsCommand ?? buildFunctionsCoreToolsCommand(backendLanguage, installedCoreToolsVersion);
      const startFunctions = (canRetry: boolean): void => {
        const funcProcess = spawn(functionsCommand.command, [...functionsCommand.argsPrefix, ...buildFunctionsStartArgs(functionsPort, backendLanguage)], {
          cwd: functionsDir,
          shell: true,
          stdio: 'pipe', // Always pipe to capture output
          env: functionsEnv
        });
        let pythonWorkerMissing = false;
        let versionCheckRace = false;

        // Functions の出力をそのまま表示（プレフィックス付き）
        if (funcProcess.stdout) {
          funcProcess.stdout.on('data', (data) => {
            const output = data.toString();
            // 各行にプレフィックスを付けて出力
            const lines = output.split('\n').filter((line: string) => line.trim());
            lines.forEach((line: string) => {
              if (
                backendLanguage === 'python' &&
                (line.includes('WorkerConfig for runtime: python not found') || line.includes('DefaultWorkerPath:'))
              ) {
                pythonWorkerMissing = true;
              }
              versionCheckRace ||= isCoreToolsPythonVersionRace(backendLanguage, line);
              console.log(`[Functions] ${line}`);
            });
          });
        }

        if (funcProcess.stderr) {
          funcProcess.stderr.on('data', (data) => {
            const output = data.toString();
            const lines = output.split('\n').filter((line: string) => line.trim());
            lines.forEach((line: string) => {
              if (
                backendLanguage === 'python' &&
                (line.includes('WorkerConfig for runtime: python not found') || line.includes('DefaultWorkerPath:'))
              ) {
                pythonWorkerMissing = true;
              }
              versionCheckRace ||= isCoreToolsPythonVersionRace(backendLanguage, line);
              console.error(`[Functions Error] ${line}`);
            });
          });
        }

        processes.push(funcProcess);

        funcProcess.on('error', (error) => {
          console.error('⚠️  Azure Functions startup error:', error.message);
          console.log('💡 Please ensure Azure Functions Core Tools is installed');
          console.log(`   ${pmCmd.addGlobal} azure-functions-core-tools@4`);
          stopDevProcesses(processes);
          process.exit(1);
        });

        funcProcess.on('close', (code) => {
          if (code !== 0) {
            if (versionCheckRace && canRetry) {
              console.log('⚠️  Azure Functions Core Tools failed while checking the Python version ("Destination is too short").');
              console.log('   This is an intermittent Core Tools problem, not a problem in your project. Retrying once...');
              processes.splice(processes.indexOf(funcProcess), 1);
              startFunctions(false);
              return;
            }
            console.log(`\n⏹️  Azure Functions exited (exit code: ${code})`);
            if (versionCheckRace) {
              console.log('💡 Azure Functions Core Tools failed twice while checking the Python version. Run the same command again;');
              console.log('   if it keeps failing, update Azure Functions Core Tools.');
            }
            if (backendLanguage === 'python' && pythonWorkerMissing) {
              console.log('💡 Your Azure Functions Core Tools installation is missing the Python worker for this OS/architecture.');
              console.log('   Reinstall a matching Core Tools v4 package (Windows users should prefer the official x64/x86 MSI for their machine).');
              console.log('   SwallowKit local Python dev uses functions/.venv and requirements.txt, but Core Tools still needs its own bundled Python worker.');
            }
            stopDevProcesses(processes);
            process.exit(code || 1);
          }
        });
      };
      startFunctions(true);

      console.log(`⏳ Waiting for Azure Functions to accept requests at ${functionsBaseUrl}...`);
      functionsReadinessPromise = waitForHttpServerReady(
        functionsBaseUrl,
        getFunctionsReadinessTimeoutMs(backendLanguage)
      );
    } else if (!hasFunctions) {
      console.log('');
      console.log(`ℹ️  functions/ directory not found. Starting ${frontendLabel}${react ? ' and managed BFF' : ''} only.`);
    } else if (options.noFunctions) {
      console.log('');
      console.log('ℹ️  --no-functions specified. Skipping Azure Functions.');
    }

    console.log('');
    console.log(`🚀 Starting ${frontendLabel} development server...`);

    // Mock connector server — start proxy if --mock-connectors is enabled
    let bffTargetPort = functionsPort;

    if (options.mockConnectors) {
      const allModels = await loadProjectModels();
      const connectorModels = allModels.filter((m) => m.connectorConfig && m.scaffold !== false);

      // Resolve auth config — auth functions use RDB connectors, mocked alongside other models
      let mockAuthConfig: { jwtSecret: string; tokenExpiry?: string; customJwt?: { userTable: string; loginIdColumn: string; passwordHashColumn: string; rolesColumn: string }; defaultPolicy?: "authenticated" | "anonymous" } | undefined;
      if (authConfig?.provider === 'custom-jwt' && authConfig.customJwt) {
        // Read JWT_SECRET from functions/local.settings.json if available
        let jwtSecret = 'dev-jwt-secret-change-in-production-min-32-chars!!';
        try {
          const localSettingsPath = path.join(process.cwd(), 'functions', 'local.settings.json');
          if (fs.existsSync(localSettingsPath)) {
            const localSettings = JSON.parse(fs.readFileSync(localSettingsPath, 'utf-8'));
            jwtSecret = localSettings.Values?.[authConfig.customJwt.jwtSecretEnv || 'JWT_SECRET'] || jwtSecret;
          }
        } catch { /* ignore */ }
        mockAuthConfig = {
          jwtSecret,
          tokenExpiry: authConfig.customJwt.tokenExpiry,
          customJwt: {
            userTable: authConfig.customJwt.userTable,
            loginIdColumn: authConfig.customJwt.loginIdColumn,
            passwordHashColumn: authConfig.customJwt.passwordHashColumn,
            rolesColumn: authConfig.customJwt.rolesColumn,
          },
          defaultPolicy: authConfig.authorization?.defaultPolicy === "public" ? "anonymous" :
            authConfig.authorization?.defaultPolicy === "authenticated" || authConfig.authorization?.defaultPolicy === "anonymous"
              ? authConfig.authorization.defaultPolicy : undefined,
        };
      }

      if (connectorModels.length > 0 || mockAuthConfig) {
        const mockPort = parseInt(functionsPort, 10) + 1;
        mockServer = new ConnectorMockServer({
          port: mockPort,
          functionsTarget: `${options.host || 'localhost'}:${functionsPort}`,
          connectorModels,
          allModels,
          seedEnv: options.seedEnv,
          host: options.host || 'localhost',
          authConfig: mockAuthConfig,
        });

        await mockServer.start();
        bffTargetPort = String(mockPort);

        const modelCount = connectorModels.length + (mockAuthConfig ? 1 : 0);
        console.log('');
        console.log(`🔌 Mock server started (port: ${mockPort}) — ${modelCount} model(s) mocked via Zod/seed data`);
        for (const m of connectorModels) {
          const ops = m.connectorConfig!.operations.join(', ');
          console.log(`     - ${m.name} [${ops}]`);
        }
        if (mockAuthConfig) {
          console.log(`     - auth [login, me, logout]`);
        }
        console.log(`   Other routes → proxied to Azure Functions (port: ${functionsPort})`);
      } else {
        console.log('');
        console.log('ℹ️  --mock-connectors specified but no connector models found. Skipping mock server.');
      }
    }

    // 5. Start Next.js development server
    let reactDevConfigPath: string | undefined;
    if (react) {
      const temporaryConfig = createReactDevConfig(process.cwd());
      reactDevConfigPath = temporaryConfig.configPath;
      reactDevConfigCleanup = temporaryConfig.cleanup;
    }
    const nextArgs = react
      ? buildReactDevArgs(pm, port, options.host, reactDevConfigPath && path.relative(process.cwd(), reactDevConfigPath))
      : buildNextDevArgs(pm, port);
    
    // Ensure .env.local points to bffTargetPort so Next.js reads the correct backend URL.
    // When --mock-connectors is active, bffTargetPort = mock port (7072); otherwise = Functions port (7071).
    // Next.js may load .env.local values that override spawn env vars, so we must keep them in sync.
    envLocalPath = path.join(process.cwd(), '.env.local');
    envLocalDefaultUrl = functionsBaseUrl;
    const bffTargetUrl = buildFunctionsBaseUrl(options.host, bffTargetPort);
    try {
      if (fs.existsSync(envLocalPath)) {
        const envContent = fs.readFileSync(envLocalPath, 'utf-8');
        if (envContent.includes('BACKEND_FUNCTIONS_BASE_URL=') &&
            !envContent.includes(`BACKEND_FUNCTIONS_BASE_URL=${bffTargetUrl}`)) {
          const updated = envContent.replace(
            /^BACKEND_FUNCTIONS_BASE_URL=.*/m,
            `BACKEND_FUNCTIONS_BASE_URL=${bffTargetUrl}`
          );
          fs.writeFileSync(envLocalPath, updated, 'utf-8');
        }
      }
    } catch { /* ignore */ }

    const nextEnv: NodeJS.ProcessEnv = {
      ...process.env,
      BACKEND_FUNCTIONS_BASE_URL: bffTargetUrl,
      FUNCTIONS_BASE_URL: bffTargetUrl,
    };

    if (react) {
      await runCommand(pm, ['run', 'build'], path.join(process.cwd(), 'shared'), 'Shared schema build');
      const bffDir = path.join(process.cwd(), 'bff');
      await runCommand(pm, ['run', 'build'], bffDir, 'Managed BFF build');
      const bffProcess = spawn('func', buildFunctionsStartArgs(bffPort), {
        cwd: bffDir, shell: true, stdio: 'inherit', env: nextEnv,
      });
      processes.push(bffProcess);
      bffProcess.on('error', error => console.error('❌ Managed BFF startup error:', error.message));
      bffProcess.on('close', code => {
        console.error(`⏹️ Managed BFF exited (exit code: ${code})`);
        stopDevProcesses(processes);
        process.exit(code || 1);
      });
      if (!await waitForHttpServerReady(buildFunctionsBaseUrl(options.host, bffPort))) {
        throw new Error(`Managed BFF did not become ready on port ${bffPort}`);
      }
    }

    const nextProcess = spawn(pm === 'pnpm' ? 'pnpm' : 'npx', nextArgs, {
      cwd: process.cwd(),
      shell: true,
      stdio: options.verbose ? 'inherit' : 'inherit',
      env: nextEnv,
    });

    processes.push(nextProcess);

    nextProcess.on('error', (error) => {
      console.error(`❌ ${frontendLabel} startup error:`, error.message);
      stopDevProcesses(processes);
      process.exit(1);
    });

    let frontendReady = !useSwaEmulator;
    nextProcess.on('close', (code) => {
      if (!frontendReady) {
        console.error(`❌ ${frontendLabel} exited before it was ready (exit code: ${code})`);
      } else if (code !== 0) {
        console.log(`\n⏹️  ${frontendLabel} exited (exit code: ${code})`);
      }
      // Exit all owned processes when the frontend exits.
      if (mockServer) {
        mockServer.stop().catch(() => {});
      }
      stopDevProcesses(processes);
      process.exit(code || (frontendReady ? 0 : 1));
    });

    if (functionsReadinessPromise) {
      functionsReady = await functionsReadinessPromise;
      console.log('');
      if (functionsReady) {
        console.log(`✅ Azure Functions HTTP endpoint reachable (port: ${functionsPort})`);
      } else {
        console.log(`⚠️  Azure Functions is still starting: ${functionsBaseUrl}`);
      }
    }

    let swaReady = false;
    if (useSwaEmulator && swaCommand) {
      const nextUrl = `http://${options.host || 'localhost'}:${port}`;
      console.log(`⏳ Waiting for ${frontendLabel} before starting the SWA emulator at ${nextUrl}...`);
      await waitForDevServer(nextUrl, {
        label: frontendLabel,
        timeoutMs: FRONTEND_READINESS_TIMEOUT_MS,
        process: nextProcess,
        hint: 'the first compile can take a few minutes',
      });
      frontendReady = true;

      console.log(`🔐 Starting SWA routing/authentication emulator (port: ${swaPort})...`);
      const swaProcess = spawn(swaCommand, buildSwaStartArgs(options.host, port, swaPort, react ? bffPort : port), {
        cwd: process.cwd(),
        shell: true,
        stdio: 'inherit',
        env: process.env,
      });
      processes.push(swaProcess);
      swaProcess.on('error', (error) => {
        console.error('❌ SWA CLI startup error:', error.message);
      });

      const swaUrl = `http://${options.host || 'localhost'}:${swaPort}`;
      await waitForDevServer(swaUrl, {
        label: 'SWA routing/authentication emulator',
        timeoutMs: SWA_READINESS_TIMEOUT_MS,
        process: swaProcess,
      });
      swaReady = true;
    }

    console.log('');
    console.log('✅ SwallowKit development environment is running!');
    console.log('');
    if (useSwaEmulator) {
      const swaUrl = `http://${options.host || 'localhost'}:${swaPort}`;
      console.log('🔐 SWA app (same-origin frontend and BFF):');
      console.log(`   ${swaUrl}`);
      console.log('');
      if (swaScheme) {
        const provider = swaScheme.swa?.allowedProviders?.[0] || 'aad';
        console.log('🔑 Local SWA sign-in:');
        console.log(`   ${swaUrl}/.auth/login/${provider}`);
        console.log('   Enter any username and select Login.');
        console.log('   The "authenticated" role is added automatically.');
        console.log('');
      }
      if (authSchemes.some(scheme => scheme.provider === 'custom-jwt')) {
        console.log(`🔑 Application sign-in: ${swaUrl}/login`);
        console.log('');
      }
      console.log(`📱 ${frontendLabel} direct access (SWA routing/authentication is not emulated):`);
      console.log(`   http://${options.host || 'localhost'}:${port}`);
    } else {
      console.log(`📱 ${frontendLabel}: http://${options.host || 'localhost'}:${port}`);
    }
    if (hasFunctions && !options.noFunctions) {
      console.log(`${functionsReady ? '⚡ Azure Functions' : '⏳ Azure Functions (starting)'}: ${functionsBaseUrl}`);
    }
    if (mockServer) {
      console.log(`🔌 Mock Proxy: ${bffTargetUrl} (BFF → here)`);
    }
    console.log('');
    if (hasFunctions && !options.noFunctions && functionsReady) {
      console.log(`💡 Azure Functions and ${react ? 'managed Functions' : 'Next.js'} BFF are connected`);
    } else if (hasFunctions && !options.noFunctions) {
      console.log('💡 Azure Functions is still warming up; BFF routes can fail until the backend responds.');
    }
    if (mockServer) {
      console.log('💡 Connector models served from mock server (Zod-generated data)');
    }
    if (swaReady) {
      console.log('💡 Open the app through the SWA port when testing authenticated pages and CRUD APIs.');
    }
    if (react) console.log(`🔀 Managed BFF: ${buildFunctionsBaseUrl(options.host, bffPort)} (not the standalone Functions endpoint)`);
    console.log('');

    if (options.open) {
      const url = useSwaEmulator
        ? `http://${options.host || 'localhost'}:${swaPort}`
        : `http://${options.host || 'localhost'}:${port}`;
      console.log(`🌐 Opening browser: ${url}`);
      const start = process.platform === 'darwin' ? 'open' :
                    process.platform === 'win32' ? 'start' : 'xdg-open';
      spawn(start, [url], { shell: true });
      console.log('');
    }

    console.log('🛑 Press Ctrl+C to stop');
    console.log('');

  } catch (error) {
    for (const line of formatDevFailure(error, options.verbose)) console.error(line);
    stopDevProcesses(processes);
    process.exit(1);
  }
}

async function resolveSwaCliCommand(projectRoot: string): Promise<string | null> {
  const binaryName = process.platform === 'win32' ? 'swa.cmd' : 'swa';
  const localCommand = path.join(projectRoot, 'node_modules', '.bin', binaryName);
  if (fs.existsSync(localCommand) && await checkCommand(localCommand, ['--version'], {
    cwd: projectRoot,
    shell: process.platform === 'win32',
  })) {
    return localCommand;
  }

  if (await checkCommand('swa', ['--version'], { cwd: projectRoot })) {
    return 'swa';
  }

  return null;
}

async function runCommand(
  command: string,
  args: string[],
  cwd: string,
  label: string,
  env?: NodeJS.ProcessEnv,
  shell = true
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      shell,
      stdio: 'inherit',
      env,
    });

    child.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${label} failed with code ${code}`));
      }
    });

    child.on('error', reject);
  });
}

function hasFunctionsProject(functionsDir: string, backendLanguage: BackendLanguage): boolean {
  if (backendLanguage === 'typescript') {
    return fs.existsSync(path.join(functionsDir, 'package.json'));
  }

  return fs.existsSync(path.join(functionsDir, 'host.json'));
}
