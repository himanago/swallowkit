---
applyTo: "shared/models/**"
---

# Shared Models — Zod Schema Rules

The root `AGENTS.md` is the canonical contract. Files here are ai-authored
source-of-truth models, subject to the current result of
`{{runCmd}} swallowkit machine inspect boundaries`.

## Rules

- Define Zod schemas using `zod/v4` (`import { z } from 'zod/v4'`).
- Use the Zod pattern where the schema constant and inferred TypeScript type
  share the same name.
- `id` is a **required** string field: `id: z.string()`. Generated CRUD, UI,
  and repositories assume `id` is always present — do NOT make it optional.
- `createdAt` and `updatedAt` are **optional** string fields
  (`z.string().optional()`). The backend manages their values.
- Export a `displayName` string for UI display.
- create-model and plan/apply scaffold append missing model exports to
  `shared/index.ts`, including manually authored models. Manual exports are
  allowed; there are no managed markers and existing content is preserved.
- For relationships, use nested schemas rather than duplicating model shapes.
- For every new persistent model, follow the root `AGENTS.md` persistent-model
  workflow even with custom APIs. Preview creation with
  `{{runCmd}} swallowkit machine plan model <model> --overwrite never`, then
  apply the returned plan with
  `{{runCmd}} swallowkit machine apply model --plan <planId>`. This creates the
  schema and registers its Cosmos container migration with an explicit write
  preview. For a hand-written schema or skipped template, review
  `{{runCmd}} swallowkit machine plan model-infrastructure <model>`, then
  apply the returned plan with
  `{{runCmd}} swallowkit machine apply model --plan <planId>` to add
  infrastructure records without overwriting the schema or generating CRUD.
  Model-infrastructure plan/apply also synchronizes `.swallowkit/project.json`
  when the container is already registered. To repair only stale metadata,
  plan `model <existing-model> --overwrite never` and apply the reviewed plan;
  skipped schemas are preserved, with no CRUD or infrastructure generation
  and no Azure access.
  Use plan/apply scaffold only when CRUD is needed.
  Check the model, container Bicep, migration manifest, and artifact ledger
  correspondence, then inspect drift and verify project. For connector models,
  verify the external connector mapping instead of generating a Cosmos container.
  If generation is deferred, state why and what remains; verify fails while a
  required local migration is missing or stale. A passing verify checks local
  definitions, not whether Azure has been provisioned.
- After editing a partition key, refresh an unapplied generated container only
  through `machine plan model-infrastructure <model> --refresh-pending
  --resource-group <name>` (and `--subscription <id>` when needed), then apply
  the reviewed plan with `machine apply model --plan <planId>`. Planning performs
  read-only target-state and deployment-history checks.
  Applied, attempted, unknown, or user-modified migrations must not be rewritten.

## Optional model declarations (exact formats)

These are the only declarations SwallowKit parses from a model file:

```ts
// Cosmos DB partition key (default '/id'). Must reference a schema field.
export const partitionKey = '/learnerId';

// Role-based access control on generated CRUD (requires plan/apply auth first).
export const authPolicy = { roles: ['admin'] };
// or: { read: ['user'], write: ['admin'] } or: { policy: 'adminOnly' }

// Human-readable name for generated UI.
export const displayName = 'Learner';

// No standard CRUD (custom APIs only). The Cosmos container is still created.
export const scaffold = false;

// Bind the model to a configured external connector instead of Cosmos DB.
export const connectorConfig = {
  connector: 'mysql',
  table: 'learners',
  operations: ['list', 'get', 'create', 'update', 'delete'],
};
```

The full machine-readable contract:
`{{runCmd}} swallowkit machine inspect capabilities`

An explicit `authPolicy` without authentication blocks plan/apply/scaffold with
`auth-policy-without-auth` before writing files. Follow `nextActions` to configure
auth, then re-plan. Do not drop a required guard to bypass the prerequisite.
For named `auth.schemes`, use named authorization policies selecting schemes
and roles, referenced by `policy` or read/write names. Role-only declarations
block with `auth-policy-requires-named-policy` rather than emitting missing helpers.

After changing a model, do not manually patch generated artifacts.

## After changing a model

- The shared package is consumed via its built `dist/`. `verify project`
  rebuilds it automatically, but if you typecheck manually, build the shared
  package first — "no exported member" errors usually mean a stale `dist/`.
- If `dev-seeds/` exists, update the seed JSON. Follow the root `AGENTS.md`
  development seed workflow and its data-safety rules. Seeds are only applied by
  running `{{runCmd}} swallowkit dev --seed-env <environment>`; editing the
  JSON alone does nothing.

Use the `swallowkit-modify-model` Agent Skill when available. Otherwise follow
`.swallowkit/workflows/modify-model.md`.

The normal agent workflow is:

```text
inspect drift → plan scaffold → apply scaffold → verify project
```

Prefer the equivalent `swallowkit_*` MCP tools; use the machine interface as the
fallback. Stop for any `requires-human` result.
