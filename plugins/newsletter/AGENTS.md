# Agent instructions: Newsletter plugin

This is `@cherwell/emdash-newsletter` (registry slug `newsletter`) in the `cherwell-studio/emdash-plugins` monorepo.

## Read first

- `../../skills/creating-plugins/SKILL.md`, completely: how sandboxed EmDash plugins work.
- `emdash-plugin.jsonc` and `src/plugin.ts`: the trust contract and the runtime.

## Layout

- `src/plugin.ts`: hooks (`plugin:activate`, `cron`, `content:afterPublish`), routes and MCP tools.
- `src/subscribers.ts`: signup, confirm, preferences, bounces, import, export, erasure.
- `src/campaigns.ts`: drafts, digests, scheduling and batched sending under a KV lease.
- `src/model.ts`: storage types, settings defaults (`SETTINGS`), `subscriberId`, `originFor`.
- `src/admin.ts` and `src/strings.ts`: Block Kit admin pages and their strings.
- `src/astro.ts`: the site helpers, exported as `@cherwell/emdash-newsletter/astro`. tsdown compiles it to `dist/helpers` (see `tsdown.config.ts`). It runs in the site, not the sandbox.

## Rules

- The shared kit is `@cherwell/emdash-kit` (`packages/kit`). It is bundled into the build. Keep it a devDependency; never make it a runtime dependency.
- Keep `emdash-plugin.jsonc` aligned with the code. Declare every capability, host, storage collection and index, admin page and setting the code uses. A new setting needs a default in `SETTINGS` in `src/model.ts` too.
- Wrap every route, hook and cron run in `budgeted()` from the kit. Batch work asks `budgetOf(ctx)` before taking on more.
- The call budget: the `afterEach` in `tests/plugin.test.ts` fails any test where a run went over its host-call budget (a `kit:over:` key in KV). The default is 28 calls per run, the Cloudflare sandbox limit with a margin. Don't raise the budget to pass a test; split the work.
- Public routes (`subscribe`, `confirm`, `preferences`, `bounce`, `config`, `export`, `privacy/download`) face the internet. Validate input with zod and keep `subscribe` answering `{ ok: true }` for new and known addresses alike.
- Never store a full IP address or a plaintext confirmation token.
- Use British English in user-facing strings.

## Commands

Run from the repo root before handing off:

```sh
pnpm --filter @cherwell/emdash-newsletter validate
pnpm --filter @cherwell/emdash-newsletter typecheck
pnpm --filter @cherwell/emdash-newsletter test
pnpm --filter @cherwell/emdash-newsletter build
pnpm run docs
```

`pnpm run docs` regenerates `docs/reference.md` and `llms.txt` from the manifest and build. Don't edit those two by hand. `docs/overview.md`, `docs/install.md` and `docs/faq.md` are hand-written registry text with length limits (about 1,900 characters each).

Bump the version in `package.json` and add a `CHANGELOG.md` entry when runtime behaviour or the trust contract changes.
