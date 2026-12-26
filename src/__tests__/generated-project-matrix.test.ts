/**
 * Generated project matrix.
 *
 * Builds realistic consumer skeletons (the same builders as `init`), applies authentication,
 * plans/applies scaffold through the machine interface, and then *compiles* the result:
 * - TypeScript: standalone Functions, BFF, and UI are type-checked with the project's tsconfig.
 *   Only npm packages that are not installed in this repository are replaced by `any` stubs
 *   generated from the actual imports; project modules and the shared package are real.
 * - Python: every backend file is parsed, and project-local imports must resolve to real names.
 * - C#: `dotnet build` of the standalone Functions project (when the .NET SDK is available).
 *
 * Each combination of frontend × backend × authentication × model authPolicy must either
 * be rejected before any file is written, or produce code that compiles.
 */

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as childProcess from "child_process";
import { builtinModules } from "module";
import { EventEmitter } from "events";
import * as ts from "typescript";
import { createHash } from "crypto";
import { runMachineCli } from "../machine";
import { addAuthCommand } from "../cli/commands/add-auth";
import { buildGeneratedProjectDependencies, buildGeneratedProjectDevDependencies, buildSwallowKitConfigSource, createAzureFunctionsProject, createSharedPackage } from "../cli/commands/init";
import { createReactBffProject, createReactProject } from "../core/project/react-project";
import { buildBootstrapSeedPreparationScript } from "../core/project/bootstrap";
import { CRUD_TEXT_DEFAULTS, CrudTextKey } from "../core/scaffold/ui-messages";
import { BackendLanguage, FrontendFramework } from "../types";
import { exerciseGeneratedReferenceFlow } from "./generated-reference-flow";

jest.mock("child_process", () => {
  const actual = jest.requireActual<typeof import("child_process")>("child_process");
  return { ...actual, execFile: jest.fn(), spawn: jest.fn(), spawnSync: jest.fn() };
});

/**
 * Jest caches file contents per test file, so a swallowkit.config.js rewritten by add-auth (or by
 * this test) would be re-required with stale content. The CLI runs each command in a fresh process;
 * mirror that by always evaluating the config file from disk.
 */
jest.mock("module", () => {
  const actual = jest.requireActual<typeof import("module")>("module");
  const nodeFs = jest.requireActual<typeof import("fs")>("fs");
  return {
    ...actual,
    createRequire(filename: string) {
      const base = actual.createRequire(filename);
      const fresh = ((id: string) => {
        if (!/[\\/]swallowkit\.config\.js$/.test(id)) return base(id);
        const module = { exports: {} as unknown };
        new Function("module", "exports", "require", nodeFs.readFileSync(id, "utf-8"))(module, module.exports, base);
        return module.exports;
      }) as NodeJS.Require;
      return Object.assign(fresh, { cache: {}, resolve: base.resolve });
    },
  };
});

const real = jest.requireActual<typeof import("child_process")>("child_process");
const repoRoot = process.cwd();
const PROJECT = "matrix-app";
const SHARED = `@${PROJECT}/shared`;

type Provider = "swa" | "external-token" | "custom-jwt";
interface AuthSetup {
  id: string;
  kind: "none" | "legacy" | "named";
  providers: Array<{ provider: Provider; scheme?: string }>;
  defaultPolicy?: string;
}
type PolicyId = "none" | "roles" | "rw-roles" | "named" | "rw-named" | "read-named-only" | "rw-mixed";

const AUTH_SETUPS: AuthSetup[] = [
  { id: "no-auth", kind: "none", providers: [] },
  { id: "legacy-swa", kind: "legacy", providers: [{ provider: "swa" }] },
  { id: "legacy-external-token", kind: "legacy", providers: [{ provider: "external-token" }] },
  { id: "legacy-custom-jwt", kind: "legacy", providers: [{ provider: "custom-jwt" }] },
  { id: "legacy-swa-named-default-policy", kind: "legacy", providers: [{ provider: "swa" }], defaultPolicy: "readers" },
  { id: "named-swa", kind: "named", providers: [{ provider: "swa", scheme: "admin" }] },
  { id: "named-external-token", kind: "named", providers: [{ provider: "external-token", scheme: "partner" }] },
  { id: "named-custom-jwt", kind: "named", providers: [{ provider: "custom-jwt", scheme: "staff" }] },
  {
    id: "named-swa+external-default-policy",
    kind: "named",
    providers: [{ provider: "swa", scheme: "admin" }, { provider: "external-token", scheme: "partner" }],
    defaultPolicy: "readers",
  },
];

const POLICIES: Record<PolicyId, string | null> = {
  none: null,
  roles: "{ roles: ['admin'] }",
  "rw-roles": "{ read: ['reader'], write: ['admin'] }",
  named: "{ policy: 'adminOnly' }",
  "rw-named": "{ read: 'readers', write: 'adminOnly' }",
  // Partially named policies: the unnamed operation falls back to role guards.
  "read-named-only": "{ read: 'readers' }",
  "rw-mixed": "{ read: 'readers', write: ['admin'] }",
};

interface MatrixCase {
  name: string;
  frontend: FrontendFramework;
  backend: BackendLanguage;
  auth: AuthSetup;
  policy: PolicyId;
  /** init writes swallowkit.config.js; swallowkit.config.json is also supported and takes precedence. */
  configFormat?: "js" | "json";
  customUI?: boolean;
  /** Application-owned lib/crud-messages.ts, complete or with missing entries. */
  messages?: "complete" | "partial";
}

/** The contract: either a precise prerequisite error, or a project that compiles. */
function expectedBlock(auth: AuthSetup, policy: PolicyId): string | null {
  const referencesNamedPolicy = ["named", "rw-named", "read-named-only", "rw-mixed"].includes(policy) ||
    (policy === "none" && Boolean(auth.defaultPolicy));
  // Every operation resolves to a named policy (named schemes only have the multi-scheme router).
  const fullyNamed = policy === "named" || policy === "rw-named" || (policy === "none" && auth.kind === "named");
  if (auth.kind === "none") return policy === "none" ? null : "auth-policy-without-auth";
  if (auth.kind === "named" && !fullyNamed) return "auth-policy-requires-named-policy";
  // Named policies are routed by the multi-scheme router, which only exists for named auth.schemes.
  if (auth.kind === "legacy" && referencesNamedPolicy) return "auth-named-policy-requires-named-scheme";
  return null;
}

// Frontend-specific code (UI, BFF) is independent of the backend language and vice versa,
// so the full auth × policy grid runs for TypeScript on both frontends and for C#/Python on React,
// plus a Next.js smoke case per native backend.
const CASES: MatrixCase[] = [];
for (const auth of AUTH_SETUPS) {
  for (const policy of Object.keys(POLICIES) as PolicyId[]) {
    const combos: Array<[FrontendFramework, BackendLanguage]> = [
      ["nextjs", "typescript"], ["react", "typescript"], ["react", "csharp"], ["react", "python"],
    ];
    for (const [frontend, backend] of combos) {
      CASES.push({ name: `${frontend}/${backend}/${auth.id}/${policy}`, frontend, backend, auth, policy });
    }
  }
}
const setup = (id: string) => AUTH_SETUPS.find((candidate) => candidate.id === id)!;
for (const backend of ["csharp", "python"] as const) {
  for (const auth of [setup("no-auth"), setup("legacy-swa"), setup("named-swa")]) {
    const policy: PolicyId = auth.kind === "named" ? "named" : auth.kind === "legacy" ? "roles" : "none";
    CASES.push({ name: `nextjs/${backend}/${auth.id}/${policy}`, frontend: "nextjs", backend, auth, policy });
  }
}
for (const backend of ["typescript", "csharp", "python"] as const) {
  for (const auth of [setup("legacy-swa"), setup("legacy-custom-jwt"), setup("named-swa"), setup("named-custom-jwt")]) {
    const policy: PolicyId = auth.kind === "named" ? "rw-named" : "rw-roles";
    CASES.push({ name: `react/${backend}/${auth.id}/${policy}/json-config`, frontend: "react", backend, auth, policy, configFormat: "json" });
  }
}

for (const frontend of ['nextjs', 'react'] as const) {
  for (const backend of ['typescript', 'python', 'csharp'] as const) {
    for (const auth of [setup('no-auth'), setup('legacy-external-token'), setup('named-swa')]) {
      CASES.push({ name: `${frontend}/${backend}/${auth.id}/custom-ui`, frontend, backend, auth, policy: auth.kind === 'named' ? 'named' : 'none', customUI: true });
    }
  }
}

for (const frontend of ["nextjs", "react"] as const) {
  for (const auth of [setup("no-auth"), setup("legacy-external-token"), setup("named-swa")]) {
    for (const customUI of [false, true]) {
      CASES.push({
        name: `${frontend}/typescript/${auth.id}/messages${customUI ? "+custom-ui" : ""}`,
        frontend, backend: "typescript", auth, policy: auth.kind === "named" ? "named" : "none", customUI,
        messages: customUI ? "partial" : "complete",
      });
    }
  }
}

const crudMessagesSource = (complete: boolean) => `import type { ProbeItem } from '${SHARED}';
import { defineCrudMessages } from './crud-messages-runtime';

export const crudMessages = defineCrudMessages<{ ProbeItem: ProbeItem }>({
  common: {
${(Object.keys(CRUD_TEXT_DEFAULTS) as CrudTextKey[]).filter((key) => complete || key !== "cancel").map((key) => `    ${key}: '${key === "error" ? "エラー: {message}" : `文言 ${key}`}',`).join("\n")}
  },
  models: {
    ProbeItem: {
      name: '調査項目',
      listTitle: '{name}の一覧',
      fields: {
        id: { label: 'ID' }, userId: { label: '利用者' }, title: { label: '題名', description: '一覧に出る名前', placeholder: '例: 週報', invalid: '題名を入力してください' },
        tags: { label: 'タグ' }, score: { label: '点数' }, nested: { label: '詳細' },
        createdAt: { label: '作成日時' }, updatedAt: { label: '更新日時' },
        kind: { label: '種類', options: { a: '甲'${complete ? ", b: '乙'" : ""} } },
      },
    },
  },
});
`;

const MODEL_SOURCE = `import { z } from 'zod/v4';
export const ProbeItem = z.object({
  id: z.string(),
  userId: z.string(),
  title: z.string().min(1),
  tags: z.array(z.string()),
  score: z.number().min(0).max(1),
  kind: z.enum(['a', 'b']),
  nested: z.object({ x: z.string() }).optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});
export type ProbeItem = z.infer<typeof ProbeItem>;
export const partitionKey = '/userId';
export const displayName = 'Probe';
`;

function write(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, "utf-8");
}

async function createSkeleton(root: string, frontend: FrontendFramework, backend: BackendLanguage, configFormat: "js" | "json"): Promise<void> {
  fs.mkdirSync(root, { recursive: true });
  if (frontend === "react") {
    createReactProject(root, PROJECT, "pnpm");
  } else {
    // create-next-app's manifest (SwallowKit init adds its own dependencies below).
    write(path.join(root, "package.json"), JSON.stringify({
      name: PROJECT, private: true,
      dependencies: { next: "16.0.0", react: "19.0.0", "react-dom": "19.0.0" },
      devDependencies: { typescript: "^5", "@types/node": "^20", "@types/react": "^19", "@types/react-dom": "^19", tailwindcss: "^4", "@tailwindcss/postcss": "^4" },
    }, null, 2));
    // Mirrors create-next-app plus the exclusions SwallowKit init adds.
    write(path.join(root, "tsconfig.json"), JSON.stringify({
      compilerOptions: {
        target: "ES2017", lib: ["dom", "dom.iterable", "esnext"], allowJs: true, skipLibCheck: true, strict: true,
        noEmit: true, esModuleInterop: true, module: "esnext", moduleResolution: "bundler", resolveJsonModule: true,
        isolatedModules: true, jsx: "react-jsx", incremental: false, paths: { "@/*": ["./*"] },
      },
      include: ["**/*.ts", "**/*.tsx"],
      exclude: ["node_modules", "functions", "shared"],
    }, null, 2));
    write(path.join(root, "app", "layout.tsx"), `import type { ReactNode } from 'react';
export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
`);
    write(path.join(root, "lib", "scaffold-config.ts"), `export interface ScaffoldModel { name: string; path: string; label: string; }
export const scaffoldConfig = {
  models: [] as ScaffoldModel[]
};
`);
  }
  if (configFormat === "json") {
    write(path.join(root, "swallowkit.config.json"), JSON.stringify({ frontend: { framework: frontend }, backend: { language: backend } }, null, 2));
  } else {
    write(path.join(root, "swallowkit.config.js"), buildSwallowKitConfigSource(backend, frontend));
  }
  const manifestPath = path.join(root, "package.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
  manifest.dependencies = { ...manifest.dependencies, ...buildGeneratedProjectDependencies(PROJECT, "pnpm", frontend) };
  manifest.devDependencies = { ...manifest.devDependencies, ...buildGeneratedProjectDevDependencies(frontend) };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  await createSharedPackage(root, PROJECT);
  await createAzureFunctionsProject(root, "pnpm", backend);
  if (frontend === "react") createReactBffProject(root, PROJECT, "pnpm");
  fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(root, "node_modules"), "junction");
}

async function applyAuth(root: string, auth: AuthSetup): Promise<void> {
  for (const { provider, scheme } of auth.providers) {
    await addAuthCommand({ provider, scheme, allowedProviders: provider === "swa" ? ["github"] : undefined });
  }
  if (auth.kind === "none") return;
  const schemes = auth.kind === "legacy" ? ["default"] : auth.providers.map((entry) => entry.scheme!);
  const policies = {
    adminOnly: { schemes: schemes.slice(0, 1), roles: ["admin"] },
    readers: { schemes, roles: ["reader"] },
  };
  const jsonPath = path.join(root, "swallowkit.config.json");
  if (fs.existsSync(jsonPath)) {
    const config = JSON.parse(fs.readFileSync(jsonPath, "utf-8"));
    if (!config.auth) throw new Error("add-auth did not record auth in swallowkit.config.json");
    config.auth.authorization = {
      ...config.auth.authorization,
      ...(auth.defaultPolicy ? { defaultPolicy: auth.defaultPolicy } : {}),
      policies: { ...config.auth.authorization?.policies, ...policies },
    };
    fs.writeFileSync(jsonPath, JSON.stringify(config, null, 2));
    return;
  }
  // Named policies are hand-edited after apply auth; append the equivalent edit to the JS config.
  fs.appendFileSync(path.join(root, "swallowkit.config.js"), `
module.exports.auth.authorization = {
  ...module.exports.auth.authorization,
  ${auth.defaultPolicy ? `defaultPolicy: ${JSON.stringify(auth.defaultPolicy)},` : ""}
  policies: { ...(module.exports.auth.authorization || {}).policies, ...${JSON.stringify(policies)} },
};
`);
}

function mockNativeToolchainValidation(): void {
  // Only toolchain *validation* shells out; generation is in-process and stays real.
  (childProcess.spawnSync as unknown as ReturnType<typeof jest.fn>).mockReturnValue({ status: 0, stdout: "", stderr: "" });
  (childProcess.spawn as unknown as ReturnType<typeof jest.fn>).mockImplementation(() => {
    const child = new EventEmitter() as childProcess.ChildProcess;
    process.nextTick(() => child.emit("close", 0));
    return child;
  });
  (childProcess.execFile as unknown as ReturnType<typeof jest.fn>).mockImplementation(
    (_c: string, _a: string[], _o: object, callback: (e: Error | null, out: string, err: string) => void) =>
      process.nextTick(() => callback(null, "", ""))
  );
}

async function runMachine(argv: string[]): Promise<any> {
  const writes: string[] = [];
  const originalWrite = process.stdout.write.bind(process.stdout);
  const originalExitCode = process.exitCode;
  (process.stdout.write as unknown) = (chunk: string | Uint8Array) => {
    writes.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf-8"));
    return true;
  };
  try {
    await runMachineCli(["node", "swallowkit", "machine", ...argv]);
    return JSON.parse(writes.join(""));
  } finally {
    process.stdout.write = originalWrite;
    process.exitCode = originalExitCode;
  }
}

function snapshotTree(root: string): Map<string, string> {
  const files = new Map<string, string>();
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === ".swallowkit") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else files.set(path.relative(root, full), fs.readFileSync(full, "utf-8"));
    }
  };
  walk(root);
  return files;
}

// ---------------------------------------------------------------------------------------------
// Toolchains: CI sets SWALLOWKIT_REQUIRE_TOOLCHAINS=1 so a missing Python/.NET fails instead of skipping.
// Locally, SWALLOWKIT_TEST_SKIP_DOTNET=1 skips the slower dotnet builds.
// ---------------------------------------------------------------------------------------------

const REQUIRE_TOOLCHAINS = process.env.SWALLOWKIT_REQUIRE_TOOLCHAINS === "1";

type TestFn = (title: string, fn: () => void | Promise<void>, timeout?: number) => void;

function toolchainGate(available: boolean, name: string, optOut = false): TestFn {
  if (available && !optOut) return (title, fn, timeout) => it(title, fn, timeout);
  if (REQUIRE_TOOLCHAINS && !optOut) {
    return (title) => it(title, () => { throw new Error(`${name} is required (SWALLOWKIT_REQUIRE_TOOLCHAINS=1) but was not found`); });
  }
  return (title, fn, timeout) => it.skip(title, fn, timeout);
}

// ---------------------------------------------------------------------------------------------
// TypeScript checking
// ---------------------------------------------------------------------------------------------

const sourceFileCache = new Map<string, ts.SourceFile | undefined>();
let previousProgram: ts.Program | undefined;

function createCachingHost(options: ts.CompilerOptions): ts.CompilerHost {
  const host = ts.createCompilerHost(options, true);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (fileName, languageVersionOrOptions, onError, shouldCreate) => {
    const shareable = fileName.includes(`${path.sep}node_modules${path.sep}`) || fileName.includes("/node_modules/") ||
      path.dirname(fileName) === path.dirname(ts.getDefaultLibFilePath(options));
    if (!shareable) return getSourceFile(fileName, languageVersionOrOptions, onError, shouldCreate);
    const version = typeof languageVersionOrOptions === "object"
      ? `${languageVersionOrOptions.languageVersion}:${languageVersionOrOptions.impliedNodeFormat}`
      : String(languageVersionOrOptions);
    // Resolve through the symlink so every case shares the same cached declaration files.
    const key = `${fs.existsSync(fileName) ? fs.realpathSync(fileName) : fileName}|${version}`;
    if (!sourceFileCache.has(key)) sourceFileCache.set(key, getSourceFile(fileName, languageVersionOrOptions, onError, shouldCreate));
    return sourceFileCache.get(key);
  };
  return host;
}

/** Declare `any`-typed stubs for exactly the bindings imported from packages that are not installed here. */
function buildMissingPackageStubs(files: string[], options: ts.CompilerOptions): string {
  const modules = new Map<string, { names: Set<string>; hasDefault: boolean }>();
  const needsStub = (specifier: string, file: string) => {
    const local = specifier.startsWith(".") || specifier.startsWith("@/") || specifier === SHARED || specifier.startsWith(`${SHARED}/`);
    if (local) return false;
    const resolved = ts.resolveModuleName(specifier, file, options, ts.sys).resolvedModule;
    // Untyped JavaScript packages (TS7016) are stubbed like missing ones.
    return !resolved || ![".ts", ".tsx", ".d.ts", ".mts", ".cts", ".d.mts", ".d.cts"].includes(resolved.extension);
  };
  const entryFor = (specifier: string) => {
    const entry = modules.get(specifier) ?? { names: new Set<string>(), hasDefault: false };
    modules.set(specifier, entry);
    return entry;
  };
  for (const file of files) {
    const source = ts.createSourceFile(file, fs.readFileSync(file, "utf-8"), ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node) => {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        const specifier = node.moduleSpecifier.text;
        if (needsStub(specifier, file)) {
          const entry = entryFor(specifier);
          if (ts.isImportDeclaration(node)) {
            const clause = node.importClause;
            if (clause?.name) entry.hasDefault = true;
            if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
              for (const element of clause.namedBindings.elements) entry.names.add((element.propertyName ?? element.name).text);
            }
          } else if (node.exportClause && ts.isNamedExports(node.exportClause)) {
            for (const element of node.exportClause.elements) entry.names.add((element.propertyName ?? element.name).text);
          }
        }
      } else if (ts.isCallExpression(node) && node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0]) &&
          (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
        // `const { A } = await import('pkg')` / `require('pkg')`
        const specifier = node.arguments[0].text;
        if (needsStub(specifier, file)) {
          const entry = entryFor(specifier);
          entry.hasDefault = true;
          let parent: ts.Node = node.parent;
          while (parent && (ts.isAwaitExpression(parent) || ts.isParenthesizedExpression(parent))) parent = parent.parent;
          if (parent && ts.isVariableDeclaration(parent) && ts.isObjectBindingPattern(parent.name)) {
            for (const element of parent.name.elements) {
              const name = element.propertyName ?? element.name;
              if (ts.isIdentifier(name)) entry.names.add(name.text);
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return [...modules].map(([name, { names, hasDefault }]) => [
    `declare module ${JSON.stringify(name)} {`,
    ...[...names].filter((n) => n !== "default").map((n) => `  export const ${n}: any;\n  export type ${n}<A = any, B = any, C = any> = any;`),
    hasDefault || names.has("default") ? "  const value: any;\n  export default value;" : "",
    "}",
  ].join("\n")).join("\n");
}

function listSources(dir: string, pattern = /\.(ts|tsx)$/): string[] {
  if (!fs.existsSync(dir)) return [];
  if (fs.statSync(dir).isFile()) return pattern.test(dir) ? [dir] : [];
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && pattern.test(entry.name) && !/[\\/](node_modules|dist)([\\/]|$)/.test(entry.parentPath))
    .map((entry) => path.join(entry.parentPath, entry.name));
}

const NODE_BUILTINS = new Set(builtinModules);

/** npm packages imported by generated code that the generated project does not declare (would fail after a clean install). */
function undeclaredPackages(sourceRoots: string[], packageJsons: string[], extraAllowed: string[] = []): string[] {
  const declared = new Set(extraAllowed);
  for (const file of packageJsons) {
    if (!fs.existsSync(file)) continue;
    const pkg = JSON.parse(fs.readFileSync(file, "utf-8"));
    for (const field of ["dependencies", "devDependencies", "peerDependencies"]) Object.keys(pkg[field] ?? {}).forEach((name) => declared.add(name));
  }
  const missing = new Set<string>();
  for (const file of sourceRoots.flatMap((root) => listSources(root))) {
    const source = ts.createSourceFile(file, fs.readFileSync(file, "utf-8"), ts.ScriptTarget.Latest, true);
    const check = (specifier: string) => {
      if (specifier.startsWith(".") || specifier.startsWith("@/") || specifier.startsWith("node:") || NODE_BUILTINS.has(specifier.split("/")[0])) return;
      const parts = specifier.split("/");
      const name = specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
      if (!declared.has(name)) missing.add(`${path.basename(file)} imports '${name}'`);
    };
    const visit = (node: ts.Node) => {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) &&
          !(ts.isImportDeclaration(node) && node.importClause?.isTypeOnly)) check(node.moduleSpecifier.text);
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
        check(node.arguments[0].text);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return [...missing].sort();
}

function typecheck(tsconfigPath: string, sharedIndex: string, packageOverrides: Record<string, string> = {}): string[] {
  const parsed = ts.getParsedCommandLineOfConfigFile(tsconfigPath, { noEmit: true }, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (diagnostic) => { throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")); },
  })!;
  const options: ts.CompilerOptions = {
    ...parsed.options,
    noEmit: true,
    incremental: false,
    // Workspace installs link the shared package to its built dist/ (outside rootDir); type-check its source instead.
    rootDir: undefined,
    paths: {
      ...parsed.options.paths,
      [SHARED]: [sharedIndex],
      [`${SHARED}/*`]: [path.join(path.dirname(sharedIndex), "*")],
      ...Object.fromEntries(Object.entries(packageOverrides).map(([name, target]) => [name, [target]])),
    },
    pathsBasePath: path.dirname(tsconfigPath),
  };
  const rootNames = parsed.fileNames.filter((file) => !/[\\/](node_modules|dist)[\\/]/.test(file));
  const stubFile = path.join(path.dirname(tsconfigPath), "__matrix_missing_packages__.d.ts");
  fs.writeFileSync(stubFile, buildMissingPackageStubs(rootNames, options));
  const program = ts.createProgram({ rootNames: [...rootNames, stubFile], options, host: createCachingHost(options), oldProgram: previousProgram });
  previousProgram = program;
  const diagnostics = ts.getPreEmitDiagnostics(program);
  fs.rmSync(stubFile);
  return diagnostics.map((diagnostic) => {
    const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
    if (!diagnostic.file) return `TS${diagnostic.code}: ${message}`;
    const { line, character } = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start ?? 0);
    return `${path.relative(path.dirname(tsconfigPath), diagnostic.file.fileName)}(${line + 1},${character + 1}): TS${diagnostic.code}: ${message}`;
  });
}

// ---------------------------------------------------------------------------------------------
// Python checking
// ---------------------------------------------------------------------------------------------

const PYTHON = ["python3", "python"].find((command) => {
  const probe = real.spawnSync(command, ["-c", "import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)"], { encoding: "utf-8" });
  return probe.status === 0;
});

const PYTHON_CHECKER = String.raw`
import ast, json, os, sys
root = sys.argv[1]
errors = []
modules = {}
for base, dirs, files in os.walk(root):
    dirs[:] = [d for d in dirs if d not in (".venv", ".codegen-venv", "__pycache__", "node_modules")]
    for name in files:
        if name.endswith(".py"):
            full = os.path.join(base, name)
            rel = os.path.relpath(full, root)
            parts = rel[:-3].split(os.sep)
            if parts[-1] == "__init__":
                parts = parts[:-1]
            try:
                with open(full, encoding="utf-8") as handle:
                    modules[".".join(parts)] = (rel, ast.parse(handle.read(), rel))
            except SyntaxError as exc:
                errors.append(f"{rel}:{exc.lineno}: {exc.__class__.__name__}: {exc.msg}")

def defined(tree):
    names = set()
    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            names.add(node.name)
        elif isinstance(node, (ast.Assign, ast.AnnAssign)):
            for target in (node.targets if isinstance(node, ast.Assign) else [node.target]):
                for sub in ast.walk(target):
                    if isinstance(sub, ast.Name):
                        names.add(sub.id)
        elif isinstance(node, (ast.Import, ast.ImportFrom)):
            for alias in node.names:
                names.add((alias.asname or alias.name).split(".")[0])
    return names

local_roots = {name.split(".")[0] for name in modules}
external = set()
for module, (rel, tree) in modules.items():
    for node in ast.walk(tree):
        names = []
        if isinstance(node, ast.Import):
            names = [alias.name for alias in node.names]
        elif isinstance(node, ast.ImportFrom) and not node.level and node.module:
            names = [node.module]
        for name in names:
            top = name.split(".")[0]
            if top not in local_roots and top not in sys.stdlib_module_names and top != "__future__":
                external.add(".".join(name.split(".")[:2]) if top == "azure" else top)
    package = module.split(".") if rel.endswith("__init__.py") else module.split(".")[:-1]
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom):
            if node.level:
                target = ".".join(package[: len(package) - node.level + 1] + ([node.module] if node.module else []))
            else:
                target = node.module or ""
            if target.split(".")[0] not in local_roots:
                continue
            if target not in modules:
                errors.append(f"{rel}:{node.lineno}: missing module '{target}'")
                continue
            names = defined(modules[target][1])
            for alias in node.names:
                if alias.name != "*" and alias.name not in names and f"{target}.{alias.name}" not in modules:
                    errors.append(f"{rel}:{node.lineno}: '{target}' has no name '{alias.name}'")
        elif isinstance(node, ast.Import):
            for alias in node.names:
                if alias.name.split(".")[0] in local_roots and alias.name not in modules:
                    errors.append(f"{rel}:{node.lineno}: missing module '{alias.name}'")
print(json.dumps({"errors": errors, "external": sorted(external)}))
`;

/** Import name -> distribution that provides it (only names generated code uses). */
const PYTHON_DISTRIBUTIONS: Record<string, string> = {
  "azure.functions": "azure-functions",
  "azure.cosmos": "azure-cosmos",
  "azure.identity": "azure-identity",
  jwt: "PyJWT",
  bcrypt: "bcrypt",
  mysql: "mysql-connector-python",
  psycopg2: "psycopg2-binary",
  pymssql: "pymssql",
  pydantic: "pydantic",
  // A required dependency of pydantic v2, so declaring pydantic installs it.
  typing_extensions: "pydantic",
  requests: "requests",
  httpx: "httpx",
  yaml: "PyYAML",
};

function checkPython(functionsRoot: string): string[] {
  const result = real.spawnSync(PYTHON!, ["-c", PYTHON_CHECKER, functionsRoot], { encoding: "utf-8" });
  if (result.status !== 0) throw new Error(`Python checker failed: ${result.stderr}`);
  const { errors, external } = JSON.parse(result.stdout) as { errors: string[]; external: string[] };
  const requirementsPath = path.join(functionsRoot, "requirements.txt");
  const requirements = new Set((fs.existsSync(requirementsPath) ? fs.readFileSync(requirementsPath, "utf-8") : "")
    .split(/\r?\n/).map((line) => line.trim().split(/[<>=!~;[ ]/)[0].toLowerCase()).filter(Boolean));
  for (const name of external) {
    const distribution = PYTHON_DISTRIBUTIONS[name];
    if (!distribution) errors.push(`imports '${name}', which has no known distribution mapping (add it to PYTHON_DISTRIBUTIONS)`);
    else if (!requirements.has(distribution.toLowerCase())) errors.push(`imports '${name}' but requirements.txt does not declare ${distribution}`);
  }
  return errors;
}

// ---------------------------------------------------------------------------------------------
// C# checking
// ---------------------------------------------------------------------------------------------

const DOTNET = real.spawnSync("dotnet", ["--version"], { encoding: "utf-8" }).status === 0;

function dotnetBuild(functionsRoot: string): Promise<string[]> {
  return new Promise((resolve) => {
    const child = real.spawn("dotnet", ["build", "--nologo", "-v", "q", "-clp:NoSummary", "-p:TreatWarningsAsErrors=false"], {
      cwd: functionsRoot,
      env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_NOLOGO: "1", MSBUILDDISABLENODEREUSE: "1" },
    });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    child.on("close", (code) => {
      const errors = [...new Set(output.split(/\r?\n/).filter((line) => /error [A-Z]+\d+/.test(line))
        .map((line) => line.replace(functionsRoot + path.sep, "").replace(/\s*\[[^\]]+\.csproj\]\s*$/, "").trim()))];
      resolve(code === 0 ? [] : errors.length > 0 ? errors : [output.slice(-4000)]);
    });
  });
}

async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]);
    }
  }));
  return results;
}

// ---------------------------------------------------------------------------------------------
// Matrix
// ---------------------------------------------------------------------------------------------

interface CaseResult {
  root: string;
  planStatus?: string;
  errorCode?: string;
  errorMessage?: string;
  applyOk?: boolean;
  replanChanges?: string[];
  unchanged?: boolean;
  setupError?: string;
  messageWarnings?: string[];
}

describe("generated project matrix", () => {
  const originalCwd = process.cwd();
  const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), "swallowkit-matrix-"));
  const results = new Map<string, CaseResult>();

  beforeAll(async () => {
    const quiet = [jest.spyOn(console, "log"), jest.spyOn(console, "warn"), jest.spyOn(console, "info")]
      .map((spy) => spy.mockImplementation(() => undefined));
    try {
      for (const [index, testCase] of CASES.entries()) {
        const root = path.join(workRoot, String(index), PROJECT);
        const result: CaseResult = { root };
        results.set(testCase.name, result);
        try {
          await createSkeleton(root, testCase.frontend, testCase.backend, testCase.configFormat ?? "js");
          process.chdir(root);
          mockNativeToolchainValidation();
          await applyAuth(root, testCase.auth);
          if (testCase.customUI) {
            const configPath = path.join(root, 'swallowkit.config.js');
            fs.appendFileSync(configPath, "\nmodule.exports.ui = { models: { ProbeItem: { basePath: '/owner/probes', classNames: { input: 'app-input', heading: 'app-heading' }, navigation: { listBack: '/owner', editCancel: '/owner/probes/{id}', editSuccess: '/owner/probes/{id}' } } } };\n");
          }
          const policy = POLICIES[testCase.policy];
          write(path.join(root, "shared", "models", "probe-item.ts"), `${MODEL_SOURCE}${policy ? `export const authPolicy = ${policy};\n` : ""}`);
          if (testCase.messages) write(path.join(root, "lib", "crud-messages.ts"), crudMessagesSource(testCase.messages === "complete"));
          const before = snapshotTree(root);
          const plan = await runMachine(["plan", "scaffold", "probe-item", "--skip-infra"]);
          result.messageWarnings = plan.data?.warnings?.filter((warning: string) => warning.startsWith("ui-messages-missing"));
          result.planStatus = plan.status;
          if (!plan.ok) {
            result.errorCode = plan.error.code;
            result.errorMessage = plan.error.message;
            const after = snapshotTree(root);
            result.unchanged = after.size === before.size && [...before].every(([file, content]) => after.get(file) === content);
            continue;
          }
          const apply = await runMachine(["apply", "scaffold", "--plan", plan.data.planId]);
          result.applyOk = apply.ok;
          if (!apply.ok) result.errorMessage = `${apply.error.code}: ${apply.error.message}`;
          else {
            const replan = await runMachine(["plan", "scaffold", "probe-item", "--skip-infra"]);
            result.replanChanges = replan.ok
              ? replan.data.operations.filter((op: { action: string }) => op.action !== "skip").map((op: { path: string; action: string }) => `${op.action} ${op.path}`)
              : [`${replan.error.code}: ${replan.error.message}`];
          }
        } catch (error) {
          result.setupError = error instanceof Error ? error.stack ?? error.message : String(error);
        } finally {
          process.chdir(originalCwd);
        }
      }
    } finally {
      quiet.forEach((spy) => spy.mockRestore());
    }
  }, 10 * 60 * 1000);

  afterAll(() => {
    process.chdir(originalCwd);
    if (!process.env.SWALLOWKIT_KEEP_MATRIX) fs.rmSync(workRoot, { recursive: true, force: true });
  });

  it.each(CASES.filter((testCase) => testCase.messages))("$name reports only missing text and never writes the dictionary", ({ name, messages }) => {
    const { root, messageWarnings } = results.get(name)!;
    if (messages === "complete") expect(messageWarnings).toEqual([]);
    else expect(messageWarnings).toEqual([expect.stringMatching(/^ui-messages-missing: lib\/crud-messages\.ts has no text for ProbeItem: cancel, fields\.kind\.options\.b\. /)]);
    expect(fs.readFileSync(path.join(root, "lib", "crud-messages.ts"), "utf8")).toBe(crudMessagesSource(messages === "complete"));
  });

  it("type-checks dictionary entries against the shared model", async () => {
    const { root } = results.get("nextjs/typescript/no-auth/messages")!;
    const file = path.join(root, "lib", "crud-messages.ts");
    const source = fs.readFileSync(file, "utf8");
    try {
      for (const [entry, wrong, reported] of [["userId: {", "userID: {", "userID"], ["b: '乙'", "c: '乙'", "'c'"]]) {
        fs.writeFileSync(file, source.replace(entry, wrong));
        const errors = typecheck(path.join(root, "tsconfig.json"), path.join(root, "shared", "index.ts"));
        expect(errors).toEqual([expect.stringContaining(reported)]);
      }
    } finally {
      fs.writeFileSync(file, source);
    }
  }, 60_000);

  it.each(["typescript", "csharp", "python"] as const)("blocks scaffold for an opted-out %s model before any write", async (backend) => {
    const root = path.join(workRoot, `scaffold-opt-out-${backend}`, PROJECT);
    await createSkeleton(root, "nextjs", backend, "js");
    const previousCwd = process.cwd();
    try {
      process.chdir(root);
      write(path.join(root, "shared", "models", "probe-item.ts"), `${MODEL_SOURCE}export const scaffold = false;\n`);
      const before = snapshotTree(root);
      const response = await runMachine(["plan", "scaffold", "probe-item", "--skip-infra"]);
      expect(response).toMatchObject({ ok: false, status: "blocked", error: { code: "model-scaffold-disabled" } });
      expect(snapshotTree(root)).toEqual(before);
    } finally {
      process.chdir(previousCwd);
    }
  });

  it("blocks a Zod record model before writing generated consumer artifacts", async () => {
    const root = path.join(workRoot, "unsupported-record", PROJECT);
    await createSkeleton(root, "react", "csharp", "js");
    const previousCwd = process.cwd();
    try {
      process.chdir(root);
      write(path.join(root, "shared", "models", "learning-profile.ts"), `import { z } from 'zod/v4';
export const TopicMastery = z.object({ topicId: z.string(), score: z.number() });
export const LearningProfile = z.object({
  id: z.string(),
  userId: z.string(),
  masteryByTopic: z.record(z.string(), TopicMastery),
});
export type LearningProfile = z.infer<typeof LearningProfile>;
export const partitionKey = '/userId';
`);
      const before = snapshotTree(root);
      const ledgerPath = path.join(root, ".swallowkit", "artifacts.json");
      const ledgerBefore = fs.readFileSync(ledgerPath, "utf8");
      const response = await runMachine(["plan", "scaffold", "learning-profile"]);
      const after = snapshotTree(root);

      expect(response.status).toBe("blocked");
      expect(response.error.details).toMatchObject({
        filePath: expect.stringContaining("learning-profile.ts"),
        schemaName: "LearningProfile",
        field: "masteryByTopic",
        reason: "ZodRecord",
      });
      expect(after).toEqual(before);
      expect(fs.readFileSync(ledgerPath, "utf8")).toBe(ledgerBefore);
      const ledger = JSON.parse(ledgerBefore);
      expect(ledger.artifacts).toEqual([expect.objectContaining({
        path: "bff/src/lib/call-function.ts", ownership: "managed", generator: "init",
      })]);
    } finally {
      process.chdir(previousCwd);
    }
  });

  it("compiles React and C# output for arrays of a separately exported embedded helper schema", async () => {
    const root = path.join(workRoot, "embedded-helper-array", PROJECT);
    await createSkeleton(root, "react", "csharp", "js");
    const previousCwd = process.cwd();
    try {
      process.chdir(root);
      mockNativeToolchainValidation();
      write(path.join(root, "shared", "models", "topic-mastery.ts"), `import { z } from 'zod/v4';
export const TopicMastery = z.object({ topicId: z.string(), score: z.number() });
export type TopicMastery = z.infer<typeof TopicMastery>;
`);
      write(path.join(root, "shared", "models", "learning-profile.ts"), `import { z } from 'zod/v4';
import { TopicMastery } from './topic-mastery';
export const LearningProfile = z.object({
  id: z.string(),
  mastery: z.array(TopicMastery),
});
export type LearningProfile = z.infer<typeof LearningProfile>;
`);
      const plan = await runMachine(["plan", "scaffold", "learning-profile", "--skip-infra"]);
      expect(plan.status).toBe("complete");
      const apply = await runMachine(["apply", "scaffold", "--plan", plan.data.planId]);
      expect(apply.status).toBe("complete");

      const sharedIndex = path.join(root, "shared", "index.ts");
      const errors = [
        ...typecheck(path.join(root, "tsconfig.json"), sharedIndex),
        ...typecheck(path.join(root, "bff", "tsconfig.json"), sharedIndex, {
          "@azure/functions": path.join(repoRoot, "node_modules", "azure-functions-v3"),
        }),
      ];
      expect(errors).toEqual([]);
      if (DOTNET && process.env.SWALLOWKIT_TEST_SKIP_DOTNET !== "1") {
        expect(await dotnetBuild(path.join(root, "functions"))).toEqual([]);
      } else if (REQUIRE_TOOLCHAINS && process.env.SWALLOWKIT_TEST_SKIP_DOTNET !== "1") {
        throw new Error(".NET SDK is required (SWALLOWKIT_REQUIRE_TOOLCHAINS=1) but was not found");
      }
    } finally {
      process.chdir(previousCwd);
    }
  }, 60_000);

  const validateBootstrapFunction = async (backend: BackendLanguage, force = false) => {
    const root = path.join(workRoot, `bootstrap-${backend}-${force}`, PROJECT);
    await createSkeleton(root, "react", backend, "js");
    const sharedModel = path.join(root, "shared", "models", "probe-item.ts");
    write(sharedModel, MODEL_SOURCE);
    const compileShared = real.spawnSync(process.execPath, [
      path.join(repoRoot, "node_modules", "typescript", "bin", "tsc"),
      "-p",
      path.join(root, "shared", "tsconfig.json"),
    ], { cwd: root, encoding: "utf-8" });
    expect(compileShared.status).toBe(0);

    const seedDirectory = path.join(root, "dev-seeds", "bootstrap-check");
    write(path.join(seedDirectory, "probe-item.json"), JSON.stringify([{
      id: "seed-1",
      userId: "user-1",
      title: "seed item",
      tags: ["bootstrap"],
      score: 0.5,
      kind: "a",
    }]));
    const scriptPath = path.join(root, ".github", "scripts", "prepare-cosmos-bootstrap.mjs");
    write(scriptPath, buildBootstrapSeedPreparationScript(backend));
    const prepared = real.spawnSync(process.execPath, [scriptPath, "bootstrap-check"], {
      cwd: root,
      env: {
        ...process.env,
        BOOTSTRAP_TOKEN_HASH: createHash("sha256").update("matrix-bootstrap-token").digest("hex"),
        BOOTSTRAP_FORCE: String(force),
        BOOTSTRAP_EXPIRES_AT: String(Math.floor(Date.now() / 1000) + 900),
      },
      encoding: "utf-8",
    });
    expect(prepared.status).toBe(0);

    const functionsRoot = path.join(root, "functions");
    if (backend === "python") {
      expect(checkPython(functionsRoot)).toEqual([]);
    } else if (backend === "csharp") {
      expect(await dotnetBuild(functionsRoot)).toEqual([]);
      if (force) {
        const projectName = fs.readdirSync(functionsRoot).find((file) => file.endsWith(".csproj"))!;
        const framework = fs.readFileSync(path.join(functionsRoot, projectName), "utf8")
          .match(/<TargetFramework>([^<]+)<\/TargetFramework>/)![1];
        const probeRoot = path.join(root, "diagnostic-probe");
        write(path.join(probeRoot, "Probe.csproj"),
          `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>${framework}</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup><ItemGroup><ProjectReference Include="../functions/${projectName}" /></ItemGroup></Project>`);
        write(path.join(probeRoot, "Program.cs"), `
using System.Net;
using System.Reflection;
using System.Text.Json;
using Microsoft.Azure.Cosmos;
using SwallowKit.Functions;
var describe = typeof(BootstrapSeedFunction).GetMethod("BuildFailureDetails", BindingFlags.NonPublic | BindingFlags.Static)!;
var errors = new Exception[] {
    new CosmosException("PRIVATE-COSMOS-MESSAGE", HttpStatusCode.TooManyRequests, 1002, "activity-test", 1),
    new InvalidOperationException("PRIVATE-CONNECTION-STRING", new TimeoutException("PRIVATE-ENDPOINT")),
};
Console.WriteLine(JsonSerializer.Serialize(errors.Select(error => describe.Invoke(null, new object[] { error }))));
`);
        const probe = real.spawnSync("dotnet", ["run", "--project", path.join(probeRoot, "Probe.csproj"), "--verbosity", "quiet"], {
          cwd: root, encoding: "utf8", timeout: 120_000,
          env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: "1", MSBUILDDISABLENODEREUSE: "1" },
        });
        expect({ status: probe.status, error: probe.stderr }).toEqual({ status: 0, error: "" });
        const output = probe.stdout.trim().split(/\r?\n/).pop()!;
        expect(output).not.toContain("PRIVATE-");
        expect(JSON.parse(output)).toEqual([
          expect.objectContaining({
            exceptionType: "CosmosException", cosmosStatusCode: 429,
            cosmosSubStatusCode: 1002, activityId: "activity-test",
          }),
          expect.objectContaining({
            exceptionType: "InvalidOperationException", innerExceptionType: "TimeoutException",
            cosmosStatusCode: null,
          }),
        ]);
      }
    } else {
      expect(typecheck(
        path.join(functionsRoot, "tsconfig.json"),
        path.join(root, "shared", "index.ts"),
      )).toEqual([]);
      const source = fs.readFileSync(path.join(functionsRoot, "src", "bootstrap-seed.ts"), "utf8");
      const compiled = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      }).outputText;
      const register = jest.fn();
      const cosmos = jest.fn<() => unknown>(() => { throw new Error("Readiness must not access Cosmos DB"); });
      const credential = jest.fn(() => { throw new Error("Readiness must not request Azure credentials"); });
      const load = (id: string) => {
        if (id === "@azure/functions") return { app: { http: register } };
        if (id === "@azure/cosmos") return { CosmosClient: cosmos };
        if (id === "@azure/identity") return { DefaultAzureCredential: credential };
        if (id === "node:crypto") return { createHash, timingSafeEqual: jest.requireActual<typeof import("crypto")>("crypto").timingSafeEqual };
        throw new Error(`Unexpected generated import: ${id}`);
      };
      new Function("require", "exports", compiled)(load, {});
      const options = register.mock.calls[0][1] as {
        methods: string[];
        handler: (request: { method: string; headers: Map<string, string> }, context: object) => Promise<unknown>;
      };
      expect(options.methods).toEqual(["GET", "POST"]);
      expect(await options.handler({
        method: "GET", headers: new Map([["authorization", "Bearer matrix-bootstrap-token"]]),
      }, {})).toEqual({ status: 200, jsonBody: { ready: true } });
      expect(await options.handler({
        method: "GET", headers: new Map([["authorization", "Bearer incorrect-token"]]),
      }, {})).toEqual({ status: 401, jsonBody: { errorCategory: "authentication" } });
      expect(cosmos).not.toHaveBeenCalled();
      expect(credential).not.toHaveBeenCalled();
      if (force) {
        const upsert = jest.fn(async () => ({}));
        const dispose = jest.fn();
        cosmos.mockImplementation(() => ({
          database: () => ({ container: () => ({ items: { upsert } }) }),
          dispose,
        }));
        const previousEndpoint = process.env.CosmosDBConnection__accountEndpoint;
        const previousConnection = process.env.CosmosDBConnection;
        delete process.env.CosmosDBConnection__accountEndpoint;
        process.env.CosmosDBConnection = "matrix-only";
        try {
          expect(await options.handler({
            method: "POST", headers: new Map([["authorization", "Bearer matrix-bootstrap-token"]]),
          }, {})).toEqual({
            status: 200, jsonBody: { created: 0, upserted: 1, skipped: 0, conflicts: 0, failed: 0 },
          });
          expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ id: "seed-1" }));
          expect(dispose).toHaveBeenCalled();
        } finally {
          if (previousEndpoint === undefined) delete process.env.CosmosDBConnection__accountEndpoint;
          else process.env.CosmosDBConnection__accountEndpoint = previousEndpoint;
          if (previousConnection === undefined) delete process.env.CosmosDBConnection;
          else process.env.CosmosDBConnection = previousConnection;
        }
      }
    }
  };

  it("type-checks the generated TypeScript bootstrap endpoint", async () => {
    await validateBootstrapFunction("typescript");
  }, 5 * 60 * 1000);
  it("executes forced bootstrap upserts without requiring read or delete operations", async () => {
    await validateBootstrapFunction("typescript", true);
  }, 5 * 60 * 1000);

  toolchainGate(Boolean(PYTHON), "Python >= 3.10")(
    "validates the generated Python bootstrap endpoint and its imports",
    () => validateBootstrapFunction("python"),
    5 * 60 * 1000,
  );
  toolchainGate(Boolean(PYTHON), "Python >= 3.10")(
    "validates the generated Python force bootstrap endpoint",
    () => validateBootstrapFunction("python", true),
    5 * 60 * 1000,
  );
  toolchainGate(DOTNET, ".NET SDK", process.env.SWALLOWKIT_TEST_SKIP_DOTNET === "1")(
    "compiles the generated C# bootstrap endpoint with the Functions app",
    () => validateBootstrapFunction("csharp"),
    5 * 60 * 1000,
  );
  toolchainGate(DOTNET, ".NET SDK", process.env.SWALLOWKIT_TEST_SKIP_DOTNET === "1")(
    "compiles the generated C# force bootstrap endpoint",
    () => validateBootstrapFunction("csharp", true),
    5 * 60 * 1000,
  );

  describe.each(CASES)("$name", (testCase) => {
    const blocked = expectedBlock(testCase.auth, testCase.policy);

    if (blocked) {
      it(`is blocked with ${blocked} before writing anything`, () => {
        const result = results.get(testCase.name)!;
        expect(result.setupError).toBeUndefined();
        expect({ status: result.planStatus, code: result.errorCode }).toEqual({ status: "blocked", code: blocked });
        expect(result.unchanged).toBe(true);
      });
      return;
    }

    it("plans and applies scaffold", () => {
      const result = results.get(testCase.name)!;
      expect(result.setupError).toBeUndefined();
      expect({ status: result.planStatus, error: result.errorMessage, applied: result.applyOk })
        .toEqual({ status: "complete", error: undefined, applied: true });
    });

    it("is idempotent: re-planning right after apply changes nothing", () => {
      const result = results.get(testCase.name)!;
      if (!result.applyOk) return;
      expect(result.replanChanges).toEqual([]);
    });

    it("type-checks the UI and BFF", () => {
      const result = results.get(testCase.name)!;
      if (!result.applyOk) return; // reported by the scaffold assertion above
      const sharedIndex = path.join(result.root, "shared", "index.ts");
      const diagnostics = [
        ...typecheck(path.join(result.root, "tsconfig.json"), sharedIndex),
        ...(testCase.frontend === "react"
          // The managed BFF pins @azure/functions v3 (classic function.json model), unlike the v4 standalone backend.
          ? typecheck(path.join(result.root, "bff", "tsconfig.json"), sharedIndex, { "@azure/functions": path.join(repoRoot, "node_modules", "azure-functions-v3") })
          : []),
      ];
      expect(diagnostics).toEqual([]);
    });

    it("declares every npm package that generated UI/BFF code imports", () => {
      const result = results.get(testCase.name)!;
      if (!result.applyOk) return;
      const root = result.root;
      // Next.js bundles the BFF (app/api) with the UI; the React BFF is its own workspace package.
      const frontendRoots = testCase.frontend === "react" ? ["src", "lib"] : ["app", "lib", "proxy.ts"];
      expect(undeclaredPackages(frontendRoots.map((dir) => path.join(root, dir)), [path.join(root, "package.json")], ["vite"])).toEqual([]);
      if (testCase.frontend === "react") {
        expect(undeclaredPackages([path.join(root, "bff", "src")], [path.join(root, "bff", "package.json")])).toEqual([]);
      }
    });

    if (testCase.backend === "typescript") {
      it("declares every npm package that the TypeScript Functions import", () => {
        const result = results.get(testCase.name)!;
        if (!result.applyOk) return;
        expect(undeclaredPackages([path.join(result.root, "functions", "src")], [path.join(result.root, "functions", "package.json")])).toEqual([]);
      });

      it("type-checks the standalone TypeScript Functions", () => {
        const result = results.get(testCase.name)!;
        if (!result.applyOk) return;
        expect(listSources(path.join(result.root, "functions", "src")).length).toBeGreaterThan(0);
        expect(typecheck(path.join(result.root, "functions", "tsconfig.json"), path.join(result.root, "shared", "index.ts"))).toEqual([]);
      });
    }

    if (testCase.backend === "python") {
      toolchainGate(Boolean(PYTHON), "Python >= 3.10")("parses Python Functions and resolves every project-local import and requirement", () => {
        const result = results.get(testCase.name)!;
        if (!result.applyOk) return;
        expect(checkPython(path.join(result.root, "functions"))).toEqual([]);
      });
    }
  });

  describe("C# standalone Functions compile with dotnet build", () => {
    const csharpCases = CASES.filter((testCase) => testCase.backend === "csharp" && !expectedBlock(testCase.auth, testCase.policy));
    const builds = new Map<string, string[]>();
    const skipDotnet = process.env.SWALLOWKIT_TEST_SKIP_DOTNET === "1";
    const itWithDotnet = toolchainGate(DOTNET, ".NET SDK", skipDotnet);

    beforeAll(async () => {
      if (!DOTNET || skipDotnet) return;
      const buildable = csharpCases.filter((testCase) => results.get(testCase.name)?.applyOk);
      const outputs = await mapWithConcurrency(buildable, Math.max(1, Math.min(4, os.cpus().length - 1)),
        (testCase) => dotnetBuild(path.join(results.get(testCase.name)!.root, "functions")));
      buildable.forEach((testCase, index) => builds.set(testCase.name, outputs[index]));
    }, 20 * 60 * 1000);

    for (const { name } of csharpCases) {
      itWithDotnet(name, () => {
        if (!results.get(name)?.applyOk) return; // reported by the scaffold assertion
        expect(builds.get(name)).toEqual([]);
      });
    }
  });
});

describe.each([
  ['react', 'typescript'], ['react', 'csharp'], ['react', 'python'],
  ['nextjs', 'typescript'], ['nextjs', 'csharp'], ['nextjs', 'python'],
] as Array<[FrontendFramework, BackendLanguage]>)('scaffold nested imports and references: %s / %s', (frontend, backend) => {
  it('preserves existing constrained entity-array selectors and native references', async () => {
    const previousCwd = process.cwd();
    const directory = fs.mkdtempSync(path.join(repoRoot, '.tmp-reference-compat-'));
    const root = path.join(directory, PROJECT);
    const quiet = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      await createSkeleton(root, frontend, backend, 'js');
      process.chdir(root);
      mockNativeToolchainValidation();
      write(path.join(root, 'shared/models/grammar-topic.ts'), `import { z } from 'zod/v4';
export const GrammarTopic = z.object({ id: z.string(), name: z.string() });`);
      write(path.join(root, 'shared/models/reference-record.ts'), `import { z } from 'zod/v4';
import { GrammarTopic as Topic } from './grammar-topic';
export const ReferenceRecord = z.object({ id: z.string(), links: z.array(Topic).min(1).max(3).optional() });`);
      fs.appendFileSync(path.join(root, 'shared/index.ts'), "\nexport * from './models/grammar-topic';\nexport * from './models/reference-record';\n");
      for (const name of ['grammar-topic', 'reference-record']) {
        const plan = await runMachine(['plan', 'scaffold', name, '--skip-infra']);
        expect(plan.status).toBe('complete');
        expect((await runMachine(['apply', 'scaffold', '--plan', plan.data.planId])).status).toBe('complete');
      }
      const form = fs.readFileSync(path.join(root, frontend === 'react' ? 'src/pages' : 'app', 'reference-record/_components/ReferenceRecordForm.tsx'), 'utf-8');
      expect(form).toContain("fetch('/api/grammarTopic')");
      expect(form).toContain('value={formData.linksIds}');
      expect(form).not.toContain('JSON.parse(submitData.links)');
      if (backend !== 'typescript') {
        const document = JSON.parse(fs.readFileSync(path.join(root, 'functions/openapi/reference-record.openapi.json'), 'utf-8'));
        expect(document.components.schemas.ReferenceRecord.properties.links)
          .toMatchObject({ type: 'array', minItems: 1, maxItems: 3, items: { $ref: '#/components/schemas/GrammarTopic' } });
        expect(document.components.schemas.GrammarTopic.properties).toHaveProperty('id');
      }
      const sharedIndex = path.join(root, 'shared/index.ts');
      expect(typecheck(path.join(root, 'tsconfig.json'), sharedIndex)).toEqual([]);
      if (frontend === 'react') expect(typecheck(path.join(root, 'bff/tsconfig.json'), sharedIndex, {
        '@azure/functions': path.join(repoRoot, 'node_modules/azure-functions-v3'),
      })).toEqual([]);
      if (backend === 'typescript') expect(typecheck(path.join(root, 'functions/tsconfig.json'), sharedIndex)).toEqual([]);
      if (backend === 'python' && PYTHON) expect(checkPython(path.join(root, 'functions'))).toEqual([]);
      if (backend === 'csharp' && DOTNET && process.env.SWALLOWKIT_TEST_SKIP_DOTNET !== '1') {
        expect(await dotnetBuild(path.join(root, 'functions'))).toEqual([]);
      }
      const replan = await runMachine(['plan', 'scaffold', 'reference-record', '--skip-infra']);
      expect(replan.status).toBe('complete');
      expect(replan.data.operations.filter((operation: any) => !['skip', 'append'].includes(operation.action))).toEqual([]);
    } finally {
      process.chdir(previousCwd);
      quiet.mockRestore();
      if (!process.env.SWALLOWKIT_KEEP_MATRIX) fs.rmSync(directory, { recursive: true, force: true });
    }
  }, 5 * 60 * 1000);

  it('plans/applies inline contracts, preserves authorization and compiles both models', async () => {
    const previousCwd = process.cwd();
    const directory = fs.mkdtempSync(path.join(repoRoot, '.tmp-scaffold-regression-'));
    const root = path.join(directory, PROJECT);
    const quiet = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      await createSkeleton(root, frontend, backend, 'js');
      process.chdir(root);
      mockNativeToolchainValidation();
      await applyAuth(root, AUTH_SETUPS.find(auth => auth.id === 'legacy-swa')!);
      if (backend === 'csharp' && process.env.SWALLOWKIT_TEST_REAL_CODEGEN === '1') {
        (childProcess.spawnSync as unknown as ReturnType<typeof jest.fn>).mockImplementation(real.spawnSync);
        (childProcess.spawn as unknown as ReturnType<typeof jest.fn>).mockImplementation(real.spawn);
      }
      write(path.join(root, 'shared', 'contracts', 'common.ts'), `import { z } from 'zod/v4';
export const Unrelated = z.object({ ignored: z.string() });
export const ProviderInfo = z.object({ name: z.string().min(1) });
export const QuestionValidation = z.object({ checked: z.boolean() });
`);
      write(path.join(root, 'shared', 'models', 'grammar-topic.ts'), `import { z } from 'zod/v4';
export const GrammarTopic = z.object({ id: z.string(), name: z.string().min(1) });
export const authPolicy = { roles: ['admin'] };
`);
      write(path.join(root, 'shared', 'models', 'sample-question.ts'), `import { z } from 'zod/v4';
import { ProviderInfo, QuestionValidation } from '../contracts/common';
export const SampleQuestion = z.object({
  id: z.string(), grammarTopicId: z.string(), language: z.enum(['it', 'en']), prompt: z.string().min(1),
  publication: z.object({
    instructionJa: z.string().min(1), sourceIds: z.array(z.string()).min(1),
    provider: ProviderInfo, validation: QuestionValidation,
  }).optional(),
  publications: z.array(z.object({ provider: ProviderInfo, validation: QuestionValidation.nullable() })).optional().nullable(),
});
export const partitionKey = '/language';
`);
      fs.appendFileSync(path.join(root, 'shared', 'index.ts'), "\nexport * from './models/grammar-topic';\nexport * from './models/sample-question';\n");
      for (const model of ['grammar-topic', 'sample-question']) {
        const plan = await runMachine(['plan', 'scaffold', model, '--skip-infra']);
        expect(plan.status).toBe('complete');
        if (model === 'sample-question') {
          expect(plan.data.schemaAnalysis.canonicalModel.fields.map((field: any) => field.name))
            .toEqual(['id', 'grammarTopicId', 'language', 'prompt', 'publication', 'publications']);
        }
        const apply = await runMachine(['apply', 'scaffold', '--plan', plan.data.planId]);
        expect(apply.status).toBe('complete');
      }
      const formPath = path.join(root, frontend === 'react' ? 'src/pages' : 'app', 'sample-question', '_components', 'SampleQuestionForm.tsx');
      const form = fs.readFileSync(formPath, 'utf-8');
      expect(form).toContain("fetch('/api/grammarTopic')");
      expect(form).not.toContain("fetch('/api/grammar-topic')");
      expect(form).toContain('JSON.parse(submitData.publication)');
      for (const model of ['grammar-topic', 'sample-question']) {
        const replan = await runMachine(['plan', 'scaffold', model, '--skip-infra']);
        expect(replan.status).toBe('complete');
        expect(replan.data.operations.filter((operation: any) => !['skip', 'append'].includes(operation.action))).toEqual([]);
      }
      if (backend !== 'typescript') {
        const document = JSON.parse(fs.readFileSync(path.join(root, 'functions', 'openapi', 'sample-question.openapi.json'), 'utf-8'));
        const checkRefs = (value: any): void => {
          if (!value || typeof value !== 'object') return;
          if (value.$ref) expect(document.components.schemas[value.$ref.split('/').pop()]).toBeDefined();
          Object.values(value).forEach(checkRefs);
        };
        checkRefs(document);
        expect(document.components.schemas.SampleQuestionPublication.properties.provider.$ref)
          .toBe('#/components/schemas/SampleQuestionPublicationProvider');
      }
      const sharedIndex = path.join(root, 'shared', 'index.ts');
      expect(typecheck(path.join(root, 'tsconfig.json'), sharedIndex)).toEqual([]);
      if (frontend === 'react') expect(typecheck(path.join(root, 'bff', 'tsconfig.json'), sharedIndex, {
        '@azure/functions': path.join(repoRoot, 'node_modules', 'azure-functions-v3'),
      })).toEqual([]);
      if (backend === 'typescript') {
        expect(typecheck(path.join(root, 'functions', 'tsconfig.json'), sharedIndex)).toEqual([]);
        if (frontend === 'react') await exerciseGeneratedReferenceFlow(root, SHARED);
      } else if (backend === 'csharp' && DOTNET && process.env.SWALLOWKIT_TEST_SKIP_DOTNET !== '1') {
        expect(await dotnetBuild(path.join(root, 'functions'))).toEqual([]);
      } else if (backend === 'python' && PYTHON) {
        expect(checkPython(path.join(root, 'functions'))).toEqual([]);
        const interpreter = process.env.SWALLOWKIT_TEST_PYTHON ?? PYTHON;
        if (real.spawnSync(interpreter, ['-c', 'import pydantic'], { stdio: 'ignore' }).status === 0) {
          const script = `import sys, json
sys.path.insert(0, 'generated/python-models')
from backend_models.models.sample_question import SampleQuestion
from pydantic import ValidationError
base = {'id': '1', 'grammarTopicId': 'topic-1', 'language': 'it', 'prompt': 'Question'}
child = {'provider': {'name': 'Provider'}, 'validation': None}
for item in [base, {**base, 'publications': None}, {**base, 'publications': [child]}]:
    model = SampleQuestion.from_dict(item)
    assert json.loads(model.to_json()) == item
    assert model.to_dict() == item
    assert json.loads(SampleQuestion.from_json(model.to_json()).to_json()) == item
for invalid in [{**base, 'publications': [{'provider': {'name': 'Provider'}}]}, {**base, 'publication': None}]:
    try:
        SampleQuestion.from_dict(invalid)
    except ValidationError:
        pass
    else:
        raise AssertionError('accepted absent required nullable child or explicit non-nullable null')
print('ok')`;
          const result = real.spawnSync(interpreter, ['-c', script], { cwd: path.join(root, 'functions'), encoding: 'utf-8' });
          if (result.status !== 0) throw new Error(`${result.stdout}\n${result.stderr}`);
          expect(result.stdout.trim()).toBe('ok');
        }
      }
      // Imported child contracts remain plan inputs even though they are no longer root references.
      const before = await runMachine(['plan', 'scaffold', 'sample-question', '--skip-infra']);
      fs.appendFileSync(path.join(root, 'shared', 'contracts', 'common.ts'), '\n// stale-plan regression\n');
      const stale = await runMachine(['apply', 'scaffold', '--plan', before.data.planId]);
      expect(stale.status).toBe('blocked');
    } finally {
      process.chdir(previousCwd);
      quiet.mockRestore();
      if (!process.env.SWALLOWKIT_KEEP_MATRIX) fs.rmSync(directory, { recursive: true, force: true });
    }
  }, 5 * 60 * 1000);
});


describe.each(['nextjs', 'react'] as const)('CRUD UI integration %s', frontend => {
  it('blocks invalid UI settings before any write and migrates a pre-ledger model with approval', async () => {
    const previousCwd = process.cwd();
    const directory = fs.mkdtempSync(path.join(repoRoot, '.tmp-crud-ui-legacy-'));
    const root = path.join(directory, PROJECT);
    const quiet = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      await createSkeleton(root, frontend, 'typescript', 'json');
      process.chdir(root);
      write(path.join(root, 'shared/models/probe-item.ts'), MODEL_SOURCE);
      const initial = await runMachine(['plan', 'scaffold', 'probe-item', '--skip-infra']);
      expect((await runMachine(['apply', 'scaffold', '--plan', initial.data.planId])).ok).toBe(true);
      fs.unlinkSync(path.join(root, '.swallowkit/artifacts.json'));
      const configPath = path.join(root, 'swallowkit.config.json');
      const config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
      config.ui = { models: { ProbeItem: { basePath: '/api/probeItem' } } };
      write(configPath, JSON.stringify(config));
      const before = snapshotTree(root);
      const invalid = await runMachine(['plan', 'scaffold', 'probe-item', '--skip-infra']);
      expect(invalid.status).toBe('blocked');
      expect(invalid.error.code).toBe('invalid-ui-configuration');
      expect(snapshotTree(root)).toEqual(before);
      config.ui.models.ProbeItem.basePath = '/owner/legacy-probe';
      write(configPath, JSON.stringify(config));
      const prefix = frontend === 'react' ? 'src/pages' : 'app';
      const note = path.join(root, prefix, 'probe-item/notes.txt');
      write(note, 'application-owned note');
      const migration = await runMachine(['plan', 'scaffold', 'probe-item', '--skip-infra']);
      expect(migration.ok).toBe(true);
      expect(migration.data.conflicts).toContainEqual(expect.objectContaining({ action: 'delete', path: `${prefix}/probe-item/page.tsx`, conflictReason: 'unknown-provenance' }));
      expect((await runMachine(['apply', 'scaffold', '--plan', migration.data.planId])).status).toBe('requires-human');
      expect((await runMachine(['apply', 'scaffold', '--plan', migration.data.planId, '--approve'])).ok).toBe(true);
      expect(fs.readFileSync(note, 'utf-8')).toBe('application-owned note');
      // Removing the setting also moves tracked UI back through the same generation path.
      delete config.ui;
      write(configPath, JSON.stringify(config));
      const reset = await runMachine(['plan', 'scaffold', 'probe-item', '--skip-infra']);
      expect(reset.data.operations).toContainEqual(expect.objectContaining({ action: 'delete', path: `${prefix}/owner/legacy-probe/page.tsx` }));
      expect((await runMachine(['apply', 'scaffold', '--plan', reset.data.planId])).ok).toBe(true);
      expect(fs.existsSync(path.join(root, prefix, 'probe-item/page.tsx'))).toBe(true);
    } finally {
      process.chdir(previousCwd);
      quiet.mockRestore();
      if (!process.env.SWALLOWKIT_KEEP_MATRIX) fs.rmSync(directory, { recursive: true, force: true });
    }
  }, 5 * 60 * 1000);
  it('migrates existing CRUD into owner routes, preserves app files/API/auth and compiles', async () => {
    const previousCwd = process.cwd();
    const directory = fs.mkdtempSync(path.join(repoRoot, '.tmp-crud-ui-'));
    const root = path.join(directory, PROJECT);
    const quiet = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      await createSkeleton(root, frontend, 'typescript', 'json');
      process.chdir(root);
      await applyAuth(root, setup('legacy-swa'));
      write(path.join(root, 'shared/models/probe-item.ts'), MODEL_SOURCE + "export const authPolicy = { roles: ['admin'] };\n");
      const first = await runMachine(['plan', 'scaffold', 'probe-item', '--skip-infra']);
      expect(first.ok).toBe(true);
      expect((await runMachine(['apply', 'scaffold', '--plan', first.data.planId])).ok).toBe(true);
      const prefix = frontend === 'react' ? 'src/pages' : 'app';
      const old = path.join(root, prefix, 'probe-item/page.tsx');
      const bff = path.join(root, frontend === 'react' ? 'bff/src/probeItem/index.ts' : 'app/api/probeItem/route.ts');
      const apiBefore = fs.readFileSync(bff, 'utf-8');
      const configPath = path.join(root, 'swallowkit.config.json');
      const config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
      config.ui = { models: { ProbeItem: {
        basePath: '/owner/editorial-brief',
        classNames: { heading: 'owner-heading', input: 'owner-input', link: 'owner-link', panel: 'owner-panel', error: 'owner-error' },
        navigation: { listBack: '/owner', detailBack: '/owner/editorial-brief', createCancel: '/owner/editorial-brief', createSuccess: '/owner/editorial-brief', editCancel: '/owner/editorial-brief/{id}', editSuccess: '/owner/editorial-brief/{id}' },
      } } };
      write(configPath, JSON.stringify(config));
      const ownerLayout = path.join(root, prefix, 'owner/layout.tsx');
      const ownerSource = "import type { ReactNode } from 'react'; export default function Owner({ children }: { children: ReactNode }) { return <main className=\"owner-shell\">{children}</main>; }";
      write(ownerLayout, ownerSource);
      // Both ends of a migration obey provenance/approval, including deletes.
      fs.appendFileSync(old, '\n// local customization\n');
      const swaPath = path.join(root, 'staticwebapp.config.json');
      const beforeSwa = JSON.parse(fs.readFileSync(swaPath, 'utf-8'));
      beforeSwa.routes.unshift({ route: '/probe-item', allowedRoles: ['admin'] }, { route: '/probe-item/*', allowedRoles: ['admin'] }, { route: '/owner/editorial-brief/preview', allowedRoles: ['reviewer'] });
      write(swaPath, JSON.stringify(beforeSwa));
      const target = path.join(root, prefix, 'owner/editorial-brief/page.tsx');
      write(target, '// application-owned destination\n');
      const migration = await runMachine(['plan', 'scaffold', 'probe-item', '--skip-infra']);
      expect(migration.ok).toBe(true);
      expect(migration.data.requiresApproval).toBe(true);
      expect(migration.data.conflicts).toEqual(expect.arrayContaining([
        expect.objectContaining({ path: `${prefix}/probe-item/page.tsx`, action: 'delete', conflictReason: 'modified-after-generation' }),
        expect.objectContaining({ path: `${prefix}/owner/editorial-brief/page.tsx`, action: 'overwrite', conflictReason: 'unknown-provenance' }),
      ]));
      expect(migration.data.warnings.join(' ')).toContain('ui-route-migration');
      const blocked = await runMachine(['apply', 'scaffold', '--plan', migration.data.planId]);
      expect(blocked.status).toBe('requires-human');
      expect(fs.readFileSync(target, 'utf-8')).toBe('// application-owned destination\n');
      expect(fs.existsSync(old)).toBe(true);
      const applied = await runMachine(['apply', 'scaffold', '--plan', migration.data.planId, '--approve']);
      expect(applied.ok).toBe(true);
      expect(fs.existsSync(old)).toBe(false);
      expect(fs.readFileSync(ownerLayout, 'utf-8')).toBe(ownerSource);
      expect(fs.readFileSync(bff, 'utf-8')).toBe(apiBefore);
      const base = path.dirname(target);
      for (const file of ['page.tsx', 'new/page.tsx', '[id]/page.tsx', '[id]/edit/page.tsx']) expect(fs.readFileSync(path.join(base, file), 'utf-8')).toContain('owner-heading');
      const form = fs.readFileSync(path.join(base, '_components/ProbeItemForm.tsx'), 'utf-8');
      expect(form).toContain('encodeURIComponent(initialData!.id)');
      expect(form).toContain('/api/probeItem');
      expect(form).toContain('owner-input');
      expect(form).not.toContain('dark:');
      if (frontend === 'react') expect(fs.readFileSync(path.join(base, 'routes.tsx'), 'utf-8')).toContain('"/owner/editorial-brief"');
      const swa = JSON.parse(fs.readFileSync(path.join(root, 'staticwebapp.config.json'), 'utf-8'));
      expect(swa.routes.slice(0, 3)).toEqual([
        { route: '/owner/editorial-brief/preview', allowedRoles: ['reviewer'] },
        { route: '/owner/editorial-brief', allowedRoles: ['admin'] },
        { route: '/owner/editorial-brief/*', allowedRoles: ['admin'] },
      ]);
      expect(swa.routes).toEqual(expect.arrayContaining([{ route: '/probe-item', allowedRoles: ['admin'] }, { route: '/probe-item/*', allowedRoles: ['admin'] }]));
      const sharedIndex = path.join(root, 'shared/index.ts');
      expect(typecheck(path.join(root, 'tsconfig.json'), sharedIndex)).toEqual([]);
      expect(typecheck(path.join(root, 'functions/tsconfig.json'), sharedIndex)).toEqual([]);
      if (frontend === 'react') expect(typecheck(path.join(root, 'bff/tsconfig.json'), sharedIndex, { '@azure/functions': path.join(repoRoot, 'node_modules/azure-functions-v3') })).toEqual([]);
      const replan = await runMachine(['plan', 'scaffold', 'probe-item', '--skip-infra']);
      expect(replan.ok).toBe(true);
      expect(replan.data.operations.filter((op: any) => !['skip', 'append'].includes(op.action))).toEqual([]);
      // Configuration is a plan input: changing navigation invalidates approval.
      config.ui.models.ProbeItem.navigation.listBack = '/dashboard';
      write(configPath, JSON.stringify(config));
      expect((await runMachine(['apply', 'scaffold', '--plan', replan.data.planId])).error.code).toBe('stale-plan');
    } finally {
      process.chdir(previousCwd);
      quiet.mockRestore();
      if (!process.env.SWALLOWKIT_KEEP_MATRIX) fs.rmSync(directory, { recursive: true, force: true });
    }
  }, 5 * 60 * 1000);
});
