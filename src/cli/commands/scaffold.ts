/**
 * SwallowKit Scaffold コマンド
 * Zod モデルから Azure Functions、BFF、選択したフロントエンドの CRUD を生成
 */

import { configureUI, modelUI, modelUIPath } from '../../core/scaffold/ui-config';
import * as fs from "fs";
import * as path from "path";
import { writeReactAuthTransport } from "../../core/operations/react-auth-transport";
import { spawnSync } from "child_process";
import { authSchemeSlug, getBackendLanguage, getFrontendFramework, getConnectorDefinition, getAuthConfig, getFullConfig, getNormalizedAuthConfig, ensureSwallowKitProject, normalizeAuthConfig, validateConfig } from "../../core/config";
import { generateManagedFunctionConfig, generateReactBffRoute } from "../../core/scaffold/react-bff-generator";
import { adaptReactPage, generateReactModelRoutes } from "../../core/scaffold/react-ui-generator";
import { getModelApiRoute, ModelInfo, parseModelFile, parseScaffoldDisabled, toKebabCase } from "../../core/scaffold/model-parser";
import { MachineCommandError } from "../../machine/errors";
import {
  generateCSharpAzureFunctionsCRUD,
  generateCompactAzureFunctionsCRUD,
  generatePythonAzureFunctionsCRUD,
} from "../../core/scaffold/functions-generator";
import {
  generateRdbConnectorFunctionTS,
  generateApiConnectorFunctionTS,
  generateRdbConnectorFunctionCSharp,
  generateApiConnectorFunctionCSharp,
  generateRdbConnectorFunctionPython,
  generateApiConnectorFunctionPython,
} from "../../core/scaffold/connector-functions-generator";
import { generateCompactBFFRoutes, generateBFFCallFunction, generateConnectorBFFRoutes } from "../../core/scaffold/nextjs-generator";
import {
  generateListPage,
  generateDetailPage,
  generateFormComponent,
  generateNewPage,
  generateEditPage,
  generateAuthLayout,
  UIAuthOptions,
} from "../../core/scaffold/ui-generator";
import { generateLanguageSchemaArtifacts, validateNativeSchemaToolchain } from "../../core/scaffold/native-schema-generator";
import {
  buildMissingCrudMessagesWarning,
  CRUD_MESSAGES_PATH,
  CRUD_MESSAGES_RUNTIME_PATH,
  CrudPageText,
  findMissingCrudMessages,
  generateCrudMessagesRuntime,
} from "../../core/scaffold/ui-messages";
import { detectFromProject, getCommands } from "../../utils/package-manager";
import {
  BackendLanguage,
  RdbConnectorConfig,
  ApiConnectorConfig,
  RdbModelConnectorConfig,
  ApiModelConnectorConfig,
  ModelAuthPolicy,
  AuthConfig,
} from "../../types";
import { syncProjectManifest } from "../../core/project/manifest";
import { generateBFFCallFunctionWithAuth, generateBFFCallFunctionWithMultipleAuth, generateBFFCallFunctionWithSwaAuth, generateNamedAuthRouterCSharp, generateNamedAuthRouterPython, generateNamedAuthRouterTS } from "../../core/scaffold/auth-generator";
import {
  FileOperationSession,
  getActiveFileSession,
  SchemaAnalysisSnapshot,
} from "../../core/operations/file-session";
import { generateModelContainerMigration } from "../../core/operations/migration-generator";
import { loadArtifactLedger, recordSessionOperations } from "../../core/project/artifacts";
import { updateSharedIndex } from "../../core/operations/create-model";

const SCAFFOLD_GENERATOR = "scaffold";

interface ScaffoldOptions {
  model: string; // モデルファイルのパス（例: "lib/models/todo.ts" or "todo"）
  functionsDir?: string; // Azure Functions のディレクトリ（デフォルト: "functions"）
  apiDir?: string; // BFF directory (Next.js: app/api, React: bff)
  apiOnly?: boolean; // true の場合、UI を生成しない（デフォルト: false）
  skipInfra?: boolean; // true の場合、infra/ 配下（コンテナー migration）を変更しない
  expectedSchemaAnalysis?: SchemaAnalysisSnapshot;
}

export function buildInfraSkippedWarning(modelName: string, modelArgument: string): string {
  return `infra-skipped: This scaffold operation did not change infra/ for ${modelName} (--skip-infra). ` +
    `If no container migration is registered, add it with "swallowkit migrations add-model ${modelArgument}", or re-plan scaffold without --skip-infra.`;
}

const USER_SCOPE_FIELD = /^(user|owner|learner|member|account|customer|student|author|creator|profile|person|employee|patient)Id$/i;

function isAuthenticationConfigured(authConfig: AuthConfig | undefined): boolean {
  if (!authConfig || authConfig.provider === "none") return false;
  return Boolean(authConfig.provider) || Object.keys(authConfig.schemes ?? {}).length > 0;
}

/** Warn when a model looks per-user (partition key or owner-like id field) but no authentication is configured. */
export function buildUserScopedDataWarning(modelInfo: ModelInfo, authConfig: AuthConfig | undefined): string | undefined {
  if (isAuthenticationConfigured(authConfig)) return undefined;
  const partitionField = modelInfo.partitionKey.replace(/^\//, "");
  const fieldNames = modelInfo.fields.filter((field) => field.type === "string" && !field.isArray).map((field) => field.name);
  const ownerField = [partitionField, ...fieldNames].find((name) => USER_SCOPE_FIELD.test(name) && fieldNames.includes(name));
  if (!ownerField) return undefined;
  const reason = ownerField === partitionField ? `is the partition key and looks like a per-user owner id` : `looks like a per-user owner id`;
  return `user-scoped-data-without-auth: ${modelInfo.name}.${ownerField} ${reason}, but authentication is not configured. ` +
    `Generated CRUD does not scope data to a principal, so any caller can read and write every ${modelInfo.name} document. ` +
    `Add authentication with "plan auth", restrict or remove the generated write endpoints, and add ai-authored endpoints that derive ${ownerField} from the verified principal instead of the request body.`;
}

/** Stop before any write when the model opts out of standard CRUD. */
function assertScaffoldEnabled(modelInfo: ModelInfo): void {
  if (modelInfo.scaffold !== false) return;
  const modelArgument = toKebabCase(modelInfo.name);
  throw new MachineCommandError(
    "model-scaffold-disabled",
    `Model '${modelInfo.name}' declares "export const scaffold = false", so standard CRUD (Functions, BFF routes, and UI) is not generated for it. ` +
      `No artifacts were written. To generate CRUD, remove the declaration from ${path.relative(process.cwd(), modelInfo.filePath).replace(/\\/g, "/")} and run scaffold again.`,
    { model: modelInfo.name, filePath: modelInfo.filePath },
    "blocked",
    modelInfo.connectorConfig ? undefined : [{
      command: `swallowkit migrations add-model ${modelArgument}`,
      description: "Register only the Cosmos DB container migration for this model, if it is not registered yet.",
    }]
  );
}

/** Generated UI loads referenced records from /api/<model>, which an opted-out model does not provide by default. */
function buildUnscaffoldedReferenceWarnings(modelInfo: ModelInfo): string[] {
  const referenced = new Map<string, string>();
  for (const field of modelInfo.fields) {
    const target = field.isForeignKey ? field.referencedModel : field.isNestedSchema ? field.nestedModelName : undefined;
    if (target && !referenced.has(target)) referenced.set(target, field.name);
  }
  return [...referenced].flatMap(([target, fieldName]) => {
    const targetPath = path.join(path.dirname(modelInfo.filePath), `${toKebabCase(target)}.ts`);
    if (!fs.existsSync(targetPath) || !parseScaffoldDisabled(fs.readFileSync(targetPath, "utf-8"))) return [];
    return [`reference-model-without-crud: ${modelInfo.name}.${fieldName} references ${target}, which declares scaffold = false. ` +
      `The generated UI loads its choices from /api/${getModelApiRoute(target)}; provide that endpoint yourself` +
      (modelInfo.fields.find((field) => field.name === fieldName)?.isForeignKey ? `, or declare references = { ${fieldName}: false } to edit it as plain text.` : ".")];
  });
}

function getMachineAwareStdio(): "inherit" | "pipe" {
  return process.env.SWALLOWKIT_MACHINE_OUTPUT === "1" ? "pipe" : "inherit";
}

function runSpawnSyncCommand(command: string, args: string[], cwd: string): void {
  const result = spawnSync(command, args, {
    cwd,
    stdio: getMachineAwareStdio(),
    shell: true,
  });

  if (typeof result.status === "number" && result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} exited with code ${result.status}`);
  }

  if (result.error) {
    throw result.error;
  }
}

export async function scaffoldCommand(options: ScaffoldOptions): Promise<void> {
  // SwallowKit プロジェクトディレクトリかどうかを検証
  ensureSwallowKitProject("scaffold");

  const configValidation = validateConfig(getFullConfig());
  if (!configValidation.valid) {
    const message = `Invalid SwallowKit configuration:\n${configValidation.errors.map(error => `- ${error}`).join("\n")}`;
    if (configValidation.errors.some(error => error.startsWith('ui'))) throw new MachineCommandError('invalid-ui-configuration', message, { errors: configValidation.errors }, 'blocked');
    throw new Error(message);
  }

  // Configured UI changes always use the same approval gate, including direct scaffold.
  const hasCustomizedUI = loadArtifactLedger()?.artifacts.some(record => {
    if (record.generator !== SCAFFOLD_GENERATOR || !record.sourceModel) return false;
    const prefix = record.path.startsWith('src/pages/') ? 'src/pages/' : record.path.startsWith('app/') && !record.path.startsWith('app/api/') ? 'app/' : undefined;
    return prefix && !record.path.startsWith(`${prefix}${toKebabCase(record.sourceModel)}/`);
  });
  if ((getFullConfig().ui || hasCustomizedUI) && !options.apiOnly && !getActiveFileSession() && !options.expectedSchemaAnalysis) {
    const { applyScaffoldOperation } = await import('../../core/operations/scaffold-apply');
    await applyScaffoldOperation(options);
    return;
  }

  // Plan(dry-run) や Apply からセッションが供給される。単体実行時は commit セッションを生成。
  const session = getActiveFileSession() ?? new FileOperationSession("commit");

  console.log("🏗️  SwallowKit Scaffold: Generating CRUD operations...\n");

  try {
    // 1. Resolve model file path
    const modelPath = resolveModelPath(options.model);
    console.log(`📄 Model file: ${modelPath}`);

    // 2. Parse model file
    console.log("🔍 Parsing model file...");
    const modelInfo = await parseModelFile(modelPath);
    assertScaffoldEnabled(modelInfo);
    const schemaAnalysis: SchemaAnalysisSnapshot = {
      parserMode: modelInfo.parserMode,
      semanticFingerprint: modelInfo.semanticFingerprint,
      canonicalModel: {
        name: modelInfo.name,
        schemaName: modelInfo.schemaName,
        fields: modelInfo.fields,
        nestedSchemaRefs: modelInfo.nestedSchemaRefs,
        partitionKey: modelInfo.partitionKey,
        connectorConfig: modelInfo.connectorConfig,
        authPolicy: modelInfo.authPolicy,
      },
      warnings: modelInfo.parserWarnings,
    };
    if (options.expectedSchemaAnalysis &&
        (options.expectedSchemaAnalysis.parserMode !== schemaAnalysis.parserMode ||
         options.expectedSchemaAnalysis.semanticFingerprint !== schemaAnalysis.semanticFingerprint)) {
      throw new MachineCommandError(
        "schema-analysis-mismatch",
        "Schema analysis changed between plan and apply; no artifacts were written.",
        { expected: options.expectedSchemaAnalysis, actual: schemaAnalysis, nextAction: "Re-run plan scaffold in the same environment, then apply the new plan." },
        "blocked"
      );
    }
    session.setSchemaAnalysis(schemaAnalysis);
    console.log(`✅ Model parsed: ${modelInfo.name} (${modelInfo.schemaName})`);

    // Validate policy prerequisites before any generated artifacts are written.
    resolveAuthPolicy(modelInfo, getAuthConfig());
    for (const configName of ["swallowkit.config.js", "swallowkit.config.json", ".swallowkitrc.json"]) {
      session.registerInput(path.join(process.cwd(), configName));
    }
    const userScopeWarning = buildUserScopedDataWarning(modelInfo, getAuthConfig());
    if (userScopeWarning) {
      session.addWarning(userScopeWarning);
      console.warn(`⚠️  ${userScopeWarning}`);
    }

    if (!options.apiOnly) {
      for (const warning of buildUnscaffoldedReferenceWarnings(modelInfo)) {
        session.addWarning(warning);
        console.warn(`⚠️  ${warning}`);
      }
    }

    const backendLanguage = getBackendLanguage();
    const frontend = getFrontendFramework();
    if (!options.apiOnly && getFullConfig().ui) {
      const prefix = frontend === 'react' ? 'src/pages/' : 'app/';
      const target = modelUIPath(getFullConfig(), modelInfo.name).toLowerCase();
      for (const record of loadArtifactLedger()?.artifacts ?? []) {
        if (record.generator !== SCAFFOLD_GENERATOR || record.sourceModel === modelInfo.name || !record.sourceModel || !record.path.startsWith(prefix) || record.path.startsWith('app/api/') || !record.path.endsWith('/page.tsx')) continue;
        if (record.path.includes('/[id]/') || record.path.endsWith('/new/page.tsx')) continue;
        const other = '/' + record.path.slice(prefix.length, -'/page.tsx'.length).toLowerCase();
        if (target === other || target.startsWith(other + '/') || other.startsWith(target + '/')) throw new MachineCommandError('ui-route-conflict', `UI base ${target} overlaps generated model ${record.sourceModel} at ${other}; choose a distinct basePath.`, undefined, 'blocked');
      }
    }
    const apiDir = options.apiDir || (frontend === "react" ? "bff" : "app/api");
    console.log(`🧠 Backend language: ${backendLanguage}`);
    
    // コネクタモデルかどうかを判定
    const isConnectorModel = !!modelInfo.connectorConfig;
    if (isConnectorModel) {
      console.log(`🔌 Connector model detected: ${modelInfo.connectorConfig!.connector}`);
      console.log(`   Operations: ${modelInfo.connectorConfig!.operations.join(", ")}`);
    }
    
    // ネストスキーマ参照があれば表示
    if (modelInfo.nestedSchemaRefs.length > 0) {
      console.log(`🔗 Nested schema references detected:`);
      for (const ref of modelInfo.nestedSchemaRefs) {
        const relType = ref.isArray ? 'array' : 'single';
        const optional = ref.isOptional ? ' (optional)' : '';
        console.log(`   - ${ref.fieldName}: ${ref.modelName} [${relType}]${optional}`);
      }
    }

    // 3. Check for ID field
    if (!modelInfo.hasId) {
      console.warn(
        "⚠️  Warning: Model does not have an 'id' field. CRUD operations may not work correctly."
      );
    }

    // 4. Read shared package name
    const functionsDir = options.functionsDir || "functions";
    const sharedPackageName = readSharedPackageName();
    const relatedModels = backendLanguage === "typescript"
      ? [modelInfo]
      : await collectModelGraph(modelPath);
    for (const relatedModel of relatedModels) {
      session.registerInput(relatedModel.filePath);
    }

    // 4b. 書き込み前に外部 codegen toolchain を検証し、失敗時はプロジェクト無変更で終了する
    if (session.mode === "commit" && backendLanguage !== "typescript" && !isConnectorModel) {
      await validateNativeSchemaToolchain(
        relatedModels,
        modelInfo,
        backendLanguage,
        path.join(process.cwd(), functionsDir)
      );
    }

    if (options.apiOnly) {
      console.log("ℹ️  --api-only skips UI generation only; Functions, BFF routes, OpenAPI, and native schema assets are still updated.");
    }

    updateSharedIndex(modelPath, modelInfo.schemaName, session);

    // 5. Generate BFF callFunction helper
    await generateCallFunctionHelper(session, apiDir);

    // 6. Generate Azure Functions code
    if (isConnectorModel) {
      await generateConnectorFunctionsCode(modelInfo, functionsDir, sharedPackageName, backendLanguage, session);
      // 6b. Install connector driver dependencies
      await installConnectorDriverDependencies(modelInfo, functionsDir, backendLanguage, session);
    } else {
      await generateFunctionsCode(modelInfo, functionsDir, sharedPackageName, backendLanguage, session);

      if (backendLanguage !== "typescript") {
        await generateLanguageSchemaArtifacts(relatedModels, modelInfo, functionsDir, backendLanguage, session);
      }
    }

    // 7. Generate framework-specific BFF routes (the standalone backend is unchanged).
    if (frontend === "react") {
      generateManagedBffRoutes(modelInfo, apiDir, sharedPackageName, session);
    } else if (isConnectorModel) {
      await generateConnectorBFFRoutesFiles(modelInfo, apiDir, sharedPackageName, session);
    } else {
      await generateBFFRoutes(modelInfo, apiDir, sharedPackageName, session);
    }

    // 8. Generate Cosmos DB container Bicep file (skip for connector models or when infra changes are excluded)
    if (!isConnectorModel) {
      if (options.skipInfra) {
        const warning = buildInfraSkippedWarning(modelInfo.name, toKebabCase(modelInfo.name));
        session.addWarning(warning);
        console.warn(`\n⚠️  ${warning}`);
      } else {
        await generateCosmosContainer(modelInfo, session);
      }
    }

    // 9. Generate UI components (unless --api-only)
    if (!options.apiOnly) {
      const uiAuthConfig = getAuthConfig();
      const uiAuthPolicy = resolveAuthPolicy(modelInfo, uiAuthConfig);
      const uiAuthOptions: UIAuthOptions | undefined =
        uiAuthPolicy && uiAuthConfig && uiAuthConfig.provider !== 'none'
          ? createUIAuthOptions(uiAuthPolicy, uiAuthConfig)
          : undefined;
      await generateUIComponents(modelInfo, sharedPackageName, uiAuthOptions, session);
      if (uiAuthOptions?.authenticatedFetchImport) {
        applyExternalTokenFetchToGeneratedUi(modelInfo, session, uiAuthOptions.authenticatedFetchImport);
      }
      await updateNavigationMenu(modelInfo, session);
    }

    if (session.mode === "commit") {
      recordSessionOperations(session.operations, {
        schemaHash: modelInfo.semanticFingerprint,
        sourceModel: modelInfo.name,
      });
      await syncProjectManifest();
    }

    console.log("\n✅ Scaffold completed successfully!");
    console.log("\n📝 Next steps:");
    console.log(`  1. Review generated files in ${describeFunctionsOutputPath(functionsDir, backendLanguage)} and ${apiDir}/`);
    if (!options.apiOnly) {
      console.log(`  2. Check the generated UI pages in ${frontend === "react" ? "src/pages" : "app"}/${modelUIPath(getFullConfig(), modelInfo.name).slice(1)}/`);
      console.log("  3. Navigate to the model from the homepage menu");
    }
    if (backendLanguage !== "typescript") {
      console.log(`  ${options.apiOnly ? "2" : "4"}. Review generated OpenAPI export and native schema assets in ${functionsDir}/openapi/ and ${functionsDir}/generated/`);
    }
    console.log(
      `  ${options.apiOnly ? (backendLanguage === "typescript" ? "2" : "3") : (backendLanguage === "typescript" ? "4" : "5")}. Ensure BACKEND_FUNCTIONS_BASE_URL is set in ${frontend === "react" ? `${apiDir}/local.settings.json` : "your .env.local file"}`
    );
    console.log(
      `  ${options.apiOnly ? (backendLanguage === "typescript" ? "3" : "4") : (backendLanguage === "typescript" ? "5" : "6")}. Configure CosmosDBConnection in functions/local.settings.json`
    );
    console.log(`  ${options.apiOnly ? (backendLanguage === "typescript" ? "4" : "5") : (backendLanguage === "typescript" ? "6" : "7")}. Run '${getCommands(detectFromProject()).exec} swallowkit dev' to test the generated code`);
  } catch (error: any) {
    if (error instanceof MachineCommandError) throw error;
    console.error("\n❌ Scaffold failed:", error.message);
    process.exit(1);
  }
}

function applyExternalTokenFetchToGeneratedUi(modelInfo: ModelInfo, session: FileOperationSession, importPath = '@/lib/auth/authenticated-fetch'): void {
  const uiPrefix = `${getFrontendFramework() === "react" ? "src/pages" : "app"}/${modelUIPath(getFullConfig(), modelInfo.name).slice(1)}/`;
  for (const operation of session.operations) {
    if (!operation.path.startsWith(uiPrefix) || !operation.path.endsWith('.tsx') || operation.action === 'delete') continue;
    let content = session.readFile(operation.absolutePath);
    if (!content.includes('fetch(')) continue;
    content = content.replace(/\bfetch\(/g, 'authenticatedFetch(');
    const authenticationRequired = content.includes('createCrudText(')
      ? "crudText.text('authenticationRequired')"
      : "'Authentication required'";
    content = content.replace(
      /(if \(!res\.ok\) throw new Error\([^\n]+\);)/g,
      `if (res.status === 401) throw new Error(${authenticationRequired});\n        $1`
    );
    if (!content.includes(importPath)) {
      const directive = content.match(/^'use client';\s*\r?\n/)?.[0] ?? '';
      content = `${directive}import { authenticatedFetch } from '${importPath}';\n${content.slice(directive.length)}`;
    }
    session.writeFile(operation.absolutePath, content, {
      ownership: 'managed',
      generator: SCAFFOLD_GENERATOR,
      sourceModel: modelInfo.name,
    });
  }
}

/**
 * モデルの authPolicy と auth config から実効的な認可ポリシーを解決
 * - モデルに authPolicy があればそれを使用
 * - なければ auth.authorization.defaultPolicy に従う
 * - auth 設定がなければ undefined（ガードなし）
 */
export function resolveAuthPolicy(modelInfo: ModelInfo, authConfig: AuthConfig | undefined): ModelAuthPolicy | undefined {
  // モデルに明示的な authPolicy がある場合はそれを使用
  if (modelInfo.authPolicy) {
    if (!isAuthenticationConfigured(authConfig)) {
      throw new MachineCommandError(
        "auth-policy-without-auth",
        `Model '${modelInfo.name}' declares authPolicy, but authentication is not configured. No artifacts were written. Run plan auth and apply auth before scaffolding this model.`,
        { model: modelInfo.name },
        "blocked",
        [{
          command: "swallowkit machine plan auth --provider <custom-jwt|swa|external-token>",
          description: "Choose an authentication provider, review and apply its plan, then re-plan scaffold.",
        }]
      );
    }
    const normalized = normalizeAuthConfig(authConfig);
    const usesNamedPolicy = Boolean(modelInfo.authPolicy.policy ||
      typeof modelInfo.authPolicy.read === "string" || typeof modelInfo.authPolicy.write === "string");
    // Guards resolve each operation independently: a string selects the named router, an array (or
    // the roles fallback) selects the single-provider helper. Named schemes only have the router.
    const operationIsNamed = (selected: string | string[] | undefined) =>
      typeof selected === "string" || (selected === undefined && Boolean(modelInfo.authPolicy!.policy));
    const everyOperationNamed = operationIsNamed(modelInfo.authPolicy.read) && operationIsNamed(modelInfo.authPolicy.write) &&
      !modelInfo.authPolicy.roles;
    if (authConfig?.schemes && !authConfig.provider && !everyOperationNamed) {
      throw new MachineCommandError(
        "auth-policy-requires-named-policy",
        `Model '${modelInfo.name}' declares an authPolicy whose read or write operation does not resolve to a named policy, but authentication uses named schemes. Use authPolicy = { policy: '<name>' } or name both read and write policies (role arrays are not supported with named schemes); no artifacts were written.`,
        { model: modelInfo.name },
        "blocked",
        [{
          command: "swallowkit machine inspect capabilities",
          description: "Define a named authorization policy selecting the required schemes/roles, reference it from the model, then re-plan scaffold.",
        }]
      );
    }
    for (const policyName of [modelInfo.authPolicy.policy, typeof modelInfo.authPolicy.read === 'string' ? modelInfo.authPolicy.read : undefined, typeof modelInfo.authPolicy.write === 'string' ? modelInfo.authPolicy.write : undefined].filter((value): value is string => Boolean(value))) {
      if (!normalized?.authorization.policies[policyName]) throw new Error(`Model '${modelInfo.name}' references undefined auth policy '${policyName}'. Define auth.authorization.policies.${policyName}.`);
    }
    if (usesNamedPolicy) assertNamedSchemesConfigured(modelInfo.name, "authPolicy", authConfig);
    return modelInfo.authPolicy;
  }

  // auth 設定がない場合はガードなし
  if (!authConfig || authConfig.provider === 'none') {
    return undefined;
  }

  // defaultPolicy が 'authenticated' なら認証のみ（ロール指定なし）のポリシーを返す
  const defaultPolicy = authConfig.authorization?.defaultPolicy === 'public' ? 'anonymous' : authConfig.authorization?.defaultPolicy ?? 'authenticated';
  if (defaultPolicy === 'authenticated') {
    return {}; // 空のポリシー = 認証のみ、ロール制限なし
  }

  if (defaultPolicy !== 'anonymous') {
    assertNamedSchemesConfigured(modelInfo.name, `auth.authorization.defaultPolicy '${defaultPolicy}'`, authConfig);
    return { policy: defaultPolicy };
  }

  // defaultPolicy が 'anonymous' なら認証不要
  return undefined;
}

/**
 * Named authorization policies are enforced by the generated multi-scheme router and scheme-specific
 * client contexts, which exist only for named auth.schemes. A single-provider configuration
 * (auth.provider) has no router, so referencing a named policy would generate code that cannot build.
 */
function assertNamedSchemesConfigured(modelName: string, source: string, authConfig: AuthConfig | undefined): void {
  if (Object.keys(authConfig?.schemes ?? {}).some((name) => name !== "default")) return;
  throw new MachineCommandError(
    "auth-named-policy-requires-named-scheme",
    `Model '${modelName}' uses a named authorization policy via ${source}, but authentication is configured with a single auth.provider. ` +
      `Named policies require named auth.schemes; no artifacts were written. Use role lists (authPolicy = { roles: [...] } or read/write role arrays) with auth.provider, or add a named scheme.`,
    { model: modelName, source },
    "blocked",
    [{
      command: "swallowkit machine plan auth --provider <swa|external-token|custom-jwt> --scheme <name>",
      description: "Add a named scheme and reference it from auth.authorization.policies, or switch the model to role lists; then re-plan scaffold.",
    }]
  );
}

/**
 * モデルファイルのパスを解決
 */
export function resolveModelPath(modelInput: string): string {
  const cwd = process.cwd();

  // 絶対パスの場合
  if (path.isAbsolute(modelInput)) {
    return modelInput;
  }

  // 拡張子がある場合（相対パス）
  if (modelInput.endsWith(".ts")) {
    const fullPath = path.join(cwd, modelInput);
    if (fs.existsSync(fullPath)) {
      return fullPath;
    }
  }

  // 拡張子がない場合、shared/models/ で探す
  // Keep exact filenames ahead of the conventional kebab-case fallback.
  const directories = ["shared/models", "lib/models", "src/models"];
  const names = [...new Set([modelInput, toKebabCase(modelInput)])];
  const candidates = names.flatMap((name) =>
    directories.map((directory) => path.join(cwd, directory, `${name}.ts`))
  );
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }

  throw new Error(
    `Model file not found: ${modelInput}\n` +
      `  Tried:\n` +
      [modelInput, ...candidates].map((candidate) => `    - ${candidate}\n`).join("") +
      `  Please specify a valid model file path.`
  );
}

/**
 * Read shared package name from shared/package.json
 */
function readSharedPackageName(): string {
  const cwd = process.cwd();
  const sharedPkgPath = path.join(cwd, "shared", "package.json");

  if (!fs.existsSync(sharedPkgPath)) {
    throw new Error(
      "shared/package.json not found.\n" +
        "The shared package is required for model imports.\n" +
        `Run "${getCommands(detectFromProject()).dlx} swallowkit init" to set up your project.`
    );
  }

  const pkg = JSON.parse(fs.readFileSync(sharedPkgPath, "utf-8"));
  return pkg.name;
}

/**
 * Generate BFF callFunction helper (lib/api/call-function.ts)
 */
async function generateCallFunctionHelper(session: FileOperationSession, apiDir: string): Promise<void> {
  console.log("\n📦 Generating BFF callFunction helper...");

  const cwd = process.cwd();
  if (getFrontendFramework() === "react") {
    const projectName = JSON.parse(fs.readFileSync(path.join(cwd, "package.json"), "utf8")).name;
    writeReactAuthTransport(session, cwd, apiDir, projectName, getAuthConfig(), {
      ownership: "managed", generator: SCAFFOLD_GENERATOR,
    });
    return;
  }

  const helperDir = path.join(cwd, "lib", "api");
  const helperPath = path.join(helperDir, "call-function.ts");

  // auth 設定がある場合は Authorization ヘッダー転送版を生成
  const authConfig = getAuthConfig();
  const normalizedAuth = normalizeAuthConfig(authConfig);
  const hasAuth = Boolean(normalizedAuth && Object.keys(normalizedAuth.schemes).length > 0);
  let helperCode: string;
  if (hasAuth) {
    const providers = new Set(Object.values(normalizedAuth!.schemes).map(scheme => scheme.provider));
    helperCode = normalizedAuth!.schemes.default && Object.keys(normalizedAuth!.schemes).length === 1
      ? authConfig?.provider === "swa" ? generateBFFCallFunctionWithSwaAuth() : generateBFFCallFunctionWithAuth()
      : providers.has("swa") ? generateBFFCallFunctionWithMultipleAuth() : generateBFFCallFunctionWithAuth();
  } else {
    helperCode = generateBFFCallFunction();
  }

  session.writeFile(helperPath, helperCode, { ownership: "managed", generator: SCAFFOLD_GENERATOR });
  console.log(`✅ Created: ${helperPath}`);
}

/**
 * Generate Azure Functions CRUD code
 */
async function generateFunctionsCode(
  modelInfo: ModelInfo,
  functionsDir: string,
  sharedPackageName: string,
  backendLanguage: BackendLanguage,
  session: FileOperationSession
): Promise<void> {
  console.log("\n🔨 Generating Azure Functions CRUD code...");

  // Resolve auth policy: model-level authPolicy or global defaultPolicy
  const authConfig = getAuthConfig();
  const authPolicy = resolveAuthPolicy(modelInfo, authConfig);
  if (authPolicy) {
    console.log(`🔐 Auth policy detected: ${JSON.stringify(authPolicy)}`);
  }

  const modelKebab = toKebabCase(modelInfo.name);
  const managedMeta = { ownership: "managed" as const, generator: SCAFFOLD_GENERATOR, sourceModel: modelInfo.name };
  if (backendLanguage === "typescript") {
    const normalizedAuth = getNormalizedAuthConfig();
    if (normalizedAuth && Object.keys(normalizedAuth.schemes).some(name => name !== "default")) {
      const routerPath = path.join(process.cwd(), functionsDir, "src", "auth", "auth-router.ts");
      session.writeFile(routerPath, generateNamedAuthRouterTS(normalizedAuth), { ownership: "managed", generator: SCAFFOLD_GENERATOR });
    }
    const functionFilePath = path.join(
      process.cwd(),
      functionsDir,
      "src",
      `${modelKebab}.ts`
    );

    const code = generateCompactAzureFunctionsCRUD(modelInfo, sharedPackageName, authPolicy, authConfig?.provider);
    session.writeFile(functionFilePath, code, managedMeta);
    console.log(`✅ Created: ${functionFilePath}`);
    return;
  }

  if (backendLanguage === "csharp") {
    const normalizedAuth = getNormalizedAuthConfig();
    if (normalizedAuth && Object.keys(normalizedAuth.schemes).some(name => name !== "default")) {
      const routerPath = path.join(process.cwd(), functionsDir, "Auth", "AuthRouter.cs");
      session.writeFile(routerPath, generateNamedAuthRouterCSharp(normalizedAuth), { ownership: "managed", generator: SCAFFOLD_GENERATOR });
    }
    const crudDir = path.join(process.cwd(), functionsDir, "Crud");
    const functionFilePath = path.join(crudDir, `${modelInfo.name}CrudFunctions.cs`);

    // Remove init-generated template (singular) to avoid route conflicts
    const templatePath = path.join(crudDir, `${modelInfo.name}Function.cs`);
    if (session.fileExists(templatePath)) {
      session.deleteFile(templatePath, managedMeta);
      console.log(`🗑️  Removed template: ${templatePath}`);
    }

    session.writeFile(functionFilePath, generateCSharpAzureFunctionsCRUD(modelInfo, authPolicy), managedMeta);
    console.log(`✅ Created: ${functionFilePath}`);
    return;
  }

  const normalizedAuth = getNormalizedAuthConfig();
  if (normalizedAuth && Object.keys(normalizedAuth.schemes).some(name => name !== "default")) {
    const routerPath = path.join(process.cwd(), functionsDir, "auth", "auth_router.py");
    session.writeFile(routerPath, generateNamedAuthRouterPython(normalizedAuth), { ownership: "managed", generator: SCAFFOLD_GENERATOR });
  }

  const blueprintsDir = path.join(process.cwd(), functionsDir, "blueprints");
  const blueprintPath = path.join(blueprintsDir, `${modelKebab.replace(/-/g, "_")}.py`);

  const { blueprint, registration } = generatePythonAzureFunctionsCRUD(modelInfo, authPolicy);
  session.writeFile(blueprintPath, blueprint, managedMeta);
  updatePythonFunctionRegistrations(path.join(process.cwd(), functionsDir, "function_app.py"), registration, session);
  console.log(`✅ Created: ${blueprintPath}`);
}

export function createUIAuthOptions(policy: ModelAuthPolicy, authConfig: AuthConfig): UIAuthOptions {
  const normalized = normalizeAuthConfig(authConfig);
  const readPolicyName = typeof policy.read === 'string' ? policy.read : policy.policy;
  const writePolicyName = typeof policy.write === 'string' ? policy.write : policy.policy;
  const readNamed = readPolicyName ? normalized?.authorization.policies[readPolicyName] : undefined;
  const named = writePolicyName ? normalized?.authorization.policies[writePolicyName] : undefined;
  const writeRoles = named?.roles ?? (Array.isArray(policy.write) ? policy.write : policy.roles) ?? [];
  const externalScheme = [...(readNamed?.schemes ?? []), ...(named?.schemes ?? [])].find(name => normalized?.schemes[name]?.provider === 'external-token');
  const authScheme = readNamed?.schemes[0] ?? named?.schemes[0];
  const authenticatedFetchImport = externalScheme ? `@/lib/auth/schemes/${authSchemeSlug(externalScheme)}/authenticated-fetch` : authConfig.provider === 'external-token' ? '@/lib/auth/authenticated-fetch' : undefined;
  const authContextImport = authScheme ? `@/lib/auth/schemes/${authSchemeSlug(authScheme)}/auth-context` : '@/lib/auth/auth-context';
  return { authPolicy: policy, writeRoles, authenticatedFetchImport, authContextImport };
}

/**
 * コネクタモデル用 Azure Functions コード生成
 */
async function generateConnectorFunctionsCode(
  modelInfo: ModelInfo,
  functionsDir: string,
  sharedPackageName: string,
  backendLanguage: BackendLanguage,
  session: FileOperationSession
): Promise<void> {
  console.log("\n🔌 Generating Connector Azure Functions code...");

  const connectorConfig = modelInfo.connectorConfig!;
  const connectorDef = getConnectorDefinition(connectorConfig.connector);

  if (!connectorDef) {
    throw new Error(
      `Connector '${connectorConfig.connector}' not found in swallowkit.config.js.\n` +
      `  Please add it to the 'connectors' section of your configuration.`
    );
  }

  // Resolve auth policy (same logic as Cosmos model scaffolding)
  const authConfig = getAuthConfig();
  const authPolicy = resolveAuthPolicy(modelInfo, authConfig);
  if (authPolicy) {
    console.log(`🔐 Auth policy detected: ${JSON.stringify(authPolicy)}`);
  }

  const modelKebab = toKebabCase(modelInfo.name);
  const connectorManagedMeta = { ownership: "managed" as const, generator: SCAFFOLD_GENERATOR, sourceModel: modelInfo.name };

  if (backendLanguage === "typescript") {
    const functionFilePath = path.join(
      process.cwd(),
      functionsDir,
      "src",
      `${modelKebab}.ts`
    );

    let code: string;
    if (connectorDef.type === "rdb") {
      code = generateRdbConnectorFunctionTS(
        modelInfo, sharedPackageName,
        connectorDef as RdbConnectorConfig,
        connectorConfig as RdbModelConnectorConfig,
        authPolicy,
        authConfig?.provider
      );
    } else {
      code = generateApiConnectorFunctionTS(
        modelInfo, sharedPackageName,
        connectorDef as ApiConnectorConfig,
        connectorConfig as ApiModelConnectorConfig,
        authPolicy,
        authConfig?.provider
      );
    }

    session.writeFile(functionFilePath, code, connectorManagedMeta);
    console.log(`✅ Created: ${functionFilePath}`);
    return;
  }

  if (backendLanguage === "csharp") {
    const functionFilePath = path.join(
      process.cwd(),
      functionsDir,
      "Connectors",
      `${modelInfo.name}ConnectorFunctions.cs`
    );

    let code: string;
    if (connectorDef.type === "rdb") {
      code = generateRdbConnectorFunctionCSharp(
        modelInfo,
        connectorDef as RdbConnectorConfig,
        connectorConfig as RdbModelConnectorConfig
      );
    } else {
      code = generateApiConnectorFunctionCSharp(
        modelInfo,
        connectorDef as ApiConnectorConfig,
        connectorConfig as ApiModelConnectorConfig
      );
    }

    session.writeFile(functionFilePath, code, connectorManagedMeta);
    console.log(`✅ Created: ${functionFilePath}`);
    return;
  }

  // Python
  const blueprintsDir = path.join(process.cwd(), functionsDir, "blueprints");
  const blueprintPath = path.join(blueprintsDir, `${modelKebab.replace(/-/g, "_")}.py`);

  let result: { blueprint: string; registration: string };
  if (connectorDef.type === "rdb") {
    result = generateRdbConnectorFunctionPython(
      modelInfo,
      connectorDef as RdbConnectorConfig,
      connectorConfig as RdbModelConnectorConfig
    );
  } else {
    result = generateApiConnectorFunctionPython(
      modelInfo,
      connectorDef as ApiConnectorConfig,
      connectorConfig as ApiModelConnectorConfig
    );
  }

  session.writeFile(blueprintPath, result.blueprint, connectorManagedMeta);
  updatePythonFunctionRegistrations(path.join(process.cwd(), functionsDir, "function_app.py"), result.registration, session);
  console.log(`✅ Created: ${blueprintPath}`);
}

/**
 * コネクタモデルの scaffold 後に、生成コードが必要とする RDB/API ドライバを
 * functions ディレクトリにインストールする。
 */
async function installConnectorDriverDependencies(
  modelInfo: ModelInfo,
  functionsDir: string,
  backendLanguage: BackendLanguage,
  session: FileOperationSession
): Promise<void> {
  const connectorConfig = modelInfo.connectorConfig!;
  const connectorDef = getConnectorDefinition(connectorConfig.connector);
  if (!connectorDef || connectorDef.type !== "rdb") return;

  const rdbDef = connectorDef as RdbConnectorConfig;
  const functionsPath = path.join(process.cwd(), functionsDir);

  if (backendLanguage === "typescript") {
    const driverMap: Record<string, { deps: string[]; devDeps: string[] }> = {
      mysql:     { deps: ["mysql2"],  devDeps: [] },
      postgres:  { deps: ["pg"],      devDeps: ["@types/pg"] },
      sqlserver: { deps: ["mssql"],   devDeps: [] },
    };
    const entry = driverMap[rdbDef.provider];
    if (!entry) return;

    // package.json を読んで、既にインストール済みならスキップ
    const pkgJsonPath = path.join(functionsPath, "package.json");
    if (fs.existsSync(pkgJsonPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, "utf-8"));
      const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
      const missingDeps = entry.deps.filter(d => !allDeps[d]);
      const missingDevDeps = entry.devDeps.filter(d => !allDeps[d]);
      if (missingDeps.length === 0 && missingDevDeps.length === 0) return;
    }

    if (session.mode === "collect") {
      session.addWarning(
        `external-install: ${rdbDef.provider} driver dependencies (${[...entry.deps, ...entry.devDeps].join(", ")}) will be installed into ${functionsDir}/ on apply.`
      );
      return;
    }

    console.log(`\n📦 Installing ${rdbDef.provider} driver dependencies...`);
    const pm = detectFromProject(functionsPath);
    const cmds = getCommands(pm);

    if (entry.deps.length > 0) {
      runSpawnSyncCommand(cmds.name, [pm === "pnpm" ? "add" : "install", ...entry.deps], functionsPath);
    }
    if (entry.devDeps.length > 0) {
      runSpawnSyncCommand(cmds.name, [pm === "pnpm" ? "add" : "install", "-D", ...entry.devDeps], functionsPath);
    }
    console.log(`✅ ${rdbDef.provider} driver installed`);
    return;
  }

  if (backendLanguage === "csharp") {
    const nugetMap: Record<string, string> = {
      mysql:     "MySqlConnector",
      postgres:  "Npgsql",
      sqlserver: "Microsoft.Data.SqlClient",
    };
    const pkg = nugetMap[rdbDef.provider];
    if (!pkg) return;
    if (session.mode === "collect") {
      session.addWarning(`external-install: NuGet package ${pkg} will be added to ${functionsDir}/functions.csproj on apply.`);
      return;
    }
    console.log(`\n📦 Installing ${rdbDef.provider} NuGet package...`);
    runSpawnSyncCommand("dotnet", ["add", path.join(functionsPath, "functions.csproj"), "package", pkg], functionsPath);
    console.log(`✅ ${pkg} installed`);
    return;
  }

  // Python — requirements.txt に追記
  const pipMap: Record<string, string> = {
    mysql:     "mysql-connector-python",
    postgres:  "psycopg2-binary",
    sqlserver: "pymssql",
  };
  const pipPkg = pipMap[rdbDef.provider];
  if (!pipPkg) return;
  const reqPath = path.join(functionsPath, "requirements.txt");
  if (session.fileExists(reqPath)) {
    const existing = session.readFile(reqPath);
    if (!existing.includes(pipPkg)) {
      console.log(`\n📦 Adding ${pipPkg} to requirements.txt...`);
      session.writeFile(reqPath, `${existing}\n${pipPkg}\n`, { ownership: "extension-point", generator: SCAFFOLD_GENERATOR });
      console.log(`✅ ${pipPkg} added`);
    }
  }
}

/**
 * コネクタモデル用 BFF ルート生成（操作制限に対応）
 */
async function generateConnectorBFFRoutesFiles(
  modelInfo: ModelInfo,
  apiDir: string,
  sharedPackageName: string,
  session: FileOperationSession
): Promise<void> {
  console.log("\n🔌 Generating Connector BFF API routes...");

  const modelCamel = getModelApiRoute(modelInfo.name);
  const operations = modelInfo.connectorConfig!.operations;

  const listRoutePath = path.join(process.cwd(), apiDir, modelCamel, "route.ts");
  const detailRoutePath = path.join(process.cwd(), apiDir, modelCamel, "[id]", "route.ts");

  const routes = generateConnectorBFFRoutes(modelInfo, sharedPackageName, operations);

  const meta = { ownership: "managed" as const, generator: SCAFFOLD_GENERATOR, sourceModel: modelInfo.name };
  session.writeFile(listRoutePath, routes.listRoute, meta);
  session.writeFile(detailRoutePath, routes.detailRoute, meta);

  console.log(`✅ Created: ${listRoutePath}`);
  console.log(`✅ Created: ${detailRoutePath}`);
}

async function collectModelGraph(modelPath: string, seen = new Map<string, ModelInfo>(), selection?: { schemaName: string; modelName: string }): Promise<ModelInfo[]> {
  const resolvedPath = path.resolve(modelPath);
  const key = `${resolvedPath}#${selection?.schemaName ?? ""}`;
  if (seen.has(key)) return Array.from(seen.values());
  const modelInfo = await parseModelFile(resolvedPath, selection);
  seen.set(key, modelInfo);

  for (const ref of modelInfo.nestedSchemaRefs) {
    const nestedPath = resolveNestedModelPath(resolvedPath, ref.importPath);
    await collectModelGraph(nestedPath, seen, { schemaName: ref.schemaName, modelName: ref.modelName });
  }

  return Array.from(seen.values());
}

function resolveNestedModelPath(modelPath: string, importPath: string): string {
  let resolvedPath = path.resolve(path.dirname(modelPath), importPath);
  if (!resolvedPath.endsWith(".ts")) {
    resolvedPath += ".ts";
  }
  return resolvedPath;
}

function describeFunctionsOutputPath(functionsDir: string, backendLanguage: BackendLanguage): string {
  if (backendLanguage === "typescript") {
    return `${functionsDir}/src/`;
  }
  if (backendLanguage === "csharp") {
    return `${functionsDir}/Crud/`;
  }
  return `${functionsDir}/blueprints/`;
}

function updatePythonFunctionRegistrations(functionAppPath: string, registration: string, session: FileOperationSession): void {
  if (!session.fileExists(functionAppPath)) {
    throw new Error(`Python Functions entrypoint not found: ${functionAppPath}`);
  }

  const content = session.readFile(functionAppPath);

  // Check if import line already exists (handles init-generated layout)
  const importLine = registration.split("\n").find((l) => l.startsWith("from ") || l.startsWith("import "));
  if (importLine && content.includes(importLine)) {
    return;
  }
  if (content.includes(registration)) {
    return;
  }

  const marker = "# SwallowKit scaffold registrations";
  if (!content.includes(marker)) {
    throw new Error(`Could not find scaffold registration marker in ${functionAppPath}`);
  }

  const updated = content.replace(marker, `${registration}\n${marker}`);
  session.writeFile(functionAppPath, updated, { ownership: "extension-point", generator: SCAFFOLD_GENERATOR });
}

/**
 * Next.js BFF API Routes を生成
 */
function generateManagedBffRoutes(modelInfo: ModelInfo, apiDir: string, sharedPackageName: string, session: FileOperationSession): void {
  const name = getModelApiRoute(modelInfo.name);
  const meta = { ownership: "managed" as const, generator: SCAFFOLD_GENERATOR, sourceModel: modelInfo.name };
  session.writeFile(path.join(process.cwd(), apiDir, "src", name, "index.ts"), generateReactBffRoute(modelInfo, sharedPackageName), meta);
  session.writeFile(path.join(process.cwd(), apiDir, name, "function.json"), generateManagedFunctionConfig(`${name}/{id?}`, ["GET", "POST", "PUT", "DELETE"], name), meta);
}

async function generateBFFRoutes(
  modelInfo: any,
  apiDir: string,
  sharedPackageName: string,
  session: FileOperationSession
): Promise<void> {
  console.log("\n🔨 Generating Next.js BFF API routes...");

  const modelCamel = getModelApiRoute(modelInfo.name);

  // List route: app/api/[model]/route.ts
  const listRoutePath = path.join(
    process.cwd(),
    apiDir,
    modelCamel,
    "route.ts"
  );

  // Detail route: app/api/[model]/[id]/route.ts
  const detailRoutePath = path.join(
    process.cwd(),
    apiDir,
    modelCamel,
    "[id]",
    "route.ts"
  );

  // コードを生成
  const routes = generateCompactBFFRoutes(modelInfo, sharedPackageName);

  // ファイルに書き込み
  const meta = { ownership: "managed" as const, generator: SCAFFOLD_GENERATOR, sourceModel: modelInfo.name };
  session.writeFile(listRoutePath, routes.listRoute, meta);
  session.writeFile(detailRoutePath, routes.detailRoute, meta);

  console.log(`✅ Created: ${listRoutePath}`);
  console.log(`✅ Created: ${detailRoutePath}`);
}

/**
 * Generate Cosmos DB container Bicep file
 */
export async function generateCosmosContainer(modelInfo: any, session: FileOperationSession = new FileOperationSession("commit")): Promise<void> {
  console.log("\n🗄️  Generating Cosmos DB container migration...");

  const infraDir = path.join(process.cwd(), "infra");
  if (!session.fileExists(infraDir) && !fs.existsSync(infraDir)) {
    console.log("ℹ️  infra directory not found. Skipping Cosmos DB container generation.");
    return;
  }
  const migration = generateModelContainerMigration(modelInfo, session);
  if (migration) {
    console.log(`✅ Created migration ${migration.version}: ${migration.template}`);
  } else {
    console.log(`ℹ️  Cosmos DB container is already owned by the migration baseline. Skipping infrastructure migration.`);
  }
}

/**
 * Generate UI components (list, detail, form, create, edit pages)
 */
export async function generateUIComponents(modelInfo: ModelInfo, sharedPackageName: string, authOptions?: UIAuthOptions, session: FileOperationSession = new FileOperationSession("commit")): Promise<void> {
  console.log("\n🎨 Generating UI components...");

  const modelKebab = toKebabCase(modelInfo.name);
  const modelName = modelInfo.name;
  const cwd = process.cwd();
  const react = getFrontendFramework() === "react";

  // Create directory structure: app/[model]/
  const ui = modelUI(getFullConfig(), modelInfo.name);
  const uiPath = modelUIPath(getFullConfig(), modelInfo.name);
  const modelDir = path.join(cwd, react ? path.join("src", "pages") : "app", uiPath.slice(1));
  const componentsDir = path.join(modelDir, "_components");
  const newDir = path.join(modelDir, "new");
  const idDir = path.join(modelDir, "[id]");
  const editDir = path.join(idDir, "edit");

  // The application-owned text dictionary is optional; creating or changing it makes a plan stale.
  const messagesPath = path.join(cwd, CRUD_MESSAGES_PATH);
  session.registerInput(messagesPath);
  const text = new CrudPageText(modelInfo, session.fileExists(messagesPath));

  // Generate and write files
  const listPage = generateListPage(modelInfo, sharedPackageName, authOptions, text);
  const detailPage = generateDetailPage(modelInfo, sharedPackageName, authOptions, text);
  const formComponent = generateFormComponent(modelInfo, sharedPackageName, text);
  const newPage = generateNewPage(modelInfo, authOptions, text);
  const editPage = generateEditPage(modelInfo, sharedPackageName, authOptions, text);
  if (text.enabled) {
    if (authOptions?.authenticatedFetchImport) text.js('authenticationRequired');
    const missing = findMissingCrudMessages(session.readFile(messagesPath), modelInfo, text);
    if (missing.length > 0) {
      const warning = buildMissingCrudMessagesWarning(modelInfo.name, missing);
      session.addWarning(warning);
      console.warn(`⚠️  ${warning}`);
    }
    session.writeFile(path.join(cwd, CRUD_MESSAGES_RUNTIME_PATH), generateCrudMessagesRuntime(), { ownership: "managed", generator: SCAFFOLD_GENERATOR });
  }
  const authLayout = generateAuthLayout(modelInfo, authOptions);

  const meta = { ownership: "managed" as const, generator: SCAFFOLD_GENERATOR, sourceModel: modelInfo.name };
  const adapt = (source: string, page: 'list' | 'detail' | 'form' | 'new' | 'edit') => {
    const configured = Object.keys(ui).length ? configureUI(source, page, modelName, ui) : source;
    return react ? adaptReactPage(configured) : configured;
  };
  session.writeFile(path.join(modelDir, "page.tsx"), adapt(listPage, 'list'), meta);
  session.writeFile(path.join(idDir, "page.tsx"), adapt(detailPage, 'detail'), meta);
  session.writeFile(path.join(componentsDir, `${modelName}Form.tsx`), adapt(formComponent, 'form'), meta);
  session.writeFile(path.join(newDir, "page.tsx"), adapt(newPage, 'new'), meta);
  session.writeFile(path.join(editDir, "page.tsx"), adapt(editPage, 'edit'), meta);
  if (authLayout) {
    session.writeFile(path.join(modelDir, "layout.tsx"), authLayout, meta);
  }
  if (react) session.writeFile(path.join(modelDir, "routes.tsx"), generateReactModelRoutes(modelInfo, authOptions, uiPath), meta);

  // Remove only known model artifacts outside the new route; never walk/delete a directory.
  const prefix = react ? 'src/pages/' : 'app/';
  const currentPaths = new Set(session.operations.filter(op => op.sourceModel === modelName && op.path.startsWith(prefix)).map(op => op.path));
  const ledger = loadArtifactLedger(cwd);
  session.registerInput(path.join(cwd, '.swallowkit/artifacts.json'));
  const previous = (ledger?.artifacts ?? []).filter(record => record.generator === SCAFFOLD_GENERATOR && record.sourceModel === modelName && record.path.startsWith(prefix) && !record.path.startsWith('app/api/') && !currentPaths.has(record.path) && path.resolve(cwd, record.path).startsWith(path.resolve(cwd, prefix) + path.sep));
  // Pre-ledger projects: propose only the exact legacy CRUD files, with unknown-provenance approval.
  if (uiPath !== `/${modelKebab}`) {
    for (const suffix of ['page.tsx', '[id]/page.tsx', 'new/page.tsx', '[id]/edit/page.tsx', `_components/${modelName}Form.tsx`, 'layout.tsx', ...(react ? ['routes.tsx'] : [])]) {
      const relative = `${prefix}${modelKebab}/${suffix}`;
      if (!previous.some(record => record.path === relative) && !currentPaths.has(relative) && session.fileExists(path.join(cwd, relative))) previous.push({ path: relative } as typeof previous[number]);
    }
  }
  for (const record of previous) {
    if (!session.fileExists(path.join(cwd, record.path))) continue;
    session.addWarning(`ui-route-migration: delete ${record.path}; new UI base ${uiPath} (${path.relative(cwd, modelDir).replace(/\\/g, '/')}). Old URLs return 404; add application-owned redirects if required. Deletion conflicts require approval.`);
    session.deleteFile(path.join(cwd, record.path), meta);
  }
  // SWA uses first-match rules: insert exact root and slash-delimited descendants before broad rules.
  const normalizedAuth = getNormalizedAuthConfig();
  if (Object.keys(ui).length && normalizedAuth && Object.keys(normalizedAuth.schemes).length > 0 && Object.values(normalizedAuth.schemes).every(scheme => scheme.provider === 'swa')) {
    const swaPath = path.join(cwd, 'staticwebapp.config.json');
    if (session.fileExists(swaPath)) {
      const swa = JSON.parse(session.readFile(swaPath));
      const routes = swa.routes ?? [];
      const targets = [uiPath, `${uiPath}/*`];
      const specific = routes.filter((rule: { route: string }) => rule.route === uiPath || rule.route.startsWith(uiPath + '/'));
      const other = routes.filter((rule: { route: string }) => !specific.includes(rule));
      const inherited = routes.find((rule: { route: string; allowedRoles?: string[] }) => targets.includes(rule.route) && rule.allowedRoles)?.allowedRoles;
      // Existing application restrictions and specific child rules take precedence.
      const policy = authOptions?.authPolicy;
      const read = policy?.read ?? policy?.policy ?? policy?.roles;
      const allowedRoles = inherited ?? (Array.isArray(read) ? (read.length ? read : undefined) : typeof read === 'string' ? normalizedAuth.authorization.policies[read]?.roles : undefined) ?? ['authenticated'];
      swa.routes = [...specific.filter((rule: { route: string }) => rule.route !== `${uiPath}/*`),
        ...targets.filter(route => !specific.some((rule: { route: string }) => rule.route === route)).map(route => ({ route, allowedRoles })),
        ...specific.filter((rule: { route: string }) => rule.route === `${uiPath}/*`), ...other];
      session.writeFile(swaPath, JSON.stringify(swa, null, 2) + '\n', { ownership: 'extension-point', generator: SCAFFOLD_GENERATOR });
    }
  }

  console.log(`✅ Created: ${path.join(modelDir, "page.tsx")}`);
  console.log(`✅ Created: ${path.join(idDir, "page.tsx")}`);
  console.log(`✅ Created: ${path.join(componentsDir, `${modelName}Form.tsx`)}`);
  console.log(`✅ Created: ${path.join(newDir, "page.tsx")}`);
  console.log(`✅ Created: ${path.join(editDir, "page.tsx")}`);
  if (authLayout) {
    console.log(`✅ Created: ${path.join(modelDir, "layout.tsx")}`);
  }
}

/**
 * Update navigation menu on the homepage
 */
async function updateNavigationMenu(modelInfo: any, session: FileOperationSession): Promise<void> {
  console.log("\n📋 Updating navigation menu...");

  const cwd = process.cwd();

  // Update scaffold config
  const configPath = path.join(cwd, "lib", "scaffold-config.ts");
  
  if (!session.fileExists(configPath)) {
    console.log("⚠️  scaffold-config.ts not found. Skipping navigation menu update.");
    return;
  }

  // Read existing config
  const configContent = session.readFile(configPath);
  
  // Parse models array - extract each model entry
  const models: Array<{ name: string; path: string; label: string }> = [];
  const modelsMatch = configContent.match(/models:\s*\[([\s\S]*?)\]\s*as\s*ScaffoldModel\[\]/);
  
  if (modelsMatch) {
    const modelsArrayContent = modelsMatch[1];
    // Match each object in the array: { name: '...', path: '...', label: '...' }
    const modelPattern = /\{\s*name:\s*['"]([^'"]+)['"]\s*,\s*path:\s*['"]([^'"]+)['"]\s*,\s*label:\s*['"]([^'"]+)['"]\s*\}/g;
    let match;
    while ((match = modelPattern.exec(modelsArrayContent)) !== null) {
      models.push({
        name: match[1],
        path: match[2],
        label: match[3]
      });
    }
  }

  // Check if model already exists
  const existingModel = models.find(m => m.name === modelInfo.name);
  const uiPath = modelUIPath(getFullConfig(), modelInfo.name);
  if (existingModel && existingModel.path === uiPath) {
    console.log(`ℹ️  ${modelInfo.name} already in navigation menu`);
    return;
  }

  // Add new model
  if (existingModel) existingModel.path = uiPath;
  else models.push({ name: modelInfo.name, path: uiPath, label: modelInfo.displayName });

  // Generate new scaffold-config.ts content
  const newConfigContent = `export interface ScaffoldModel {
  name: string;
  path: string;
  label: string;
}

export const scaffoldConfig = {
  models: [
${models.map(m => `    { name: '${m.name}', path: '${m.path}', label: '${m.label}' },`).join('\n')}
  ] as ScaffoldModel[]
};
`;

  session.writeFile(configPath, newConfigContent, { ownership: "extension-point", generator: SCAFFOLD_GENERATOR });
  console.log(`✅ Added ${modelInfo.name} to navigation menu`);
}
