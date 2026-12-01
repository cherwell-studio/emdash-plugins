# Agent instructions: Short Links

This is `@cherwell/emdash-shortlinks` (registry slug `shortlinks`), one package in the `cherwell-studio/emdash-plugins` pnpm monorepo.

## Read first

- `../../skills/creating-plugins/SKILL.md`, completely. It covers the sandbox, capabilities, routes, Block Kit and tests.
- `emdash-plugin.jsonc` and `src/plugin.ts` before any change.

## Layout

- `src/plugin.ts`: hooks (`plugin:activate`, `cron`), routes and MCP tools. The default export is a `SandboxedPlugin`.
- `src/links.ts`: the link model, setting defaults (`SETTINGS`), create, update, delete, resolve, counting and reports.
- `src/admin.ts`: Block Kit admin pages and the dashboard widget.
- `src/importer.ts`: the CSV import queue in KV.
- `src/strings.ts`: every user-facing string.
- `src/astro.ts`: the site helper `shortlinkRoute`, exported as `@cherwell/emdash-shortlinks/astro`. tsdown compiles it to `dist/helpers/astro.js` (see `tsdown.config.ts`). It runs in the site, not the sandbox.

## Shared kit

Shared code lives in `@cherwell/emdash-kit` (`packages/kit`): call budget, webhooks, audit, signing, CSV, PNG, settings and i18n. It is a devDependency, bundled at build. Never make it a runtime dependency. A kit change affects every plugin, so run their tests too.

## Manifest

- Keep `emdash-plugin.jsonc` aligned with the code: storage collections and indexes, admin pages, widgets and `settingsSchema` keys must match what `src/` uses.
- Declare every capability the code uses. Today: `content:read` (entry targets) and `network:request:unrestricted` (webhooks). Comment why for any new one.
- Keep `keywords` to five and `description` to 140 characters.

## The call budget

A Cloudflare sandbox allows about 30 host calls per request. Every route, hook and cron run goes through `budgeted()` from the kit, which records an overrun in KV under `kit:over:<name>`. The `afterEach` in `tests/plugin.test.ts` fails any test that leaves such a key. Batch work (imports, webhook deliveries) must check `budgetOf(ctx).fits(n)` and stop rather than run over.

## Stored data

1.0 is the first released shape. A change to stored records adds a step to `MIGRATIONS` in `src/plugin.ts` (bounded, idempotent, returning `false` until finished) and a test for it.

## Commands

From the repo root:

```sh
pnpm --filter @cherwell/emdash-shortlinks validate
pnpm --filter @cherwell/emdash-shortlinks typecheck
pnpm --filter @cherwell/emdash-shortlinks test
pnpm --filter @cherwell/emdash-shortlinks build
pnpm run docs   # regenerates docs/reference.md and llms.txt
```

Run the four package commands before handing off, and `pnpm run docs` when settings, routes, MCP tools or storage change. Never edit `docs/reference.md` or `llms.txt` by hand.

## Docs

`docs/overview.md` (max 1,800 characters), `docs/install.md` and `docs/faq.md` (max 1,900 each) feed the registry listing. Check with `wc -m`. Use example.com in examples.
