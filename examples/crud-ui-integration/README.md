# Rondine CRUD integration sample

Use these application-owned files in an existing SwallowKit Next.js App Router project. This is a presentation/configuration sample, not a second generated application.

1. Configure authentication with `swallowkit plan auth` / `swallowkit apply auth`; use the existing application identity setup and grant the test principal the `editor` role. Use `machine inspect capabilities` for provider-specific setup.
2. Place `editorial-brief.ts` in `shared/models/` if this model does not already exist. Keep an existing model and its API/schema contract when migrating.
3. Merge `ui` from `ui-config.cjs` into `swallowkit.config.js` (JSON projects use the equivalent object in `swallowkit.config.json`). Keys are PascalCase model names. No init flags are needed; settings are optional on existing and new projects.
4. Copy `owner-layout.tsx` to `app/owner/layout.tsx`, and `owner.css` to `app/owner/owner.css`, or use your existing layout and equivalent theme classes. Add an application-owned `app/owner/page.tsx` for the list's return destination.
5. Run `swallowkit plan scaffold editorial-brief`, review new paths, old UI deletes and conflicts, then `swallowkit apply scaffold --plan <planId>`. Add `--approve` only after reviewing modified or untracked files. An old 2.1.3 project without an artifact ledger requires approval for the exact legacy CRUD files too.
6. Build shared first, then Functions and the Next.js application; run `swallowkit machine verify project`. Start the application's normal local environment with its isolated test data.

Check the four screens beneath the owner header/navigation:

| Screen | URL | Return/cancel | Save success |
| --- | --- | --- | --- |
| List | `/owner/editorial-brief` | `/owner` | n/a |
| Detail | `/owner/editorial-brief/<id>` | list | n/a |
| Create | `/owner/editorial-brief/new` | list | list |
| Edit | `/owner/editorial-brief/<id>/edit` | record detail | record detail |

The generator encodes IDs in links and `{id}` navigation targets. Try an ID containing spaces or non-ASCII characters. Confirm invalid input stays on the form, failed saves stay on the form, delete asks for confirmation and removes the row, and an unauthorized principal cannot write through the BFF or backend. Re-plan after applying: unchanged configuration produces no UI changes and leaves this layout/CSS intact. BFF remains `/api/editorialBrief`; backend and Cosmos definitions do not move.

When `classNames` is present it replaces **all** generated utility classes; unspecified slots become empty. Use the complete slots in this sample for layout and styling. Import CSS in an application-owned layout/global entry. Button-shaped links use the `link` slot. Delete confirmation uses the browser dialog; themed server and validation errors render inline through `error`.

Old generated routes are deleted, not redirected. Add application-owned redirects to `next.config.ts` if bookmarks must survive:

```ts
async redirects() {
  return [
    { source: '/editorial-brief', destination: '/owner/editorial-brief', permanent: false },
    { source: '/editorial-brief/:path*', destination: '/owner/editorial-brief/:path*', permanent: false },
  ];
}
```

Preserve other Next.js options and existing redirects. SWA authentication rules must protect the exact old/new root and `/root/*` descendants, with narrower child rules before wildcard rules. Do not use `/editorial-brief*`, which also matches sibling routes. Pure SWA authentication adds new UI protection while preserving existing specific rules; mixed or external-token authentication continues using its provider's UI/BFF guards and requires application-owned edge rules as appropriate. Verify signed-out, wrong-role and allowed-role flows in the deployed SWA environment before relying on redirects.

React uses the same `ui.models` settings and generated `src/pages/owner/editorial-brief/routes.tsx`. Its automatic route loader handles the configured paths. For an existing owner layout, compose that route under a React Router layout route with `<Outlet />` in the application-owned router (and remove its duplicate automatic registration). Next.js layout files do not apply to React. See the English/Japanese scaffold guides for the configuration contract.
