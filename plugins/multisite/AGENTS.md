# Agent instructions: Multisite

This is `@cherwell/emdash-multisite` (registry slug `multisite`), one package in the `cherwell-studio/emdash-plugins` pnpm monorepo.

## Read first

- `../../skills/creating-plugins/SKILL.md`, completely. It covers the sandbox, capabilities, routes, Block Kit and tests.
- `emdash-plugin.jsonc` and `src/plugin.ts` before any change.

## Layout

- `src/plugin.ts`: hooks (`plugin:activate`, `cron`, `content:beforePublish`, `content:beforeSchedule`), routes, MCP tools, the admin pages and the editor panel. The default export is a `SandboxedPlugin`.
- `src/sites.ts`: the site model, setting defaults (`SETTINGS`), webhook `EVENTS`, site create/update/delete, entry sites, the no-site scan and the translation check.
- `src/strings.ts`: every user-facing string.
- `src/astro.ts`: the site helpers (`multisite`, `siteWhere`, `withSiteOverrides`, `sitemapXml`, `robotsTxt`, the language helpers), exported as `@cherwell/emdash-multisite/astro`. tsdown compiles it to `dist/helpers/astro.js` (see `tsdown.config.ts`). It runs in the site, not the sandbox.

## Shared kit

Shared code lives in `@cherwell/emdash-kit` (`packages/kit`): call budget, webhooks, audit, settings, custom fields and i18n. It is a devDependency, bundled at build. Never make it a runtime dependency. A kit change affects every plugin, so run their tests too.

## Manifest

- Keep `emdash-plugin.jsonc` aligned with the code: storage collections and indexes, admin pages, widget, editor panel and `settingsSchema` keys must match what `src/` uses.
- Declare every capability the code uses, with a comment saying why. Today: `schema:read`, `content:read`, `content:revisions:read`, `content:write`, `taxonomies:write`, `hooks.content-policy:register`, `network:request:unrestricted`.
- Keep `keywords` to five and `description` to 140 characters.

## The call budget

A Cloudflare sandbox allows about 30 host calls per request. Every route, hook and cron run goes through `budgeted()` from the kit, which records an overrun in KV under `kit:over:<name>`. The `afterEach` in `tests/plugin.test.ts` fails any test that leaves such a key. Batch work (the scan, bulk assignment, the translation check, webhook deliveries) must size itself with `budgetOf(ctx).remaining()` or `fits(n)` and stop rather than run over.

## Commands

From the repo root:

```sh
pnpm --filter @cherwell/emdash-multisite validate
pnpm --filter @cherwell/emdash-multisite typecheck
pnpm --filter @cherwell/emdash-multisite test
pnpm --filter @cherwell/emdash-multisite build
pnpm docs   # regenerates docs/reference.md and llms.txt
```

Run the four package commands before handing off, and `pnpm docs` when settings, routes, MCP tools or storage change. Never edit `docs/reference.md` or `llms.txt` by hand.

## Docs

`docs/overview.md` (max 1,800 characters), `docs/install.md` and `docs/faq.md` (max 1,900 each) feed the registry listing. Check with `wc -m`. Use example.com in examples.
