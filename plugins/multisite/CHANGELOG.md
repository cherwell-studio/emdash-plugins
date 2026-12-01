# Changelog

## 1.0.0

First public release.

- **Sites:** managed in the admin, with domains, locale and custom per-site fields. Each site is mirrored as a taxonomy term.
- **Site kit middleware:**
  - resolves the host and redirects to the canonical domain
  - development-only site switching
  - `Vary: Host`
  - per-site cache tags
- **Rules and editing:**
  - shared entries can't be published or scheduled with no site
  - a background scan finds entries with no site, with bulk assignment
  - an editor panel sets an entry's sites and its per-site wording
- **Site output:** per-host sitemap and robots helpers, and hreflang alternates across sites.
- **Languages:**
  - per-site languages and fallback chains
  - language from the URL
  - `entryInLocale` with fallback
  - localised paths and hreflang across sites and languages
  - a Translations page for missing and out-of-date translations
- **Integrations:** API, MCP tools, signed webhooks, audit trail.
