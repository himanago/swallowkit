import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { execFileSync, spawnSync } from "child_process";

const loadYaml = (source: string): unknown => {
  const yaml = jest.requireActual<{ load: (value: string) => unknown }>("js-yaml");
  return yaml.load(source);
};

import {
  buildGeneratedProjectDependencies,
  buildGeneratedProjectDevDependencies,
  buildSharedTsConfig,
  buildAzureSwaPipeline,
  buildSwallowKitMcpProjectConfigSource,
  buildGitHubSwaWorkflow,
  buildCSharpFunctionsProgramSource,
  buildCSharpFunctionsProjectSource,
  buildSwallowKitConfigSource,
  getAzureFunctionsPipeline,
  getGitHubBootstrapWorkflow,
  getGitHubFunctionsWorkflow,
  injectSwallowKitNextConfig,
  ensureNextTailwindPostcssConfig,
  ensureNextEslintConfig,
  parseIgnoredBuilds,
  buildCosmosDbFreeTierBicepSource,
  buildFunctionsHostKeyBicepExpression,
  buildStaticWebAppConfigBicepSource,
  buildTypeScriptFunctionsPackageJson,
  createInfrastructure,
  getStaticWebAppSku,
  withNpmLockfileSafeManifests,
} from "../cli/commands/init";
import { buildBootstrapSeedPreparationScript } from "../core/project/bootstrap";
import { generateModelContainerMigration, initializeLegacyMigrations } from "../core/operations/migration-generator";
import { FileOperationSession } from "../core/operations/file-session";

describe("injectSwallowKitNextConfig", () => {
  it("adds standalone settings without deprecated experimental options", () => {
    const original = `import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
};

export default nextConfig;
`;

    const updated = injectSwallowKitNextConfig(original, "sample-app");

    expect(updated).toContain("output: 'standalone'");
    expect(updated).toContain("cacheComponents: false");
    expect(updated).not.toContain("partialPrefetching");
    expect(updated).toContain("agentRules: false");
    expect(updated).toContain("transpilePackages: ['@sample-app/shared']");
    expect(updated).toContain("serverExternalPackages: ['applicationinsights', 'diagnostic-channel-publishers']");
    expect(updated).not.toContain("turbopackUseSystemTlsCerts");
    expect(updated).not.toContain("experimental:");
  });

  it("supports JavaScript next.config format", () => {
    const original = `const nextConfig = {
  /* config options here */
};

module.exports = nextConfig;
`;

    const updated = injectSwallowKitNextConfig(original, "sample-app");

    expect(updated).toContain("transpilePackages: ['@sample-app/shared']");
    expect(updated).toContain("agentRules: false");
    expect(updated).toContain("module.exports = nextConfig;");
    expect(updated).toContain("cacheComponents: false");
  });

  it.each([true, false])("disables create-next-app Cache Components without duplicate keys (initially %s)", (enabled) => {
    const original = `import type { NextConfig } from 'next';
const nextConfig: NextConfig = {
  cacheComponents: ${enabled},
  partialPrefetching: true,
  reactCompiler: true,
};
export default nextConfig;
`;
    const updated = injectSwallowKitNextConfig(original, "sample-app");
    expect(updated).toContain("cacheComponents: false");
    expect(updated).not.toContain("cacheComponents: true");
    expect(updated).toContain("partialPrefetching: false");
    expect(updated.match(/\bpartialPrefetching\s*:/g)).toHaveLength(1);
    expect(updated.match(/\bcacheComponents\s*:/g)).toHaveLength(1);
    expect(updated).toContain("reactCompiler: true");
    expect(updated).toContain("output: 'standalone'");
  });

  it("generates a C# Program.cs compatible with the current worker packages", () => {
    const source = buildCSharpFunctionsProgramSource();

    expect(source).toContain("new HostBuilder()");
    expect(source).toContain(".ConfigureFunctionsWorkerDefaults()");
    expect(source).toContain("services.AddApplicationInsightsTelemetryWorkerService()");
    expect(source).toContain("services.ConfigureFunctionsApplicationInsights()");
    expect(source).toContain("Microsoft.Azure.Functions.Worker.ApplicationInsights");
    expect(source).not.toContain("Microsoft.Azure.Functions.Worker.Builder");
    expect(source).not.toContain("FunctionsApplication.CreateBuilder");
  });

  it("excludes nested generated bin and obj files from the C# Functions project", () => {
    const source = buildCSharpFunctionsProjectSource();

    expect(source).toContain("<TargetFramework>net10.0</TargetFramework>");
    expect(source).toContain('Version="2.52.0"');
    expect(source).toContain('Version="3.3.0"');
    expect(source).toContain('Version="2.0.7"');
    expect(source).toContain('Version="2.50.0"');
    expect(source).toContain('<Compile Remove="generated\\**\\bin\\**\\*.cs;generated\\**\\obj\\**\\*.cs" />');
    expect(source).toContain('<EmbeddedResource Remove="generated\\**\\bin\\**;generated\\**\\obj\\**" />');
    expect(source).toContain('<None Remove="generated\\**\\bin\\**;generated\\**\\obj\\**" />');
  });

  it("uses a current Cosmos SDK with binary query response fixes", () => {
    const source = buildCSharpFunctionsProjectSource();

    expect(source).toContain('<PackageReference Include="Microsoft.Azure.Cosmos" Version="3.63.2" />');
    expect(source).not.toContain('Version="3.47.0"');
  });

  it("builds swallowkit.config.js without a local swallowkit package type import", () => {
    const source = buildSwallowKitConfigSource("typescript");

    expect(source).toContain("language: 'typescript'");
    expect(source).toContain("baseUrl: process.env.BACKEND_FUNCTIONS_BASE_URL");
    expect(source).not.toContain("import('swallowkit').SwallowKitConfig");
  });

  it("builds shared tsconfig with non-deprecated module resolution settings", () => {
    const tsconfig = buildSharedTsConfig();

    expect(tsconfig.compilerOptions.module).toBe("Node16");
    expect(tsconfig.compilerOptions.moduleResolution).toBe("node16");
  });

  it("does not add swallowkit as a generated project dependency", () => {
    const dependencies = buildGeneratedProjectDependencies("sample-app");

    expect(dependencies).toEqual({
      "@azure/cosmos": "^4.0.0",
      applicationinsights: "^3.3.0",
      zod: "^4.0.0",
      "@sample-app/shared": "workspace:*",
    });
    expect(dependencies).not.toHaveProperty("swallowkit");
  });

  it("uses npm-compatible file dependencies for the shared workspace", () => {
    const dependencies = buildGeneratedProjectDependencies("sample-app", "npm");

    expect(dependencies["@sample-app/shared"]).toBe("file:shared");
    expect(Object.values(dependencies)).not.toContain("workspace:*");
  });

  it("uses an npm-compatible shared dependency in the Functions workspace", () => {
    const packageJson = buildTypeScriptFunctionsPackageJson("sample-app", "npm");

    expect(packageJson.dependencies["@sample-app/shared"]).toBe("file:../shared");
    expect(Object.values(packageJson.dependencies)).not.toContain("workspace:*");
  });

  it("adds swallowkit as a generated project devDependency", () => {
    const devDependencies = buildGeneratedProjectDevDependencies();

    expect(devDependencies).toEqual({
      swallowkit: expect.stringMatching(/.+/),
      "@tailwindcss/postcss": "^4.0.0",
    });
  });

  it("does not add the Next.js PostCSS plugin to React projects", () => {
    expect(buildGeneratedProjectDevDependencies("react")).not.toHaveProperty("@tailwindcss/postcss");
  });

  it("configures Tailwind for webpack even when create-next-app only configured Turbopack", () => {
    const project = fs.mkdtempSync(path.join(process.cwd(), ".tmp-postcss-"));
    try {
      ensureNextTailwindPostcssConfig(project);
      const config = path.join(project, "postcss.config.mjs");
      expect(fs.readFileSync(config, "utf8")).toContain('"@tailwindcss/postcss": {}');
      fs.writeFileSync(config, "export default { plugins: { custom: {} } };");
      ensureNextTailwindPostcssConfig(project);
      expect(fs.readFileSync(config, "utf8")).toBe("export default { plugins: { custom: {} } };");
    } finally {
      fs.rmSync(project, { recursive: true, force: true });
    }
  });

  it.each(["postcss.config.js", "postcss.config.cjs", "postcss.config.json"])(
    "preserves an existing %s",
    file => {
      const project = fs.mkdtempSync(path.join(process.cwd(), ".tmp-postcss-"));
      try {
        fs.writeFileSync(path.join(project, file), "{}");
        ensureNextTailwindPostcssConfig(project);
        expect(fs.existsSync(path.join(project, "postcss.config.mjs"))).toBe(false);
        expect(fs.readFileSync(path.join(project, file), "utf8")).toBe("{}");
      } finally {
        fs.rmSync(project, { recursive: true, force: true });
      }
    }
  );

  it("builds a project-scoped MCP config that resolves the configured swallowkit-mcp version", () => {
    const source = buildSwallowKitMcpProjectConfigSource();
    const parsed = JSON.parse(source) as {
      mcpServers: {
        swallowkit: {
          command: string;
          args: string[];
          cwd?: string;
          env?: Record<string, string>;
        };
      };
    };

    expect(parsed.mcpServers.swallowkit.command).toBe("pnpm");
    expect(parsed.mcpServers.swallowkit.args).toEqual([
      "dlx",
      "--package",
      "swallowkit@${SWALLOWKIT_MCP_VERSION}",
      "swallowkit-mcp",
    ]);
    expect(parsed.mcpServers.swallowkit.cwd).toBe(".");
    expect(parsed.mcpServers.swallowkit.env).toEqual({ SWALLOWKIT_MCP_VERSION: "latest" });
  });

  it("builds an npm-based MCP config resolving latest when npm is selected", () => {
    const source = buildSwallowKitMcpProjectConfigSource("npm");
    const parsed = JSON.parse(source);

    expect(parsed.mcpServers.swallowkit.command).toBe("npx");
    expect(parsed.mcpServers.swallowkit.args).toEqual([
      "--yes",
      "--package",
      "swallowkit@${SWALLOWKIT_MCP_VERSION}",
      "swallowkit-mcp",
    ]);
    expect(parsed.mcpServers.swallowkit.env).toEqual({ SWALLOWKIT_MCP_VERSION: "latest" });
  });

  it("temporarily rewrites workspace protocol dependencies for npm lockfile generation", async () => {
    const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "swallowkit-lockfile-"));
    fs.mkdirSync(path.join(projectDir, "shared"));
    fs.mkdirSync(path.join(projectDir, "functions"));
    fs.mkdirSync(path.join(projectDir, "node_modules"));
    fs.mkdirSync(path.join(projectDir, "shared", "node_modules"));
    fs.writeFileSync(path.join(projectDir, "node_modules", ".pnpm-marker"), "root");
    fs.writeFileSync(path.join(projectDir, "shared", "node_modules", ".pnpm-marker"), "shared");

    const rootPackageJson = {
      name: "sample-app",
      dependencies: {
        "@sample-app/shared": "workspace:*",
      },
    };
    const functionsPackageJson = {
      name: "functions",
      dependencies: {
        "@sample-app/shared": "workspace:*",
      },
    };
    const sharedPackageJson = {
      name: "@sample-app/shared",
    };

    fs.writeFileSync(path.join(projectDir, "package.json"), JSON.stringify(rootPackageJson, null, 2));
    fs.writeFileSync(path.join(projectDir, "functions", "package.json"), JSON.stringify(functionsPackageJson, null, 2));
    fs.writeFileSync(path.join(projectDir, "shared", "package.json"), JSON.stringify(sharedPackageJson, null, 2));

    await withNpmLockfileSafeManifests(projectDir, async () => {
      const normalizedRoot = JSON.parse(fs.readFileSync(path.join(projectDir, "package.json"), "utf-8"));
      const normalizedFunctions = JSON.parse(fs.readFileSync(path.join(projectDir, "functions", "package.json"), "utf-8"));

      expect(normalizedRoot.dependencies["@sample-app/shared"]).toBe("file:shared");
      expect(normalizedFunctions.dependencies["@sample-app/shared"]).toBe("file:../shared");
      expect(fs.existsSync(path.join(projectDir, "node_modules"))).toBe(false);
      expect(fs.existsSync(path.join(projectDir, "shared", "node_modules"))).toBe(false);
    });

    expect(JSON.parse(fs.readFileSync(path.join(projectDir, "package.json"), "utf-8"))).toEqual(rootPackageJson);
    expect(JSON.parse(fs.readFileSync(path.join(projectDir, "functions", "package.json"), "utf-8"))).toEqual(functionsPackageJson);
    expect(fs.readFileSync(path.join(projectDir, "node_modules", ".pnpm-marker"), "utf-8")).toBe("root");
    expect(fs.readFileSync(path.join(projectDir, "shared", "node_modules", ".pnpm-marker"), "utf-8")).toBe("shared");
  });
});

describe("parseIgnoredBuilds", () => {
  it("extracts package names from the pnpm warning line", () => {
    const output = [
      "WARN  Issues with peer dependencies found",
      " ERR_PNPM_IGNORED_BUILDS  Ignored build scripts: sharp@0.34.5, unrs-resolver@1.12.2",
      "run pnpm approve-builds",
    ].join("\n");
    expect(parseIgnoredBuilds(output)).toEqual(["sharp", "unrs-resolver"]);
  });

  it("handles scoped packages and de-duplicates entries", () => {
    const output = "Ignored build scripts: @scope/pkg@1.0.0, sharp@0.34.5, sharp@0.34.5";
    expect(parseIgnoredBuilds(output)).toEqual(["@scope/pkg", "sharp"]);
  });

  it("returns an empty array when no warning is present", () => {
    expect(parseIgnoredBuilds("everything is fine")).toEqual([]);
  });
});


describe("buildCosmosDbFreeTierBicepSource", () => {
  it("keeps database-level shared throughput at 1000 RU/s for Free Tier", () => {
    const source = buildCosmosDbFreeTierBicepSource();

    expect(source).toContain("throughput: 1000");
    expect(source).not.toContain("containers");
  });
});

describe("Static Web Apps plan", () => {
  it("maps init plan values to Azure SKU names", () => {
    expect(getStaticWebAppSku("free")).toBe("Free");
    expect(getStaticWebAppSku("standard")).toBe("Standard");
  });
});

describe("Functions host key infrastructure", () => {
  it("reads the generated default host key without exposing a literal value", () => {
    const expression = buildFunctionsHostKeyBicepExpression();
    expect(expression).toContain("listKeys(");
    expect(expression).toContain("functionKeys.default");
    expect(expression).toContain("${resourceId('Microsoft.Web/sites', functionsAppName)}/host/default");
    expect(expression).not.toContain("Microsoft.Web/sites/host");
    expect(expression).not.toContain("functionsFlex.outputs.id");
  });

  it("resolves the key inside the SWA config module after Functions deployment", () => {
    const source = buildStaticWebAppConfigBicepSource();
    expect(source).toContain("param functionsAppName string");
    expect(source).toContain("BACKEND_FUNCTIONS_KEY: listKeys(");
    expect(source).not.toContain("param functionsHostKey string");
    expect(source).not.toContain("output functionsHostKey");
  });
});

describe("Infrastructure generation", () => {
  it.each([
    ["freetier", "free"],
    ["serverless", "standard"],
  ] as Array<["freetier" | "serverless", "free" | "standard"]>)(
    "emits VNet module definitions with VNet disabled (%s)",
    async (cosmosDbMode, swaPlan) => {
      const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "swallowkit-infra-no-vnet-"));

      await createInfrastructure(
        projectDir,
        "sample-app",
        { cosmosDbMode, vnetOption: "none", swaPlan },
        "typescript",
      );

      expect(fs.existsSync(path.join(projectDir, "infra", "modules", "vnet.bicep"))).toBe(true);
      expect(fs.existsSync(path.join(projectDir, "infra", "modules", "private-endpoint-cosmos.bicep"))).toBe(true);

      const mainBicep = fs.readFileSync(path.join(projectDir, "infra", "main.bicep"), "utf-8");
      const migrationManifest = JSON.parse(
        fs.readFileSync(path.join(projectDir, "infra", "migrations", "manifest.json"), "utf-8")
      );
      expect(mainBicep).toContain("param enableVNet bool = false");
      expect(mainBicep).toContain("module vnet 'modules/vnet.bicep' = if (enableVNet)");
      expect(mainBicep).toContain("functionsAppName: functionsFlex.outputs.name");
      expect(mainBicep).not.toContain("functionsHostKey:");
      expect(migrationManifest).toMatchObject({
        schemaVersion: 1,
        baseline: { version: 0, legacy: false },
        migrations: [],
      });
    },
  );

  it("derives globally unique Cosmos DB and Function App names from the resource group", async () => {
    const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "swallowkit-infra-names-"));
    try {
      await createInfrastructure(projectDir, "sample-app", {
        cosmosDbMode: "freetier", vnetOption: "none", swaPlan: "free",
      }, "typescript");
      const mainBicep = fs.readFileSync(path.join(projectDir, "infra", "main.bicep"), "utf-8");

      expect(mainBicep).toContain("var resourceSuffix = take(uniqueString(resourceGroup().id, projectName), 6)");
      expect(mainBicep).toContain("var cosmosAccountName = 'cosmos-${take(toLower(projectName), 30)}-${resourceSuffix}'");
      expect(mainBicep).toContain("var functionsAppName = 'func-${take(projectName, 40)}-${resourceSuffix}'");
      expect(mainBicep.match(/accountName: cosmosAccountName/g)).toHaveLength(2);
      expect(mainBicep).toContain("name: functionsAppName");
      expect(mainBicep).not.toContain("'cosmos-${projectName}'");
      expect(mainBicep).not.toContain("'func-${projectName}'");
      // Azure limits: Cosmos DB account <= 44 chars, Function App <= 60 chars.
      expect("cosmos-".length + 30 + 1 + 6).toBeLessThanOrEqual(44);
      expect("func-".length + 40 + 1 + 6).toBeLessThanOrEqual(60);

      const migration = generateModelContainerMigration(
        { name: "Todo", partitionKey: "/id", fields: [{ name: "id", type: "string", isOptional: false, isArray: false }] },
        new FileOperationSession("commit", projectDir)
      );
      const migrationBicep = fs.readFileSync(path.join(projectDir, migration!.template), "utf-8");
      expect(migrationBicep).toContain(
        "name: 'cosmos-${take(toLower(projectName), 30)}-${take(uniqueString(resourceGroup().id, projectName), 6)}'"
      );
    } finally {
      fs.rmSync(projectDir, { recursive: true, force: true });
    }
  });

  it("keeps the original Cosmos DB account name in model migrations for projects without suffixed names", async () => {
    const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "swallowkit-infra-legacy-names-"));
    try {
      await createInfrastructure(projectDir, "sample-app", {
        cosmosDbMode: "freetier", vnetOption: "none", swaPlan: "free",
      }, "typescript");
      const mainPath = path.join(projectDir, "infra", "main.bicep");
      const legacyMain = fs.readFileSync(mainPath, "utf-8")
        .replace(/^var (resourceSuffix|cosmosAccountName|functionsAppName) = .*\r?\n/gm, "")
        .replace(/accountName: cosmosAccountName/g, "accountName: 'cosmos-${projectName}'")
        .replace("name: functionsAppName", "name: 'func-${projectName}'");
      fs.writeFileSync(mainPath, legacyMain);
      initializeLegacyMigrations(projectDir);

      const migration = generateModelContainerMigration(
        { name: "Todo", partitionKey: "/id", fields: [{ name: "id", type: "string", isOptional: false, isArray: false }] },
        new FileOperationSession("commit", projectDir)
      );
      const migrationBicep = fs.readFileSync(path.join(projectDir, migration!.template), "utf-8");
      expect(migrationBicep).toContain("name: 'cosmos-${projectName}'");
    } finally {
      fs.rmSync(projectDir, { recursive: true, force: true });
    }
  });
});

describe("GitHub Actions workflow generation", () => {
  it.each(["npm", "pnpm"] as const)("redeploys Next.js SWA config changes with %s", (pm) => {
    const workflow = loadYaml(buildGitHubSwaWorkflow(pm)) as {
      on: Record<"push" | "pull_request", { paths: string[] }>;
    };
    for (const event of ["push", "pull_request"] as const) {
      expect(workflow.on[event].paths).toContain("staticwebapp.config.json");
    }
  });

  it.each(["typescript", "csharp", "python"] as const)("generates an opt-in bootstrap workflow for %s", (backend) => {
    const workflow = getGitHubBootstrapWorkflow("npm", backend);
    const normalWorkflow = getGitHubFunctionsWorkflow("npm", backend);

    const parsedWorkflow = loadYaml(workflow) as {
      on: Record<string, unknown>;
      jobs: { initialize: { steps: { uses?: string; with?: Record<string, unknown> }[] } };
    };
    expect(Object.keys(parsedWorkflow.on)).toEqual(["workflow_dispatch"]);
    if (backend === "python") {
      const setupPython = parsedWorkflow.jobs.initialize.steps.find((step) => step.uses === "actions/setup-python@v5");
      expect(setupPython?.with).toEqual({ "python-version": "3.14" });
      expect(setupPython).not.toHaveProperty("python-version");
    }
    expect(workflow).toContain("seed_name:");
    expect(workflow).toContain("force:");
    expect(workflow).toContain("default: false");
    expect(workflow).toContain("BOOTSTRAP_FORCE: ${{ inputs.force && 'true' || 'false' }}");
    expect(workflow).toContain("function_app_name:");
    expect(workflow).toContain('$GITHUB_REF" != "refs/heads/main"');
    expect(workflow).toContain("CONFIRMED_FUNCTION_APP_NAME");
    expect(workflow).toContain("CONFIGURED_FUNCTION_APP_NAME");
    expect(workflow).toContain("steps.temporary-attempt.outputs.attempted == 'true'");
    expect(workflow).toContain("if: always()");
    expect(workflow).toContain("AZURE_FUNCTIONAPP_PUBLISH_PROFILE");
    expect(workflow.match(/uses: Azure\/functions-action@v1/g)).toHaveLength(2);
    expect(workflow).toContain("cancel-in-progress: false");
    expect(workflow).toContain('package: "${{ runner.temp }}/functions-normal"');
    expect(workflow).toContain(backend === "csharp"
      ? 'package: "${{ runner.temp }}/functions-bootstrap"'
      : "package: './functions'");
    if (backend === "typescript") {
      expect(workflow).toContain("Prepare and preserve ordinary Functions package");
      expect(workflow).toContain("npm run --workspace=functions build");
      expect(workflow).toContain("cp -a ./functions/. \"$RUNNER_TEMP/functions-normal/\"");
    }
    expect(workflow).toContain('--header "Authorization: Bearer $BOOTSTRAP_TOKEN"');
    expect(workflow).toContain("trap cleanup_bootstrap_token EXIT");
    expect(workflow).toContain("FUNCTION_APP_URL: ${{ steps.deploy-temporary.outputs.app-url }}");
    expect(workflow).not.toContain("$FUNCTION_APP_NAME.azurewebsites.net");
    expect(workflow).toContain('BOOTSTRAP_URL="${FUNCTION_APP_URL%/}/api/seed-bootstrap"');
    expect(workflow).toContain("for attempt in {1..12}");
    expect(workflow).toContain("no initialization POST was sent");
    expect(workflow.match(/--request POST/g)).toHaveLength(1);
    expect(workflow).toContain('process.env.GITHUB_ENV,"BOOTSTRAP_TOKEN="+token');
    expect(workflow).not.toContain("outputs.token");
    expect(workflow).not.toContain('Authorization: ******');
    expect(workflow).toContain("swallowkit-functions-${{ github.repository }}");
    expect(workflow).not.toContain("azure/login");
    expect(workflow).not.toContain("resource-group");
    expect(normalWorkflow).toContain("swallowkit-functions-${{ github.repository }}");
    expect(normalWorkflow).toContain("cancel-in-progress: false");
  });

  it.each<[string, string | null]>([
    ["http://app-unique.region.azurewebsites.net", "https://app-unique.region.azurewebsites.net/api/seed-bootstrap"],
    ["https://app-unique.region.azurewebsites.net/", "https://app-unique.region.azurewebsites.net/api/seed-bootstrap"],
    ["", null],
    ["ftp://app.azurewebsites.net", null],
  ])("uses HTTPS for bootstrap requests from deployment URL %s", (appUrl, expectedUrl) => {
    const workflow = loadYaml(getGitHubBootstrapWorkflow("npm", "typescript")) as {
      jobs: { initialize: { steps: { name?: string; run?: string }[] } };
    };
    const initialize = workflow.jobs.initialize.steps.find((step) => step.name === "Initialize Cosmos DB")!.run!;
    const root = fs.mkdtempSync(path.join(process.cwd(), ".tmp-bootstrap-url-"));
    const bash = process.platform === "win32"
      ? path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "bin", "bash.exe")
      : "bash";
    try {
      const result = spawnSync(bash, ["-e", "-c", `
curl() {
  for arg in "$@"; do
    if [[ "$arg" == http* ]]; then printf '%s\\n' "$arg" >> ./curl-urls; fi
  done
  if [[ "$*" == *--write-out* ]]; then printf '200'; else printf '{}'; fi
}
${initialize}`], {
        cwd: root,
        encoding: "utf8",
        timeout: 10_000,
        env: {
          ...process.env,
          FUNCTION_APP_URL: appUrl,
          BOOTSTRAP_TOKEN: "test-only",
          GITHUB_ENV: "./github-env",
        },
      });
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(expectedUrl ? 0 : 1);
      if (expectedUrl) {
        expect(fs.readFileSync(path.join(root, "curl-urls"), "utf8").trim().split(/\r?\n/))
          .toEqual([expectedUrl, expectedUrl]);
      } else {
        expect(fs.existsSync(path.join(root, "curl-urls"))).toBe(false);
        expect(result.stdout).toContain("valid HTTPS Function App URL");
      }
      expect(fs.readFileSync(path.join(root, "github-env"), "utf8")).toContain("BOOTSTRAP_TOKEN=\n");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it.each(["typescript", "csharp", "python"] as const)("generates a safe, authenticated %s bootstrap preparation script", (backend) => {
    const script = buildBootstrapSeedPreparationScript(backend);
    const scriptPath = path.join(os.tmpdir(), `swallowkit-bootstrap-${backend}-${process.pid}.mjs`);
    try {
      fs.writeFileSync(scriptPath, script, "utf8");
      const result = spawnSync(process.execPath, ["--check", scriptPath], { encoding: "utf8" });
      expect(result.status).toBe(0);
      expect(script).toContain("SEED_NAME_PATTERN");
      expect(script).toContain("safeParse");
      expect(script).toContain("MAX_DOCUMENTS = 500");
      expect(script).toContain("MAX_BYTES = 4194304");
      expect(script.match(/seedDocumentIndex/g)?.length).toBeGreaterThanOrEqual(2);
      if (backend === "csharp") {
        expect(script).toContain("cosmosStatusCode");
        expect(script).toContain("cosmosSubStatusCode");
        expect(script).toContain("BuildFailureDetails(error)");
      }
      expect(script).toContain(backend === "csharp"
        ? 'string.Equals(request.Method, \\"GET\\"'
        : backend === "python"
          ? 'if req.method.upper() == \\"GET\\"'
          : 'if (request.method.toUpperCase() === \\"GET\\")');
      expect(script).toContain(backend === "csharp"
        ? "AuthorizationLevel.Anonymous"
        : backend === "python"
          ? "func.AuthLevel.ANONYMOUS"
          : "authLevel");
      if (backend === "python") {
        expect(script).toContain("connection_timeout=5");
        expect(script).toContain("retry_throttle_total=1");
        expect(script).toContain("credential.close()");
      } else if (backend === "typescript") {
        expect(script).toContain("timingSafeEqual");
        expect(script).toContain("connectionPolicy");
        expect(script).toContain("dispose()");
      }
    } finally {
      fs.rmSync(scriptPath, { force: true });
    }
  });

  it.each(["typescript", "csharp", "python"] as const)("runs the %s bootstrap preparation script against compiled Zod models", (backend) => {
    const projectDir = fs.mkdtempSync(path.join(process.cwd(), ".tmp-bootstrap-"));
    try {
      fs.writeFileSync(path.join(projectDir, "package.json"), JSON.stringify({
        name: "sample-app",
        type: "commonjs",
      }), "utf8");
      fs.mkdirSync(path.join(projectDir, "shared", "models"), { recursive: true });
      fs.writeFileSync(path.join(projectDir, "shared", "tsconfig.json"), JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "Node16",
          moduleResolution: "Node16",
          strict: true,
          skipLibCheck: true,
          rootDir: ".",
          outDir: "dist",
        },
        include: ["models/**/*.ts"],
      }), "utf8");
      fs.writeFileSync(path.join(projectDir, "shared", "models", "Todo.ts"), [
        'import { z } from "zod/v4";',
        'export const Todo = z.object({ id: z.string(), title: z.string().min(1), tenantId: z.string() });',
        'export const partitionKey = "/tenantId";',
      ].join("\n"), "utf8");
      fs.mkdirSync(path.join(projectDir, "functions"), { recursive: true });
      fs.writeFileSync(path.join(projectDir, "functions", "function_app.py"), "# SwallowKit scaffold registrations\n", "utf8");
      fs.mkdirSync(path.join(projectDir, ".github", "scripts"), { recursive: true });
      const scriptPath = path.join(projectDir, ".github", "scripts", "prepare-cosmos-bootstrap.mjs");
      fs.writeFileSync(scriptPath, buildBootstrapSeedPreparationScript(backend), "utf8");
      execFileSync(process.execPath, [
        path.join(process.cwd(), "node_modules", "typescript", "bin", "tsc"),
        "-p",
        path.join(projectDir, "shared", "tsconfig.json"),
      ], { cwd: projectDir, stdio: "pipe" });

      const seedDirectory = path.join(projectDir, "dev-seeds", "local");
      fs.mkdirSync(seedDirectory, { recursive: true });
      const seedPath = path.join(seedDirectory, "Todo.json");
      fs.writeFileSync(seedPath, JSON.stringify([{ id: "one", title: "First", tenantId: "user-1" }]), "utf8");
      const env = {
        ...process.env,
        BOOTSTRAP_TOKEN_HASH: "a".repeat(64),
        BOOTSTRAP_EXPIRES_AT: String(Math.floor(Date.now() / 1000) + 900),
      };
      const prepared = spawnSync(process.execPath, [scriptPath, "local"], { cwd: projectDir, env, encoding: "utf8" });
      expect(prepared.status).toBe(0);
      expect(prepared.stdout).toContain("Prepared 1 validated seed document(s)");
      if (backend === "csharp") {
        expect(fs.readFileSync(path.join(projectDir, "functions", "Crud", "BootstrapSeedFunction.cs"), "utf8")).toContain("CreateItemAsync");
      } else if (backend === "python") {
        expect(fs.readFileSync(path.join(projectDir, "functions", "blueprints", "bootstrap_seed.py"), "utf8")).toContain("create_item(body=document)");
        expect(fs.readFileSync(path.join(projectDir, "functions", "function_app.py"), "utf8")).toContain("app.register_blueprint(bootstrap_seed_bp)");
      } else {
        const generated = fs.readFileSync(path.join(projectDir, "functions", "src", "bootstrap-seed.ts"), "utf8");
        expect(generated).toContain('app.http("seedBootstrap"');
        expect(generated).toContain("container.items.create(document)");
      }

      fs.writeFileSync(seedPath, JSON.stringify([{ id: "invalid", title: "", tenantId: "user-1" }]), "utf8");
      const rejected = spawnSync(process.execPath, [scriptPath, "local"], { cwd: projectDir, env, encoding: "utf8" });
      expect(rejected.status).not.toBe(0);
      expect(rejected.stderr).toContain("failed Zod validation at title");
    } finally {
      fs.rmSync(projectDir, { recursive: true, force: true });
    }
  });

  it("keeps Python deployment and both CI providers on the same GA runtime", async () => {
    expect(getGitHubFunctionsWorkflow("npm", "python")).toContain("python-version: '3.14'");
    expect(getAzureFunctionsPipeline("npm", "python")).toContain("versionSpec: '3.14'");
    const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "swallowkit-python-infra-"));
    try {
      await createInfrastructure(projectDir, "sample-app", {
        cosmosDbMode: "serverless", vnetOption: "none", swaPlan: "free",
      }, "python");
      const source = fs.readFileSync(path.join(projectDir, "infra", "main.bicep"), "utf8");
      expect(source).toContain("functionsRuntimeVersion: '3.14'");
    } finally {
      fs.rmSync(projectDir, { recursive: true, force: true });
    }
  });

  it("only enables setup-node caching when no package-manager conversion is needed", () => {
    expect(buildGitHubSwaWorkflow("npm")).toContain("Select Node.js 22 for SWA");
    expect(buildGitHubSwaWorkflow("npm")).toContain("app_build_command: 'npm run build'");
    expect(buildAzureSwaPipeline("npm")).toContain("Select Node.js 22 for SWA");
    expect(buildGitHubSwaWorkflow("npm")).toContain("cache: npm");
    expect(buildGitHubSwaWorkflow("npm")).toContain("cache-dependency-path: package-lock.json");
    expect(getGitHubFunctionsWorkflow("pnpm", "typescript")).toContain("cache: pnpm");
    expect(getGitHubFunctionsWorkflow("npm", "typescript", "pnpm")).not.toContain("cache:");
    expect(getGitHubFunctionsWorkflow("npm", "typescript", "pnpm")).not.toContain("cache-dependency-path:");
  });

  it("uses npm ci for the SWA workflow when the project was initialized with pnpm", () => {
    const workflow = buildGitHubSwaWorkflow("npm", "pnpm");

    expect(workflow).toContain("Normalize pnpm workspace for npm CI");
    expect(workflow).toContain("root.workspaces = ['shared', 'functions'].filter");
    expect(workflow).toContain("replaceSharedWorkspaceDep(root, 'file:shared')");
    expect(workflow).toContain("root.scripts.build = \"npm run --workspace=shared build");
    expect(workflow).toContain("npm install --package-lock-only --ignore-scripts");
    expect(workflow).toContain("npm ci && npm run build");
    expect(workflow).not.toContain("npm install && npm run build");
    expect(workflow).not.toContain("pnpm/action-setup");
    expect(workflow).not.toContain("pnpm install --frozen-lockfile");
  });

  it("uses npm ci for the Functions workflow when the project was initialized with pnpm", () => {
    const workflow = getGitHubFunctionsWorkflow("npm", "typescript", "pnpm");

    expect(workflow).toContain("Normalize pnpm workspace for npm CI");
    expect(workflow).toContain("replaceSharedWorkspaceDep(functionsPkg, 'file:../shared')");
    expect(workflow).toContain("functionsPkg.scripts.prestart = 'npm run build'");
    expect(workflow).toContain("npm install --package-lock-only --ignore-scripts");
    expect(workflow).toContain("- name: Install dependencies\n        run: |\n          npm ci");
    expect(workflow).toContain("npm run --workspace=shared build");
    expect(workflow).toContain("npm run --workspace=functions build");
    expect(workflow).not.toContain("pnpm/action-setup");
    expect(workflow).not.toContain("pnpm install --frozen-lockfile");
  });

  it("uses npm ci for the SWA pipeline when the project was initialized with pnpm", () => {
    const pipeline = buildAzureSwaPipeline("npm", "pnpm");

    expect(pipeline).toContain("Normalize pnpm workspace for npm CI");
    expect(pipeline).toContain("root.workspaces = ['shared', 'functions'].filter");
    expect(pipeline).toContain("replaceSharedWorkspaceDep(root, 'file:shared')");
    expect(pipeline).toContain("root.scripts.build = \"npm run --workspace=shared build");
    expect(pipeline).toContain("npm install --package-lock-only --ignore-scripts");
    expect(pipeline).toContain("npm ci");
    expect(pipeline).not.toContain("- script: |\n      npm install\n    displayName: 'Install dependencies'");
    expect(pipeline).toContain("npm run build");
    expect(pipeline).not.toContain("corepack enable");
    expect(pipeline).not.toContain("pnpm install --frozen-lockfile");
  });

  it("uses npm ci for the Functions pipeline when the project was initialized with pnpm", () => {
    const pipeline = getAzureFunctionsPipeline("npm", "typescript", "pnpm");

    expect(pipeline).toContain("Normalize pnpm workspace for npm CI");
    expect(pipeline).toContain("replaceSharedWorkspaceDep(functionsPkg, 'file:../shared')");
    expect(pipeline).toContain("functionsPkg.scripts.prestart = 'npm run build'");
    expect(pipeline).toContain("npm install --package-lock-only --ignore-scripts");
    expect(pipeline).toContain("- script: |\n      npm ci\n    displayName: 'Install workspace dependencies'");
    expect(pipeline).toContain("npm run --workspace=shared build");
    expect(pipeline).toContain("npm run --workspace=functions build");
    expect(pipeline).not.toContain("corepack enable");
    expect(pipeline).not.toContain("pnpm install --frozen-lockfile");
  });
});


describe("SWA npm compatibility with pnpm projects", () => {
  it.each([
    ["github", true], ["github", false], ["azure", true], ["azure", false],
  ])("executes %s normalization and npm with Node Functions=%s", (provider, hasFunctions) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "swallowkit-swa-npm-"));
    try {
      const writePackage = (relative: string, value: object) => {
        const target = path.join(dir, relative, "package.json");
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, JSON.stringify(value));
      };
      writePackage("", {
        name: "sample", version: "1.0.0", private: true,
        packageManager: "pnpm@11.0.0",
        devEngines: {
          packageManager: { name: "pnpm", version: ">=11 <13", onFail: "error" },
          runtime: { name: "node", version: ">=22.14.0" },
        },
        dependencies: { "@sample/shared": "workspace:*" },
        scripts: { probe: 'node -e "process.stdout.write(process.env.npm_config_user_agent)"' },
      });
      writePackage("shared", { name: "@sample/shared", version: "1.0.0" });
      if (hasFunctions) writePackage("functions", {
        name: "functions", version: "1.0.0",
        dependencies: { "@sample/shared": "workspace:*" },
        scripts: { prestart: "pnpm run build" },
      });
      const env = { ...process.env, npm_config_cache: path.join(dir, "cache") };
      const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
      const npmOptions = { cwd: dir, env, encoding: "utf8" as const, shell: process.platform === "win32" };
      // setup-node's npm cache lookup is an npm command too, before any install.
      const cacheBefore = spawnSync(npmCommand, ["config", "get", "cache"], npmOptions);
      expect(cacheBefore.status).not.toBe(0);
      expect(cacheBefore.stderr).toContain("EBADDEVENGINES");
      const before = spawnSync(npmCommand, ["run", "probe"], npmOptions);
      expect(before.status).not.toBe(0);
      expect(before.stderr).toContain("EBADDEVENGINES");

      const workflow = provider === "github" ? buildGitHubSwaWorkflow("pnpm") : buildAzureSwaPipeline("pnpm");
      expect(workflow).toContain("Normalize pnpm workspace for npm CI");
      expect(workflow).not.toContain("pnpm install --frozen-lockfile");
      expect(workflow).not.toContain("pnpm/action-setup");
      if (provider === "github") {
        expect(workflow).not.toContain("cache:");
        expect(workflow).not.toContain("cache-dependency-path:");
        expect(workflow).toContain("app_build_command: 'npm run build'");
      }
      const runtimeCommand = workflow.match(/node -e "const fs=require\('fs'\);const p=JSON.parse[^\n]+/);
      expect(runtimeCommand).not.toBeNull();
      execFileSync(process.execPath, ["-e", runtimeCommand![0].slice('node -e "'.length, -1)], { cwd: dir });
      const match = workflow.match(/node <<'NODE'\n([\s\S]*?)\n\s+NODE/);
      expect(match).not.toBeNull();
      execFileSync(process.execPath, ["-e", match![1]], { cwd: dir });
      const normalized = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
      expect(normalized.engines.node).toBe(">=22.14.0 <23");
      expect(normalized.packageManager).toBeUndefined();
      expect(normalized.devEngines.packageManager.name).toBe("npm");
      expect(normalized.devEngines.runtime.version).toBe(">=22.14.0");
      expect(normalized.workspaces).toEqual(hasFunctions ? ["shared", "functions"] : ["shared"]);
      expect(normalized.dependencies["@sample/shared"]).toBe("file:shared");
      const cacheAfter = execFileSync(npmCommand, ["config", "get", "cache"], npmOptions);
      expect(cacheAfter.trim()).toBe(env.npm_config_cache);
      const after = execFileSync(npmCommand, ["run", "probe"], npmOptions);
      expect(after).toContain("npm/");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});


describe("Next.js ESLint build output ignores", () => {
  const templates = [
    `import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
export default defineConfig([
  ...nextVitals,
  globalIgnores([".next/**", "out/**", "build/**", "next-env.d.ts"]),
]);
`,
    `export default [ { rules: {} } ];
`,
    `const eslintConfig = [{ rules: {} }];
export default eslintConfig;
`,
  ];

  it.each(templates)("ignores compiled shared files while keeping model sources lintable (%#)", async (template) => {
    const root = fs.mkdtempSync(path.join(process.cwd(), ".tmp-eslint-config-"));
    try {
      const configPath = path.join(root, "eslint.config.mjs");
      fs.writeFileSync(configPath, template);
      ensureNextEslintConfig(root);
      const updated = fs.readFileSync(configPath, "utf-8");
      ensureNextEslintConfig(root);
      expect(fs.readFileSync(configPath, "utf-8")).toBe(updated);
      // Evaluate the generated array with the flat-config helper semantics.
      const executable = updated.replace(/^import .*;\n/gm, "")
        .replace("export default", "return");
      const config = new Function("defineConfig", "globalIgnores", "nextVitals", executable)(
        (entries: unknown[]) => entries,
        (ignores: string[]) => ({ ignores }),
        [],
      );
      const { FlatESLint } = jest.requireActual<{
        FlatESLint: new (options: unknown) => { isPathIgnored(filePath: string): Promise<boolean> };
      }>("eslint/use-at-your-own-risk");
      const eslint = new FlatESLint({ cwd: root, overrideConfigFile: true, overrideConfig: [...config, { files: ["**/*.ts"] }] });
      expect(await eslint.isPathIgnored(path.join(root, "shared/dist/models/workflow-run.js"))).toBe(true);
      expect(await eslint.isPathIgnored(path.join(root, "shared/dist/index.js"))).toBe(true);
      expect(await eslint.isPathIgnored(path.join(root, "shared/models/workflow-run.ts"))).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
