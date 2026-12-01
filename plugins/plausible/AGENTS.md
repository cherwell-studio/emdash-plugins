# Agent instructions: Plausible Analytics

This is `@cherwell/emdash-plausible` (registry slug `plausible`), one package in the `cherwell-studio/emdash-plugins` pnpm monorepo.

## Read first

- `../../skills/creating-plugins/SKILL.md`, completely. It covers the sandbox, capabilities, routes, Block Kit and tests.
- `emdash-plugin.jsonc` and `src/plugin.ts` before any change.

## Layout

- `src/plugin.ts`: the `page:fragments` hook, the `report` and `admin` routes and the MCP tool. The default export is a `SandboxedPlugin`.
- `src/config.ts`: setting defaults (`SETTINGS`) and the cleaned tag configuration. No imports, so the site helper can share it.
- `src/settings.ts`: reading settings, with a 30-second in-isolate cache for the page hook.
- `src/tag.ts`: the script tag for a page, as page fragments or HTML.
- `src/stats.ts`: Stats API v2 queries and the KV report cache.
- `src/admin.ts`: the Block Kit reports page and dashboard widget.
- `src/strings.ts`: every user-facing string.
- `src/astro.ts`: the site helpers `plausibleProxy` and `plausibleTag`, exported as `@cherwell/emdash-plausible/astro`. It runs in the site, not the sandbox, and must not import the kit.

## Rules specific to this plugin

- EmDash 1.6 runs `page:fragments` for in-process plugins only. Sandboxed installs draw the tag with `plausibleTag`.
- The page hook runs on every page render. It must never throw, and must stay at one host call (the settings read, cached).
- Everything written into the page comes through `tagConfig`, which refuses odd script paths, proxy paths and domains. Inline JSON goes through `scriptJson`.
- Reports read `plausible.io` only (`allowedHosts`). Supporting self-hosted Plausible for reports means `network:request:unrestricted`; say why in the manifest.

## Commands

From the repo root:

```sh
pnpm --filter @cherwell/emdash-plausible validate
pnpm --filter @cherwell/emdash-plausible typecheck
pnpm --filter @cherwell/emdash-plausible test
pnpm --filter @cherwell/emdash-plausible build
pnpm docs
```

## Docs

`docs/overview.md` (max 1,800 characters), `docs/install.md` and `docs/faq.md` (max 1,900 each) feed the registry listing. Check with `wc -m`. Use example.com in examples.
