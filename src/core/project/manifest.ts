import { modelUI, modelUIPath } from '../scaffold/ui-config';
import * as fs from "fs";
import * as path from "path";
import { getBackendLanguage, getFrontendFramework, getFullConfig, normalizeAuthConfig, validateConfig } from "../config";
import { getAllModels, parseScaffoldDisabled, toCamelCase, toKebabCase } from "../scaffold/model-parser";
import { AuthConfig, BackendLanguage, FrontendFramework, ConnectorDefinition, ModelAuthPolicy, ModelConnectorConfig } from "../../types";
import { captureConsoleMessages, withWorkingDirectory } from "../operations/runtime";
import { FileOperationSession, getActiveFileSession } from "../operations/file-session";
import type { ModelInfo } from "../scaffold/model-parser";

const CONFIG_CANDIDATES = [
  "swallowkit.config.js",
  "swallowkit.config.json",
  ".swallowkitrc.json",
] as const;

export const SWALLOWKIT_MANIFEST_PATH = path.join(".swallowkit", "project.json");
export const SWALLOWKIT_MANIFEST_VERSION = 1;

export interface ProjectManifestField {
  name: string;
  type: string;
  isOptional: boolean;
  isArray: boolean;
}

export interface ProjectManifestEntity {
  name: string;
  displayName: string;
  schemaName: string;
  filePath: string;
  partitionKey: string;
  /** false when the model declares `export const scaffold = false`: it has no standard CRUD artifacts. */
  scaffold?: false;
  hasId: boolean;
  hasCreatedAt: boolean;
  hasUpdatedAt: boolean;
  connectorConfig?: ModelConnectorConfig;
  authPolicy?: ModelAuthPolicy;
  ui?: import("../../types").ModelUIConfig;
  uiBasePath?: string;
  nestedModels: string[];
  fields: ProjectManifestField[];
}

export interface ProjectManifestRoute {
  name: string;
  kind: "entity" | "system";
  surface: "bff" | "functions";
  entityName?: string;
  methods: string[];
  publicPath: string;
  filePath: string;
  exists: boolean;
}

export interface ProjectManifestModule {
  name: string;
  kind: "shared-models" | "bff" | "functions" | "ui" | "infrastructure" | "auth";
  rootPath: string;
  exists: boolean;
}

export interface ProjectManifestArtifacts {
  callFunctionHelperPath: string;
  callFunctionHelperExists: boolean;
  openApiSpecs: string[];
  generatedSchemaDirectories: string[];
  proxyPath: string;
  proxyExists: boolean;
  loginPagePath: string;
  loginPageExists: boolean;
  authContextPath: string;
  authContextExists: boolean;
}

export interface ProjectManifestArchitecture {
  pattern: string;
  frontendFramework?: FrontendFramework;
  backendLanguage: BackendLanguage;
  layerBoundaries: string[];
  hasSharedWorkspace: boolean;
  hasConnectors: boolean;
  hasAuth: boolean;
}

export interface ProjectManifest {
  version: number;
  generatedAt: string;
  configPath: string | null;
  backendLanguage: BackendLanguage;
  frontendFramework?: FrontendFramework;
  configValidation: {
    valid: boolean;
    errors: string[];
  };
  connectors: Array<{ name: string; definition: ConnectorDefinition }>;
  auth: AuthConfig | null;
  entities: ProjectManifestEntity[];
  routes: ProjectManifestRoute[];
  modules: ProjectManifestModule[];
  artifacts: ProjectManifestArtifacts;
  architecture: ProjectManifestArchitecture;
}

export interface LoadedProjectManifest {
  manifest: ProjectManifest;
  source: "file" | "reconstructed";
  diagnostics: string[];
}

function resolveConfigPath(projectRoot: string): string | null {
  for (const candidate of CONFIG_CANDIDATES) {
    const fullPath = path.join(projectRoot, candidate);
    if (fs.existsSync(fullPath)) {
      return candidate;
    }
  }

  return null;
}

function relativeProjectPath(projectRoot: string, targetPath: string): string {
  return path.relative(projectRoot, targetPath).replace(/\\/g, "/");
}

function buildModules(projectRoot: string, frontend: FrontendFramework): ProjectManifestModule[] {
  const bffRoot = frontend === "react" ? "bff" : "app/api";
  const uiRoot = frontend === "react" ? "src" : "app";
  const authRoot = frontend === "react" ? "bff/src/auth" : "app/api/auth";
  const candidates: ProjectManifestModule[] = [
    {
      name: "shared-models",
      kind: "shared-models",
      rootPath: "shared/models",
      exists: fs.existsSync(path.join(projectRoot, "shared", "models")),
    },
    {
      name: "bff",
      kind: "bff",
      rootPath: bffRoot,
      exists: fs.existsSync(path.join(projectRoot, bffRoot)),
    },
    {
      name: "functions",
      kind: "functions",
      rootPath: "functions",
      exists: fs.existsSync(path.join(projectRoot, "functions")),
    },
    {
      name: "ui",
      kind: "ui",
      rootPath: uiRoot,
      exists: fs.existsSync(path.join(projectRoot, uiRoot)),
    },
    {
      name: "infrastructure",
      kind: "infrastructure",
      rootPath: "infra",
      exists: fs.existsSync(path.join(projectRoot, "infra")),
    },
    {
      name: "auth",
      kind: "auth",
      rootPath: authRoot,
      exists: fs.existsSync(path.join(projectRoot, authRoot)),
    },
  ];

  return candidates;
}

function buildArtifacts(projectRoot: string, frontend: FrontendFramework): ProjectManifestArtifacts {
  const openApiDir = path.join(projectRoot, "functions", "openapi");
  const generatedDir = path.join(projectRoot, "functions", "generated");

  return {
    callFunctionHelperPath: frontend === "react" ? "bff/src/lib/call-function.ts" : "lib/api/call-function.ts",
    callFunctionHelperExists: fs.existsSync(path.join(projectRoot, ...(frontend === "react" ? ["bff", "src", "lib", "call-function.ts"] : ["lib", "api", "call-function.ts"]))),
    openApiSpecs: fs.existsSync(openApiDir)
      ? fs.readdirSync(openApiDir)
          .filter((entry) => entry.endsWith(".json"))
          .map((entry) => `functions/openapi/${entry}`)
          .sort()
      : [],
    generatedSchemaDirectories: fs.existsSync(generatedDir)
      ? fs.readdirSync(generatedDir)
          .map((entry) => `functions/generated/${entry}`)
          .sort()
      : [],
    proxyPath: "proxy.ts",
    proxyExists: fs.existsSync(path.join(projectRoot, "proxy.ts")),
    loginPagePath: frontend === "react" ? "src/pages/login.tsx" : "app/login/page.tsx",
    loginPageExists: fs.existsSync(path.join(projectRoot, ...(frontend === "react" ? ["src", "pages", "login.tsx"] : ["app", "login", "page.tsx"]))),
    authContextPath: "lib/auth/auth-context.tsx",
    authContextExists: fs.existsSync(path.join(projectRoot, "lib", "auth", "auth-context.tsx")),
  };
}

function buildEntityRoutes(
  projectRoot: string,
  backendLanguage: BackendLanguage,
  entity: ProjectManifestEntity,
  frontend: FrontendFramework
): ProjectManifestRoute[] {
  const modelCamel = toCamelCase(entity.name);
  const modelKebab = toKebabCase(entity.name);
  const isConnectorEntity = Boolean(entity.connectorConfig);
  const functionFilePath = backendLanguage === "typescript"
    ? `functions/src/${modelKebab}.ts`
    : backendLanguage === "csharp"
      ? isConnectorEntity
        ? `functions/Connectors/${entity.name}ConnectorFunctions.cs`
        : `functions/Crud/${entity.name}CrudFunctions.cs`
      : `functions/blueprints/${modelKebab.replace(/-/g, "_")}.py`;

  const operations = entity.connectorConfig?.operations ?? ["getAll", "getById", "create", "update", "delete"];
  const listMethods: string[] = [];
  const detailMethods: string[] = [];

  if (operations.includes("getAll")) {
    listMethods.push("GET");
  }
  if (operations.includes("create")) {
    listMethods.push("POST");
  }
  if (operations.includes("getById")) {
    detailMethods.push("GET");
  }
  if (operations.includes("update")) {
    detailMethods.push("PUT");
  }
  if (operations.includes("delete")) {
    detailMethods.push("DELETE");
  }

  return [
    {
      name: `${entity.name}-bff-list`,
      kind: "entity",
      surface: "bff",
      entityName: entity.name,
      methods: listMethods,
      publicPath: `/api/${modelCamel}`,
      filePath: frontend === "react" ? `bff/src/${modelCamel}/index.ts` : `app/api/${modelCamel}/route.ts`,
      exists: frontend === "react"
        ? fs.existsSync(path.join(projectRoot, "bff", "src", modelCamel, "index.ts")) && fs.existsSync(path.join(projectRoot, "bff", modelCamel, "function.json"))
        : fs.existsSync(path.join(projectRoot, "app", "api", modelCamel, "route.ts")),
    },
    {
      name: `${entity.name}-bff-detail`,
      kind: "entity",
      surface: "bff",
      entityName: entity.name,
      methods: detailMethods,
      publicPath: `/api/${modelCamel}/{id}`,
      filePath: frontend === "react" ? `bff/src/${modelCamel}/index.ts` : `app/api/${modelCamel}/[id]/route.ts`,
      exists: frontend === "react"
        ? fs.existsSync(path.join(projectRoot, "bff", "src", modelCamel, "index.ts")) && fs.existsSync(path.join(projectRoot, "bff", modelCamel, "function.json"))
        : fs.existsSync(path.join(projectRoot, "app", "api", modelCamel, "[id]", "route.ts")),
    },
    {
      name: `${entity.name}-functions`,
      kind: "entity",
      surface: "functions",
      entityName: entity.name,
      methods: Array.from(new Set([...listMethods, ...detailMethods])),
      publicPath: `/api/${modelCamel}`,
      filePath: functionFilePath,
      exists: fs.existsSync(path.join(projectRoot, functionFilePath)),
    },
  ];
}

function buildSystemRoutes(projectRoot: string, frontend: FrontendFramework, auth?: AuthConfig): ProjectManifestRoute[] {
  if (frontend === "react") {
    const providers = Object.values(normalizeAuthConfig(auth)?.schemes ?? {}).map(scheme => scheme.provider);
    return ["login", "logout", "me"].map(action => ({
      name: `auth-${action}`, kind: "system", surface: "bff",
      methods: [action === "me" ? "GET" : "POST"], publicPath: `/api/auth/${action}`,
      filePath: "bff/src/auth/index.ts",
      exists: (providers.includes("custom-jwt") || (action === "me" && providers.includes("external-token"))) &&
        fs.existsSync(path.join(projectRoot, "bff", "src", "auth", "index.ts")) &&
        fs.existsSync(path.join(projectRoot, "bff", "auth", "function.json")),
    }));
  }
  return [
    {
      name: "auth-login",
      kind: "system",
      surface: "bff",
      methods: ["POST"],
      publicPath: "/api/auth/login",
      filePath: "app/api/auth/login/route.ts",
      exists: fs.existsSync(path.join(projectRoot, "app", "api", "auth", "login", "route.ts")),
    },
    {
      name: "auth-logout",
      kind: "system",
      surface: "bff",
      methods: ["POST"],
      publicPath: "/api/auth/logout",
      filePath: "app/api/auth/logout/route.ts",
      exists: fs.existsSync(path.join(projectRoot, "app", "api", "auth", "logout", "route.ts")),
    },
    {
      name: "auth-me",
      kind: "system",
      surface: "bff",
      methods: ["GET"],
      publicPath: "/api/auth/me",
      filePath: "app/api/auth/me/route.ts",
      exists: fs.existsSync(path.join(projectRoot, "app", "api", "auth", "me", "route.ts")),
    },
  ];
}

export async function buildProjectManifest(projectRoot: string = process.cwd(), modelsOverride?: ModelInfo[]): Promise<{
  manifest: ProjectManifest;
  diagnostics: string[];
}> {
  const diagnostics: string[] = [];

  return withWorkingDirectory(projectRoot, async () => {
    const configPath = resolveConfigPath(projectRoot);
    const backendLanguage = getBackendLanguage(configPath || undefined);
    const frontendFramework = getFrontendFramework(configPath || undefined);
    const config = getFullConfig(configPath || undefined);
    const configValidation = validateConfig(config);
    const { result: entities, messages } = await captureConsoleMessages(async () => {
      const models = modelsOverride ?? await getAllModels("shared/models");
      return models.map((model) => ({
        name: model.name,
        displayName: model.displayName,
        schemaName: model.schemaName,
        filePath: relativeProjectPath(projectRoot, model.filePath),
        partitionKey: model.partitionKey,
        ...(model.scaffold === false ? { scaffold: model.scaffold } : {}),
        hasId: model.hasId,
        hasCreatedAt: model.hasCreatedAt,
        hasUpdatedAt: model.hasUpdatedAt,
        connectorConfig: model.connectorConfig,
        authPolicy: model.authPolicy,
        ...(config.ui?.models?.[model.name] ? { ui: modelUI(config, model.name), uiBasePath: modelUIPath(config, model.name) } : {}),
        nestedModels: model.nestedSchemaRefs.map((ref) => ref.modelName),
        fields: model.fields.map((field) => ({
          name: field.name,
          type: field.type,
          isOptional: field.isOptional,
          isArray: field.isArray,
        })),
      }));
    });

    diagnostics.push(
      ...messages.warnings.map((warning) => `warning:${warning}`),
      ...messages.errors.map((error) => `error:${error}`)
    );

    const routes = [
      ...entities.filter((entity) => entity.scaffold !== false).flatMap((entity) => buildEntityRoutes(projectRoot, backendLanguage, entity, frontendFramework)),
      ...buildSystemRoutes(projectRoot, frontendFramework, config.auth),
    ].sort((left, right) => left.name.localeCompare(right.name));

    const manifest: ProjectManifest = {
      version: SWALLOWKIT_MANIFEST_VERSION,
      generatedAt: new Date().toISOString(),
      configPath,
      backendLanguage,
      frontendFramework,
      configValidation,
      connectors: Object.entries(config.connectors || {})
        .map(([name, definition]) => ({ name, definition }))
        .sort((left, right) => left.name.localeCompare(right.name)),
      auth: normalizeAuthConfig(config.auth) || null,
      entities: entities.sort((left, right) => left.name.localeCompare(right.name)),
      routes,
      modules: buildModules(projectRoot, frontendFramework),
      artifacts: buildArtifacts(projectRoot, frontendFramework),
      architecture: {
        pattern: frontendFramework === "react" ? "React SPA + SWA managed Functions BFF + standalone Azure Functions + shared Zod models" : "Next.js BFF + Azure Functions + shared Zod models",
        frontendFramework,
        backendLanguage,
        layerBoundaries: [
          "shared/models -> schema source of truth",
          `${frontendFramework === "react" ? "bff" : "app/api"} -> BFF layer only`,
          "functions -> backend logic and data access",
          `${frontendFramework === "react" ? "src" : "app"} -> UI and pages`,
          "SWA and standalone Functions are not linked; backend credentials stay in the BFF",
        ],
        hasSharedWorkspace: fs.existsSync(path.join(projectRoot, "shared", "package.json")),
        hasConnectors: Object.keys(config.connectors || {}).length > 0,
        hasAuth: Boolean(config.auth && (config.auth.provider !== "none" || Object.keys(config.auth.schemes ?? {}).length > 0)),
      },
    };

    return { manifest, diagnostics };
  });
}

export function readProjectManifest(projectRoot: string = process.cwd()): ProjectManifest | null {
  const manifestPath = path.join(projectRoot, SWALLOWKIT_MANIFEST_PATH);
  if (!fs.existsSync(manifestPath)) {
    return null;
  }

  const raw = fs.readFileSync(manifestPath, "utf-8");
  return JSON.parse(raw) as ProjectManifest;
}

/** The stored manifest may predate a `scaffold = false` declaration; never report CRUD routes for such models. */
function applyScaffoldDeclarations(projectRoot: string, stored: ProjectManifest): ProjectManifest {
  const excluded = new Set(stored.entities.filter((entity) => {
    const modelPath = path.join(projectRoot, entity.filePath);
    return fs.existsSync(modelPath) && parseScaffoldDisabled(fs.readFileSync(modelPath, "utf-8"));
  }).map((entity) => entity.name));
  if (excluded.size === 0) return stored;
  return {
    ...stored,
    entities: stored.entities.map((entity) => (excluded.has(entity.name) ? { ...entity, scaffold: false as const } : entity)),
    routes: stored.routes.filter((route) => !route.entityName || !excluded.has(route.entityName)),
  };
}

export async function loadProjectManifest(projectRoot: string = process.cwd()): Promise<LoadedProjectManifest> {
  const manifestPath = path.join(projectRoot, SWALLOWKIT_MANIFEST_PATH);
  if (fs.existsSync(manifestPath)) {
    return {
      manifest: applyScaffoldDeclarations(projectRoot, readProjectManifest(projectRoot)!),
      source: "file",
      diagnostics: [],
    };
  }

  const { manifest, diagnostics } = await buildProjectManifest(projectRoot);
  diagnostics.unshift("manifest:not-found-reconstructed");
  return {
    manifest,
    source: "reconstructed",
    diagnostics,
  };
}

export async function syncProjectManifest(
  projectRoot: string = process.cwd(),
  modelsOverride?: ModelInfo[],
  fileSession?: FileOperationSession
): Promise<ProjectManifest> {
  const { manifest } = await buildProjectManifest(projectRoot, modelsOverride);
  const manifestPath = path.join(projectRoot, SWALLOWKIT_MANIFEST_PATH);
  const activeSession = fileSession ?? getActiveFileSession();
  if (activeSession) manifest.generatedAt = activeSession.generatedAt;
  let content = JSON.stringify(manifest, null, 2) + "\n";
  const exists = activeSession ? activeSession.fileExists(manifestPath) : fs.existsSync(manifestPath);
  if (exists) {
    const previousContent = activeSession ? activeSession.readFile(manifestPath) : fs.readFileSync(manifestPath, "utf-8");
    const previousManifest = JSON.parse(previousContent) as ProjectManifest;
    if (JSON.stringify({ ...previousManifest, generatedAt: manifest.generatedAt }) === JSON.stringify(manifest)) {
      manifest.generatedAt = previousManifest.generatedAt;
      content = previousContent;
    }
  }
  if (activeSession) {
    activeSession.writeFile(manifestPath, content, { ownership: "metadata", generator: "project-manifest" });
  } else {
    fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
    fs.writeFileSync(manifestPath, content, "utf-8");
  }
  return manifest;
}
