# Changelog

## 0.1.0

First version.

- **Tracking:** Plausible's script on public pages through EmDash's page hooks, with page type and collection as custom properties and paths to leave out. Can be switched off for sites that send their own events.
- **Proxy:** `plausibleProxy` in `@cherwell/emdash-plausible/astro` serves the script and event endpoint from your own domain.
- **Reports:** visitors, visits, pageviews, bounce rate, visit duration, a chart, top pages and top sources, with a dashboard widget and the `plausible_report` MCP tool.
