# Changelog

## 0.1.1

### Patch Changes

- 0cbf15e: Published from GitHub Actions with npm trusted publishing, so each release carries a provenance statement linking it to its source commit.

## 0.1.0

First release.

- **Tracking:** Plausible's script on public pages through EmDash's page hooks, for both the per-site `pa-` script and the legacy `script.js`. Page type and collection go as custom properties. You can leave out paths, or switch tracking off for sites that send their own events.
- **Proxy:** `plausibleProxy` in `@cherwell/emdash-plausible/astro` serves the script and event endpoint from your own domain. It passes on the visitor headers Plausible's bot filter reads.
- **Sandboxed installs:** `plausibleTag` draws the same tag in a layout.
- **Reports:**
  - visitors, visits, pageviews, bounce rate and visit duration
  - a chart, top pages and top sources
  - a dashboard widget and the `plausible_report` MCP tool
