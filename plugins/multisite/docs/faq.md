**Why not run one EmDash install per site?**
If your sites share little content, separate installs are simpler, with their own settings, menus and slugs. Multisite pays off when most entries appear on several sites and one team edits them in one place.

**How does it handle SEO and canonical domains?**
The first domain of a site is canonical. Other domains get a 301 to it. `siteUrl()` and `siteOrigin()` build absolute URLs on the canonical domain. Each host gets its own sitemap and robots.txt. When one entry appears on several sites, pick one canonical URL for it yourself; `alternates()` and `alternatesFor()` give hreflang links, one URL per language.

**What can differ per site?**
Only the fields listed in the **Per-site fields** setting, such as `{"listing": ["summary"]}`. Overrides live in a JSON field named `site_overrides` that you add to the collection. `withSiteOverrides()` never touches other fields. Slugs are unique per collection, not per site. For per-site menus or theme, read `site.fields`.

**Does it support several languages?**
Yes. Each site lists its languages (default first) and fallbacks such as `cy: en-GB`. The middleware reads a language prefix like `/cy/` into `Astro.locals.locale`; `entryInLocale()` follows the fallback chain.

**What happens to entries with no site?**
In shared collections they cannot be published or scheduled while **Refuse to publish with no site** is on. Entries published before the plugin appear on no site, because `siteWhere()` filters by site. Run the scan on the Sites page to find them and assign them in bulk.

**I changed a site, but the website has not.**
The site kit caches the site list for a minute per isolate. Wait a minute.

**What happens when I remove a site?**
Its domains stop resolving. Its taxonomy term stays, so entries keep the tick until an editor removes it.
