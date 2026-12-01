Plausible Analytics connects an EmDash site to [Plausible](https://plausible.io), the analytics service that counts visitors without cookies. It adds the tracking script to your pages, serves it from your own domain, and shows the numbers in the EmDash admin.

It suits site owners who want simple, privacy-friendly statistics where their editors already work.

- **No layout edits.** The plugin adds Plausible's tag to every public page through EmDash's page hooks. Paths you list, such as a members area, aren't tracked.
- **Your own domain.** A small site route passes the script and events through your site (`/p/` by default). Blockers that drop third-party analytics hosts don't drop your visitors, and the Content Security Policy stays `'self'`.
- **Both kinds of snippet.** The per-site `pa-` script and the older `script.js` with its extensions.
- **Page types in Plausible.** Each pageview carries the page type and collection as custom properties.
- **Reports in the admin.** Visitors, visits, pageviews, bounce rate and visit duration for 7 days, 30 days or 12 months, with a chart, top pages and top sources. A dashboard widget shows the last week.
- **For AI agents.** An MCP tool, `plausible_report`, returns the same numbers.

Reports use Plausible's Stats API (a Business-plan feature) and are kept for 15 minutes, so the admin doesn't ask Plausible on every visit. Sites that already send their own events can switch tracking off and keep the reports.

No cookies are set and nothing about visitors is stored.
