# Agent instructions: Affiliate Links

This is `@cherwell/emdash-affiliates` (registry slug `affiliates`) in the Cherwell Studio EmDash plugins monorepo.

## Before you edit

- Read `../../skills/creating-plugins/SKILL.md` completely. It covers the sandbox runtime, capabilities, routes, storage and the test hosts.
- Read `emdash-plugin.jsonc` and `src/plugin.ts`. The manifest is the trust contract; `src/plugin.ts` holds the hooks, routes and MCP tools.

## Layout

- `src/plugin.ts`: hooks (`plugin:activate`, `cron`, `content:afterSave`, `content:afterDelete`), routes, MCP tools and the stored-data migrations.
- `src/core.ts`: programmes, managed links, clicks, conversions, imports, sync.
- `src/report.ts`: the daily totals in KV (`day:<date>` for clicks, `conv:<date>` for conversions), the report and period comparison, CSV exports, and migration 1 (counting older conversions into the totals). `src/source.ts`: traffic channels from a click's own request. Pure.
- `src/networks.ts`: each network's settings, link builder and export mapping. `src/connectors.ts`: reporting-API sync.
- `src/match.ts`: which links are affiliate links, and placements. Pure; shared by the plugin and the site helper.
- `src/routing.ts`: where a managed link sends one click (country, split-test arm by click ID, default), tags. Pure. `src/currency.ts`: manual exchange rates and converted totals. Pure.
- `src/opportunities.ts`: outbound links per entry (`out:<collection>:<id>`), the ranked Opportunities list and the background content scan (`scan:state`).
- `src/panel.ts`: the editor panel (`admin.editorPanels`, route `panel`). `src/alerts.ts`: the weekly summary, alerts and their emails and webhook events (`summary:due`, `summary:last`).
- `src/admin.ts`, `src/strings.ts`: Block Kit admin screens and their strings. `src/model.ts`: types, settings defaults, webhook event names.
- `src/astro.ts`: the site helpers (`affiliates()`, `goRoute()`, `sourceScript`), exported as `@cherwell/emdash-affiliates/astro`. tsdown compiles `src/astro.ts` and `src/match.ts` to `dist/helpers`. They run in the site, not the sandbox.

## Rules

- The shared kit is `@cherwell/emdash-kit` (`packages/kit`). It is a dev dependency, bundled into `dist/plugin.mjs` at build. Never make it a runtime dependency.
- Keep `emdash-plugin.jsonc` aligned with the code. Declare every capability and every network host the plugin uses. A new setting goes in both `admin.settingsSchema` and `SETTINGS` in `src/model.ts`.
- Wrap every route, hook and cron handler in `budgeted(ctx, name)` from the kit.
- The call budget: no route, hook or cron run may make more host calls than the sandbox allows. The kit records an overrun in KV as `kit:over:<name>`, and the `afterEach` in `tests/plugin.test.ts` fails the test if any such key exists. Background work (imports, sync, health checks, webhook delivery) must check `budgetOf(ctx).fits(n)` and continue on the next run.
- Bump `version` in `package.json` and add a `CHANGELOG.md` entry when runtime behaviour or the trust contract changes.
- Never point docs or examples at a real customer site; use example.com.

## Commands

```sh
pnpm --filter @cherwell/emdash-affiliates validate
pnpm --filter @cherwell/emdash-affiliates typecheck
pnpm --filter @cherwell/emdash-affiliates test
pnpm --filter @cherwell/emdash-affiliates build
```

Run all four before handing off. Then, from the repo root, run `pnpm run docs` to regenerate `docs/reference.md` and `llms.txt` from the build output. Don't edit those two by hand. `pnpm check` at the root runs everything, including `pnpm docs:check`.

- Tracking stays cookie-free: no visitor ID, IP address or cookie, and only host names and paths from referrers. Placement and source parameters stop at `/go/`; never pass them to the merchant.
- Reports read the daily totals, never raw clicks. A new report dimension goes in the totals (with a cap per day) and in the click or conversion record, and in `NEW_DIMS` so days counted before it read as "not recorded".
- A split test's arm comes from the click ID, never a cookie. The visitor's country only chooses among stored destinations.
- Anything that changes where a link sends people (countries, split tests) is for administrators only, in the route and on the admin screen.

## Docs

`docs/overview.md`, `docs/install.md` and `docs/faq.md` are the registry listing sections. Keep each under 2,000 characters. Update them and `README.md` when a feature, setting, route or MCP tool changes.
