import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { inspectBoundaries } from "../core/project/boundaries";
import { buildSwallowKitConfigSource } from "../cli/commands/init";
import type { BackendLanguage } from "../types";

// Runtime-created JS configuration files are outside Jest's module inventory.
// Evaluate them from disk, as the CLI does in a fresh Node process.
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

describe("inspect boundaries convention rules", () => {
  let project: string;
  const originalCwd = process.cwd();

  beforeEach(() => {
    project = fs.mkdtempSync(path.join(os.tmpdir(), "swallowkit-boundaries-"));
  });

  afterEach(() => {
    process.chdir(originalCwd);
    fs.rmSync(project, { recursive: true, force: true });
  });

  it.each<BackendLanguage>(["csharp", "python", "typescript"])("matches the %s backend", (language) => {
    const contract = inspectBoundaries(project, language);
    expect(contract.backendLanguage).toBe(language);
    expect(contract.conventionRules).toMatchSnapshot();
    expect(contract.conventionRules.some((rule) => rule.pattern === "functions/function_app.py")).toBe(language === "python");
  });

  it("resolves the backend language from swallowkit.config", () => {
    fs.writeFileSync(path.join(project, "swallowkit.config.js"), buildSwallowKitConfigSource("csharp", "react"));
    process.chdir(project);
    const contract = inspectBoundaries(project);
    expect(contract.backendLanguage).toBe("csharp");
    expect(contract.conventionRules.map((rule) => rule.pattern)).not.toContain("functions/function_app.py");
  });

  it("orders specific infrastructure rules before the baseline rule", () => {
    const patterns = inspectBoundaries(project, "typescript").conventionRules.map((rule) => rule.pattern);
    expect(patterns.indexOf("infra/migrations/manifest.json")).toBeLessThan(patterns.indexOf("infra/migrations/"));
    expect(patterns.indexOf("infra/migrations/")).toBeLessThan(patterns.indexOf("infra/"));
    expect(patterns[patterns.length - 1]).toBe("*");
  });
});
