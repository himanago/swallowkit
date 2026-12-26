/**
 * Drift Detection — 生成物と現在のプロジェクト状態の乖離を検出する。
 *
 * 検出対象:
 * - schema-drift:       スキーマ変更後に生成物が再生成されていない
 * - generator-drift:    Generator (SwallowKit) のバージョンが生成時から変わっている
 * - artifact-modified:  生成後にファイルが手動変更されている(再生成で失われる可能性)
 * - artifact-missing:   台帳に記録された生成物が存在しない
 * - manifest-drift:     Manifest と実際のプロジェクト構造が一致していない
 */

import * as fs from "fs";
import * as path from "path";
import { getSwallowKitVersion } from "../../version";
import { hashFileIfExists } from "../operations/file-session";
import { parseModelFile, parseScaffoldDisabled, toKebabCase } from "../scaffold/model-parser";
import { ArtifactRecord, loadArtifactLedger } from "./artifacts";
import { buildProjectManifest, readProjectManifest, SWALLOWKIT_MANIFEST_PATH } from "./manifest";

export type DriftKind =
  | "schema-drift"
  | "generator-drift"
  | "artifact-modified"
  | "artifact-missing"
  | "manifest-drift";

export type DriftSeverity = "error" | "warning" | "info";

export interface DriftFinding {
  kind: DriftKind;
  severity: DriftSeverity;
  message: string;
  path?: string;
  entity?: string;
  expected?: string;
  actual?: string;
  repairAction: string;
}

export interface DriftDetectionResult {
  ledgerFound: boolean;
  findings: DriftFinding[];
  checkedArtifacts: number;
}

function detectArtifactDrift(
  record: ArtifactRecord,
  unscaffoldedModels: Set<string>,
  projectRoot: string,
  findings: DriftFinding[]
): void {
  const absolutePath = path.join(projectRoot, record.path);
  const currentHash = hashFileIfExists(absolutePath);

  if (currentHash === null) {
    findings.push({
      kind: "artifact-missing",
      severity: "warning",
      message: `Generated artifact is missing: ${record.path}`,
      path: record.path,
      entity: record.sourceModel,
      expected: record.contentHash,
      actual: "missing",
      repairAction: record.sourceModel && record.generator === "scaffold" && unscaffoldedModels.has(record.sourceModel)
        ? `${record.sourceModel} declares "export const scaffold = false", so it is not regenerated. Restore the file from version control, or remove the declaration and re-plan scaffold.`
        : record.sourceModel
        ? `Run "swallowkit machine apply scaffold ${record.sourceModel}" to regenerate the artifact.`
        : "Re-run the SwallowKit generator that produced this artifact.",
    });
    return;
  }

  if (currentHash !== record.contentHash) {
    const isUserEditable = record.ownership === "user-owned" || record.ownership === "generated-once";
    findings.push({
      kind: "artifact-modified",
      severity: isUserEditable ? "info" : "warning",
      message: isUserEditable
        ? `${record.ownership} artifact has been edited after generation (expected): ${record.path}`
        : `${record.ownership} artifact has been modified after generation; regenerating will require approval: ${record.path}`,
      path: record.path,
      entity: record.sourceModel,
      expected: record.contentHash,
      actual: currentHash,
      repairAction: isUserEditable
        ? "No action required. Edits to this ownership class are expected."
        : "Keep the customization (plan/apply will flag a conflict) or revert the file to the generated content.",
    });
  }
}

/** Models that no longer accept scaffold; advising a scaffold run for their leftovers would be a dead end. */
async function findUnscaffoldedModels(records: ArtifactRecord[], projectRoot: string): Promise<Set<string>> {
  const names = new Set<string>();
  for (const name of new Set(records.flatMap((record) => record.sourceModel ?? []))) {
    const modelPath = path.join(projectRoot, "shared", "models", `${toKebabCase(name)}.ts`);
    if (fs.existsSync(modelPath) && parseScaffoldDisabled(fs.readFileSync(modelPath, "utf-8"))) names.add(name);
  }
  return names;
}

async function detectSchemaDrift(
  records: ArtifactRecord[],
  projectRoot: string,
  unscaffoldedModels: Set<string>,
  findings: DriftFinding[]
): Promise<void> {
  const byModel = new Map<string, ArtifactRecord[]>();

  for (const record of records) {
    if (!record.schemaHash || !record.sourceModel) continue;
    // Includes container migrations: the only repair for schema drift is a scaffold run, which these models refuse.
    if (unscaffoldedModels.has(record.sourceModel)) continue;
    if (record.ownership === "extension-point" || record.ownership === "user-owned") continue;
    const modelRecords = byModel.get(record.sourceModel) ?? [];
    modelRecords.push(record);
    byModel.set(record.sourceModel, modelRecords);
  }

  for (const [modelName, modelRecords] of byModel) {
    // モデルファイルは shared/models/<kebab>.ts 規約
    const kebab = modelName
      .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
      .replace(/([A-Z])([A-Z][a-z])/g, "$1-$2")
      .toLowerCase();
    const modelPath = path.join(projectRoot, "shared", "models", `${kebab}.ts`);
    const currentSchemaHash = hashFileIfExists(modelPath);
    if (currentSchemaHash === null) {
      continue; // モデルファイルが見つからない場合は manifest-drift 側で検出される
    }
    const semanticSchemaHash = (await parseModelFile(modelPath)).semanticFingerprint;
    const staleRecords = modelRecords.filter(
      (record) => record.schemaHash !== semanticSchemaHash && record.schemaHash !== currentSchemaHash
    );
    if (staleRecords.length > 0) {
      const staleSchemaHashes = [...new Set(staleRecords.map((record) => record.schemaHash!))].sort();
      findings.push({
        kind: "schema-drift",
        severity: "warning",
        message: `Model "${modelName}" changed after its artifacts were generated (${staleRecords.length} artifact(s) are stale).`,
        path: `shared/models/${kebab}.ts`,
        entity: modelName,
        expected: staleSchemaHashes.join(", "),
        actual: semanticSchemaHash,
        repairAction: `Run "swallowkit machine plan scaffold ${kebab}" then apply to regenerate artifacts for ${modelName}.`,
      });
    }
  }
}

function detectGeneratorDrift(records: ArtifactRecord[], findings: DriftFinding[]): void {
  const currentVersion = getSwallowKitVersion();
  const staleVersions = new Map<string, number>();

  for (const record of records) {
    if (record.generatorVersion !== currentVersion) {
      staleVersions.set(record.generatorVersion, (staleVersions.get(record.generatorVersion) ?? 0) + 1);
    }
  }

  for (const [version, count] of staleVersions) {
    findings.push({
      kind: "generator-drift",
      severity: "info",
      message: `${count} artifact(s) were generated with SwallowKit ${version}; current version is ${currentVersion}.`,
      expected: currentVersion,
      actual: version,
      repairAction: "Re-run scaffold for affected models to regenerate artifacts with the current generator version.",
    });
  }
}

async function detectManifestDrift(projectRoot: string, findings: DriftFinding[]): Promise<void> {
  const stored = readProjectManifest(projectRoot);
  if (!stored) {
    return;
  }

  const { manifest: rebuilt } = await buildProjectManifest(projectRoot);
  const sameEntitySet =
    JSON.stringify(stored.entities.map((entity) => entity.name).sort()) ===
    JSON.stringify(rebuilt.entities.map((entity) => entity.name).sort());
  const sameRouteSet =
    JSON.stringify(stored.routes.map((route) => route.name).sort()) ===
    JSON.stringify(rebuilt.routes.map((route) => route.name).sort());

  if (!sameEntitySet || !sameRouteSet) {
    findings.push({
      kind: "manifest-drift",
      severity: "warning",
      message: `${SWALLOWKIT_MANIFEST_PATH} does not match the current project structure.`,
      path: SWALLOWKIT_MANIFEST_PATH.replace(/\\/g, "/"),
      repairAction: 'Run "swallowkit machine plan model <existing-model> --overwrite never", review the metadata update, then "swallowkit machine apply model --plan <planId>". This preserves the schema and does not generate CRUD or infrastructure for skipped models.',
    });
  }
}

export async function detectDrift(projectRoot: string = process.cwd()): Promise<DriftDetectionResult> {
  const findings: DriftFinding[] = [];
  const ledger = loadArtifactLedger(projectRoot);

  if (ledger) {
    const unscaffoldedModels = await findUnscaffoldedModels(ledger.artifacts, projectRoot);
    for (const record of ledger.artifacts) {
      detectArtifactDrift(record, unscaffoldedModels, projectRoot, findings);
    }
    await detectSchemaDrift(ledger.artifacts, projectRoot, unscaffoldedModels, findings);
    detectGeneratorDrift(ledger.artifacts, findings);
  } else {
    findings.push({
      kind: "artifact-modified",
      severity: "info",
      message: "No artifact ledger (.swallowkit/artifacts.json) found. Artifact-level drift is unknown for this project.",
      repairAction: "Run scaffold (or apply) once with the current SwallowKit version to initialize the artifact ledger.",
    });
  }

  await detectManifestDrift(projectRoot, findings);

  return {
    ledgerFound: ledger !== null,
    findings: findings.sort((a, b) => a.kind.localeCompare(b.kind) || (a.path ?? "").localeCompare(b.path ?? "")),
    checkedArtifacts: ledger?.artifacts.length ?? 0,
  };
}
