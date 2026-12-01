# Agent instructions: CRM and Memberships

This is `@cherwell/emdash-crm` (registry slug `crm`) in the `cherwell-studio/emdash-plugins` monorepo.

## Read first

- `../../skills/creating-plugins/SKILL.md`, completely, before any change. It explains how sandboxed EmDash plugins, capabilities, routes, storage and Block Kit work.
- `emdash-plugin.jsonc` (identity, capabilities, storage, admin pages, settings) and `src/plugin.ts` (hooks, routes, MCP tools).

## Layout

- `src/plugin.ts`: hooks (`plugin:activate`, `cron`), routes and MCP tools.
- `src/records.ts`, `memberships.ts`, `claims.ts`, `member.ts`, `privacy.ts`, `importer.ts`: the logic behind them.
- `src/admin.ts` and `src/strings.ts`: the Block Kit admin pages and their text.
- `src/astro.ts` and `src/assertion.ts`: site helpers, exported as `@cherwell/emdash-crm/astro` and `@cherwell/emdash-crm/assertion`. They run on the site, not in the sandbox. tsdown compiles them to `dist/helpers`.
- `tests/plugin.test.ts`: runtime tests through `@emdash-cms/plugin-test`.

## Rules

- The shared kit is `@cherwell/emdash-kit` (`packages/kit`). It is bundled into the plugin at build time. Keep it a devDependency; never make it a runtime dependency.
- Keep `emdash-plugin.jsonc` aligned with the code. Declare every capability and host the plugin uses, every storage collection and index it queries, and every setting it reads.
- Respect the call budget. Every route, hook and cron run is wrapped with `budgeted()` (28 host calls by default; cron runs use the `callBudget` setting). Going over writes a `kit:over:<name>` KV entry, and the `afterEach` in `tests/plugin.test.ts` fails any test that leaves one. Spread long work across cron runs instead of raising limits.
- Public routes face the internet. Validate input with zod. Claim routes answer the same whether or not a record exists; keep it that way.
- Member routes need only `content:read`, so check organisation membership and permissions inside the handler.
- Bump the version in `package.json` and add a CHANGELOG entry when runtime behaviour or the trust contract changes.
- Docs: British English, short sentences, no marketing words. Do not edit `docs/reference.md` or `llms.txt` by hand; they are generated.

## Commands

Run these after every change:

```sh
pnpm --filter @cherwell/emdash-crm validate
pnpm --filter @cherwell/emdash-crm typecheck
pnpm --filter @cherwell/emdash-crm test
pnpm --filter @cherwell/emdash-crm build
```

Then, at the repo root, `pnpm run docs` regenerates `docs/reference.md` and `llms.txt`; `pnpm docs:check` fails if they are out of date.
