# Plausible Analytics for EmDash

<img src="assets/icon.png" alt="" width="96" align="right">

**Plausible's tracking script served from your own domain, and visitor reports in the EmDash admin.**

[Plausible](https://plausible.io) counts visitors without cookies. This plugin connects an EmDash site to it:

- **The script on every public page.** The plugin adds Plausible's tag through EmDash's page hooks, so you don't edit a layout. Paths you list, such as a members area, aren't tracked.
- **Served from your own domain.** A small site route passes Plausible's script and events through your site, at `/p/` by default. Blockers that drop third-party analytics hosts don't drop your visitors, and your Content Security Policy needs only `'self'`.
- **What kind of page it was.** Each pageview carries the page type and collection as custom properties, so Plausible can break visits down by walks, guides or articles.
- **Reports in the admin.** An **Analytics** page shows visitors, visits, pageviews, bounce rate and visit duration for 7 days, 30 days or 12 months. It also has a chart, the top pages and the top sources. A dashboard widget shows the last 7 days.
- **For AI agents.** An MCP tool, `plausible_report`, returns the same numbers.

Reports come from Plausible's Stats API and are kept for 15 minutes, so opening the admin doesn't ask Plausible each time.

## Documentation

- [Overview](docs/overview.md): what it does and who it is for
- [Installation](docs/install.md): add the plugin, the proxy route and the settings
- [FAQ](docs/faq.md): privacy, the two kinds of snippet, sandboxed installs, sites that send their own events
- [Reference](docs/reference.md): generated list of settings, routes, MCP tools and storage
- [llms.txt](llms.txt): a summary for AI agents

## Install

```sh
npm install @cherwell/emdash-plausible
```

```ts
// astro.config.mjs
import plausible from "@cherwell/emdash-plausible";
emdash({ plugins: [plausible] });
```

Install it in-process (`plugins: [...]`) if you want the plugin to add the tag. EmDash 1.6 doesn't add page fragments from sandboxed plugins. A sandboxed install still gives you reports, and your layout draws the tag with `plausibleTag` (see [the FAQ](docs/faq.md)).

Then add the proxy route:

```ts
// src/pages/p/[...path].ts
import { plausibleProxy } from "@cherwell/emdash-plausible/astro";

export const prerender = false;
export const { GET, HEAD, POST } = plausibleProxy();
```

It answers two requests only:

- `GET /p/js/<file>.js`: Plausible's script, cached for six hours.
- `POST /p/api/event`: the event, passed on to Plausible with the visitor's IP address and user agent. Plausible needs these to count unique visitors, and doesn't store either.

`plausibleProxy` takes `host` for a self-hosted Plausible CE, and `scriptMaxAge` in seconds.

## Settings

| Setting | Default | What it does |
|---|---|---|
| Site domain | none | The site as Plausible knows it, such as `example.com`. Required. |
| Tracking | Add Plausible's script | **Off** leaves the pages alone, for a site that sends its own events. Reports still work. |
| Script file | `/js/script.js` | From your Plausible snippet: `/js/pa-<id>.js` for a site added since late 2025, or `/js/script.js`. |
| Proxy path | `/p` | Where the proxy route is. Empty loads the script from plausible.io. |
| Paths not tracked | `/_emdash` | Comma-separated path prefixes. |
| Page type and collection | on | Sent as the `page_type` and `collection` custom properties. Add them under **Custom properties** in Plausible to see them in reports. |
| Outbound links, file downloads | on | For `/js/script.js` only. The per-site script has these in Plausible's own site settings. |
| Stats API key | none | Needed for reports. Create one in Plausible under **Account settings ▸ API keys**. |
| Keep reports for | 15 minutes | How long a report is kept before Plausible is asked again. |
| Dashboard link | none | Your Plausible dashboard or a shared link, linked from the reports. |
