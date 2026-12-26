/**
 * Project-scoped MCP launcher version management.
 *
 * `.mcp.json` intentionally resolves `swallowkit@latest` so that projects created
 * with older releases still get the current stable tools. A prerelease project can
 * be newer than `latest`; in that case the launcher is pinned to the project
 * version until a stable release that understands project-aware delegation catches up.
 */

import { spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { compareSemver, isPrerelease, parseSemver } from "../../utils/semver";

export const MCP_CONFIG_PATH = ".mcp.json";
export const MCP_VERSION_ENV = "SWALLOWKIT_MCP_VERSION";
export const MCP_LATEST = "latest";

export interface McpPinDecision {
  version: string;
  reason: string;
}

/**
 * Decide the MCP launcher version for a project that uses `projectVersion`.
 * Uses `latest` unless the project version is newer than the published `latest`.
 * When the registry could not be reached, prereleases are pinned conservatively.
 */
export function resolveMcpPinVersion(projectVersion: string, publishedLatest: string | null): McpPinDecision {
  if (!parseSemver(projectVersion)) {
    return { version: MCP_LATEST, reason: `Project version ${projectVersion} is not a valid semantic version.` };
  }
  if (publishedLatest && parseSemver(publishedLatest)) {
    const comparison = compareSemver(projectVersion, publishedLatest)!;
    return comparison > 0
      ? { version: projectVersion, reason: `Project version ${projectVersion} is newer than published latest ${publishedLatest}.` }
      : { version: MCP_LATEST, reason: `Published latest ${publishedLatest} is the same as or newer than project version ${projectVersion}.` };
  }
  return isPrerelease(projectVersion)
    ? { version: projectVersion, reason: `Published latest is unknown; prerelease ${projectVersion} is pinned so MCP matches the project.` }
    : { version: MCP_LATEST, reason: "Published latest is unknown; stable projects keep latest." };
}

export function lookupPublishedLatestVersion(packageName: string, timeoutMs = 15000): string | null {
  // Run outside the project so its devEngines/packageManager policy does not reject npm.
  const result = spawnSync("npm", ["view", `${packageName}@latest`, "version"], {
    cwd: os.tmpdir(),
    encoding: "utf8",
    timeout: timeoutMs,
    shell: process.platform === "win32",
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (result.error || result.status !== 0) return null;
  const version = String(result.stdout).trim().split(/\s+/).pop() ?? "";
  return parseSemver(version) ? version : null;
}

interface McpPackageSpec {
  index: number;
  /** Text before the package name, e.g. `--package=`. */
  prefix: string;
  /** Text after `swallowkit@`, or null when the argument has no version. */
  version: string | null;
}

/** Find the launcher argument naming the swallowkit package (`swallowkit-mcp` is the bin, not the package). */
function findMcpPackageSpec(args: unknown): McpPackageSpec | null {
  if (!Array.isArray(args)) return null;
  for (const [index, arg] of args.entries()) {
    const match = typeof arg === "string" ? arg.match(/^(--package=)?swallowkit(?:@(.*))?$/) : null;
    if (match) return { index, prefix: match[1] ?? "", version: match[2] || null };
  }
  return null;
}

function isEnvironmentReference(version: string | null): boolean {
  return Boolean(version?.includes("${"));
}

function readMcpServer(projectDir: string): { args?: unknown; env?: Record<string, unknown> } | null {
  const configPath = path.join(projectDir, MCP_CONFIG_PATH);
  if (!fs.existsSync(configPath)) return null;
  try {
    const server = JSON.parse(fs.readFileSync(configPath, "utf8"))?.mcpServers?.swallowkit;
    return server && typeof server === "object" ? server : null;
  } catch {
    return null;
  }
}

/**
 * SwallowKit 2.2.0 and earlier wrote `swallowkit@${SWALLOWKIT_MCP_VERSION}` and set the variable in the
 * same server's `env`. Clients expand `args` from their own environment, not from that `env`, so the
 * package manager receives an unresolved version and the server never starts.
 */
export function usesLegacyMcpVersion(projectDir: string): boolean {
  return isEnvironmentReference(findMcpPackageSpec(readMcpServer(projectDir)?.args)?.version ?? null);
}

/** The version `.mcp.json` asks for: the one in `args`, or the `env` value of a legacy configuration. */
export function readMcpConfigVersion(projectDir: string): string | null {
  const server = readMcpServer(projectDir);
  const version = findMcpPackageSpec(server?.args)?.version ?? null;
  if (version && !isEnvironmentReference(version)) return version;
  const legacy = server?.env?.[MCP_VERSION_ENV];
  return typeof legacy === "string" ? legacy : null;
}

/**
 * Write the SwallowKit MCP version into the launcher `args`, preserving all other content.
 * Legacy configurations are migrated: the version variable is removed from `env`.
 */
export function writeMcpConfigVersion(projectDir: string, version: string): void {
  const configPath = path.join(projectDir, MCP_CONFIG_PATH);
  if (!fs.existsSync(configPath)) {
    throw new Error(`${MCP_CONFIG_PATH} was not found. Run this command from a SwallowKit project root.`);
  }
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  const server = config?.mcpServers?.swallowkit;
  if (!server || typeof server !== "object") {
    throw new Error(`${MCP_CONFIG_PATH} does not define mcpServers.swallowkit.`);
  }
  const spec = findMcpPackageSpec(server.args);
  if (!spec) {
    throw new Error(
      `${MCP_CONFIG_PATH} mcpServers.swallowkit.args does not name the swallowkit package, so there is no version to update. ` +
        `Expected an argument such as "swallowkit@${MCP_LATEST}".`
    );
  }
  server.args[spec.index] = `${spec.prefix}swallowkit@${version}`;
  if (server.env && typeof server.env === "object") {
    delete server.env[MCP_VERSION_ENV];
    if (Object.keys(server.env).length === 0) delete server.env;
  }
  fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
}
