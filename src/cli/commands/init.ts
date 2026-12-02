import * as fs from "fs";
import * as path from "path";
import * as ts from "typescript";
import { spawn, execSync } from "child_process";
import prompts from "prompts";
import { BackendLanguage, FrontendFramework } from "../../types";
import { buildReactReadme, buildReactSwaConfig, createReactBffProject, createReactProject, buildReactGitHubSwaWorkflow, buildReactAzureSwaPipeline } from "../../core/project/react-project";
import {
  type PackageManager,
  detectFromUserAgent,
  getCommands,
  getWorkspaceConfig,
  getCiSetupStep,
  getCiInstallCommand,
  getAzurePipelinesSetup,
  getBuildScript,
  getFunctionsPrestart,
  getFunctionsStartScript,
  getSwaAppBuildCommand,
} from "../../utils/package-manager";
import { syncProjectManifest } from "../../core/project/manifest";
import { writeWorkflowDocs, writeAgentSkills } from "../../core/project/workflows";
import { writeAgentInstructionFiles } from "../../core/project/agent-instructions";
import { initializeNewProjectMigrations } from "../../core/operations/migration-generator";
import {
  buildCSharpCodegenToolManifestSource,
  buildPythonCodegenRequirementsSource,
} from "../../core/scaffold/native-schema-generator";
import { DEFAULT_AZURE_PYTHON_VERSION } from "../../utils/python-uv";
import { buildHomePage } from "../../core/project/home-page";
import { MCP_LATEST, McpPinDecision, lookupPublishedLatestVersion, resolveMcpPinVersion } from "../../core/project/mcp-config";
import { buildBootstrapSeedPreparationScript } from "../../core/project/bootstrap";

interface InitOptions {
  name: string;
  template: string;
  frontend?: FrontendFramework;
  nextVersion?: string;
  cicd?: CiCdProvider;
  backendLanguage?: BackendLanguage;
  cosmosDbMode?: CosmosDbMode;
  vnet?: VNetOption;
  swaPlan?: StaticWebAppPlan;
  packageManager?: PackageManager;
}

type CiCdProvider = 'github' | 'azure' | 'skip';
type CosmosDbMode = 'freetier' | 'serverless';
type VNetOption = 'none' | 'outbound';
type StaticWebAppPlan = 'free' | 'standard';

export function getStaticWebAppSku(plan: StaticWebAppPlan): 'Free' | 'Standard' {
  return plan === 'free' ? 'Free' : 'Standard';
}

export interface AzureConfig {
  cosmosDbMode: CosmosDbMode;
  vnetOption: VNetOption;
  swaPlan: StaticWebAppPlan;
}

const BACKEND_LANGUAGE_CHOICES: Array<{ title: string; value: BackendLanguage }> = [
  { title: "TypeScript", value: "typescript" },
  { title: "C#", value: "csharp" },
  { title: "Python", value: "python" },
];

function usesNodeFunctionsProject(backendLanguage: BackendLanguage): boolean {
  return backendLanguage === "typescript";
}

function getBackendLanguageLabel(backendLanguage: BackendLanguage): string {
  return BACKEND_LANGUAGE_CHOICES.find((choice) => choice.value === backendLanguage)?.title || backendLanguage;
}

export function buildCosmosDbFreeTierBicepSource(): string {
  return `@description('Cosmos DB account name')
param accountName string

@description('Database name')
param databaseName string

@description('Location for Cosmos DB')
param location string

@description('Public network access')
@allowed(['Enabled', 'Disabled'])
param publicNetworkAccess string = 'Enabled'

// Cosmos DB Account (Free Tier)
resource cosmosAccount 'Microsoft.DocumentDB/databaseAccounts@2023-11-15' = {
  name: accountName
  location: location
  kind: 'GlobalDocumentDB'
  properties: {
    databaseAccountOfferType: 'Standard'
    enableAutomaticFailover: false
    enableFreeTier: true
    publicNetworkAccess: publicNetworkAccess
    disableLocalAuth: true
    consistencyPolicy: {
      defaultConsistencyLevel: 'Session'
    }
    locations: [
      {
        locationName: location
        failoverPriority: 0
        isZoneRedundant: false
      }
    ]
    disableKeyBasedMetadataWriteAccess: true
  }
}

// Cosmos DB Database
resource database 'Microsoft.DocumentDB/databaseAccounts/sqlDatabases@2023-11-15' = {
  parent: cosmosAccount
  name: databaseName
  properties: {
    resource: {
      id: databaseName
    }
    options: {
      throughput: 1000
    }
  }
}

output id string = cosmosAccount.id
output accountName string = cosmosAccount.name
output endpoint string = cosmosAccount.properties.documentEndpoint
output databaseName string = database.name
`;
}

function getFunctionsWorkerRuntime(backendLanguage: BackendLanguage): string {
  if (backendLanguage === "csharp") {
    return "dotnet-isolated";
  }
  if (backendLanguage === "python") {
    return "python";
  }
  return "node";
}

function getFunctionsRuntimeConfig(backendLanguage: BackendLanguage): { name: string; version: string } {
  if (backendLanguage === "csharp") {
    return { name: "dotnet-isolated", version: "10.0" };
  }
  if (backendLanguage === "python") {
    return { name: "python", version: DEFAULT_AZURE_PYTHON_VERSION };
  }
  return { name: "node", version: "22" };
}

export function buildSharedTsConfig() {
  return {
    compilerOptions: {
      target: "ES2020",
      module: "Node16",
      moduleResolution: "node16",
      lib: ["ES2020"],
      outDir: "dist",
      rootDir: ".",
      declaration: true,
      declarationMap: true,
      sourceMap: true,
      strict: true,
      esModuleInterop: true,
      skipLibCheck: true,
      forceConsistentCasingInFileNames: true,
    },
    include: ["index.ts", "models/**/*"],
    exclude: ["node_modules", "dist"],
  };
}

async function promptBackendLanguage(): Promise<BackendLanguage> {
  const response = await prompts({
    type: "select",
    name: "backendLanguage",
    message: "Azure Functions backend language:",
    choices: BACKEND_LANGUAGE_CHOICES,
    initial: 0,
  });

  return response.backendLanguage || "typescript";
}

async function promptCiCd(): Promise<CiCdProvider> {
  const response = await prompts({
    type: 'select',
    name: 'cicd',
    message: 'CI/CD Setup (choose deployment automation):',
    choices: [
      { title: 'GitHub Actions', value: 'github' },
      { title: 'Azure Pipelines', value: 'azure' },
      { title: 'Skip (manual deployment)', value: 'skip' }
    ],
    initial: 0
  });

  return response.cicd || 'skip';
}

async function promptAzureConfig(options: InitOptions): Promise<AzureConfig> {
  let swaPlan = options.swaPlan;
  if (!swaPlan) {
    const response = await prompts({
      type: 'select',
      name: 'plan',
      message: 'Azure Static Web Apps plan:',
      choices: [
        { title: 'Standard (production, SLA and advanced auth/networking features)', value: 'standard' },
        { title: 'Free (personal projects, no SLA and lower quotas)', value: 'free' }
      ],
      initial: 0
    });
    swaPlan = response.plan || 'standard';
  }

  let cosmosDbMode = options.cosmosDbMode;
  if (!cosmosDbMode) {
    const response = await prompts({
      type: 'select',
      name: 'mode',
      message: 'Cosmos DB mode (affects cost):',
      choices: [
        { title: 'Free Tier (1000 RU/s free, best for first project)', value: 'freetier' },
        { title: 'Serverless (pay-per-use, flexible)', value: 'serverless' }
      ],
      initial: 0
    });
    cosmosDbMode = response.mode || 'freetier';
  }

  let vnetOption = options.vnet;
  if (!vnetOption) {
    const response = await prompts({
      type: 'select',
      name: 'vnet',
      message: 'Network security:',
      choices: [
        { title: 'VNet Integration (recommended) - Cosmos DB via Private Endpoint', value: 'outbound' },
        { title: 'None - Public endpoints, simplest but least secure', value: 'none' }
      ],
      initial: 0
    });
    vnetOption = response.vnet || 'outbound';
  }

  return {
    cosmosDbMode: cosmosDbMode || 'freetier',
    vnetOption: vnetOption || 'outbound',
    swaPlan: swaPlan || 'standard'
  };
}

const VALID_CICD: CiCdProvider[] = ['github', 'azure', 'skip'];
const VALID_BACKEND_LANGUAGE: BackendLanguage[] = ['typescript', 'csharp', 'python'];
const VALID_COSMOS_DB_MODE: CosmosDbMode[] = ['freetier', 'serverless'];
const VALID_VNET: VNetOption[] = ['none', 'outbound'];
const VALID_SWA_PLAN: StaticWebAppPlan[] = ['free', 'standard'];

function validateInitFlags(options: InitOptions): void {
  if (options.frontend && !["nextjs", "react"].includes(options.frontend)) {
    throw new Error("Invalid --frontend: expected nextjs or react");
  }
  if (options.packageManager && !['npm', 'pnpm'].includes(options.packageManager)) {
    throw new Error('Invalid --package-manager: expected npm or pnpm');
  }
  if (options.cicd && !VALID_CICD.includes(options.cicd)) {
    console.error(`❌ Invalid --cicd value: "${options.cicd}". Must be: ${VALID_CICD.join(', ')}`);
    process.exit(1);
  }
  if (options.backendLanguage && !VALID_BACKEND_LANGUAGE.includes(options.backendLanguage)) {
    console.error(`❌ Invalid --backend-language value: "${options.backendLanguage}". Must be: ${VALID_BACKEND_LANGUAGE.join(', ')}`);
    process.exit(1);
  }
  if (options.cosmosDbMode && !VALID_COSMOS_DB_MODE.includes(options.cosmosDbMode)) {
    console.error(`❌ Invalid --cosmos-db-mode value: "${options.cosmosDbMode}". Must be: ${VALID_COSMOS_DB_MODE.join(', ')}`);
    process.exit(1);
  }
  if (options.vnet && !VALID_VNET.includes(options.vnet)) {
    console.error(`❌ Invalid --vnet value: "${options.vnet}". Must be: ${VALID_VNET.join(', ')}`);
    process.exit(1);
  }
  if (options.swaPlan && !VALID_SWA_PLAN.includes(options.swaPlan)) {
    console.error(`❌ Invalid --swa-plan value: "${options.swaPlan}". Must be: ${VALID_SWA_PLAN.join(', ')}`);
    process.exit(1);
  }
}

export async function initCommand(options: InitOptions) {
  // Validate flag values before doing anything
  validateInitFlags(options);

  console.log(`🚀 Initializing SwallowKit project: ${options.name}`);
  console.log(`📋 Template: ${options.template}`);

  // Detect package manager from invocation context (npx → npm, pnpm dlx → pnpm)
  const pm: PackageManager = options.packageManager || detectFromUserAgent();
  const pmCmd = getCommands(pm);
  console.log(`📦 Package manager: ${pm}`);

  const projectDir = path.join(process.cwd(), options.name);

  try {
    // Check if directory already exists
    if (fs.existsSync(projectDir)) {
      console.error(`❌ Directory "${options.name}" already exists.`);
      process.exit(1);
    }

    // 非対話環境でプロンプトに入るとハングするため、不足フラグを明示エラーで案内する
    const interactive =
      process.stdin.isTTY === true && process.stdout.isTTY === true && !process.env.CI;
    if (!interactive) {
      const missing: string[] = [];
      if (!options.cicd) missing.push('--cicd <github|azure|skip>');
      if (!options.backendLanguage) missing.push('--backend-language <typescript|csharp|python>');
      if (!options.cosmosDbMode) missing.push('--cosmos-db-mode <freetier|serverless>');
      if (!options.vnet) missing.push('--vnet <outbound|none>');
      if (!options.swaPlan) missing.push('--swa-plan <free|standard>');
      if (missing.length > 0) {
        console.error(
          `❌ Non-interactive environment detected. Pass all configuration flags to run init without prompts:\n` +
            missing.map((flag) => `   ${flag}`).join('\n')
        );
        process.exit(1);
      }
    }

    // Preserve existing non-interactive invocations while offering a frontend choice in the wizard.
    const frontend: FrontendFramework = options.frontend ?? (interactive
      ? (await prompts({
          type: "select", name: "frontend", message: "Frontend framework:",
          choices: [{ title: "Next.js (App Router)", value: "nextjs" }, { title: "React (Vite SPA + SWA managed Functions BFF)", value: "react" }],
          initial: 0,
        })).frontend || "nextjs"
      : "nextjs");
    options = { ...options, frontend };

    // Use flag values if provided, otherwise prompt interactively
    const cicdProvider: CiCdProvider = options.cicd || await promptCiCd();
    const backendLanguage: BackendLanguage = options.backendLanguage || await promptBackendLanguage();

    const azureConfig = await promptAzureConfig(options);

    if (frontend === "react") {
      createReactProject(projectDir, options.name, pm);
    } else {
      await createNextJsProject(options.name, pm);
      await upgradeNextJs(projectDir, options.nextVersion || 'latest', pm);
    }

    // Add SwallowKit specific files
    await addSwallowKitFiles(projectDir, options, cicdProvider, azureConfig, pm, backendLanguage);
    
    // Create infrastructure files (Bicep)
    await createInfrastructure(projectDir, options.name, azureConfig, backendLanguage);
    
    // Create CI/CD files based on choice
    if (cicdProvider === 'github') {
      await createGitHubActionsWorkflows(projectDir, azureConfig, pm, backendLanguage, frontend);
    } else if (cicdProvider === 'azure') {
      await createAzurePipelines(projectDir, pm, backendLanguage, frontend);
    }

    await syncProjectManifest(projectDir);

    // Initialize Git repository and create initial commit
    try {
      // Try git init with -b main (Git 2.28+), fallback to git init
      try {
        execSync('git init -b main', { cwd: projectDir, stdio: 'ignore' });
      } catch {
        // Fallback for older Git versions
        execSync('git init', { cwd: projectDir, stdio: 'ignore' });
      }
      
      // Configure git user if not set (required for commits)
      try {
        execSync('git config user.name', { cwd: projectDir, stdio: 'pipe' });
        execSync('git config user.email', { cwd: projectDir, stdio: 'pipe' });
      } catch {
        // Not configured globally, set locally for this repository
        execSync('git config user.name "SwallowKit"', { cwd: projectDir, stdio: 'ignore' });
        execSync('git config user.email "swallowkit@example.com"', { cwd: projectDir, stdio: 'ignore' });
      }
      
      execSync('git add -A', { cwd: projectDir, stdio: 'ignore' });
      execSync('git commit -m "Initial commit from SwallowKit"', { cwd: projectDir, stdio: 'ignore' });
      
      // Rename branch to main if git init -b main didn't work
      try {
        const currentBranch = execSync('git branch --show-current', { cwd: projectDir, encoding: 'utf-8' }).trim();
        if (currentBranch !== 'main') {
          execSync('git branch -M main', { cwd: projectDir, stdio: 'ignore' });
        }
      } catch {
        // Ignore errors - branch renaming is not critical
      }
      
      console.log('✅ Git repository initialized with initial commit\n');
    } catch (error) {
      console.warn('⚠️  Could not initialize Git repository (is git installed?)');
      if (error instanceof Error) {
        console.warn(`    Error: ${error.message}`);
      }
    }

    console.log(`\n✅ Project "${options.name}" created successfully!`);
    console.log("\n📝 Next steps:");
    console.log(`  cd ${options.name}`);
    console.log(`  ${pmCmd.exec} swallowkit create-model <name>  # Create your first model`);
    console.log(`  ${pmCmd.exec} swallowkit scaffold shared/models/<name>.ts  # Generate CRUD code`);
    console.log(`  ${pmCmd.exec} swallowkit dev  # Start development servers`);
    console.log("\n🚀 Deploy to Azure:");
    console.log(`  ${pmCmd.exec} swallowkit provision --resource-group <name>`);
    if (cicdProvider !== 'skip') {
      console.log("  Configure CI/CD secrets and push to repository");
    }
  } catch (error) {
    console.error("❌ Project creation failed:", error);
    // Clean up on failure
    if (fs.existsSync(projectDir)) {
      fs.rmSync(projectDir, { recursive: true, force: true });
    }
    process.exit(1);
  }
}

async function createNextJsProject(projectName: string, pm: PackageManager): Promise<void> {
  return new Promise((resolve, reject) => {
    console.log('\n📦 Creating Next.js project with create-next-app...\n');

    const pmCmd = getCommands(pm);
    
    // Build args: for pnpm use "pnpm dlx create-next-app@latest ... --use-pnpm"
    //             for npm use "npx create-next-app@latest ..."
    const baseArgs = pm === 'pnpm'
      ? ['dlx', 'create-next-app@latest']
      : ['--yes', '--package', 'create-next-app@latest', '--', 'create-next-app'];
    
    const args = [
      ...baseArgs,
      projectName,
      '--typescript',
      '--tailwind',
      '--app',
      '--no-src',
      '--disable-git',
      '--skip-install',
      '--import-alias',
      '@/*',
      ...(pmCmd.createNextAppFlag ? [pmCmd.createNextAppFlag] : []),
      '--yes'
    ];

    // Run create-next-app with recommended options for Azure
    const createNextApp = spawn(
      pm === 'pnpm' ? 'pnpm' : 'npx',
      args,
      {
        stdio: 'inherit',
        shell: true,
      }
    );

    createNextApp.on('close', (code: number | null) => {
      if (code !== 0) {
        reject(new Error(`create-next-app exited with code ${code}`));
      } else {
        console.log('\n✅ Next.js project created\n');
        resolve();
      }
    });

    createNextApp.on('error', (error: Error) => {
      reject(error);
    });
  });
}

async function upgradeNextJs(projectDir: string, version: string, pm: PackageManager): Promise<void> {
  console.log(`\n📦 Installing Next.js ${version} (to ensure latest security patches)...\n`);

  // pnpm: pnpm add next@... ; npm: npm install next@...
  const args = pm === 'pnpm'
    ? ['add', `next@${version}`, `react@latest`, `react-dom@latest`, '--save-exact', '--lockfile-only']
    : ['install', `next@${version}`, `react@latest`, `react-dom@latest`, '--save-exact', '--package-lock-only'];

  await runPackageManagerCommand(pm, args, projectDir, `${pm} add next@${version}`);

  console.log(`\n✅ Next.js ${version} installed\n`);
}

async function installDependencies(projectDir: string, pm: PackageManager = 'pnpm'): Promise<void> {
  console.log('\n📦 Installing dependencies...\n');
  await runPackageManagerCommand(pm, pm === 'pnpm' ? ['install', '--no-frozen-lockfile'] : ['install'], projectDir, `${pm} install`);

  console.log('\n✅ Dependencies installed\n');
}

type PackageJson = {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  [key: string]: unknown;
};

export async function withNpmLockfileSafeManifests(projectDir: string, action: () => Promise<void>): Promise<void> {
  const packageJsonPath = path.join(projectDir, 'package.json');
  const functionsPackageJsonPath = path.join(projectDir, 'functions', 'package.json');
  const sharedPackageJsonPath = path.join(projectDir, 'shared', 'package.json');
  const originalFiles = new Map<string, string>();
  const hiddenNodeModules = new Map<string, string>();

  function rememberOriginal(filePath: string): void {
    if (!originalFiles.has(filePath)) {
      originalFiles.set(filePath, fs.readFileSync(filePath, 'utf-8'));
    }
  }

  function readJson(filePath: string): PackageJson {
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  }

  function writeJson(filePath: string, value: PackageJson): void {
    fs.writeFileSync(filePath, JSON.stringify(value, null, 2));
  }

  const sharedPackageName = fs.existsSync(sharedPackageJsonPath)
    ? (readJson(sharedPackageJsonPath).name as string | undefined)
    : undefined;

  function replaceSharedWorkspaceDependency(packageJson: PackageJson, replacement: string): boolean {
    let changed = false;

    for (const section of ['dependencies', 'devDependencies', 'optionalDependencies'] as const) {
      const dependencies = packageJson[section];
      if (!dependencies) continue;

      for (const [name, version] of Object.entries(dependencies)) {
        if (version.startsWith('workspace:') && (name === sharedPackageName || name.endsWith('/shared'))) {
          dependencies[name] = replacement;
          changed = true;
        }
      }
    }

    return changed;
  }

  function normalizePackageJson(filePath: string, replacement: string): void {
    if (!fs.existsSync(filePath)) return;

    const packageJson = readJson(filePath);
    if (!replaceSharedWorkspaceDependency(packageJson, replacement)) return;

    rememberOriginal(filePath);
    writeJson(filePath, packageJson);
  }

  function hideNodeModules(directory: string): void {
    const nodeModulesPath = path.join(directory, 'node_modules');
    if (!fs.existsSync(nodeModulesPath)) return;

    const hiddenPath = path.join(directory, `.node_modules.swallowkit-npm-lockfile-${process.pid}`);
    fs.renameSync(nodeModulesPath, hiddenPath);
    hiddenNodeModules.set(nodeModulesPath, hiddenPath);
  }

  try {
    normalizePackageJson(packageJsonPath, 'file:shared');
    normalizePackageJson(functionsPackageJsonPath, 'file:../shared');
    hideNodeModules(projectDir);
    hideNodeModules(path.join(projectDir, 'shared'));
    hideNodeModules(path.join(projectDir, 'functions'));
    await action();
  } finally {
    for (const [nodeModulesPath, hiddenPath] of hiddenNodeModules) {
      if (fs.existsSync(nodeModulesPath)) {
        fs.rmSync(nodeModulesPath, { recursive: true, force: true });
      }
      fs.renameSync(hiddenPath, nodeModulesPath);
    }

    for (const [filePath, content] of originalFiles) {
      fs.writeFileSync(filePath, content);
    }
  }
}

/** Run installs without changing the project security policy. */
async function runPackageManagerCommand(
  pm: PackageManager,
  args: string[],
  projectDir: string,
  label: string,
): Promise<void> {
  const { code, output } = await spawnAndCapture(pm, args, projectDir, pm === 'pnpm');

  if (code === 0) return;

  if (pm === 'pnpm') {
    if (parseIgnoredBuilds(output).length > 0) {
      throw new Error(
        `${label} exited with code ${code}: pnpm still reports unapproved build scripts. ` +
          'Review the named dependencies and project security policy before allowing any scripts. SwallowKit does not auto-approve them.'
      );
    }
  }

  throw new Error(`${label} exited with code ${code}`);
}

/**
 * Spawn a child process inheriting stdin (so interactive prompts still work)
 * while either inheriting or capturing+teeing stdout/stderr.
 */
function spawnAndCapture(
  pm: PackageManager,
  args: string[],
  projectDir: string,
  capture: boolean,
): Promise<{ code: number; output: string }> {
  return new Promise((resolve, reject) => {
    const stdio: ('inherit' | 'pipe')[] = capture
      ? ['inherit', 'pipe', 'pipe']
      : ['inherit', 'inherit', 'inherit'];

    const child = spawn(pm, args, {
      cwd: projectDir,
      stdio,
      shell: true,
    });

    let combined = '';
    if (capture) {
      child.stdout?.on('data', (chunk: Buffer) => {
        process.stdout.write(chunk);
        combined += chunk.toString('utf8');
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        process.stderr.write(chunk);
        combined += chunk.toString('utf8');
      });
    }

    child.on('close', (code) => resolve({ code: code ?? 0, output: combined }));
    child.on('error', reject);
  });
}

/**
 * Parse pnpm's `Ignored build scripts: foo@1.0.0, bar@2.0.0` warning/error and
 * return the bare package names (without versions), de-duplicated.
 */
export function parseIgnoredBuilds(output: string): string[] {
  const match = output.match(/Ignored build scripts:\s*([^\n\r]+)/i);
  if (!match) return [];
  const list = match[1]
    .split(',')
    .map((entry) => entry.trim())
    // strip version suffix: `sharp@0.34.5` -> `sharp`, `@scope/pkg@1.0.0` -> `@scope/pkg`
    .map((entry) => entry.replace(/@[^@]+$/, ''))
    .filter((name) => name.length > 0);
  return Array.from(new Set(list));
}

export function injectSwallowKitNextConfig(nextConfigContent: string, projectName: string): string {
  const compatibleConfig = nextConfigContent.replace(/(\b(?:cacheComponents|partialPrefetching)\s*:\s*)true\b/g, '$1false');
  const cacheComponentsSetting = /\bcacheComponents\s*:/.test(compatibleConfig)
    ? ''
    : '  cacheComponents: false,\n';
  return compatibleConfig.replace(
    /(const\s+nextConfig[:\s]*(?::\s*NextConfig\s*)?=\s*\{)(\s*\/\*[^*]*\*\/)?/,
    `$1\n  output: 'standalone',\n${cacheComponentsSetting}  agentRules: false, // SwallowKit owns the canonical root AGENTS.md contract\n  transpilePackages: ['@${projectName}/shared'],\n  serverExternalPackages: ['applicationinsights', 'diagnostic-channel-publishers'],$2`
  );
}

export function buildCSharpFunctionsProgramSource(): string {
  return `using Microsoft.Azure.Functions.Worker;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Azure.Functions.Worker.ApplicationInsights;

var host = new HostBuilder()
    .ConfigureFunctionsWorkerDefaults()
    .ConfigureServices(services =>
    {
        services.AddApplicationInsightsTelemetryWorkerService();
        services.ConfigureFunctionsApplicationInsights();
    })
    .Build();

host.Run();
`;
}

export function buildCSharpFunctionsProjectSource(): string {
  return `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>net10.0</TargetFramework>
    <AzureFunctionsVersion>v4</AzureFunctionsVersion>
    <OutputType>Exe</OutputType>
    <ImplicitUsings>enable</ImplicitUsings>
    <Nullable>enable</Nullable>
  </PropertyGroup>
  <ItemGroup>
    <Compile Remove="generated\\**\\bin\\**\\*.cs;generated\\**\\obj\\**\\*.cs" />
    <EmbeddedResource Remove="generated\\**\\bin\\**;generated\\**\\obj\\**" />
    <None Remove="generated\\**\\bin\\**;generated\\**\\obj\\**" />
  </ItemGroup>
  <ItemGroup>
    <PackageReference Include="Microsoft.Azure.Cosmos" Version="3.63.2" />
    <PackageReference Include="Newtonsoft.Json" Version="13.0.3" />
    <PackageReference Include="Azure.Identity" Version="1.17.0" />
    <PackageReference Include="Microsoft.Azure.Functions.Worker" Version="2.52.0" />
    <PackageReference Include="Microsoft.Azure.Functions.Worker.Extensions.Http" Version="3.3.0" />
    <PackageReference Include="Microsoft.Azure.Functions.Worker.Sdk" Version="2.0.7" OutputItemType="Analyzer" />
    <PackageReference Include="Microsoft.ApplicationInsights.WorkerService" Version="2.22.0" />
    <PackageReference Include="Microsoft.Azure.Functions.Worker.ApplicationInsights" Version="2.50.0" />
  </ItemGroup>
</Project>
`;
}

export function buildSwallowKitConfigSource(backendLanguage: BackendLanguage, frontend: FrontendFramework = "nextjs"): string {
  return `module.exports = {
  frontend: {
    framework: '${frontend}',
  },
  backend: {
    language: '${backendLanguage}',
  },
  functions: {
    baseUrl: process.env.BACKEND_FUNCTIONS_BASE_URL || process.env.FUNCTIONS_BASE_URL || 'http://localhost:7071',
  },
  deployment: {
    resourceGroup: process.env.AZURE_RESOURCE_GROUP || '',
    swaName: process.env.AZURE_SWA_NAME || '',
  },
}
`;
}

export function buildGeneratedProjectDependencies(
  projectName: string,
  pm: PackageManager = 'pnpm',
  frontend: FrontendFramework = "nextjs",
): Record<string, string> {
  return {
    ...(frontend === "nextjs" ? { '@azure/cosmos': '^4.0.0', 'applicationinsights': '^3.3.0' } : {}),
    'zod': '^4.0.0',
    [`@${projectName}/shared`]: pm === 'pnpm' ? 'workspace:*' : 'file:shared',
  };
}

function getSwallowKitPackageMetadata(): { name: string; version: string } {
  const packageJsonPath = path.resolve(__dirname, "..", "..", "..", "package.json");

  try {
    const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, "utf-8")) as {
      name?: string;
      version?: string;
    };

    return {
      name: packageJson.name || "swallowkit",
      version: packageJson.version || "latest",
    };
  } catch {
    // Fall back to the published package name when package metadata is unavailable.
  }

  return {
    name: "swallowkit",
    version: "latest",
  };
}

export function buildGeneratedProjectDevDependencies(frontend: FrontendFramework = "nextjs"): Record<string, string> {
  const { name, version } = getSwallowKitPackageMetadata();
  return {
    [name]: version,
    ...(frontend === "nextjs" ? { "@tailwindcss/postcss": "^4.0.0" } : {}),
  };
}

export function ensureNextTailwindPostcssConfig(projectDir: string): void {
  if (["postcss.config.mjs", "postcss.config.js", "postcss.config.cjs", "postcss.config.json"]
    .some(file => fs.existsSync(path.join(projectDir, file)))) {
    return;
  }

  // New create-next-app templates can configure Tailwind for Turbopack only.
  fs.writeFileSync(path.join(projectDir, "postcss.config.mjs"), `export default {
  plugins: {
    "@tailwindcss/postcss": {},
  },
};
`);
}

export function buildSwallowKitMcpProjectConfigSource(pm: PackageManager = 'pnpm', mcpVersion: string = MCP_LATEST): string {
  const { name } = getSwallowKitPackageMetadata();
  return JSON.stringify(
    {
      mcpServers: {
        swallowkit: {
          command: pm === 'pnpm' ? 'pnpm' : 'npx',
          args: pm === 'pnpm'
            ? ["dlx", "--package", `${name}@\${SWALLOWKIT_MCP_VERSION}`, "swallowkit-mcp"]
            : ["--yes", "--package", `${name}@\${SWALLOWKIT_MCP_VERSION}`, "swallowkit-mcp"],
          cwd: ".",
          env: {
            SWALLOWKIT_MCP_VERSION: mcpVersion,
          },
        },
      },
    },
    null,
    2
  );
}

/** latest by default; pinned to this CLI version only when it is newer than published latest. */
export function selectInitialMcpVersion(
  lookupLatest: (packageName: string) => string | null = lookupPublishedLatestVersion
): McpPinDecision {
  const { name, version } = getSwallowKitPackageMetadata();
  if (version === MCP_LATEST) return { version: MCP_LATEST, reason: "SwallowKit package metadata is unavailable." };
  return resolveMcpPinVersion(version, lookupLatest(name));
}

/** Exclude compiled shared output from create-next-app's flat ESLint config. */
export function ensureNextEslintConfig(projectDir: string): void {
  const configPath = path.join(projectDir, "eslint.config.mjs");
  if (!fs.existsSync(configPath)) return;
  const source = fs.readFileSync(configPath, "utf-8");
  if (/['"]shared\/dist\/\*\*['"]/.test(source)) return;

  // Current templates use globalIgnores; older ones export an array or a variable.
  let updated: string;
  if (/globalIgnores\(\s*\[/.test(source)) {
    updated = source.replace(/globalIgnores\(\s*\[/, '$&\n    "shared/dist/**",');
  } else {
    const parsed = ts.createSourceFile(configPath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const exported = parsed.statements.find(ts.isExportAssignment);
    if (!exported || exported.isExportEquals) {
      throw new Error("Unsupported ESLint config: cannot find the default flat config export.");
    }
    const expression = exported.expression;
    updated = source.slice(0, expression.getStart(parsed)) +
      `[...(${expression.getText(parsed)}), { ignores: ["shared/dist/**"] }]` +
      source.slice(expression.end);
  }
  fs.writeFileSync(configPath, updated);
}

async function addSwallowKitFiles(
  projectDir: string,
  options: InitOptions,
  cicdChoice: string,
  azureConfig: AzureConfig,
  pm: PackageManager,
  backendLanguage: BackendLanguage
) {
  console.log('📦 Adding SwallowKit files...\n');
  
  const projectName = options.name;
  const frontend = options.frontend ?? "nextjs";

  // 1. Update package.json to add runtime dependencies for generated projects
  const packageJsonPath = path.join(projectDir, 'package.json');
  const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8'));
  
  // Root BFF/auth code imports Zod directly; declare it as well as the shared package.
  packageJson.dependencies = {
    ...packageJson.dependencies,
    ...buildGeneratedProjectDependencies(projectName, pm, frontend),
  };
  packageJson.devDependencies = {
    ...packageJson.devDependencies,
    ...buildGeneratedProjectDevDependencies(frontend),
  };

  packageJson.scripts = {
    ...packageJson.scripts,
    'build': getBuildScript(pm, frontend),
    'start': frontend === "react" ? "vite preview" : 'next start',
    ...(frontend === "react" ? {
      typecheck: `tsc --noEmit && ${getCommands(pm).exec} tsc --noEmit -p bff`,
      "bff:start": `${getCommands(pm).runFilter("bff")} start`,
    } : {}),
    'functions:start': getFunctionsStartScript(pm, backendLanguage),
  };

  packageJson.engines = {
    node: '>=22.14.0',
    ...(pm === 'pnpm' ? { pnpm: '>=11 <13' } : {}),
  };
  packageJson.devEngines = {
    packageManager: { name: pm, version: pm === 'pnpm' ? '>=11 <13' : '>=10', onFail: 'error' },
  };
  delete packageJson.packageManager;

  // Keep package.json workspaces for npm-based CI/CD even when local development uses pnpm.
  const workspacePackages = [...(usesNodeFunctionsProject(backendLanguage) ? ['shared', 'functions'] : ['shared']), ...(frontend === "react" ? ["bff"] : [])];
  const wsConfig = getWorkspaceConfig(pm, workspacePackages);
  packageJson.workspaces = workspacePackages;

  if (wsConfig.type !== 'file') {
    packageJson.workspaces = wsConfig.value;
  }
  
  fs.writeFileSync(packageJsonPath, JSON.stringify(packageJson, null, 2));

  if (frontend === "nextjs") {
    ensureNextTailwindPostcssConfig(projectDir);
    ensureNextEslintConfig(projectDir);
  }

  // Create pnpm-workspace.yaml for local pnpm development when needed.
  if (wsConfig.type === 'file') {
    fs.writeFileSync(path.join(projectDir, wsConfig.filename), wsConfig.content + (frontend === "react" ? "  esbuild: true\n" : ""));
  }

  // Don't install yet — wait until all workspace packages (shared, functions) are created

  // 2. Update next.config to add standalone output
  // Check for both .ts and .js variants
  let nextConfigPath = path.join(projectDir, 'next.config.ts');
  if (!fs.existsSync(nextConfigPath)) {
    nextConfigPath = path.join(projectDir, 'next.config.js');
  }
  
  if (fs.existsSync(nextConfigPath)) {
    let nextConfigContent = fs.readFileSync(nextConfigPath, 'utf-8');
    
    // Add output, transpiled workspace package, and server externals for standalone deployment
    if (!nextConfigContent.includes("output:") && !nextConfigContent.includes('output =')) {
      nextConfigContent = injectSwallowKitNextConfig(nextConfigContent, projectName);
      fs.writeFileSync(nextConfigPath, nextConfigContent);
    }
  }

  // 3. Update tsconfig.json to exclude functions directory
  const tsconfigPath = path.join(projectDir, 'tsconfig.json');
  if (fs.existsSync(tsconfigPath)) {
    const tsconfig = JSON.parse(fs.readFileSync(tsconfigPath, 'utf-8'));
    if (!tsconfig.exclude) {
      tsconfig.exclude = [];
    }
    if (!tsconfig.exclude.includes('functions')) {
      tsconfig.exclude.push('functions');
    }
    if (!tsconfig.exclude.includes('shared')) {
      tsconfig.exclude.push('shared');
    }
    fs.writeFileSync(tsconfigPath, JSON.stringify(tsconfig, null, 2));
  }

  // 3. Create SwallowKit config
  const swallowkitConfig = buildSwallowKitConfigSource(backendLanguage, frontend);
  fs.writeFileSync(path.join(projectDir, 'swallowkit.config.js'), swallowkitConfig);

  // 4. Create shared workspace package for Zod models (Single Source of Truth)
  await createSharedPackage(projectDir, projectName);

  if (frontend === "nextjs") {
  // Create lib directory for Next.js-specific utilities
  const libDir = path.join(projectDir, 'lib');

  // Create lib/api directory for backend utilities
  const apiLibDir = path.join(libDir, 'api');
  fs.mkdirSync(apiLibDir, { recursive: true });

  // Create backend utility for calling Azure Functions
  const backendUtilContent = `// Get Functions base URL at runtime (not at build time)
function getFunctionsBaseUrl(): string {
  return process.env.BACKEND_FUNCTIONS_BASE_URL || process.env.FUNCTIONS_BASE_URL || 'http://localhost:7071';
}

function getFunctionsKeyHeaders(functionsBaseUrl: string): Record<string, string> {
  const key = process.env.BACKEND_FUNCTIONS_KEY;
  if (key) return { 'x-functions-key': key };
  if (functionsBaseUrl.startsWith('http://localhost:') || functionsBaseUrl.startsWith('http://127.0.0.1:')) return {};
  throw new Error('BACKEND_FUNCTIONS_KEY is required for non-local Functions calls');
}

/**
 * Simple HTTP client for calling backend APIs
 * Use this to make requests to BFF API routes (which forward to Azure Functions)
 */
async function request<T>(
  endpoint: string,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  body?: unknown,
  queryParams?: Record<string, string>
): Promise<T> {
  const functionsBaseUrl = getFunctionsBaseUrl();
  const keyHeaders = getFunctionsKeyHeaders(functionsBaseUrl);
  let url = \`\${functionsBaseUrl}\${endpoint}\`;
  if (queryParams) {
    const params = new URLSearchParams(queryParams);
    url += \`?\${params.toString()}\`;
  }

  try {
    const response = await fetch(url, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...keyHeaders,
      },
      body: body ? JSON.stringify(body) : undefined,
    });

    if (!response.ok) {
      const text = await response.text();
      let errorMessage = text || 'Failed to call backend function';
      try {
        const error = JSON.parse(text);
        errorMessage = error.error || error.message || text;
      } catch {
        // If not JSON, use text as-is
      }
      throw new Error(errorMessage);
    }

    const contentType = response.headers.get('content-type');
    if (!contentType?.includes('application/json')) {
      const text = await response.text();
      return text as T;
    }

    return await response.json();
  } catch (error) {
    console.error('Error calling backend:', error);
    throw error;
  }
}

/**
 * Generic API client for making HTTP requests
 * Simply calls endpoints - no DB dependencies, no schema validation
 * Validation happens on the backend (BFF/Functions)
 * 
 * @example
 * // Call custom endpoint
 * await api.get('/api/greet?name=World')
 * 
 * // Call scaffolded CRUD endpoints
 * await api.get('/api/todos')
 * await api.post('/api/todos', { title: 'New task' })
 * await api.put('/api/todos/123', { title: 'Updated' })
 * await api.delete('/api/todos/123')
 */
export const api = {
  /**
   * Make a GET request
   */
  get: <T>(endpoint: string, params?: Record<string, string>): Promise<T> => {
    return request<T>(endpoint, 'GET', undefined, params);
  },

  /**
   * Make a POST request
   */
  post: <T>(endpoint: string, body?: unknown): Promise<T> => {
    return request<T>(endpoint, 'POST', body);
  },

  /**
   * Make a PUT request
   */
  put: <T>(endpoint: string, body?: unknown): Promise<T> => {
    return request<T>(endpoint, 'PUT', body);
  },

  /**
   * Make a DELETE request
   */
  delete: <T>(endpoint: string): Promise<T> => {
    return request<T>(endpoint, 'DELETE');
  },
};
`;
  fs.writeFileSync(path.join(apiLibDir, 'backend.ts'), backendUtilContent);
  }

  // 5. Create components directory
  const componentsDir = path.join(projectDir, 'components');
  fs.mkdirSync(componentsDir, { recursive: true });

  // 6. Create .env.example
  const envExample = `# Azure Functions Backend URL
BACKEND_FUNCTIONS_BASE_URL=http://localhost:7071
BACKEND_FUNCTIONS_KEY=

# Azure Configuration
AZURE_RESOURCE_GROUP=your-resource-group
AZURE_SWA_NAME=your-static-web-app-name
`;
  fs.writeFileSync(path.join(projectDir, '.env.example'), envExample);

  // 7. Create instrumentation.ts for Application Insights (Next.js official way)
  const instrumentationContent = `// Application Insights instrumentation for Next.js
// This file is automatically loaded by Next.js when instrumentationHook is enabled
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    // Only run on server-side
    const connectionString = process.env.APPLICATIONINSIGHTS_CONNECTION_STRING;
    
    if (connectionString) {
      const appInsights = await import('applicationinsights');
      
      appInsights
        .setup(connectionString)
        .setAutoCollectConsole(true)
        .setAutoCollectDependencies(true)
        .setAutoCollectExceptions(true)
        .setAutoCollectHeartbeat(true)
        .setAutoCollectPerformance(true, true)
        .setAutoCollectRequests(true)
        .setAutoDependencyCorrelation(true)
        .setDistributedTracingMode(appInsights.DistributedTracingModes.AI_AND_W3C)
        .setSendLiveMetrics(true)
        .setUseDiskRetryCaching(true);
      
      appInsights.defaultClient.setAutoPopulateAzureProperties();
      appInsights.start();
      
      // Override console methods to send to Application Insights
      const originalConsoleLog = console.log;
      const originalConsoleError = console.error;
      const originalConsoleWarn = console.warn;
      
      console.log = function(...args: unknown[]) {
        originalConsoleLog.apply(console, args);
        const message = args.map(arg => 
          typeof arg === 'object' ? JSON.stringify(arg) : String(arg)
        ).join(' ');
        appInsights.defaultClient.trackTrace({
          message: message,
          severity: '1'
        });
      };
      
      console.error = function(...args: unknown[]) {
        originalConsoleError.apply(console, args);
        const message = args.map(arg => 
          typeof arg === 'object' ? JSON.stringify(arg) : String(arg)
        ).join(' ');
        appInsights.defaultClient.trackTrace({
          message: message,
          severity: '3'
        });
      };
      
      console.warn = function(...args: unknown[]) {
        originalConsoleWarn.apply(console, args);
        const message = args.map(arg => 
          typeof arg === 'object' ? JSON.stringify(arg) : String(arg)
        ).join(' ');
        appInsights.defaultClient.trackTrace({
          message: message,
          severity: '2'
        });
      };
      
      console.log('[App Insights] Initialized for Next.js server-side telemetry with console override');
    } else {
      console.log('[App Insights] Not configured (skipped in development mode)');
    }
  }
}
`;
  if (frontend === "nextjs") fs.writeFileSync(path.join(projectDir, 'instrumentation.ts'), instrumentationContent);

  // 8. Create .env.local for local development
  const envLocalContent = [
    '# Azure Functions Backend URL (Local)',
    'BACKEND_FUNCTIONS_BASE_URL=http://localhost:7071',
    'BACKEND_FUNCTIONS_KEY=',
    ''
  ].join('\n');
  fs.writeFileSync(path.join(projectDir, '.env.local'), envLocalContent);

  // 8. Create staticwebapp.config.json for Azure Static Web Apps (Next.js Hybrid Rendering)
  const swaConfig = {
    platform: {
      apiRuntime: "node:20"
    },
    routes: [
      {
        route: "/*",
        allowedRoles: ["anonymous"]
      }
    ],
    globalHeaders: {
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "X-XSS-Protection": "1; mode=block"
    },
    mimeTypes: {
      ".json": "application/json"
    }
  };
  fs.writeFileSync(
    path.join(projectDir, 'staticwebapp.config.json'),
    JSON.stringify(frontend === "react" ? buildReactSwaConfig() : swaConfig, null, 2)
  );

  // 14. Create Azure Functions project
  await createAzureFunctionsProject(projectDir, pm, backendLanguage);

  // 15. Create BFF API route to call Azure Functions
  if (frontend === "react") {
    createReactBffProject(projectDir, projectName, pm);
  } else {
    await createBffApiRoute(projectDir);
    await createHomePage(projectDir, pm);
  }

  // 17. Install all workspace dependencies (root + shared + functions)
  console.log('📦 Installing workspace dependencies...\n');
  await installDependencies(projectDir, pm);

  console.log('✅ Project structure created\n');

  // 18. Create README.md
  if (frontend === "react") {
    fs.writeFileSync(path.join(projectDir, "README.md"), buildReactReadme(projectName, pm, backendLanguage));
  } else {
    createReadme(projectDir, projectName, cicdChoice, azureConfig, pm, backendLanguage);
  }

  // 19. Create AI agent instruction files (AGENTS.md, CLAUDE.md, .github/copilot-instructions.md, etc.)
  createAiAgentFiles(projectDir, projectName, backendLanguage, pm, frontend);
}

export async function createSharedPackage(projectDir: string, projectName: string) {
  console.log('📦 Creating shared workspace package for Zod models...\n');

  const sharedDir = path.join(projectDir, 'shared');
  const modelsDir = path.join(sharedDir, 'models');
  fs.mkdirSync(modelsDir, { recursive: true });

  // shared/package.json
  const sharedPackageJson = {
    private: true,
    name: `@${projectName}/shared`,
    version: '1.0.0',
    description: 'Shared Zod models — Single Source of Truth for validation schemas',
    main: 'dist/index.js',
    types: 'dist/index.d.ts',
    scripts: {
      build: 'tsc',
      watch: 'tsc --watch',
    },
    dependencies: {
      'zod': '>=3.25.0',
    },
    devDependencies: {
      'typescript': '^5.0.0',
    },
  };
  fs.writeFileSync(
    path.join(sharedDir, 'package.json'),
    JSON.stringify(sharedPackageJson, null, 2)
  );

  // shared/tsconfig.json
  fs.writeFileSync(
    path.join(sharedDir, 'tsconfig.json'),
    JSON.stringify(buildSharedTsConfig(), null, 2)
  );

  // shared/index.ts (empty re-export file, scaffold will add entries)
  fs.writeFileSync(
    path.join(sharedDir, 'index.ts'),
    `// Shared Zod models. SwallowKit create-model/scaffold append missing model exports.\n// You may add exports manually; existing exports and comments are preserved. No managed markers.\n`
  );

  // shared/.gitignore
  fs.writeFileSync(
    path.join(sharedDir, '.gitignore'),
    `node_modules\ndist\n`
  );

  console.log('✅ Shared package created\n');
}

export async function createAzureFunctionsProject(
  projectDir: string,
  pm: PackageManager = 'pnpm',
  backendLanguage: BackendLanguage = 'typescript'
) {
  console.log(`📦 Creating Azure Functions project (${getBackendLanguageLabel(backendLanguage)})...\n`);

  const functionsDir = path.join(projectDir, 'functions');
  fs.mkdirSync(functionsDir, { recursive: true });

  const projectName = path.basename(projectDir);
  const databaseName = `${projectName.charAt(0).toUpperCase() + projectName.slice(1)}Database`;

  createFunctionsHostFiles(functionsDir, databaseName, backendLanguage);

  if (backendLanguage === 'typescript') {
    createTypeScriptFunctionsProject(projectDir, functionsDir, pm);
  } else if (backendLanguage === 'csharp') {
    createCSharpFunctionsProject(projectDir, functionsDir);
  } else {
    createPythonFunctionsProject(projectDir, functionsDir);
  }

  console.log('✅ Azure Functions project created\n');
}

function createFunctionsHostFiles(functionsDir: string, databaseName: string, backendLanguage: BackendLanguage): void {
  const hostJson = {
    version: '2.0',
    logging: {
      applicationInsights: {
        samplingSettings: {
          isEnabled: true,
          maxTelemetryItemsPerSecond: 20,
        },
      },
    },
    extensionBundle: {
      id: 'Microsoft.Azure.Functions.ExtensionBundle',
      version: '[4.0.0, 4.10.0)',
    },
  };
  fs.writeFileSync(path.join(functionsDir, 'host.json'), JSON.stringify(hostJson, null, 2));

  const localSettings = {
    IsEncrypted: false,
    Values: {
      AzureWebJobsStorage: '',
      FUNCTIONS_WORKER_RUNTIME: getFunctionsWorkerRuntime(backendLanguage),
      AzureWebJobsFeatureFlags: 'EnableWorkerIndexing',
      CosmosDBConnection: 'AccountEndpoint=http://localhost:8081/;AccountKey=C2y6yDjf5/R+ob0N8A7Cgv30VRDJIWEHLM+4QDU5DE2nQ9nDuVTqobD4b8mGGyPMbIZnqyMsEcaGQy67XIw/Jw==',
      COSMOS_DB_DATABASE_NAME: databaseName,
      NODE_TLS_REJECT_UNAUTHORIZED: '0',
    },
  };
  fs.writeFileSync(path.join(functionsDir, 'local.settings.json'), JSON.stringify(localSettings, null, 2));

  const gitignoreLines = [
    'local.settings.json',
    '*.log',
    '.vscode',
    '.DS_Store',
  ];

  if (backendLanguage === 'typescript') {
    gitignoreLines.unshift('node_modules', 'dist');
    fs.writeFileSync(path.join(functionsDir, '.funcignore'), `node_modules
.git
.vscode
local.settings.json
test
tsconfig.json
*.ts
!dist/**/*.js
`);
  } else if (backendLanguage === 'python') {
    gitignoreLines.unshift('.venv', '.codegen-venv', '__pycache__', '.python_packages');
    fs.writeFileSync(path.join(functionsDir, '.funcignore'), `.venv
.codegen-venv
__pycache__
.pytest_cache
.mypy_cache
.ruff_cache
local.settings.json
tests
`);
  } else {
    gitignoreLines.unshift('bin', 'obj');
    fs.writeFileSync(path.join(functionsDir, '.funcignore'), `bin
obj
local.settings.json
tests
`);
  }

  fs.writeFileSync(path.join(functionsDir, '.gitignore'), `${gitignoreLines.join('\n')}\n`);
}

export function buildTypeScriptFunctionsPackageJson(projectName: string, pm: PackageManager = 'pnpm') {
  return {
    name: 'functions',
    version: '1.0.0',
    description: 'Azure Functions backend',
    main: 'dist/*.js',
    scripts: {
      start: 'func start',
      build: 'tsc',
      prestart: getFunctionsPrestart(pm),
    },
    dependencies: {
      '@azure/functions': '~4.5.0',
      '@azure/cosmos': '^4.0.0',
      '@azure/identity': '^4.0.0',
      zod: '>=3.25.0',
      [`@${projectName}/shared`]: pm === 'pnpm' ? 'workspace:*' : 'file:../shared',
    },
    devDependencies: {
      '@types/node': '^20.0.0',
      typescript: '^5.0.0',
    },
  };
}

function createTypeScriptFunctionsProject(projectDir: string, functionsDir: string, pm: PackageManager): void {
  const functionsPackageJson = buildTypeScriptFunctionsPackageJson(path.basename(projectDir), pm);
  fs.writeFileSync(path.join(functionsDir, 'package.json'), JSON.stringify(functionsPackageJson, null, 2));

  const sharedPkgName = `@${path.basename(projectDir)}/shared`;
  const functionsTsConfig = {
    compilerOptions: {
      target: 'ES2020',
      module: 'commonjs',
      moduleResolution: 'node',
      lib: ['ES2020'],
      outDir: 'dist',
      rootDir: 'src',
      strict: true,
      esModuleInterop: true,
      skipLibCheck: true,
      forceConsistentCasingInFileNames: true,
      paths: {
        [sharedPkgName]: ['../shared'],
        [`${sharedPkgName}/*`]: ['../shared/*'],
      },
    },
    include: ['src/**/*'],
    exclude: ['node_modules', 'dist'],
  };
  fs.writeFileSync(path.join(functionsDir, 'tsconfig.json'), JSON.stringify(functionsTsConfig, null, 2));

  const srcDir = path.join(functionsDir, 'src');
  fs.mkdirSync(srcDir, { recursive: true });
  fs.writeFileSync(path.join(srcDir, 'greet.ts'), `import { app, HttpRequest, HttpResponseInit, InvocationContext } from '@azure/functions';
import { z } from 'zod/v4';

const greetRequestSchema = z.object({
  name: z.string().min(1, 'Name is required').max(50, 'Name must be less than 50 characters'),
});

export async function greet(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {
  context.log('HTTP trigger function processed a request.');

  try {
    const name = request.query.get('name') || (await request.text());
    const result = greetRequestSchema.safeParse({ name });

    if (!result.success) {
      return {
        status: 400,
        jsonBody: {
          error: result.error.issues[0].message
        }
      };
    }

    const greeting = \`Hello, \${result.data.name}! This message is from Azure Functions.\`;

    return {
      status: 200,
      jsonBody: {
        message: greeting,
        timestamp: new Date().toISOString()
      }
    };
  } catch (error) {
    context.error('Error processing request:', error);
    return {
      status: 500,
      jsonBody: {
        error: 'Internal server error'
      }
    };
  }
}

app.http('greet', {
  methods: ['GET', 'POST'],
  authLevel: 'function',
  handler: greet
});
`);
}

function createCSharpFunctionsProject(projectDir: string, functionsDir: string): void {
  const projectBaseName = path.basename(projectDir);
  const projectPascal = projectBaseName.charAt(0).toUpperCase() + projectBaseName.slice(1);
  const csprojName = `${projectPascal}.Functions.csproj`;

  fs.writeFileSync(path.join(functionsDir, csprojName), buildCSharpFunctionsProjectSource());
  fs.mkdirSync(path.join(functionsDir, '.config'), { recursive: true });
  fs.writeFileSync(
    path.join(functionsDir, '.config', 'dotnet-tools.json'),
    buildCSharpCodegenToolManifestSource()
  );

  fs.writeFileSync(path.join(functionsDir, 'Program.cs'), buildCSharpFunctionsProgramSource());

  const crudDir = path.join(functionsDir, 'Crud');
  fs.mkdirSync(crudDir, { recursive: true });
  fs.writeFileSync(path.join(crudDir, 'GreetFunction.cs'), `using System.Net;
using Microsoft.Azure.Functions.Worker;
using Microsoft.Azure.Functions.Worker.Http;

namespace SwallowKit.Functions;

public sealed class GreetFunction
{
    [Function("greet")]
    public async Task<HttpResponseData> Run(
        [HttpTrigger(AuthorizationLevel.Function, "get", "post", Route = "greet")] HttpRequestData request)
    {
        var query = request.Url.Query.TrimStart('?').Split('&', StringSplitOptions.RemoveEmptyEntries);
        var name = "SwallowKit";
        foreach (var segment in query)
        {
            var parts = segment.Split('=', 2);
            if (parts.Length == 2 && parts[0] == "name")
            {
                name = Uri.UnescapeDataString(parts[1]);
                break;
            }
        }
        var response = request.CreateResponse(HttpStatusCode.OK);
        await response.WriteAsJsonAsync(new
        {
            message = $"Hello, {name}! This message is from Azure Functions.",
            timestamp = DateTimeOffset.UtcNow.ToString("O"),
        });
        return response;
    }
}
`);
}

function createPythonFunctionsProject(projectDir: string, functionsDir: string): void {
  ensureProjectGitignoreEntry(projectDir, '.uv');

  fs.writeFileSync(path.join(functionsDir, 'requirements.txt'), `azure-functions>=1.20.0
azure-cosmos>=4.9.0
azure-identity>=1.19.0
`);
  fs.writeFileSync(
    path.join(functionsDir, 'requirements.codegen.txt'),
    buildPythonCodegenRequirementsSource()
  );

  const blueprintsDir = path.join(functionsDir, 'blueprints');
  fs.mkdirSync(blueprintsDir, { recursive: true });
  fs.writeFileSync(path.join(blueprintsDir, '__init__.py'), '');

  fs.writeFileSync(path.join(blueprintsDir, 'greet.py'), `import json
from datetime import datetime, timezone

import azure.functions as func

bp = func.Blueprint()


@bp.route(route="greet", methods=["GET", "POST"])
def greet(req: func.HttpRequest) -> func.HttpResponse:
    name = req.params.get("name") or "SwallowKit"
    payload = {
        "message": f"Hello, {name}! This message is from Azure Functions.",
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }
    return func.HttpResponse(
        body=json.dumps(payload, ensure_ascii=False),
        status_code=200,
        mimetype="application/json",
    )
`);

  fs.writeFileSync(path.join(functionsDir, 'function_app.py'), `import azure.functions as func

from blueprints.greet import bp as greet_bp

app = func.FunctionApp(http_auth_level=func.AuthLevel.FUNCTION)

app.register_blueprint(greet_bp)
# SwallowKit scaffold registrations
`);
}

function ensureProjectGitignoreEntry(projectDir: string, entry: string): void {
  const gitignorePath = path.join(projectDir, '.gitignore');
  if (!fs.existsSync(gitignorePath)) {
    return;
  }

  const current = fs.readFileSync(gitignorePath, 'utf8');
  const lines = current.split(/\r?\n/);
  if (lines.includes(entry)) {
    return;
  }

  const normalized = current.endsWith('\n') ? current : `${current}\n`;
  fs.writeFileSync(gitignorePath, `${normalized}${entry}\n`);
}

async function createBffApiRoute(projectDir: string) {
  console.log('📦 Creating BFF API route...\n');
  
  const apiDir = path.join(projectDir, 'app', 'api', 'greet');
  fs.mkdirSync(apiDir, { recursive: true });

  // Create API route that calls Azure Functions using shared utility
  const apiRoute = `import { NextRequest, NextResponse } from 'next/server';
import { api } from '@/lib/api/backend';

interface GreetResponse {
  message: string;
  timestamp: string;
}

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const name = searchParams.get('name') || 'World';

    const data = await api.get<GreetResponse>('/api/greet', { name });

    return NextResponse.json(data);
  } catch (error) {
    console.error('Error calling Azure Functions:', error);
    const errorMessage = error instanceof Error ? error.message : 'Failed to call backend function';
    return NextResponse.json(
      { error: errorMessage, details: 'Make sure Azure Functions is running on port 7071' },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();

    const data = await api.post<GreetResponse>('/api/greet', body);

    return NextResponse.json(data);
  } catch (error) {
    console.error('Error calling Azure Functions:', error);
    const errorMessage = error instanceof Error ? error.message : 'Failed to call backend function';
    return NextResponse.json(
      { error: errorMessage, details: 'Make sure Azure Functions is running on port 7071' },
      { status: 500 }
    );
  }
}
`;
  fs.writeFileSync(path.join(apiDir, 'route.ts'), apiRoute);

  // Update .env.example to include BACKEND_FUNCTIONS_BASE_URL
  const envExamplePath = path.join(projectDir, '.env.example');
  let envExample = fs.readFileSync(envExamplePath, 'utf-8');
  
  if (!envExample.includes('BACKEND_FUNCTIONS_BASE_URL')) {
    envExample += `\n# Azure Functions Backend URL\nBACKEND_FUNCTIONS_BASE_URL=http://localhost:7071\n`;
    fs.writeFileSync(envExamplePath, envExample);
  }

  // Update .env.local
  const envLocalPath = path.join(projectDir, '.env.local');
  let envLocal = fs.readFileSync(envLocalPath, 'utf-8');
  
  if (!envLocal.includes('BACKEND_FUNCTIONS_BASE_URL')) {
    envLocal += `\n# Azure Functions Backend URL (Local)\nBACKEND_FUNCTIONS_BASE_URL=http://localhost:7071\n`;
    fs.writeFileSync(envLocalPath, envLocal);
  }

  console.log('✅ BFF API route created\n');
}

async function createHomePage(projectDir: string, pm: PackageManager = 'pnpm') {
  console.log('📦 Creating home page...\n');

  fs.writeFileSync(path.join(projectDir, 'app', 'page.tsx'), buildHomePage("nextjs", pm));

  console.log('✅ Home page created\n');
  
  // Create initial scaffold-config.ts
  const scaffoldConfigDir = path.join(projectDir, 'lib');
  if (!fs.existsSync(scaffoldConfigDir)) {
    fs.mkdirSync(scaffoldConfigDir, { recursive: true });
  }
  
  const scaffoldConfigContent = `export interface ScaffoldModel {
  name: string;
  path: string;
  label: string;
}

export const scaffoldConfig = {
  models: [
    // Scaffolded models will be added here by 'swallowkit scaffold' command
  ] as ScaffoldModel[]
};
`;
  
  fs.writeFileSync(path.join(scaffoldConfigDir, 'scaffold-config.ts'), scaffoldConfigContent);
  console.log('✅ Scaffold config created\n');
}

function createReadme(
  projectDir: string,
  projectName: string,
  cicdChoice: string,
  azureConfig: AzureConfig,
  pm: PackageManager,
  backendLanguage: BackendLanguage
) {
  console.log('📝 Creating README.md...\n');

  const pmCmd = getCommands(pm);
  const cosmosDbModeLabel = azureConfig.cosmosDbMode === 'freetier' ? 'Free Tier (1000 RU/s)' : 'Serverless';
  const cicdLabel = cicdChoice === 'github' ? 'GitHub Actions' : cicdChoice === 'azure' ? 'Azure Pipelines' : 'None';
  const vnetLabel = azureConfig.vnetOption === 'none' ? 'None (public endpoints)' : 
                    'Outbound VNet (Cosmos DB Private Endpoint)';
  const backendLanguageLabel = getBackendLanguageLabel(backendLanguage);
  const schemaBridgeDescription = backendLanguage === 'typescript'
    ? 'Zod (shared between frontend and backend)'
    : `Zod + OpenAPI export (Zod in shared/, native-generated ${backendLanguageLabel} schemas in functions/generated/)`;
  const functionsTree = backendLanguage === 'typescript'
    ? `│   └── src/\n│       └── greet.ts      # Sample function`
    : backendLanguage === 'csharp'
      ? `│   ├── Crud/\n│   │   └── GreetFunction.cs\n│   └── generated/       # Native-generated C# schema assets`
      : `│   ├── blueprints/\n│   │   └── greet.py\n│   └── generated/       # Native-generated Python schema assets`;
  const backendScaffoldNote = backendLanguage === 'typescript'
    ? '- Azure Functions CRUD endpoints'
    : `- Azure Functions ${backendLanguageLabel} CRUD handlers\n- OpenAPI export + native-generated ${backendLanguageLabel} schema assets`;
  const pythonLocalDevNote = backendLanguage === 'python'
    ? `\n**Python local dev note**: SwallowKit uses normal \`uv\` interpreter discovery and settings, including installed Python, \`.python-version\`, and \`UV_PYTHON\`. It does not pin local Python to the Azure deployment version (${DEFAULT_AZURE_PYTHON_VERSION}). Local Functions uses \`functions/.venv\` and schema generation uses \`functions/.codegen-venv\`. Existing environments are preserved; explicitly recreate them with uv when switching interpreters. A missing uv binary is bootstrapped under \`.uv/bin\` without changing PATH. Keep \`functions/requirements.txt\` and \`functions/requirements.codegen.txt\` as the dependency sources of truth.\n`
    : '';

  const readme = `# ${projectName}

A full-stack application built with **SwallowKit** - Next.js on Azure Static Web Apps + Functions + Cosmos DB with Zod schema sharing.

## 🚀 Tech Stack

- **Frontend**: Next.js 15 (App Router), React, TypeScript, Tailwind CSS
- **BFF (Backend for Frontend)**: Next.js API Routes
- **Backend**: Azure Functions (${backendLanguageLabel})
- **Database**: Azure Cosmos DB
- **Schema Validation**: ${schemaBridgeDescription}
- **Infrastructure**: Bicep (Infrastructure as Code)
- **CI/CD**: ${cicdLabel}

## 📋 Project Configuration

This project was initialized with the following settings:

- **Azure Functions Plan**: Flex Consumption
- **Cosmos DB Mode**: ${cosmosDbModeLabel}
- **Network Security**: ${vnetLabel}
- **CI/CD**: ${cicdLabel}

## ✅ Prerequisites

Before you begin, ensure you have the following installed:

1. **Node.js 22.14+**: [Download](https://nodejs.org/)${pm === 'pnpm' ? `\n2. **pnpm**: \`corepack enable\` or \`npm install -g pnpm\`` : ''}
${pm === 'pnpm' ? '3' : '2'}. **Azure CLI**: Required for provisioning Azure resources
   - Install: \`winget install Microsoft.AzureCLI\` (Windows)
   - Or: [Download](https://aka.ms/installazurecliwindows)
${pm === 'pnpm' ? '4' : '3'}. **Azure Cosmos DB Emulator**: Required for local development
   - Windows: \`winget install Microsoft.Azure.CosmosEmulator\`
   - Or: [Download](https://aka.ms/cosmosdb-emulator)
   - Docker: \`docker pull mcr.microsoft.com/cosmosdb/linux/azure-cosmos-emulator\`
${pm === 'pnpm' ? '6' : '5'}. **Azure Functions Core Tools v4**: Install separately for local Azure Functions execution

## 📁 Project Structure

\`\`\`
${projectName}/
├── app/                    # Next.js App Router (frontend)
│   ├── api/               # BFF API routes (proxy to Functions)
│   └── page.tsx           # Home page
├── functions/             # Azure Functions (backend)
${functionsTree}
├── lib/
│   └── api/               # API client utilities
├── infra/                 # Bicep infrastructure files
│   ├── main.bicep
│   └── modules/           # Bicep modules for each resource
└── .github/workflows/     # CI/CD workflows
\`\`\`

## 🏗️ Getting Started

### 1. Create Your First Model

Define your data model with Zod schema:

\`\`\`bash
${pmCmd.exec} swallowkit create-model <model-name>
\`\`\`

This creates a model file in \`shared/models/<model-name>.ts\`. Edit it to define your schema.

### 2. Generate CRUD Code

Generate complete CRUD operations (Functions, API routes, UI):

\`\`\`bash
${pmCmd.exec} swallowkit scaffold shared/models/<model-name>.ts
\`\`\`

This generates:
${backendScaffoldNote}
- Next.js BFF API routes
- React UI components (list, detail, create, edit)
- Navigation menu integration

### 3. Start Development Servers

\`\`\`bash
${pmCmd.exec} swallowkit dev
\`\`\`

This starts:
- Next.js dev server (http://localhost:3000)
- Azure Functions (http://localhost:7071)
- Cosmos DB Emulator check (must be running separately)

**Note**: You need to start Cosmos DB Emulator manually before running \`swallowkit dev\`.

For a Durable Functions backend using the Azure Storage provider with
\`UseDevelopmentStorage=true\`, start Azurite separately. Dev reports HTTP
reachability. Check Durable storage by running a test orchestration.
${pythonLocalDevNote}

## ☁️ Deploy to Azure

### Provision Azure Resources

Create all required Azure resources using Bicep:

\`\`\`bash
${pmCmd.exec} swallowkit provision --resource-group <rg-name>
\`\`\`

This creates:
- Static Web App (\`swa-${projectName}\`)
- Azure Functions (\`func-${projectName}-<suffix>\`)
- Cosmos DB (\`cosmos-${projectName}-<suffix>\`)
- Storage Account

Cosmos DB and Function App names must be globally unique, so they include a short suffix derived from the resource group. When provisioning completes, the command prints the actual resource names and the CI/CD settings to use.

You will be prompted to select Azure regions:
1. **Primary location**: For Functions and Cosmos DB (default: Japan East)
2. **Static Web App location**: Limited availability (default: East Asia)

### CI/CD Setup

${cicdChoice === 'github' ? `#### GitHub Actions

1. Get Static Web App deployment token:
   \`\`\`bash
   az staticwebapp secrets list --name swa-${projectName} --resource-group <rg-name> --query "properties.apiKey" -o tsv
   \`\`\`

2. Get Function App publish profile:
   \`\`\`bash
   az webapp deployment list-publishing-profiles --name <functions-app-name> --resource-group <rg-name> --xml
   \`\`\`

3. Add secrets to GitHub repository:
   - \`AZURE_STATIC_WEB_APPS_API_TOKEN\`: SWA deployment token (from step 1)
   - \`AZURE_FUNCTIONAPP_NAME\`: Functions app name printed by \`swallowkit provision\` (\`func-${projectName}-<suffix>\`)
   - \`AZURE_FUNCTIONAPP_PUBLISH_PROFILE\`: Functions publish profile (from step 2)

4. Push to \`main\` branch to trigger deployment (or use **Actions** → **Run workflow** for manual deployment)` : cicdChoice === 'azure' ? `#### Azure Pipelines

1. Set up service connection in Azure DevOps
2. Update \`azure-pipelines.yml\` with your resource names
3. Configure pipeline variables:
   - \`azureSubscription\`: Service connection name
   - \`resourceGroupName\`: Resource group name
4. Run pipeline to deploy` : `CI/CD is not configured. You can manually deploy:

**Deploy Static Web App:**
\`\`\`bash
${pmCmd.run} build
az staticwebapp deploy --name swa-${projectName} --resource-group <rg-name> --app-location ./
\`\`\`

**Deploy Functions:**
\`\`\`bash
cd functions
${pmCmd.run} build
func azure functionapp publish <functions-app-name>
\`\`\`

Use the Functions app name printed by \`swallowkit provision\`.`}

## 🔧 Available Commands

- \`${pmCmd.exec} swallowkit create-model <name>\` - Create a new data model
- \`${pmCmd.exec} swallowkit scaffold <model-file>\` - Generate CRUD code
- \`${pmCmd.exec} swallowkit dev\` - Start development servers
- \`${pmCmd.exec} swallowkit provision -g <rg-name>\` - Provision Azure resources
${azureConfig.vnetOption !== 'none' ? `
## 🔒 Network Security (VNet Configuration)

This project is configured with **${vnetLabel}**.

### Architecture

\`\`\`
Static Web App ──(public)──> Azure Functions ──(VNet/PE)──> Cosmos DB
                                    │
                              VNet Integration
                              (outbound only)
\`\`\`

- **Functions → Cosmos DB**: Connected via Private Endpoint (private connection)
- **SWA → Functions**: Connected via public endpoint (secured with CORS + IP restrictions)

### VNet Resources

| Resource | Purpose |
|----------|---------|
| \`vnet-${projectName}\` | Virtual Network (10.0.0.0/16) |
| \`snet-functions\` | Functions subnet (10.0.1.0/24) |
| \`snet-private-endpoints\` | Private Endpoints subnet (10.0.2.0/24) |
| \`pe-cosmos-${projectName}\` | Cosmos DB Private Endpoint |

### Private DNS Zones

- \`privatelink.documents.azure.com\` (Cosmos DB)
` : ''}
## 📚 Learn More

- [SwallowKit Documentation](https://github.com/himanago/swallowkit)
- [Azure Static Web Apps](https://learn.microsoft.com/en-us/azure/static-web-apps/)
- [Azure Functions](https://learn.microsoft.com/en-us/azure/azure-functions/)
- [Azure Cosmos DB](https://learn.microsoft.com/en-us/azure/cosmos-db/)
- [Next.js](https://nextjs.org/)
- [Zod](https://zod.dev/)

## 💭 Feedback

This project was generated by SwallowKit. If you encounter any issues or have suggestions for improvements, please open an issue on the [SwallowKit repository](https://github.com/himanago/swallowkit).
`;

  fs.writeFileSync(path.join(projectDir, 'README.md'), readme);
  console.log('✅ README.md created\n');
}

export function createAiAgentFiles(
  projectDir: string,
  projectName: string,
  backendLanguage: BackendLanguage,
  pm: PackageManager,
  frontend: FrontendFramework = "nextjs"
) {
  console.log('🤖 Creating AI agent instruction files...\n');
  const runCmd = getCommands(pm).exec;

  writeAgentInstructionFiles(projectDir, {
    projectName,
    backendLanguage,
    packageManager: pm,
    frontend,
  });
  console.log('  ✅ AGENTS.md (canonical project contract)');
  console.log('  ✅ CLAUDE.md (Claude Code adapter)');
  console.log('  ✅ .github/copilot-instructions.md (GitHub Copilot adapter)');
  console.log('  ✅ .github/instructions/ (path-specific instructions)');

  const mcpVersion = selectInitialMcpVersion();
  fs.writeFileSync(
    path.join(projectDir, '.mcp.json'),
    buildSwallowKitMcpProjectConfigSource(pm, mcpVersion.version)
  );
  console.log(
    mcpVersion.version === MCP_LATEST
      ? '  ✅ .mcp.json (project-scoped MCP bootstrap, resolves latest)'
      : `  ✅ .mcp.json (project-scoped MCP bootstrap, pinned to ${mcpVersion.version}: ${mcpVersion.reason} Run "${runCmd} swallowkit configure-mcp" to re-select later.)`
  );

  writeWorkflowDocs(projectDir, runCmd);
  console.log('  ✅ .swallowkit/workflows/ (agent-agnostic autonomous-loop runbooks)');

  const skillPaths = writeAgentSkills(projectDir, runCmd);
  console.log('  ✅ .github/skills/ (Agent Skills — agentskills.io open standard)');
  for (const skillPath of skillPaths) {
    console.log(`     - ${skillPath}`);
  }

  console.log('\n✅ AI agent files created\n');
}
export function buildFunctionsHostKeyBicepExpression(): string {
  return "listKeys('${resourceId('Microsoft.Web/sites', functionsAppName)}/host/default', '2023-12-01').functionKeys.default";
}

export function buildStaticWebAppConfigBicepSource(): string {
  return `@description('Static Web App name')
param staticWebAppName string

@description('Functions App default hostname for backend API calls')
param functionsDefaultHostname string

@description('Functions App name used to resolve its host key after deployment')
param functionsAppName string

@description('Application Insights connection string for SWA')
param appInsightsConnectionString string

resource staticWebApp 'Microsoft.Web/staticSites@2023-01-01' existing = {
  name: staticWebAppName
}

resource staticWebAppConfig 'Microsoft.Web/staticSites/config@2023-01-01' = {
  parent: staticWebApp
  name: 'appsettings'
  properties: {
    APPLICATIONINSIGHTS_CONNECTION_STRING: appInsightsConnectionString
    ApplicationInsightsAgent_EXTENSION_VERSION: '~3'
    BACKEND_FUNCTIONS_BASE_URL: 'https://\${functionsDefaultHostname}'
    BACKEND_FUNCTIONS_KEY: ${buildFunctionsHostKeyBicepExpression()}
  }
}

output configName string = staticWebAppConfig.name
`;
}

export async function createInfrastructure(
  projectDir: string,
  projectName: string,
  azureConfig: AzureConfig,
  backendLanguage: BackendLanguage
) {
  console.log('📦 Creating infrastructure files (Bicep)...\n');
  
  const infraDir = path.join(projectDir, 'infra');
  const modulesDir = path.join(infraDir, 'modules');
  fs.mkdirSync(modulesDir, { recursive: true });

  const enableVNet = azureConfig.vnetOption !== 'none';
  const functionsRuntime = getFunctionsRuntimeConfig(backendLanguage);
  const staticWebAppSku = getStaticWebAppSku(azureConfig.swaPlan);

  // main.bicep
  const mainBicep = `targetScope = 'resourceGroup'

@description('Project name')
param projectName string

@description('Location for Functions and Cosmos DB')
param location string = resourceGroup().location

@description('Location for Static Web App (must be explicitly provided)')
param swaLocation string

@description('Static Web Apps hosting plan')
@allowed([
  'Free'
  'Standard'
])
param staticWebAppSku string = '${staticWebAppSku}'

@description('Cosmos DB mode')
@allowed(['freetier', 'serverless'])
param cosmosDbMode string = '${azureConfig.cosmosDbMode}'

@description('Enable VNet integration')
param enableVNet bool = ${enableVNet}

// Cosmos DB account and Function App names are globally unique across Azure.
// A suffix derived from the resource group keeps names stable for redeployments
// to the same resource group while avoiding collisions with other environments
// and with names Azure still reserves after a previous resource group is deleted.
var resourceSuffix = take(uniqueString(resourceGroup().id, projectName), 6)
var cosmosAccountName = 'cosmos-\${take(toLower(projectName), 30)}-\${resourceSuffix}'
var functionsAppName = 'func-\${take(projectName, 40)}-\${resourceSuffix}'

// Shared Log Analytics Workspace (in Functions region for data residency)
module logAnalytics 'modules/loganalytics.bicep' = {
  name: 'logAnalytics'
  params: {
    name: 'log-\${projectName}'
    location: location
  }
}

// Application Insights for Static Web App (must be in same region as SWA)
module appInsightsSwa 'modules/appinsights.bicep' = {
  name: 'appInsightsSwa'
  params: {
    name: 'appi-\${projectName}-swa'
    location: swaLocation
    logAnalyticsWorkspaceId: logAnalytics.outputs.id
  }
}

// Application Insights for Functions (in same region as Functions)
module appInsightsFunctions 'modules/appinsights.bicep' = {
  name: 'appInsightsFunctions'
  params: {
    name: 'appi-\${projectName}-func'
    location: location
    logAnalyticsWorkspaceId: logAnalytics.outputs.id
  }
}

// Static Web App
module staticWebApp 'modules/staticwebapp.bicep' = {
  name: 'staticWebApp'
  params: {
    name: 'swa-\${projectName}'
    location: swaLocation
    sku: staticWebAppSku
    appInsightsConnectionString: appInsightsSwa.outputs.connectionString
  }
}

// VNet (conditional)
module vnet 'modules/vnet.bicep' = if (enableVNet) {
  name: 'vnet'
  params: {
    name: 'vnet-\${projectName}'
    location: location
  }
}

// Cosmos DB (conditional based on mode) - Deploy BEFORE Functions
module cosmosDbFreeTier 'modules/cosmosdb-freetier.bicep' = if (cosmosDbMode == 'freetier') {
  name: 'cosmosDb'
  params: {
    accountName: cosmosAccountName
    databaseName: '\${projectName}Database'
    location: location
    publicNetworkAccess: enableVNet ? 'Disabled' : 'Enabled'
  }
}

module cosmosDbServerless 'modules/cosmosdb-serverless.bicep' = if (cosmosDbMode == 'serverless') {
  name: 'cosmosDb'
  params: {
    accountName: cosmosAccountName
    databaseName: '\${projectName}Database'
    location: location
    publicNetworkAccess: enableVNet ? 'Disabled' : 'Enabled'
  }
}

// Cosmos DB Private Endpoint (conditional)
module cosmosPrivateEndpoint 'modules/private-endpoint-cosmos.bicep' = if (enableVNet) {
  name: 'cosmosPrivateEndpoint'
  params: {
    name: 'pe-cosmos-\${projectName}'
    location: location
    cosmosAccountId: cosmosDbMode == 'freetier' ? cosmosDbFreeTier!.outputs.id : cosmosDbServerless!.outputs.id
    cosmosAccountName: cosmosDbMode == 'freetier' ? cosmosDbFreeTier!.outputs.accountName : cosmosDbServerless!.outputs.accountName
    subnetId: vnet!.outputs.privateEndpointSubnetId
    vnetId: vnet!.outputs.id
  }
}

// Azure Functions (Flex Consumption) - Deploy AFTER Cosmos DB
module functionsFlex 'modules/functions-flex.bicep' = {
  name: 'functionsApp'
    params: {
      name: functionsAppName
      location: location
      storageAccountName: 'stg\${uniqueString(resourceGroup().id, projectName)}'
      appInsightsConnectionString: appInsightsFunctions.outputs.connectionString
      swaDefaultHostname: staticWebApp.outputs.defaultHostname
      cosmosDbEndpoint: cosmosDbMode == 'freetier' ? cosmosDbFreeTier!.outputs.endpoint : cosmosDbServerless!.outputs.endpoint
      cosmosDbDatabaseName: cosmosDbMode == 'freetier' ? cosmosDbFreeTier!.outputs.databaseName : cosmosDbServerless!.outputs.databaseName
      functionsRuntimeName: '${functionsRuntime.name}'
      functionsRuntimeVersion: '${functionsRuntime.version}'
      enableVNet: enableVNet
      vnetSubnetId: enableVNet ? vnet!.outputs.functionsSubnetId : ''
  }
  dependsOn: [
    cosmosPrivateEndpoint
  ]
}

// Cosmos DB role assignment for Functions (after Functions is created)
module cosmosDbRoleAssignmentFreeTier 'modules/cosmosdb-role-assignment.bicep' = if (cosmosDbMode == 'freetier') {
  name: 'cosmosDbRoleAssignment'
  params: {
    cosmosAccountName: cosmosDbFreeTier!.outputs.accountName
    functionsPrincipalId: functionsFlex.outputs.principalId
  }
}

module cosmosDbRoleAssignmentServerless 'modules/cosmosdb-role-assignment.bicep' = if (cosmosDbMode == 'serverless') {
  name: 'cosmosDbRoleAssignment'
  params: {
    cosmosAccountName: cosmosDbServerless!.outputs.accountName
    functionsPrincipalId: functionsFlex.outputs.principalId
  }
}

// Update SWA config with Functions hostname (after Functions deployment)
module staticWebAppConfig 'modules/staticwebapp-config.bicep' = {
  name: 'staticWebAppConfig'
  params: {
    staticWebAppName: staticWebApp.outputs.name
    functionsDefaultHostname: functionsFlex.outputs.defaultHostname
    functionsAppName: functionsFlex.outputs.name
    appInsightsConnectionString: appInsightsSwa.outputs.connectionString
  }
}

output staticWebAppName string = staticWebApp.outputs.name
output staticWebAppUrl string = staticWebApp.outputs.defaultHostname
output functionsAppName string = functionsFlex.outputs.name
output functionsAppUrl string = functionsFlex.outputs.defaultHostname
output cosmosDbAccountName string = cosmosDbMode == 'freetier' ? cosmosDbFreeTier!.outputs.accountName : cosmosDbServerless!.outputs.accountName
output cosmosDbEndpoint string = cosmosDbMode == 'freetier' ? cosmosDbFreeTier!.outputs.endpoint : cosmosDbServerless!.outputs.endpoint
output cosmosDatabaseName string = cosmosDbMode == 'freetier' ? cosmosDbFreeTier!.outputs.databaseName : cosmosDbServerless!.outputs.databaseName
output logAnalyticsWorkspaceName string = logAnalytics.outputs.name
output logAnalyticsWorkspaceId string = logAnalytics.outputs.id
output appInsightsSwaName string = appInsightsSwa.outputs.name
output appInsightsSwaConnectionString string = appInsightsSwa.outputs.connectionString
output appInsightsFunctionsName string = appInsightsFunctions.outputs.name
output appInsightsFunctionsConnectionString string = appInsightsFunctions.outputs.connectionString
output vnetEnabled bool = enableVNet
output vnetName string = enableVNet ? vnet!.outputs.name : ''
`;
  
  fs.writeFileSync(path.join(infraDir, 'main.bicep'), mainBicep);
  
  // main.parameters.json
  const params = `{
  "$schema": "https://schema.management.azure.com/schemas/2019-04-01/deploymentParameters.json#",
  "contentVersion": "1.0.0.0",
  "parameters": {
    "projectName": {
      "value": "${projectName}"
    },
    "cosmosDbMode": {
      "value": "${azureConfig.cosmosDbMode}"
    },
    "staticWebAppSku": {
      "value": "${staticWebAppSku}"
    },
    "enableVNet": {
      "value": ${enableVNet}
    }
  }
}
`;
  fs.writeFileSync(path.join(infraDir, 'main.parameters.json'), params);
  
  // modules/staticwebapp.bicep
  const staticWebAppBicep = `@description('Static Web App name')
param name string

@description('Location for the Static Web App')
param location string

@description('SKU name (Free or Standard)')
@allowed([
  'Free'
  'Standard'
])
param sku string = 'Standard'

@description('Application Insights connection string')
param appInsightsConnectionString string

resource staticWebApp 'Microsoft.Web/staticSites@2023-01-01' = {
  name: name
  location: location
  sku: {
    name: sku
    tier: sku
  }
  properties: {
    buildProperties: {
      skipGithubActionWorkflowGeneration: true
    }
  }
}

// Link Application Insights to Static Web App (for both client and server-side telemetry)
resource staticWebAppConfig 'Microsoft.Web/staticSites/config@2023-01-01' = {
  parent: staticWebApp
  name: 'appsettings'
  properties: {
    APPLICATIONINSIGHTS_CONNECTION_STRING: appInsightsConnectionString
    ApplicationInsightsAgent_EXTENSION_VERSION: '~3'
  }
}

output id string = staticWebApp.id
output name string = staticWebApp.name
output defaultHostname string = staticWebApp.properties.defaultHostname
`;
  fs.writeFileSync(path.join(modulesDir, 'staticwebapp.bicep'), staticWebAppBicep);

  // modules/staticwebapp-config.bicep (for updating config after Functions deployment)
  const staticWebAppConfigBicep = buildStaticWebAppConfigBicepSource();
  fs.writeFileSync(path.join(modulesDir, 'staticwebapp-config.bicep'), staticWebAppConfigBicep);
  
  // modules/loganalytics.bicep (Shared Log Analytics Workspace)
  const logAnalyticsBicep = `@description('Log Analytics workspace name')
param name string

@description('Location for Log Analytics workspace')
param location string

resource logAnalytics 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: name
  location: location
  properties: {
    sku: {
      name: 'PerGB2018'
    }
    retentionInDays: 30
  }
}

output id string = logAnalytics.id
output name string = logAnalytics.name
`;
  fs.writeFileSync(path.join(modulesDir, 'loganalytics.bicep'), logAnalyticsBicep);
  
  // modules/appinsights.bicep (Application Insights only, connects to shared Log Analytics)
  const appInsightsBicep = `@description('Application Insights name')
param name string

@description('Location for Application Insights')
param location string

@description('Log Analytics workspace resource ID')
param logAnalyticsWorkspaceId string

// Application Insights
resource appInsights 'Microsoft.Insights/components@2020-02-02' = {
  name: name
  location: location
  kind: 'web'
  properties: {
    Application_Type: 'web'
    WorkspaceResourceId: logAnalyticsWorkspaceId
    RetentionInDays: 30
  }
}

output id string = appInsights.id
output name string = appInsights.name
output connectionString string = appInsights.properties.ConnectionString
output instrumentationKey string = appInsights.properties.InstrumentationKey
`;
  fs.writeFileSync(path.join(modulesDir, 'appinsights.bicep'), appInsightsBicep);
  
  // modules/functions-flex.bicep (Flex Consumption)
  const functionsFlexBicep = `@description('Functions App name')
param name string

@description('Location for the Functions App')
param location string

@description('Storage account name for Functions')
param storageAccountName string

@description('Application Insights connection string')
param appInsightsConnectionString string

@description('Static Web App default hostname for CORS')
param swaDefaultHostname string

@description('Cosmos DB endpoint')
param cosmosDbEndpoint string

@description('Cosmos DB database name')
param cosmosDbDatabaseName string

@description('Enable VNet integration')
param enableVNet bool = false

@description('VNet subnet ID for Functions (required if enableVNet is true)')
param vnetSubnetId string = ''

@description('Functions runtime name')
param functionsRuntimeName string

@description('Functions runtime version')
param functionsRuntimeVersion string

// Storage Account for Functions
resource storageAccount 'Microsoft.Storage/storageAccounts@2023-01-01' = {
  name: storageAccountName
  location: location
  sku: {
    name: 'Standard_LRS'
  }
  kind: 'StorageV2'
  properties: {
    supportsHttpsTrafficOnly: true
    minimumTlsVersion: 'TLS1_2'
  }
}

// Blob Service for deployment package container
resource blobService 'Microsoft.Storage/storageAccounts/blobServices@2023-01-01' = {
  parent: storageAccount
  name: 'default'
}

// Deployment package container
resource deploymentContainer 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-01-01' = {
  parent: blobService
  name: 'deploymentpackage'
  properties: {
    publicAccess: 'None'
  }
}

// App Service Plan (Flex Consumption)
resource hostingPlan 'Microsoft.Web/serverfarms@2023-12-01' = {
  name: '\${name}-plan'
  location: location
  sku: {
    name: 'FC1'
    tier: 'FlexConsumption'
  }
  properties: {
    reserved: true // Required for Linux
  }
}

// Azure Functions App
resource functionApp 'Microsoft.Web/sites@2023-12-01' = {
  name: name
  location: location
  kind: 'functionapp,linux'
  identity: {
    type: 'SystemAssigned'
  }
  properties: {
    serverFarmId: hostingPlan.id
    reserved: true
    virtualNetworkSubnetId: enableVNet ? vnetSubnetId : null
    vnetContentShareEnabled: enableVNet
    functionAppConfig: {
      deployment: {
        storage: {
          type: 'blobContainer'
          value: '\${storageAccount.properties.primaryEndpoints.blob}deploymentpackage'
          authentication: {
            type: 'SystemAssignedIdentity'
          }
        }
      }
      scaleAndConcurrency: {
        maximumInstanceCount: 100
        instanceMemoryMB: 2048
      }
      runtime: {
        name: functionsRuntimeName
        version: functionsRuntimeVersion
      }
    }
    siteConfig: {
      appSettings: [
        {
          name: 'AzureWebJobsStorage__accountName'
          value: storageAccount.name
        }
        {
          name: 'FUNCTIONS_EXTENSION_VERSION'
          value: '~4'
        }
        {
          name: 'APPLICATIONINSIGHTS_CONNECTION_STRING'
          value: appInsightsConnectionString
        }
        {
          name: 'CosmosDBConnection__accountEndpoint'
          value: cosmosDbEndpoint
        }
        {
          name: 'COSMOS_DB_DATABASE_NAME'
          value: cosmosDbDatabaseName
        }
      ]
      cors: {
        allowedOrigins: [
          'https://\${swaDefaultHostname}'
        ]
      }
      ipSecurityRestrictions: [
        {
          action: 'Allow'
          ipAddress: 'AzureCloud'
          tag: 'ServiceTag'
          priority: 100
        }
      ]
    }
    httpsOnly: true
  }
}

// Role Assignment: Storage Blob Data Contributor
resource blobDataContributorRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(functionApp.id, storageAccount.id, 'ba92f5b4-2d11-453d-a403-e96b0029c9fe')
  scope: storageAccount
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'ba92f5b4-2d11-453d-a403-e96b0029c9fe')
    principalId: functionApp.identity.principalId
    principalType: 'ServicePrincipal'
  }
}

output id string = functionApp.id
output name string = functionApp.name
output defaultHostname string = functionApp.properties.defaultHostName
output principalId string = functionApp.identity.principalId
`;
  fs.writeFileSync(path.join(modulesDir, 'functions-flex.bicep'), functionsFlexBicep);
  
  // modules/cosmosdb-freetier.bicep (Free Tier)
  const cosmosDbFreeTierBicep = buildCosmosDbFreeTierBicepSource();
  fs.writeFileSync(path.join(modulesDir, 'cosmosdb-freetier.bicep'), cosmosDbFreeTierBicep);
  
  // modules/cosmosdb-serverless.bicep (Serverless)
  const cosmosDbServerlessBicep = `@description('Cosmos DB account name')
param accountName string

@description('Database name')
param databaseName string

@description('Location for Cosmos DB')
param location string

@description('Public network access')
@allowed(['Enabled', 'Disabled'])
param publicNetworkAccess string = 'Enabled'

// Cosmos DB Account (Serverless)
resource cosmosAccount 'Microsoft.DocumentDB/databaseAccounts@2023-11-15' = {
  name: accountName
  location: location
  kind: 'GlobalDocumentDB'
  properties: {
    databaseAccountOfferType: 'Standard'
    enableAutomaticFailover: false
    publicNetworkAccess: publicNetworkAccess
    disableLocalAuth: true
    consistencyPolicy: {
      defaultConsistencyLevel: 'Session'
    }
    locations: [
      {
        locationName: location
        failoverPriority: 0
        isZoneRedundant: false
      }
    ]
    capabilities: [
      {
        name: 'EnableServerless'
      }
    ]
    disableKeyBasedMetadataWriteAccess: true
  }
}

// Cosmos DB Database
resource database 'Microsoft.DocumentDB/databaseAccounts/sqlDatabases@2023-11-15' = {
  parent: cosmosAccount
  name: databaseName
  properties: {
    resource: {
      id: databaseName
    }
  }
}

output id string = cosmosAccount.id
output accountName string = cosmosAccount.name
output endpoint string = cosmosAccount.properties.documentEndpoint
output databaseName string = database.name
`;
  fs.writeFileSync(path.join(modulesDir, 'cosmosdb-serverless.bicep'), cosmosDbServerlessBicep);

  // modules/cosmosdb-role-assignment.bicep (Role Assignment Module)
  const cosmosDbRoleAssignmentBicep = `@description('Cosmos DB account name')
param cosmosAccountName string

@description('Functions App Managed Identity Principal ID')
param functionsPrincipalId string

resource cosmosAccount 'Microsoft.DocumentDB/databaseAccounts@2023-11-15' existing = {
  name: cosmosAccountName
}

// Built-in Cosmos DB Data Contributor role definition
var cosmosDbDataContributorRoleId = '00000000-0000-0000-0000-000000000002'

// Role assignment for Functions to access Cosmos DB
resource roleAssignment 'Microsoft.DocumentDB/databaseAccounts/sqlRoleAssignments@2023-11-15' = {
  parent: cosmosAccount
  name: guid(cosmosAccount.id, functionsPrincipalId, cosmosDbDataContributorRoleId)
  properties: {
    roleDefinitionId: '\${cosmosAccount.id}/sqlRoleDefinitions/\${cosmosDbDataContributorRoleId}'
    principalId: functionsPrincipalId
    scope: cosmosAccount.id
  }
}

output roleAssignmentId string = roleAssignment.id
`;
  fs.writeFileSync(path.join(modulesDir, 'cosmosdb-role-assignment.bicep'), cosmosDbRoleAssignmentBicep);

  // Bicep resolves module files at compile time even when their deployment condition is false,
  // so these definitions must always be generated. main.bicep still controls deployment with
  // `if (enableVNet)`.
  // modules/vnet.bicep
    const vnetBicep = `@description('VNet name')
param name string

@description('Location for VNet')
param location string

resource vnet 'Microsoft.Network/virtualNetworks@2023-09-01' = {
  name: name
  location: location
  properties: {
    addressSpace: {
      addressPrefixes: [
        '10.0.0.0/16'
      ]
    }
    subnets: [
      {
        name: 'snet-functions'
        properties: {
          addressPrefix: '10.0.1.0/24'
          delegations: [
            {
              name: 'delegation'
              properties: {
                serviceName: 'Microsoft.App/environments'
              }
            }
          ]
        }
      }
      {
        name: 'snet-private-endpoints'
        properties: {
          addressPrefix: '10.0.2.0/24'
          privateEndpointNetworkPolicies: 'Disabled'
        }
      }
    ]
  }
}

output id string = vnet.id
output name string = vnet.name
output functionsSubnetId string = vnet.properties.subnets[0].id
output privateEndpointSubnetId string = vnet.properties.subnets[1].id
`;
    fs.writeFileSync(path.join(modulesDir, 'vnet.bicep'), vnetBicep);

    // modules/private-endpoint-cosmos.bicep
    const cosmosPrivateEndpointBicep = `@description('Private endpoint name')
param name string

@description('Location')
param location string

@description('Cosmos DB account resource ID')
param cosmosAccountId string

@description('Cosmos DB account name')
param cosmosAccountName string

@description('Subnet ID for private endpoint')
param subnetId string

@description('VNet ID for DNS zone link')
param vnetId string

// Private DNS Zone for Cosmos DB
resource privateDnsZone 'Microsoft.Network/privateDnsZones@2020-06-01' = {
  name: 'privatelink.documents.azure.com'
  location: 'global'
}

// Link DNS Zone to VNet
resource privateDnsZoneVnetLink 'Microsoft.Network/privateDnsZones/virtualNetworkLinks@2020-06-01' = {
  parent: privateDnsZone
  name: '\${cosmosAccountName}-vnet-link'
  location: 'global'
  properties: {
    virtualNetwork: {
      id: vnetId
    }
    registrationEnabled: false
  }
}

// Private Endpoint for Cosmos DB
resource privateEndpoint 'Microsoft.Network/privateEndpoints@2023-09-01' = {
  name: name
  location: location
  properties: {
    subnet: {
      id: subnetId
    }
    privateLinkServiceConnections: [
      {
        name: '\${cosmosAccountName}-connection'
        properties: {
          privateLinkServiceId: cosmosAccountId
          groupIds: [
            'Sql'
          ]
        }
      }
    ]
  }
}

// DNS Zone Group
resource privateDnsZoneGroup 'Microsoft.Network/privateEndpoints/privateDnsZoneGroups@2023-09-01' = {
  parent: privateEndpoint
  name: 'default'
  properties: {
    privateDnsZoneConfigs: [
      {
        name: 'cosmos-dns-config'
        properties: {
          privateDnsZoneId: privateDnsZone.id
        }
      }
    ]
  }
}

output privateEndpointId string = privateEndpoint.id
output privateDnsZoneId string = privateDnsZone.id
`;
    fs.writeFileSync(path.join(modulesDir, 'private-endpoint-cosmos.bicep'), cosmosPrivateEndpointBicep);

  console.log('✅ VNet module definitions created\n');

  initializeNewProjectMigrations(projectDir);
  console.log('✅ Infrastructure files created\n');
}

export function getGitHubFunctionsWorkflow(pm: PackageManager, backendLanguage: BackendLanguage, projectPm: PackageManager = pm): string {
  const pmCmd = getCommands(pm);
  const pnpmSetupStep = getCiSetupStep(pm);
  const npmWorkspaceNormalizationStep = getGitHubNpmWorkspaceNormalizationStep(pm, projectPm);

  const commonSetup = `      - uses: actions/checkout@v4
      
${pnpmSetupStep ? `${pnpmSetupStep}\n` : ''}
      - name: Setup Node.js
        uses: actions/setup-node@v4
        with:
          node-version: '22'
${npmWorkspaceNormalizationStep ? '' : `          cache: ${pm}
          cache-dependency-path: ${projectPm === 'pnpm' ? 'pnpm-lock.yaml' : 'package-lock.json'}
`}
${npmWorkspaceNormalizationStep ? `\n${npmWorkspaceNormalizationStep}` : ''}
      - name: Install dependencies
        run: |
          ${getCiInstallCommand(pm, projectPm)}
      
      - name: Build shared package
        run: |
          ${pmCmd.runFilter('shared')} build
`;

  if (backendLanguage === 'typescript') {
    return `name: Deploy Azure Functions

on:
  push:
    branches:
      - main
    paths:
      - 'functions/**'
      - 'shared/**'
  pull_request:
    branches:
      - main
    paths:
      - 'functions/**'
      - 'shared/**'
  workflow_dispatch:

concurrency:
  group: swallowkit-functions-\${{ github.repository }}
  cancel-in-progress: false

jobs:
  build-and-deploy:
    runs-on: ubuntu-latest
    name: Build and Deploy Functions
    
    steps:
${commonSetup}      - name: Build Functions
        run: |
          ${pmCmd.runFilter('functions')} build
      
      - name: Prepare functions for deployment
        run: |
          SHARED_PKG_NAME=$(node -p "require('./shared/package.json').name")
          mkdir -p /tmp/fn-deps
          node -e "const p=JSON.parse(require('fs').readFileSync('./functions/package.json','utf8'));Object.keys(p.dependencies).filter(k=>k.endsWith('/shared')).forEach(k=>delete p.dependencies[k]);require('fs').writeFileSync('/tmp/fn-deps/package.json',JSON.stringify(p,null,2));"
          cd /tmp/fn-deps && ${pmCmd.installProd} && cd -
          rm -rf ./functions/node_modules
          mv /tmp/fn-deps/node_modules ./functions/node_modules
          SHARED_DEST="./functions/node_modules/$SHARED_PKG_NAME"
          mkdir -p "$SHARED_DEST"
          cp -r ./shared/dist "$SHARED_DEST/dist"
          cp ./shared/package.json "$SHARED_DEST/package.json"
      
      - name: Deploy to Azure Functions
        if: (github.event_name == 'push' || github.event_name == 'workflow_dispatch') && github.ref == 'refs/heads/main'
        uses: Azure/functions-action@v1
        with:
          app-name: \${{ secrets.AZURE_FUNCTIONAPP_NAME }}
          package: './functions'
          publish-profile: \${{ secrets.AZURE_FUNCTIONAPP_PUBLISH_PROFILE }}
          sku: flexconsumption
`;
  }

  if (backendLanguage === 'csharp') {
    return `name: Deploy Azure Functions

on:
  push:
    branches:
      - main
    paths:
      - 'functions/**'
      - 'shared/**'
  pull_request:
    branches:
      - main
    paths:
      - 'functions/**'
      - 'shared/**'
  workflow_dispatch:

concurrency:
  group: swallowkit-functions-\${{ github.repository }}
  cancel-in-progress: false

jobs:
  build-and-deploy:
    runs-on: ubuntu-latest
    name: Build and Deploy Functions
    
    steps:
${commonSetup}      - name: Setup .NET
        uses: actions/setup-dotnet@v4
        with:
          dotnet-version: '10.0.x'

      - name: Publish Functions
        run: |
          dotnet publish ./functions -c Release -o ./functions/publish
      
      - name: Deploy to Azure Functions
        if: (github.event_name == 'push' || github.event_name == 'workflow_dispatch') && github.ref == 'refs/heads/main'
        uses: Azure/functions-action@v1
        with:
          app-name: \${{ secrets.AZURE_FUNCTIONAPP_NAME }}
          package: './functions/publish'
          publish-profile: \${{ secrets.AZURE_FUNCTIONAPP_PUBLISH_PROFILE }}
          sku: flexconsumption
`;
  }

  return `name: Deploy Azure Functions

on:
  push:
    branches:
      - main
    paths:
      - 'functions/**'
      - 'shared/**'
  pull_request:
    branches:
      - main
    paths:
      - 'functions/**'
      - 'shared/**'
  workflow_dispatch:

concurrency:
  group: swallowkit-functions-\${{ github.repository }}
  cancel-in-progress: false

jobs:
  build-and-deploy:
    runs-on: ubuntu-latest
    name: Build and Deploy Functions
    
    steps:
${commonSetup}      - name: Setup Python
        uses: actions/setup-python@v5
        with:
            python-version: '${DEFAULT_AZURE_PYTHON_VERSION}'

      - name: Install Functions dependencies
        run: |
          python -m pip install --upgrade pip
          python -m pip install -r ./functions/requirements.txt --target "./functions/.python_packages/lib/site-packages"
      
      - name: Deploy to Azure Functions
        if: (github.event_name == 'push' || github.event_name == 'workflow_dispatch') && github.ref == 'refs/heads/main'
        uses: Azure/functions-action@v1
        with:
          app-name: \${{ secrets.AZURE_FUNCTIONAPP_NAME }}
          package: './functions'
          publish-profile: \${{ secrets.AZURE_FUNCTIONAPP_PUBLISH_PROFILE }}
          sku: flexconsumption
`;
}

export function getGitHubBootstrapWorkflow(
  pm: PackageManager,
  backendLanguage: BackendLanguage,
  projectPm: PackageManager = pm
): string {
  if (backendLanguage !== "csharp" && backendLanguage !== "python" && backendLanguage !== "typescript") {
    throw new Error("Bootstrap seeding supports only TypeScript, C#, and Python Functions backends.");
  }

  const pmCmd = getCommands(pm);
  const pnpmSetupStep = getCiSetupStep(pm);
  const npmWorkspaceNormalizationStep = getGitHubNpmWorkspaceNormalizationStep(pm, projectPm);
  const commonSetup = `${pnpmSetupStep ? `${pnpmSetupStep}\n` : ""}      - name: Setup Node.js
        uses: actions/setup-node@v4
        with:
          node-version: '22'
${npmWorkspaceNormalizationStep ? `\n${npmWorkspaceNormalizationStep}\n` : ""}      - name: Install dependencies
        run: |
          ${getCiInstallCommand(pm, projectPm)}

      - name: Build shared package
        run: |
          ${pmCmd.runFilter("shared")} build
`;
  const backendSetup = backendLanguage === "csharp"
    ? `      - name: Setup .NET
        uses: actions/setup-dotnet@v4
        with:
          dotnet-version: '10.0.x'

      - name: Build ordinary Functions package
        run: dotnet publish ./functions -c Release -o "$RUNNER_TEMP/functions-normal"
`
    : backendLanguage === "python"
      ? `      - name: Setup Python
        uses: actions/setup-python@v5
        with:
          python-version: '${DEFAULT_AZURE_PYTHON_VERSION}'

      - name: Install Functions dependencies
        run: |
          python -m pip install --upgrade pip
          python -m pip install -r ./functions/requirements.txt --target "./functions/.python_packages/lib/site-packages"

      - name: Preserve ordinary Functions package
        run: |
          mkdir -p "$RUNNER_TEMP/functions-normal"
          cp -a ./functions/. "$RUNNER_TEMP/functions-normal/"
`
      : "";
  const temporaryBuild = backendLanguage === "csharp"
    ? `      - name: Build temporary Functions package
        run: dotnet publish ./functions -c Release -o "$RUNNER_TEMP/functions-bootstrap"
`
    : backendLanguage === "typescript"
      ? `      - name: Build temporary Functions package
        run: |
          ${pmCmd.runFilter("functions")} build

      - name: Prepare and preserve ordinary Functions package
        run: |
          SHARED_PKG_NAME=$(node -p "require('./shared/package.json').name")
          mkdir -p /tmp/fn-deps
          node -e "const p=JSON.parse(require('fs').readFileSync('./functions/package.json','utf8'));Object.keys(p.dependencies).filter(k=>k.endsWith('/shared')).forEach(k=>delete p.dependencies[k]);require('fs').writeFileSync('/tmp/fn-deps/package.json',JSON.stringify(p,null,2));"
          cd /tmp/fn-deps && ${pmCmd.installProd} && cd -
          rm -rf ./functions/node_modules
          mv /tmp/fn-deps/node_modules ./functions/node_modules
          SHARED_DEST="./functions/node_modules/$SHARED_PKG_NAME"
          mkdir -p "$SHARED_DEST"
          cp -r ./shared/dist "$SHARED_DEST/dist"
          cp ./shared/package.json "$SHARED_DEST/package.json"
          mkdir -p "$RUNNER_TEMP/functions-normal"
          cp -a ./functions/. "$RUNNER_TEMP/functions-normal/"
          rm -f "$RUNNER_TEMP/functions-normal/src/bootstrap-seed.ts" "$RUNNER_TEMP/functions-normal/dist/bootstrap-seed.js" "$RUNNER_TEMP/functions-normal/dist/bootstrap-seed.js.map"
`
      : "";
  const normalPackage = '"${{ runner.temp }}/functions-normal"';
  const temporaryPackage = backendLanguage === "csharp" ? '"${{ runner.temp }}/functions-bootstrap"' : "'./functions'";

  return `name: Initialize Azure Cosmos DB seed data

on:
  workflow_dispatch:
    inputs:
      seed_name:
        description: Existing directory name under dev-seeds/
        required: true
        type: string
      function_app_name:
        description: Confirm the Azure Functions app name configured in AZURE_FUNCTIONAPP_NAME
        required: true
        type: string
      force:
        description: Create or overwrite seed items; keep items absent from the seed (not atomic)
        required: false
        default: false
        type: boolean

concurrency:
  group: swallowkit-functions-\${{ github.repository }}
  cancel-in-progress: false

permissions:
  contents: read

jobs:
  initialize:
    runs-on: ubuntu-latest
    name: Validate, initialize, and restore Functions
    steps:
      - uses: actions/checkout@v4
      - name: Confirm trusted branch
        run: |
          if [ "$GITHUB_REF" != "refs/heads/main" ]; then
            echo "::error::Bootstrap initialization is allowed only from main."
            exit 1
          fi

${commonSetup}      - name: Confirm Function App name
        env:
          CONFIRMED_FUNCTION_APP_NAME: \${{ inputs.function_app_name }}
          CONFIGURED_FUNCTION_APP_NAME: \${{ secrets.AZURE_FUNCTIONAPP_NAME }}
        run: |
          if [ -z "$CONFIGURED_FUNCTION_APP_NAME" ]; then
            echo "::error::AZURE_FUNCTIONAPP_NAME is not configured."
            exit 1
          fi
          if ! [[ "$CONFIRMED_FUNCTION_APP_NAME" =~ ^[A-Za-z0-9-]{2,60}$ ]]; then
            echo "::error::The confirmed Function App name has an invalid format."
            exit 1
          fi
          if [ "$CONFIRMED_FUNCTION_APP_NAME" != "$CONFIGURED_FUNCTION_APP_NAME" ]; then
            echo "::error::The confirmed Function App name does not match AZURE_FUNCTIONAPP_NAME."
            exit 1
          fi

${backendSetup}      - name: Generate temporary initialization token
        id: bootstrap-token
        run: |
          node -e 'const fs=require("node:fs");const crypto=require("node:crypto");const token=crypto.randomUUID();console.log("::add-mask::"+token);const hash=crypto.createHash("sha256").update(token,"utf8").digest("hex");const expires=Math.floor(Date.now()/1000)+900;fs.appendFileSync(process.env.GITHUB_ENV,"BOOTSTRAP_TOKEN="+token+"\\n");fs.appendFileSync(process.env.GITHUB_OUTPUT,"hash="+hash+"\\n");fs.appendFileSync(process.env.GITHUB_OUTPUT,"expires="+expires+"\\n");'

      - name: Validate selected seed and generate temporary Function
        env:
          SEED_NAME: \${{ inputs.seed_name }}
          BOOTSTRAP_FORCE: \${{ inputs.force && 'true' || 'false' }}
          BOOTSTRAP_TOKEN_HASH: \${{ steps.bootstrap-token.outputs.hash }}
          BOOTSTRAP_EXPIRES_AT: \${{ steps.bootstrap-token.outputs.expires }}
        run: node .github/scripts/prepare-cosmos-bootstrap.mjs "$SEED_NAME"

${temporaryBuild}      - name: Mark temporary deployment attempt
        id: temporary-attempt
        run: echo "attempted=true" >> "$GITHUB_OUTPUT"

      - name: Deploy temporary Functions package
        id: deploy-temporary
        uses: Azure/functions-action@v1
        with:
          app-name: \${{ secrets.AZURE_FUNCTIONAPP_NAME }}
          package: ${temporaryPackage}
          publish-profile: \${{ secrets.AZURE_FUNCTIONAPP_PUBLISH_PROFILE }}
          sku: flexconsumption

      - name: Initialize Cosmos DB
        if: success()
        env:
          FUNCTION_APP_URL: \${{ steps.deploy-temporary.outputs.app-url }}
        run: |
          cleanup_bootstrap_token() {
            unset BOOTSTRAP_TOKEN
            echo "BOOTSTRAP_TOKEN=" >> "$GITHUB_ENV"
          }
          trap cleanup_bootstrap_token EXIT
          FUNCTION_APP_URL="\${FUNCTION_APP_URL/#http:/https:}"
          if [[ "$FUNCTION_APP_URL" != https://* ]]; then
            echo "::error::Deployment did not return a valid HTTPS Function App URL."
            exit 1
          fi
          BOOTSTRAP_URL="\${FUNCTION_APP_URL%/}/api/seed-bootstrap"
          ready=false
          for attempt in {1..12}; do
            if status=$(curl --silent --show-error --output /dev/null --write-out '%{http_code}' \\
              --connect-timeout 5 --max-time 10 \\
              --header "Authorization: Bearer $BOOTSTRAP_TOKEN" \\
              "$BOOTSTRAP_URL"); then
              if [ "$status" = "200" ]; then
                ready=true
                break
              fi
              if [ "$status" != "404" ] && [ "$status" != "502" ] && [ "$status" != "503" ] && [ "$status" != "504" ]; then
                echo "::error::Bootstrap readiness check failed with HTTP $status; no initialization POST was sent."
                exit 1
              fi
              echo "Bootstrap route is not ready (HTTP $status; attempt $attempt/12)."
            else
              echo "Bootstrap readiness request failed (attempt $attempt/12)."
            fi
            if [ "$attempt" -lt 12 ]; then sleep 5; fi
          done
          if [ "$ready" != "true" ]; then
            echo "::error::Bootstrap route did not become ready; no initialization POST was sent. Check the deployed hostname, Function registration, startup logs, and network access."
            exit 1
          fi
          if ! curl --fail-with-body --silent --show-error --max-time 210 \\
            --request POST \\
            --header "Authorization: Bearer $BOOTSTRAP_TOKEN" \\
            "$BOOTSTRAP_URL"; then
            echo "::error::Seed initialization failed or its write outcome is indeterminate. The workflow will restore the ordinary Functions package; retry only after reviewing the reported partial result."
            exit 1
          fi

      - name: Restore ordinary Functions package
        id: restore-normal
        if: always() && steps.temporary-attempt.outputs.attempted == 'true'
        uses: Azure/functions-action@v1
        with:
          app-name: \${{ secrets.AZURE_FUNCTIONAPP_NAME }}
          package: ${normalPackage}
          publish-profile: \${{ secrets.AZURE_FUNCTIONAPP_PUBLISH_PROFILE }}
          sku: flexconsumption

      - name: Report failed restoration
        if: always() && steps.temporary-attempt.outputs.attempted == 'true' && steps.restore-normal.outcome != 'success'
        run: |
          echo "::error::The ordinary Functions package could not be restored. Manually redeploy the ordinary Functions package with the existing AZURE_FUNCTIONAPP_PUBLISH_PROFILE before considering the app recovered."
          exit 1
`;
}

export function getAzureFunctionsPipeline(pm: PackageManager, backendLanguage: BackendLanguage, projectPm: PackageManager = pm): string {
  const pmCmd = getCommands(pm);
  const azPipelinesSetup = getAzurePipelinesSetup(pm);
  const npmWorkspaceNormalizationStep = getAzurePipelinesNpmWorkspaceNormalizationStep(pm, projectPm);
  const commonSetup = `  - task: NodeTool@0
    inputs:
      versionSpec: '22.x'
    displayName: 'Install Node.js'
${azPipelinesSetup ? `\n${azPipelinesSetup}\n` : ''}
${npmWorkspaceNormalizationStep ? `\n${npmWorkspaceNormalizationStep}\n` : ''}
  - script: |
      ${getCiInstallCommand(pm, projectPm)}
    displayName: 'Install workspace dependencies'

  - script: |
      ${pmCmd.runFilter('shared')} build
    displayName: 'Build shared package'
`;

  if (backendLanguage === 'typescript') {
    return `trigger:
  branches:
    include:
      - main
  paths:
    include:
      - functions/**
      - shared/**

pr:
  branches:
    include:
      - main
  paths:
    include:
      - functions/**
      - shared/**

pool:
  vmImage: 'ubuntu-latest'

variables:
  - group: azure-deployment

steps:
${commonSetup}  - script: |
      ${pmCmd.runFilter('functions')} build
    displayName: 'Build Functions'

  - script: |
      SHARED_PKG_NAME=$(node -p "require('./shared/package.json').name")
      mkdir -p /tmp/fn-deps
      node -e "const p=JSON.parse(require('fs').readFileSync('./functions/package.json','utf8'));Object.keys(p.dependencies).filter(k=>k.endsWith('/shared')).forEach(k=>delete p.dependencies[k]);require('fs').writeFileSync('/tmp/fn-deps/package.json',JSON.stringify(p,null,2));"
      cd /tmp/fn-deps && ${pmCmd.installProd} && cd -
      rm -rf ./functions/node_modules
      mv /tmp/fn-deps/node_modules ./functions/node_modules
      SHARED_DEST="./functions/node_modules/$SHARED_PKG_NAME"
      mkdir -p "$SHARED_DEST"
      cp -r ./shared/dist "$SHARED_DEST/dist"
      cp ./shared/package.json "$SHARED_DEST/package.json"
    displayName: 'Prepare functions for deployment'

  - task: ArchiveFiles@2
    condition: and(succeeded(), eq(variables['Build.SourceBranch'], 'refs/heads/main'))
    inputs:
      rootFolderOrFile: '$(System.DefaultWorkingDirectory)/functions'
      includeRootFolder: false
      archiveType: 'zip'
      archiveFile: '$(Build.ArtifactStagingDirectory)/functions.zip'
    displayName: 'Archive Functions'

  - task: PublishBuildArtifacts@1
    condition: and(succeeded(), eq(variables['Build.SourceBranch'], 'refs/heads/main'))
    inputs:
      PathtoPublish: '$(Build.ArtifactStagingDirectory)/functions.zip'
      ArtifactName: 'functions'
    displayName: 'Publish Functions artifact'

  - task: AzureFunctionApp@2
    condition: and(succeeded(), eq(variables['Build.SourceBranch'], 'refs/heads/main'))
    inputs:
      azureSubscription: '$(AZURE_SUBSCRIPTION)'
      appType: 'functionAppLinux'
      appName: '$(AZURE_FUNCTIONAPP_NAME)'
      package: '$(Build.ArtifactStagingDirectory)/functions.zip'
    displayName: 'Deploy to Azure Functions'
`;
  }

  if (backendLanguage === 'csharp') {
    return `trigger:
  branches:
    include:
      - main
  paths:
    include:
      - functions/**
      - shared/**

pr:
  branches:
    include:
      - main
  paths:
    include:
      - functions/**
      - shared/**

pool:
  vmImage: 'ubuntu-latest'

variables:
  - group: azure-deployment

steps:
${commonSetup}  - task: UseDotNet@2
    inputs:
      version: '10.0.x'
    displayName: 'Install .NET SDK'

  - script: |
      dotnet publish ./functions -c Release -o ./functions/publish
    displayName: 'Publish Functions'

  - task: ArchiveFiles@2
    condition: and(succeeded(), eq(variables['Build.SourceBranch'], 'refs/heads/main'))
    inputs:
      rootFolderOrFile: '$(System.DefaultWorkingDirectory)/functions/publish'
      includeRootFolder: false
      archiveType: 'zip'
      archiveFile: '$(Build.ArtifactStagingDirectory)/functions.zip'
    displayName: 'Archive Functions'

  - task: AzureFunctionApp@2
    condition: and(succeeded(), eq(variables['Build.SourceBranch'], 'refs/heads/main'))
    inputs:
      azureSubscription: '$(AZURE_SUBSCRIPTION)'
      appType: 'functionAppLinux'
      appName: '$(AZURE_FUNCTIONAPP_NAME)'
      package: '$(Build.ArtifactStagingDirectory)/functions.zip'
    displayName: 'Deploy to Azure Functions'
`;
  }

  return `trigger:
  branches:
    include:
      - main
  paths:
    include:
      - functions/**
      - shared/**

pr:
  branches:
    include:
      - main
  paths:
    include:
      - functions/**
      - shared/**

pool:
  vmImage: 'ubuntu-latest'

variables:
  - group: azure-deployment

steps:
${commonSetup}  - task: UsePythonVersion@0
    inputs:
      versionSpec: '${DEFAULT_AZURE_PYTHON_VERSION}'
    displayName: 'Install Python'

  - script: |
      python -m pip install --upgrade pip
      python -m pip install -r ./functions/requirements.txt --target "./functions/.python_packages/lib/site-packages"
    displayName: 'Install Functions dependencies'

  - task: ArchiveFiles@2
    condition: and(succeeded(), eq(variables['Build.SourceBranch'], 'refs/heads/main'))
    inputs:
      rootFolderOrFile: '$(System.DefaultWorkingDirectory)/functions'
      includeRootFolder: false
      archiveType: 'zip'
      archiveFile: '$(Build.ArtifactStagingDirectory)/functions.zip'
    displayName: 'Archive Functions'

  - task: AzureFunctionApp@2
    condition: and(succeeded(), eq(variables['Build.SourceBranch'], 'refs/heads/main'))
    inputs:
      azureSubscription: '$(AZURE_SUBSCRIPTION)'
      appType: 'functionAppLinux'
      appName: '$(AZURE_FUNCTIONAPP_NAME)'
      package: '$(Build.ArtifactStagingDirectory)/functions.zip'
    displayName: 'Deploy to Azure Functions'
`;
}

// setup-node selects the runner runtime only; Oryx reads the app manifest separately.
export function getSwaNodeVersionCommand(): string {
  return `node -e "const fs=require('fs');const p=JSON.parse(fs.readFileSync('package.json','utf8'));p.engines={...p.engines,node:'>=22.14.0 <23'};fs.writeFileSync('package.json',JSON.stringify(p,null,2)+String.fromCharCode(10));"`;
}

export function buildAzureSwaPipeline(pm: PackageManager, projectPm: PackageManager = pm, frontend: FrontendFramework = "nextjs"): string {
  if (frontend === "react") return buildReactAzureSwaPipeline(projectPm);
  // SWA/Oryx also invokes npm internally; normalize only the disposable CI checkout.
  pm = 'npm';
  const pmCmd = getCommands(pm);
  const azPipelinesSetup = getAzurePipelinesSetup(pm);
  const npmWorkspaceNormalizationStep = getAzurePipelinesNpmWorkspaceNormalizationStep(pm, projectPm);

  return `trigger:
  branches:
    include:
      - main
  paths:
    include:
      - app/**
      - components/**
      - lib/**
      - shared/**
      - public/**
      - package.json
      - next.config.js

pr:
  branches:
    include:
      - main
  paths:
    include:
      - app/**
      - components/**
      - lib/**
      - shared/**
      - public/**
      - package.json
      - next.config.js

pool:
  vmImage: 'ubuntu-latest'

variables:
  - group: azure-deployment

steps:
  - task: NodeTool@0
    inputs:
      versionSpec: '22.x'
    displayName: 'Install Node.js'
${azPipelinesSetup ? `\n${azPipelinesSetup}\n` : ''}
  - script: |
      ${getSwaNodeVersionCommand()}
    displayName: 'Select Node.js 22 for SWA'
${npmWorkspaceNormalizationStep ? `\n${npmWorkspaceNormalizationStep}\n` : ''}
  - script: |
      ${getCiInstallCommand(pm, projectPm)}
    displayName: 'Install dependencies'

  - script: |
      ${pmCmd.run} build
    env:
      NODE_ENV: production
    displayName: 'Build Next.js app'

  - task: AzureStaticWebApp@0
    condition: and(succeeded(), eq(variables['Build.SourceBranch'], 'refs/heads/main'))
    inputs:
      app_location: '.'
      output_location: '.next/standalone'
      skip_app_build: true
      azure_static_web_apps_api_token: $(AZURE_STATIC_WEB_APPS_API_TOKEN)
    displayName: 'Deploy to Azure Static Web Apps'
`;
}

function getAzurePipelinesNpmWorkspaceNormalizationStep(pm: PackageManager, projectPm: PackageManager): string {
  if (pm !== 'npm' || projectPm !== 'pnpm') {
    return '';
  }

  return `  - script: |
      node <<'NODE'
      const fs = require('fs');

      function readJson(path) {
        return JSON.parse(fs.readFileSync(path, 'utf8'));
      }

      function writeJson(path, value) {
        fs.writeFileSync(path, JSON.stringify(value, null, 2) + String.fromCharCode(10));
      }

      const sharedPackagePath = 'shared/package.json';
      const sharedPackageName = fs.existsSync(sharedPackagePath) ? readJson(sharedPackagePath).name : undefined;

      function replaceSharedWorkspaceDep(pkg, replacement) {
        for (const section of ['dependencies', 'devDependencies', 'optionalDependencies']) {
          if (!pkg[section]) continue;

          for (const [name, version] of Object.entries(pkg[section])) {
            if (typeof version === 'string' && version.startsWith('workspace:') && (name === sharedPackageName || name.endsWith('/shared'))) {
              pkg[section][name] = replacement;
            }
          }
        }
      }

      const root = readJson('package.json');
      root.workspaces = ['shared', 'functions'].filter(dir => fs.existsSync(dir + '/package.json'));
      delete root.packageManager;
      root.devEngines = { ...root.devEngines, packageManager: { name: 'npm', version: '>=10', onFail: 'error' } };
      replaceSharedWorkspaceDep(root, 'file:shared');
      root.scripts = root.scripts || {};
      root.scripts.build = ${JSON.stringify(getBuildScript('npm'))};
      writeJson('package.json', root);

      if (fs.existsSync('functions/package.json')) {
        const functionsPkg = readJson('functions/package.json');
        replaceSharedWorkspaceDep(functionsPkg, 'file:../shared');
        if (functionsPkg.scripts && functionsPkg.scripts.prestart) {
          functionsPkg.scripts.prestart = 'npm run build';
        }
        writeJson('functions/package.json', functionsPkg);
      }
      NODE

      npm install --package-lock-only --ignore-scripts
    displayName: 'Normalize pnpm workspace for npm CI'`;
}

function getGitHubNpmWorkspaceNormalizationStep(pm: PackageManager, projectPm: PackageManager): string {
  if (pm !== 'npm' || projectPm !== 'pnpm') {
    return '';
  }

  return `      - name: Normalize pnpm workspace for npm CI
        shell: bash
        run: |
          node <<'NODE'
          const fs = require('fs');

          function readJson(path) {
            return JSON.parse(fs.readFileSync(path, 'utf8'));
          }

          function writeJson(path, value) {
            fs.writeFileSync(path, JSON.stringify(value, null, 2) + String.fromCharCode(10));
          }

          const sharedPackagePath = 'shared/package.json';
          const sharedPackageName = fs.existsSync(sharedPackagePath) ? readJson(sharedPackagePath).name : undefined;

          function replaceSharedWorkspaceDep(pkg, replacement) {
            for (const section of ['dependencies', 'devDependencies', 'optionalDependencies']) {
              if (!pkg[section]) continue;

              for (const [name, version] of Object.entries(pkg[section])) {
                if (typeof version === 'string' && version.startsWith('workspace:') && (name === sharedPackageName || name.endsWith('/shared'))) {
                  pkg[section][name] = replacement;
                }
              }
            }
          }

          const root = readJson('package.json');
          root.workspaces = ['shared', 'functions'].filter(dir => fs.existsSync(dir + '/package.json'));
          delete root.packageManager;
          root.devEngines = { ...root.devEngines, packageManager: { name: 'npm', version: '>=10', onFail: 'error' } };
          replaceSharedWorkspaceDep(root, 'file:shared');
          root.scripts = root.scripts || {};
          root.scripts.build = ${JSON.stringify(getBuildScript('npm'))};
          writeJson('package.json', root);

          if (fs.existsSync('functions/package.json')) {
            const functionsPkg = readJson('functions/package.json');
            replaceSharedWorkspaceDep(functionsPkg, 'file:../shared');
            if (functionsPkg.scripts && functionsPkg.scripts.prestart) {
              functionsPkg.scripts.prestart = 'npm run build';
            }
            writeJson('functions/package.json', functionsPkg);
          }
          NODE

          npm install --package-lock-only --ignore-scripts
`;
}

async function createGitHubActionsWorkflows(
  projectDir: string,
  azureConfig: AzureConfig,
  pm: PackageManager,
  backendLanguage: BackendLanguage,
  frontend: FrontendFramework = "nextjs"
) {
  console.log('📦 Creating GitHub Actions workflows...\n');
  const workflowsDir = path.join(projectDir, '.github', 'workflows');
  fs.mkdirSync(workflowsDir, { recursive: true });

  const actionsPm: PackageManager = pm;

  const swaWorkflow = buildGitHubSwaWorkflow(actionsPm, pm, frontend);
  fs.writeFileSync(path.join(workflowsDir, 'deploy-swa.yml'), swaWorkflow);

  // deploy-functions.yml
  const functionsWorkflow = getGitHubFunctionsWorkflow(actionsPm, backendLanguage, pm);
  fs.writeFileSync(path.join(workflowsDir, 'deploy-functions.yml'), functionsWorkflow);

  if (backendLanguage === "csharp" || backendLanguage === "python" || backendLanguage === "typescript") {
    const scriptsDir = path.join(projectDir, ".github", "scripts");
    fs.mkdirSync(scriptsDir, { recursive: true });
    fs.writeFileSync(
      path.join(scriptsDir, "prepare-cosmos-bootstrap.mjs"),
      buildBootstrapSeedPreparationScript(backendLanguage),
      "utf-8"
    );
    fs.writeFileSync(
      path.join(workflowsDir, "initialize-cosmos-seeds.yml"),
      getGitHubBootstrapWorkflow(actionsPm, backendLanguage, pm),
      "utf-8"
    );
  }

  console.log('✅ GitHub Actions workflows created\n');
}

export function buildGitHubSwaWorkflow(pm: PackageManager, projectPm: PackageManager = pm, frontend: FrontendFramework = "nextjs"): string {
  if (frontend === "react") return buildReactGitHubSwaWorkflow(projectPm);
  // SWA/Oryx also invokes npm internally; normalize only the disposable CI checkout.
  pm = 'npm';
  const npmWorkspaceNormalizationStep = getGitHubNpmWorkspaceNormalizationStep(pm, projectPm);

  return `name: Deploy Static Web App

on:
  push:
    branches:
      - main
    paths:
      - 'app/**'
      - 'components/**'
      - 'lib/**'
      - 'shared/**'
      - 'public/**'
      - 'package.json'
      - '${projectPm === 'pnpm' ? 'pnpm-lock.yaml' : 'package-lock.json'}'
      - 'next.config.js'
      - 'next.config.ts'
      - 'staticwebapp.config.json'
  workflow_dispatch:
  pull_request:
    branches:
      - main
    paths:
      - 'app/**'
      - 'components/**'
      - 'lib/**'
      - 'shared/**'
      - 'public/**'
      - 'package.json'
      - '${projectPm === 'pnpm' ? 'pnpm-lock.yaml' : 'package-lock.json'}'
      - 'next.config.js'
      - 'next.config.ts'
      - 'staticwebapp.config.json'

jobs:
  build-and-deploy:
    runs-on: ubuntu-latest
    name: Build and Deploy Static Web App
    
    steps:
      - uses: actions/checkout@v4
        with:
          submodules: true

${getCiSetupStep(pm) ? `${getCiSetupStep(pm)}\n` : ''}
      - name: Setup Node.js
        uses: actions/setup-node@v4
        with:
          node-version: '22'
${npmWorkspaceNormalizationStep ? '' : `          cache: ${pm}
          cache-dependency-path: ${projectPm === 'pnpm' ? 'pnpm-lock.yaml' : 'package-lock.json'}
`}
      - name: Select Node.js 22 for SWA
        run: |
          ${getSwaNodeVersionCommand()}
${npmWorkspaceNormalizationStep ? `\n${npmWorkspaceNormalizationStep}` : ''}
      - name: Install and build app
        run: |
          ${getSwaAppBuildCommand(pm, projectPm)}
      
      - name: Deploy to Azure Static Web Apps
        if: (github.event_name == 'push' || github.event_name == 'workflow_dispatch') && github.ref == 'refs/heads/main'
        uses: Azure/static-web-apps-deploy@v1
        with:
          azure_static_web_apps_api_token: \${{ secrets.AZURE_STATIC_WEB_APPS_API_TOKEN }}
          repo_token: \${{ secrets.GITHUB_TOKEN }}
          action: 'upload'
          app_location: '/'
          api_location: ''
          output_location: ''
          app_build_command: 'npm run build'
        env:
          NEXT_TURBOPACK_EXPERIMENTAL_USE_SYSTEM_TLS_CERTS: '1'
`;
}

async function createAzurePipelines(projectDir: string, pm: PackageManager, backendLanguage: BackendLanguage, frontend: FrontendFramework = "nextjs") {
  console.log('📦 Creating Azure Pipelines...\n');

  const pipelinesPm: PackageManager = pm;
  const pipelinesDir = path.join(projectDir, 'pipelines');
  fs.mkdirSync(pipelinesDir, { recursive: true });

  // swa.yml
  const swaPipeline = buildAzureSwaPipeline(pipelinesPm, pm, frontend);
  fs.writeFileSync(path.join(pipelinesDir, 'swa.yml'), swaPipeline);
  
  // functions.yml
  const functionsPipeline = getAzureFunctionsPipeline(pipelinesPm, backendLanguage, pm);
  fs.writeFileSync(path.join(pipelinesDir, 'functions.yml'), functionsPipeline);

  console.log('✅ Azure Pipelines created\n');
}
