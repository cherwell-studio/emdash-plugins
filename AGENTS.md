# Agent instructions

This repository holds Cherwell Studio's open-source EmDash CMS plugins: one package per plugin in `plugins/<slug>`, a shared kit in `packages/kit`, and generators in `scripts/`.

## Before you change anything

- Read [`skills/creating-plugins/SKILL.md`](skills/creating-plugins/SKILL.md): how EmDash sandboxed plugins work (capabilities, routes, storage, Block Kit, limits).
- Read [`docs/architecture.md`](docs/architecture.md): this repository's rules (call budget, shared kit, site helpers, generated docs).
- Read the plugin's own `AGENTS.md`, `emdash-plugin.jsonc` and `src/plugin.ts`.

## Rules

- Plugin runtime code uses Web APIs only. No Node built-ins.
- Declare every capability and host in `emdash-plugin.jsonc`, with a reason in the comment above `capabilities`.
- Import shared code from `@cherwell/emdash-kit`. It's bundled at build time; never add it as a runtime dependency.
- Stay within the call budget. Tests fail if any invocation leaves a `kit:over:*` key; split the work instead of raising the budget.
- Tests come in two projects per plugin: `sandbox` (`tests/*.test.ts`, the real host on workerd) and `unit` (`tests/unit/**`, source in Node against `@cherwell/emdash-kit/testing`). Coverage (`pnpm coverage`) must stay at 100% of lines, statements, functions and branches. Delete code that can never run rather than adding `v8 ignore` comments.
- Don't edit generated files: `docs/reference.md`, `docs/security.md`, `llms.txt`, `llms-full.txt`, and the plugin table in `README.md`. Run `pnpm build && pnpm run docs`.
- Registry pages (`docs/overview.md`, `docs/install.md`, `docs/faq.md`, `CHANGELOG.md`) must stay under 2,000 characters each.
- Add a changeset (`pnpm changeset`) for any change a user would notice.

## Commits

- One line only: a Conventional Commits subject (`feat: …`, `fix: …`, `chore: …`, `ci: …`, `docs: …`, `test: …`), at most 72 characters. No body, no description.
- No attribution of any kind: no `Co-Authored-By` trailer, no "Generated with" line, no session links, in commits or pull requests.

## Commands

```sh
pnpm install
pnpm check                                   # everything CI runs
pnpm --filter @cherwell/emdash-<slug> test   # one plugin: validate, typecheck, test, test:unit, coverage, build, dev
pnpm coverage                                # unit tests with coverage, every package
pnpm build && pnpm run docs                      # regenerate references and llms.txt
pnpm assets                                  # redraw icons and banners
```
