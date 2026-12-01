# Multisite for EmDash

<img src="assets/icon.png" alt="" width="96" align="right">

**Several sites on their own domains, one EmDash install, one pool of content.**

Serve several websites on their own domains from one EmDash install and one pool of content. Each entry says which sites it appears on, and can be worded differently on each. Each site has its own domains, locale, settings, sitemap and robots.txt. Editors work in one admin.

- **Sites in the admin.** Name, key, domains (the first is canonical), languages, plus any per-site fields you define, such as brand colour, analytics id or contact email. Changes reach your site within a minute.
- **One content pool.** Sites are terms of a `site` taxonomy, so EmDash's own filtering does the work (`where: { site: "north-shore" }`), and editors tick sites in the entry's Site box or the **Sites** panel.
- **Per-site wording.** Choose which fields may differ per site, for example a listing's summary or tip. The panel edits them, and the site kit applies only those fields, so an override can never change an entry's id, slug, status or SEO.
- **A rule that keeps things tidy.** Shared entries can't be published or scheduled until they name a site. A background scan finds entries that aren't on any site yet and assigns them in bulk.
- **Proper multi-domain behaviour:**
  - each host resolves to its site
  - secondary domains redirect (301) to the canonical one
  - unknown hosts get a 404 (in production)
  - responses carry `Vary: Host` unless they already set `Vary`
  - a `cacheTags()` helper names the site in route-cache tags
  - per-host sitemap and robots helpers
  - hreflang alternates when an entry appears on sites in different languages
- **For teams and tools:** an API, MCP tools, signed webhooks and an audit trail.

## Documentation

- [Overview](docs/overview.md): what it does and who it is for.
- [Installation](docs/install.md): install and wire up your site.
- [FAQ](docs/faq.md): common questions.
- [Reference](docs/reference.md): every setting, route, MCP tool and storage collection, generated from the code.
- [llms.txt](llms.txt): the same facts for AI agents.

## Install

From the EmDash registry: **Admin ▸ Plugins ▸ Browse**, then search for *Multisite*. Or from npm:

```sh
npm install @cherwell/emdash-multisite
```

1. Add a taxonomy named `site` to the collections you share, in **Admin ▸ Taxonomies** or your seed file.
2. In the plugin's settings, list those collections under **Collections shared between sites**.
3. Add your sites on the **Sites** page.
4. Add the middleware:

```ts
// src/middleware.ts
import { multisite } from "@cherwell/emdash-multisite/astro";
import { defineMiddleware } from "astro:middleware";

const resolve = multisite({ dev: import.meta.env.DEV });
export const onRequest = defineMiddleware((ctx, next) => resolve(ctx as never, next));
```

In development (`dev: true`), add `?site=<key>` to any URL to switch sites. The choice is kept in a cookie. That switching is ignored in production, however the request arrives.

## Pages

```astro
---
import { getEmDashCollection, getEmDashEntry, getEntryTerms } from "emdash";
import { onSite, siteWhere, withSiteOverrides } from "@cherwell/emdash-multisite/astro";

const site = Astro.locals.site;

// A list: only this site's entries
const { entries } = await getEmDashCollection("listing", { where: siteWhere(site, { category: "stay" }) });

// One entry: 404 if it isn't on this site, then this site's wording
const { entry } = await getEmDashEntry("listing", Astro.params.slug);
if (!entry || !onSite(site, await getEntryTerms("listing", entry.data.id, "site"))) return Astro.rewrite("/404");
const data = withSiteOverrides(site, entry.data, ["summary", "tip"]);
---
```

### Sitemaps and robots per host

```ts
// src/pages/sitemap.xml.ts
import { getEmDashCollection } from "emdash";
import { siteUrl, siteWhere, sitemapXml } from "@cherwell/emdash-multisite/astro";

export async function GET({ locals }) {
	const site = locals.site;
	const { entries } = await getEmDashCollection("listing", { where: siteWhere(site), limit: 5000 });
	return new Response(sitemapXml(entries.map((e) => ({ loc: siteUrl(site, `/places/${e.data.slug}`), lastmod: e.data.updatedAt }))), {
		headers: { "Content-Type": "application/xml" },
	});
}
```

```ts
// src/pages/robots.txt.ts
import { robotsTxt } from "@cherwell/emdash-multisite/astro";
export const GET = ({ locals }) => new Response(robotsTxt(locals.site), { headers: { "Content-Type": "text/plain" } });
```

### Other helpers

| Helper | What it does |
|---|---|
| `siteOrigin(site)` | The site's canonical origin. |
| `siteUrl(site, path)` | Absolute URLs for that site. |
| `cacheTags(site, ...tags)` | Route-cache tags that name the site. |
| `alternates(sites, entrySiteKeys, path)` | `hreflang` links for an entry on several sites. |
| `defineSites([...])` | Keep sites in code instead of the admin. Pass the result to `multisite({ sites })`. |

## Languages

EmDash stores translations as linked entries, one per language, and publishes each language on its own. Multisite makes languages per-site. Each site lists the languages it publishes in (the default first) and its own fallback order:

| Site | Languages | Fallbacks |
|---|---|---|
| A Welsh site | `en-GB, cy` | `cy: en-GB` |
| A European site | `en-GB, fr, de` | `de: fr` (then the default) |

The languages must be among those in your EmDash `i18n` config. The middleware reads the language from the URL (`/cy/places/castell`) into `Astro.locals.locale`. The default language has no prefix unless the site asks for one.

```astro
---
import { getEmDashEntry, getTranslations } from "emdash";
import { alternatesFor, entryInLocale, localisedPath } from "@cherwell/emdash-multisite/astro";

const { site, locale } = Astro.locals;
const { entry, locale: shown, fellBack } = await entryInLocale((l) => getEmDashEntry("listing", Astro.params.slug, { locale: l }), site, locale);
// fellBack: say "This page isn't in Welsh yet", and set <html lang={shown}>.
---
```

Other helpers:

| Helper | What it does |
|---|---|
| `localeChain(site, locale)` | The order languages are tried in. |
| `localisedPath(site, locale, path)` | Links in a language. |
| `alternatesFor(sites, siteKeys, translations, pathFor)` | hreflang links across every site and language an entry is in, one URL per language. |

The **Translations** page checks one site's collection in the background and lists two kinds of problem:

- **Missing:** entries with no translation in one of the site's languages.
- **Older than the source:** translations last saved before the source changed, so they've drifted.

MCP tools `translations_check` and `translations_status` give agents the same list.

## Settings

| Setting | Default | |
|---|---|---|
| Taxonomy | `site` | |
| Shared collections | none | Comma-separated. |
| Refuse to publish with no site | on | |
| Per-site fields | none | JSON, e.g. `{"listing": ["summary", "tip"]}`. Requires a JSON field named `site_overrides` on those collections. |
| Custom fields on sites | none | JSON array, e.g. `[{"key": "brandColour", "label": "Brand colour", "type": "text"}]`. Types: `text`, `longtext`, `number`, `date`, `select`, `multiselect`, `boolean`, `email`, `url`, `phone`. |
| Webhook secret | none | |
| Call budget | 28 | Host calls per background run. |
| Audit retention | 365 days | |

## Capabilities

| Capability | Why |
|---|---|
| `schema:read`, `taxonomies:write` | Sites are taxonomy terms: the plugin creates them and ticks entries. |
| `content:read`, `content:revisions:read`, `content:write` | The panel reads an entry (its draft, when there is one) and saves per-site wording as a draft change for an editor to publish. |
| `hooks.content-policy:register` | Refuse to publish or schedule a shared entry that names no site. |
| `network:request:unrestricted` | Webhooks to addresses you enter. |

## API and MCP

| Route | Who can call it | Does |
|---|---|---|
| `config` (public, cached a minute) | Anyone | Sites with their domains, languages and custom fields, for the site kit. Every custom field is public, so never put secrets in one. |
| `sites/list` | Any signed-in user | Lists sites. |
| `sites/create` | Admins | Creates a site. |
| `entries/sites` | Any signed-in user | Reads an entry's sites (`collection`, `id`). |
| `entries/sites/set` | Editors | Sets an entry's sites. |
| `translations/check` | Editors | Starts a translation check (`site`, `collection`). |
| `translations/status` | Editors | Reads the latest translation check. |

**MCP tools:** `sites_list`, `entry_sites_get`, `entry_sites_set`, `translations_check` and `translations_status`. `entry_sites_set` is marked destructive.

**Webhook events:** `multisite.site.created`, `.updated`, `.deleted`, `multisite.entry.sites_changed`.

## Limits

**What core does once for the whole install:** EmDash core has one site URL and one set of site settings, menus and SEO defaults. This plugin gives each site its own domains and values; for each site's menus or theme, read `site.fields` in your layout.

**Uniqueness:** slugs are unique per collection, not per site. Two sites can't have different entries at the same slug.

**Speed:** the scans run once a minute, each run as large as **Call budget** allows. At the default of 28 (a Cloudflare sandbox) the no-site scan checks about eight entries a minute, at most 40. Raise **Call budget** when running in-process.

## Development

In this monorepo:

```sh
pnpm --filter @cherwell/emdash-multisite validate
pnpm --filter @cherwell/emdash-multisite typecheck
pnpm --filter @cherwell/emdash-multisite test
pnpm --filter @cherwell/emdash-multisite build
```

## Licence

MIT © Cherwell Studio
