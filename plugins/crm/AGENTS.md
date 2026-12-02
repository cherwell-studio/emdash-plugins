# Agent instructions: CRM

This is `@cherwell/emdash-crm` (registry slug `crm`) in the `cherwell-studio/emdash-plugins` monorepo. It holds organisations, people, their roles, a timeline, tasks, imports and data requests, and exposes a service API to plugins that build on it. Memberships (`plugins/memberships`, `@cherwell/emdash-memberships`) is one; listing claims and a members area are private plugins elsewhere. None of them live here.

## Read first

- `../../skills/creating-plugins/SKILL.md`, completely, before any change. It explains how sandboxed EmDash plugins, capabilities, routes, storage and Block Kit work.
- `../../docs/architecture.md` for this repository's rules, and `../../docs/crm-service.md`, the service API contract other plugins rely on.
- `emdash-plugin.jsonc` (identity, capabilities, storage, admin pages, settings) and `src/plugin.ts` (hooks, routes, MCP tools).

## Layout

- `src/plugin.ts`: hooks (`plugin:activate`, `cron`), routes and MCP tools.
- `src/service.ts`: the `service/*` routes' logic and input shapes.
- `src/records.ts`, `privacy.ts`, `importer.ts`: organisations, people, links, timeline and tasks; data requests; CSV import.
- `src/model.ts`: record types, settings, roles and permissions.
- `src/admin.ts` and `src/strings.ts`: the Block Kit admin pages and their text.
- `tests/plugin.test.ts`: tests through EmDash's real sandbox (`@emdash-cms/plugin-test`). `tests/unit/`: the source against `@cherwell/emdash-kit/testing`, which coverage measures.

There are no site helpers: the package exports only the plugin.

## Rules

- The shared kit is `@cherwell/emdash-kit` (`packages/kit`). It is bundled into the plugin at build time. Keep it a devDependency; never make it a runtime dependency.
- Keep `emdash-plugin.jsonc` aligned with the code. Declare every capability the plugin uses, every storage collection and index it queries, and every setting it reads.
- Respect the call budget. Every route, hook and cron run is wrapped with `budgeted()` (28 host calls by default; cron runs use the `callBudget` setting). Going over writes a `kit:over:<name>` KV entry, and both test projects fail any test that leaves one. Spread long work across cron runs instead of raising limits.
- The service API is a contract. Change `docs/crm-service.md` with it, keep changes additive where you can, and check `plugins/memberships` still works. Every `service/*` route checks the Service key before anything else and validates input with zod.
- Don't bring memberships, claims or member routes back into the CRM. A feature that needs CRM data belongs in a plugin that calls the service API.
- Privacy export and erasure cover only the CRM's own records.
- Add a changeset when runtime behaviour or the service contract changes.
- Docs: British English, short sentences, no marketing words. Do not edit `docs/reference.md`, `docs/security.md` or `llms.txt` by hand; they are generated. `docs/overview.md`, `docs/install.md`, `docs/faq.md` and `CHANGELOG.md` stay under 2,000 characters each.

## Commands

Run these after every change:

```sh
pnpm --filter @cherwell/emdash-crm validate
pnpm --filter @cherwell/emdash-crm typecheck
pnpm --filter @cherwell/emdash-crm test
pnpm --filter @cherwell/emdash-crm coverage
pnpm --filter @cherwell/emdash-crm build
```

Then, at the repo root, `pnpm build && pnpm run docs` regenerates `docs/reference.md`, `docs/security.md` and `llms.txt`; CI fails if they are out of date.
