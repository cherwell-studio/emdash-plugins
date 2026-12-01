Multisite serves several websites, each on its own domains, from one EmDash install and one pool of content. It suits a group running several brands or regions that share most of their entries: one admin, one set of editors, one database.

Each site is a record in the admin with a name, a key, its domains (the first is canonical), its languages and any custom fields you define, such as a brand colour or analytics id. Each site is also a term of a `site` taxonomy, so an entry appears on the sites it is tagged with and EmDash's own `where` filter does the querying.

On the public side, an Astro middleware from `@cherwell/emdash-multisite/astro` resolves each request's host to a site and sets `Astro.locals.site` and `Astro.locals.locale`.

Main features:

- **Host resolution.** Each domain maps to one site. Secondary domains get a 301 to the canonical one, unknown hosts get a 404, and responses carry `Vary: Host`.
- **Per-site wording.** You choose which fields may differ per site. Editors set them in the entry's Sites panel; the site helper applies only those fields, never the id, slug or status.
- **Publishing rule.** An entry in a shared collection cannot be published or scheduled until it names a site.
- **Background scan.** Finds entries on no site and assigns them to a site in bulk.
- **Per-site SEO helpers.** Sitemap XML, robots.txt, canonical URLs, hreflang alternates and site-scoped cache tags.
- **Languages per site.** Each site lists its languages and fallback order. A Translations page lists missing and out-of-date translations.
- **Integrations.** API routes, five MCP tools, signed webhooks and an audit trail.
