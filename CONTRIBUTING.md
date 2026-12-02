# Contributing

Thanks for helping. Bug reports, fixes, translations and new network or provider integrations are all welcome.

## Set up

You need Node 22 or later and pnpm 10.

```sh
pnpm install
pnpm check
```

`pnpm check` validates every manifest, typechecks, builds, runs the tests and checks the generated docs. CI runs the same.

## Making a change

1. Work in one plugin: `pnpm --filter @cherwell/emdash-<slug> test` (or `typecheck`, `build`, `dev`).
2. Keep `emdash-plugin.jsonc` in step with the code. Declare every capability you use and say why in the comment above `capabilities`.
3. Stay within the call budget (see [How the plugins are built](docs/architecture.md#the-call-budget)). Tests fail if a route, hook or cron goes over.
4. Add or change tests: unit tests in `tests/unit/` (fast, in Node, measured for coverage) and, for anything that depends on the host, a sandbox test in `tests/`. Test through routes, hooks and exported functions, not internals. `pnpm --filter @cherwell/emdash-<slug> coverage` must stay at 100% of lines, statements, functions and branches. Delete code that can never run rather than testing around it.
5. If you changed a manifest, a route, an MCP tool or a site helper, run `pnpm build && pnpm run docs` and commit the regenerated files.
6. Update the plugin's README, and its `docs/install.md` or `docs/faq.md` if they're affected. Each registry page must stay under 2,000 characters.
7. Add a changeset: `pnpm changeset`, pick the plugin and the bump, and write one line for the changelog.

## Style

- TypeScript, tabs, ES modules, Web APIs only in plugin code.
- Errors are stable codes (`{ ok: false, error: "CODE" }`); messages for people come from the plugin's `strings.ts`, in English first.
- Docs are plain British English: short sentences, active voice, exact names for routes, settings and exports. No marketing words.

## Releasing

Maintainers only.

- **npm:** every push to `main` runs `.github/workflows/release.yml`. While there are unreleased changesets it opens (and keeps up to date) a "Version packages" pull request. Merging that pull request publishes each package whose new version isn't on npm yet, with provenance, tags it (`@cherwell/emdash-crm@1.1.0`) and makes a GitHub release from its changelog entry. It publishes through npm trusted publishing, with no stored token: on npmjs.com, each package's Settings ▸ Trusted publishing names GitHub Actions, `cherwell-studio/emdash-plugins` and `release.yml`. A new package can't be set up until it exists, so publish its first version by hand (`pnpm build`, then `pnpm publish --access public` from its folder, with 2FA), then add the trusted publisher. The repository also needs Settings ▸ Actions ▸ General ▸ "Allow GitHub Actions to create and approve pull requests" for the "Version packages" pull request.
- **Checks:** pull requests run `.github/workflows/ci.yml`: Biome lint (`pnpm lint`; warnings are reported, errors fail), a changeset check (add one with `pnpm changeset`, or `pnpm changeset --empty` for a change nobody using the packages will notice; a pull request that sets versions by hand takes the `no changeset` label), and validate, typecheck, build, test and pack on Node 22 and 24, with coverage and the generated docs on Node 22. `pnpm check` runs the same locally.
- **EmDash registry:** each plugin's `emdash-plugin.jsonc` names the publisher's DID. Run `pnpm --filter @cherwell/emdash-<slug> exec emdash-plugin release setup` once to create the registry release workflow; after that, registry releases follow the same Changesets release. The registry limits each file in a bundle to 128 KB, so run `pnpm --filter @cherwell/emdash-<slug> bundle` before a release to check.

## Code of conduct

Be kind and assume good faith. Harassment or discrimination of any kind isn't accepted in issues, pull requests or discussions. Report problems to the maintainers through a private security advisory if needed.
