# Documentation versions

This site documents the stable SwallowKit **2.x** release, currently `2.2.0`.
It differs from the legacy **1.x** release. Do not apply these instructions unchanged to a project created with 1.x.

## New in 2.2.0

- Integrate generated Next.js App Router CRUD into existing layouts with per-model `ui.models.ModelName.basePath`. React supports the same UI paths, theme classes, and navigation settings through React Router.
- Apply application-owned CSS with `classNames` and configure list/detail back links and create/edit cancel and success destinations with `navigation`. Record IDs in detail targets are URL-encoded. BFF, Functions, Cosmos, validation, and authorization contracts remain unchanged.
- Migrate existing model UI with standard `plan scaffold` / `apply scaffold`. Plans show old UI deletions, new paths, conflicts, and approval requirements; modified and untracked files remain protected. Pure SWA authentication protects exact UI roots and slash-delimited descendants while preserving specific child restrictions.
- See the [scaffold integration guide](./scaffold-guide.md#integrate-crud-into-application-layouts-and-themes), the `examples/crud-ui-integration` sample, and `machine inspect capabilities` for the complete configuration and migration workflow. Projects without UI settings retain their existing output and default behavior.

## Fixes in 2.1.3

- On Windows, provision checkpoint project paths are normalized and compared without case sensitivity. CLI and MCP can inspect or resume the same checkpoint and create new provision plans even when their working directories use different drive or directory casing. Checkpoints belonging to another project remain blocked.

## Fixes in 2.1.2

- Python update endpoints for models with a partition key other than `/id` no longer fail with `KeyError: '_self'` (HTTP 500). Query results from the Cosmos DB Emulator (vNext) omit `_self`, so the item is now replaced by `id`.
- Update endpoints for models with a partition key other than `/id` reject changes to the partition key value with `400` in TypeScript, C#, and Python. Previously, TypeScript could create a duplicate item in another partition, and C#/Python returned an error that did not explain the cause. Cosmos DB partition key values are immutable; to change one, delete the item and create it again. Regenerate existing projects with `scaffold` to apply these fixes.

## Fixes in 2.1.1

- Model infrastructure plans resolve PascalCase schema names to kebab-case model files, including names suggested by project verification.
- Next.js `init` excludes `shared/dist/**` from ESLint. Existing projects can add `"shared/dist/**"` to `globalIgnores` in `eslint.config.mjs` to keep compiled CommonJS output out of lint checks.

## Choose a release line

| Release line | npm selector | Documentation |
| --- | --- | --- |
| Stable 2.x | `latest` dist-tag | Covered by this site. React + Vite and its SWA managed Functions BFF are available. |
| Legacy 1.x | `1` version selector | Outside this site's scope. Use the documentation for your installed version. |
| Prerelease 2.x | `beta` dist-tag | For testing upcoming 2.x changes. |

Next.js remains the default. Existing configurations without `frontend.framework` retain Next.js.
To select React, initialize with 2.x and pass `--frontend react`.

## Create a 2.x project

```sh
npx swallowkit init my-app --frontend react --package-manager npm
cd my-app
npx swallowkit --version
```

For pnpm, initialize with `pnpm dlx swallowkit init my-app --frontend react --package-manager pnpm`.
Inside the project, use `pnpm exec swallowkit ...`.
Omitting the version tag also selects the stable npm release.

For a reproducible version, use the explicit package selector `swallowkit@2.2.0`, for example:

```sh
npx swallowkit@2.2.0 init my-app --frontend react --package-manager npm
```
Running `init` again in an existing 1.x project is not a migration procedure. Review dependency,
configuration, and generated-file differences, then validate the migration on a separate branch.

## Check your installed version

Run `npx swallowkit --version` or `pnpm exec swallowkit --version` from the project root.
Use `npm view swallowkit dist-tags` to inspect the published release lines.
The MCP server may use a different version; see [MCP version selection](./ai-mcp-guide.md#mcp-version-selection).

For 1.x, see the [1.x documentation source](https://github.com/himanago/swallowkit/tree/maintenance/1.x/docs).
This site's examples do not promise compatibility with 1.x commands or generated applications.
