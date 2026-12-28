<img src="assets/social-preview.png" alt="EmDash plugins by Cherwell Studio: Affiliate Links, CRM and Memberships, Newsletter, Short Links and Plausible Analytics">

# EmDash plugins by Cherwell Studio

Open-source plugins for [EmDash CMS](https://emdashcms.com), built for running real visitor-facing websites: earn from affiliate links, keep a CRM of the businesses you work with, give CRM clients financial plans and a planning dashboard, run memberships, send a consent-first newsletter, make short links and QR codes, and see your Plausible analytics.

Every plugin runs in EmDash's sandbox with only the capabilities it declares, keeps its data in EmDash plugin storage, and comes with an admin UI, a JSON API, MCP tools for AI agents and small helpers for your Astro site. MIT licence.

<!-- plugins:start -->
| | Plugin | What it does | Package |
| --- | --- | --- | --- |
| <img src="plugins/affiliates/assets/icon.png" alt="" width="40"> | **[Affiliate Links](plugins/affiliates)** | Earn from links you already write: Awin, CJ, Impact, Booking.com and more, sponsored links, click IDs, conversions by page. | [`@cherwell/emdash-affiliates`](https://www.npmjs.com/package/@cherwell/emdash-affiliates) |
| <img src="plugins/crm/assets/icon.png" alt="" width="40"> | **[CRM](plugins/crm)** | Organisations, people and their roles, with a timeline, tasks, imports, data requests and a service API for plugins that build on it. | [`@cherwell/emdash-crm`](https://www.npmjs.com/package/@cherwell/emdash-crm) |
| <img src="plugins/memberships/assets/icon.png" alt="" width="40"> | **[Memberships](plugins/memberships)** | Membership terms for the organisations and people in your CRM, with renewal reminders, lapses and a CSV import. | [`@cherwell/emdash-memberships`](https://www.npmjs.com/package/@cherwell/emdash-memberships) |
| <img src="plugins/newsletter/assets/icon.png" alt="" width="40"> | **[Newsletter](plugins/newsletter)** | Consent-first newsletter: double opt-in, topics, a preference centre, scheduled batched campaigns, digests, bounces and erasure. | [`@cherwell/emdash-newsletter`](https://www.npmjs.com/package/@cherwell/emdash-newsletter) |
| <img src="plugins/plausible/assets/icon.png" alt="" width="40"> | **[Plausible Analytics](plugins/plausible)** | Plausible Analytics for EmDash: the tracking script served from your own domain, and visitor reports in the admin. | [`@cherwell/emdash-plausible`](https://www.npmjs.com/package/@cherwell/emdash-plausible) |
| <img src="plugins/shortlinks/assets/icon.png" alt="" width="40"> | **[Short Links](plugins/shortlinks)** | Short, trackable links and QR codes for print, social and email, with campaign reports and no tracking cookies. | [`@cherwell/emdash-shortlinks`](https://www.npmjs.com/package/@cherwell/emdash-shortlinks) |
| <img src="plugins/wealth/assets/icon.png" alt="" width="40"> | **[Wealth](plugins/wealth)** | Financial plans for CRM clients: net worth, cash flow, goals, projections, rule-based plan checks, reviews and a client dashboard. | [`@cherwell/emdash-wealth`](https://www.npmjs.com/package/@cherwell/emdash-wealth) |
<!-- plugins:end -->

## Install a plugin

From your EmDash admin: **Plugins ▸ Browse**, search for the plugin, and approve the capabilities it asks for.

Or from npm, then register it in `astro.config.mjs`:

```sh
npm install @cherwell/emdash-shortlinks
```

```js
import { defineConfig } from "astro/config";
import emdash from "emdash/astro";
import shortlinks from "@cherwell/emdash-shortlinks";

export default defineConfig({
	integrations: [emdash({ sandboxed: [shortlinks] })], // or plugins: [shortlinks] to run in-process
});
```

Most plugins also need a line or two in your site (a route, a form handler, a server key that matches a setting). Each plugin's `docs/install.md` has the exact steps, and [Getting started](docs/getting-started.md) walks through one end to end.

## Documentation

- **Each plugin:** a README (what it does and how to set it up), `docs/install.md`, `docs/faq.md`, and `docs/reference.md`, an exact reference of every setting, capability, route, MCP tool and site helper, generated from the code.
- **[Getting started](docs/getting-started.md):** install a plugin, wire its helpers, check it works.
- **[How the plugins are built](docs/architecture.md):** the sandbox, capabilities, the shared kit, call budgets and tests.
- **[The CRM service API](docs/crm-service.md):** how Memberships and your own plugins build on the CRM.
- **[Email templates](docs/emails.md):** how a site rewrites the emails a plugin sends, and how a plugin offers them.
- **[The kit](docs/kit.md):** the shared library every plugin is built from, module by module.
- **[Testing](docs/testing.md):** the sandbox and unit projects, the in-memory context and the fake CRM.
- **For AI agents:** [`llms.txt`](llms.txt) indexes everything; [`llms-full.txt`](llms-full.txt) is every README and reference in one file. Each plugin has its own `llms.txt` too. Agents working in this repository start at [`AGENTS.md`](AGENTS.md).

## Develop

You need Node 22 or later and pnpm 10.

```sh
pnpm install
pnpm check        # validate manifests, typecheck, build, test, and check generated docs
```

Work on one plugin with `pnpm --filter @cherwell/emdash-<slug> <validate|typecheck|test|build|dev>`. Tests run each plugin through EmDash's real sandbox (Worker Loader and the host bridge, on workerd), so what passes here behaves the same on Cloudflare.

After changing a manifest, routes or a site helper, run `pnpm build && pnpm run docs` to regenerate the references and `llms.txt` files; CI fails if they're out of date. See [CONTRIBUTING.md](CONTRIBUTING.md) for the rest.

## Repository layout

```text
plugins/<slug>/        one package per plugin
  emdash-plugin.jsonc  identity, capabilities, storage, settings, admin pages, registry listing
  src/plugin.ts        the sandboxed runtime: hooks, routes, admin UI
  src/astro.ts         site helpers, compiled to dist/helpers
  tests/               run through EmDash's sandbox on workerd
  docs/                install, FAQ, overview, generated reference
  assets/              icon and banner for the registry
packages/kit/          the shared library every plugin bundles at build time (docs/kit.md)
skills/                the EmDash plugin-authoring skill, for AI agents
scripts/               docs and asset generators
```

## Security

Report vulnerabilities privately through [GitHub security advisories](https://github.com/cherwell-studio/emdash-plugins/security/advisories/new). See [SECURITY.md](SECURITY.md).

## Licence

MIT © [Cherwell Studio](https://cherwell.studio).
