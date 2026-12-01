# Plausible Analytics for EmDash

<img src="assets/icon.png" alt="" width="96" align="right">

**Plausible's tracking script served from your own domain, and visitor reports in the EmDash admin.**

[Plausible](https://plausible.io) counts visitors without cookies. This plugin connects an EmDash site to it:

- **The script on every public page.** The plugin adds Plausible's tag through EmDash's page hooks, so you don't edit a layout. Paths you list, such as a members area, aren't tracked.
- **Served from your own domain.** A small site route passes Plausible's script and events through your site, at `/p/` by default. Blockers that drop third-party analytics hosts don't drop your visitors, and your Content Security Policy needs only `'self'`.
- **What kind of page it was.** Each pageview carries the page type and collection as custom properties, so Plausible can break visits down by walks, guides or articles.
- **Reports in the admin.** An **Analytics** page shows visitors, visits, pageviews, bounce rate and visit duration for 7 days, 30 days or 12 months. It also has a chart, the top pages and the top sources. A dashboard widget shows the last 7 days.
- **For AI agents.** An MCP tool, `plausible_report`, returns the same numbers.
- **Reports only, if you like.** A site that already sends its own events can switch tracking off and keep the reports.

## Documentation

- [Overview](docs/overview.md): what it does and who it is for
- [Installation](docs/install.md): add the plugin, the proxy route and the settings
- [FAQ](docs/faq.md): privacy, the two kinds of snippet, sandboxed installs, excluding your own visits
- [Reference](docs/reference.md): generated list of settings, routes, MCP tools and helpers
- [Security](docs/security.md): generated list of capabilities and hosts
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

### In-process or sandboxed

| | In-process (`plugins: [...]`) | Sandboxed (`sandboxed: [...]`) |
|---|---|---|
| Tag added to pages | yes, by the plugin | no: add it with `plausibleTag` (below) |
| Reports, widget, MCP tool | yes | yes |
| Proxy route | yes | yes |

EmDash 1.6 runs page-fragment hooks for in-process plugins only, so a sandboxed install can't add the tag itself.

### The proxy route

```ts
// src/pages/p/[...path].ts
import { plausibleProxy } from "@cherwell/emdash-plausible/astro";

export const prerender = false;
export const { GET, HEAD, POST } = plausibleProxy();
```

It answers two requests and refuses everything else with a 404:

| Request | What it does |
|---|---|
| `GET` or `HEAD /p/js/<file>.js` | Fetches Plausible's script and serves it with `Cache-Control: public, max-age=21600`. Only `/js/` file names of letters, numbers, `.`, `_` and `-` are fetched. |
| `POST /p/api/event` | Passes the event to Plausible with the visitor's IP address in `X-Forwarded-For`, and the browser headers Plausible's bot filter reads (`User-Agent`, `Referer`, `Origin`, `Accept-Language`, `Sec-CH-UA*`, `Sec-Fetch-*`). Cookies and credentials are never passed on. Bodies over 8 KB are refused. |

Options:

| Option | Default | What it does |
|---|---|---|
| `host` | `https://plausible.io` | Plausible's address, for a self-hosted Plausible CE. |
| `scriptMaxAge` | `21600` | Seconds browsers and your CDN may keep the script. |

The visitor's IP address comes from Astro's `clientAddress`, then `CF-Connecting-IP`, then `X-Real-IP`. Without one, Plausible's filter drops the event and still answers `202`; the proxy passes on Plausible's `x-plausible-dropped: 1` header so you can see it.

If you put the route somewhere else, set **Proxy path** to match. To load the script straight from plausible.io instead, leave **Proxy path** empty and skip the route.

### The tag, for a sandboxed install

```astro
---
// In your layout's <head>
import { plausibleTag } from "@cherwell/emdash-plausible/astro";
const tag = plausibleTag(
	{ domain: "example.com", scriptPath: "/js/pa-AbC123.js", nonce: Astro.locals.cspNonce },
	{ path: Astro.url.pathname },
);
---
<Fragment set:html={tag} />
```

`plausibleTag` takes the same options as the settings (`domain`, `scriptPath`, `proxyPath`, `skipPaths`, `pageProps`, `outbound`, `fileDownloads`), plus `nonce`. It returns the same HTML the plugin adds, or an empty string for a skipped path.

## The tag

Plausible has two kinds of snippet, and the plugin draws whichever your **Script file** names.

**Per-site script (`/js/pa-<id>.js`),** for sites added to Plausible since late 2025. Outbound links, file downloads and other options are switched on in Plausible's site settings.

```html
<script async src="/p/js/pa-AbC123.js"></script>
<script>window.plausible=…;plausible.init({"endpoint":"/p/api/event","customProperties":{"page_type":"walk","collection":"walks"}})</script>
```

**Legacy script (`/js/script.js`).** The plugin adds the extensions you turn on to the file name.

```html
<script defer src="/p/js/script.file-downloads.outbound-links.pageview-props.js"
  data-domain="example.com" data-api="/p/api/event"
  event-page_type="walk" event-collection="walks"></script>
```

If you enter a legacy file that already names its extensions (such as `/js/script.hash.js`), it's used as it is.

The page hook reads settings at most every 30 seconds, never throws, and adds nothing if settings can't be read. Everything written into the page is checked first:

- the domain must be a host name
- the script must be a `/js/…js` file
- the proxy path must be a plain same-site path

Inline JSON can't close the `<script>` element.

## Settings

| Setting | Key | Default | What it does |
|---|---|---|---|
| Site domain | `domain` | none | The site as Plausible knows it, such as `example.com`. `https://` and paths are removed. Required. |
| Tracking | `tracking` | `script` | `script` adds Plausible's tag. `off` adds nothing, for a site that sends its own events. Reports work either way. |
| Script file | `scriptPath` | `/js/script.js` | From your Plausible snippet: `/js/pa-<id>.js` or `/js/script.js`. |
| Proxy path | `proxyPath` | `/p` | Where the proxy route is. Empty loads the script from plausible.io. |
| Paths not tracked | `skipPaths` | `/_emdash` | Comma-separated prefixes. `/members` skips `/members` and `/members/…`, not `/membership`. |
| Page type and collection | `pageProps` | on | Sends `page_type` and `collection` as custom properties. |
| Outbound links | `outbound` | on | Legacy script only. |
| File downloads | `fileDownloads` | on | Legacy script only. |
| Stats API key | `apiKey` | none | Secret. Needed for reports. |
| Keep reports for | `cacheMinutes` | 15 | 1 to 1,440 minutes. |
| Dashboard link | `dashboardUrl` | none | Your Plausible dashboard or a shared link, linked from the reports. |

### Custom properties in Plausible

To see the page type and collection in Plausible's reports, add `page_type` and `collection` under **Site settings ▸ Custom properties** in Plausible. You can then filter any report by them, for example visitors to walks only.

## Reports

**Analytics** in the admin shows, for the last 7 days, 30 days or 12 months:

- **Totals:** visitors, visits, pageviews, bounce rate and average visit duration.
- **A chart:** visitors per day, or per month for 12 months.
- **Top pages and top sources:** the first ten of each.

The chosen period is remembered. **Refresh** asks Plausible straight away. Otherwise a report is kept for **Keep reports for** minutes, per period.

The **Visitors** dashboard widget shows the last 7 days.

Reports use Plausible's [Stats API v2](https://plausible.io/docs/stats-api), which is a Business-plan feature. Create a key in Plausible under **Account settings ▸ API keys**. Plausible allows 600 requests an hour across your whole team. A report is four requests, so with the 15-minute default one site uses at most 48 an hour for the three periods.

## Capabilities

| Capability | Why |
|---|---|
| `hooks.page-fragments:register` | To add Plausible's script tag to public pages. |
| `network:request` (host `plausible.io`) | To read reports from the Stats API. |

The plugin keeps no storage collections. Reports and the chosen period are kept in the plugin's KV.

## API

Private routes are under `/_emdash/api/plugins/plausible/` and need an editor's session or an API token. Every response is `{ ok: true, … }` or `{ ok: false, error: CODE }`.

| Route | Input | Returns |
|---|---|---|
| `report` | `range?` (`7d`, `30d` or `12mo`, default `30d`), `fresh?` (boolean) | `report` |

A report:

```json
{
  "range": "30d",
  "at": "2026-12-01T09:00:00.000Z",
  "totals": { "visitors": 1200, "visits": 1500, "pageviews": 4100, "bounceRate": 52.4, "visitDuration": 95 },
  "series": [[1795910400000, 40]],
  "pages": [{ "page": "/walks/", "visitors": 500, "pageviews": 900 }],
  "sources": [{ "source": "Google", "visitors": 300 }]
}
```

`series` is `[UTC milliseconds, visitors]` pairs, oldest first. `bounceRate` is a percentage, and `visitDuration` is in seconds.

Error codes:

- `NO_DOMAIN`, `NO_KEY`: a setting is missing
- `KEY_REFUSED`: Plausible answered 401 or 403
- `RATE_LIMITED`: Plausible answered 429
- `PLAUSIBLE_ERROR`: any other error from Plausible
- `NO_NETWORK`: the install wasn't granted network access
- `INVALID_INPUT`, `INTERNAL`

### MCP tools

Turn them on in **Admin ▸ Plugins ▸ Plausible Analytics ▸ MCP**.

- **Read:** `plausible_report`, the same as the `report` route.

## Limits

- **Reports read plausible.io only.** The proxy works with a self-hosted Plausible CE (`host`), but the Stats API is limited to `plausible.io` by the plugin's declared hosts.
- **Fixed periods.** Reports cover the last 7 days, 30 days or 12 months, in your Plausible site's reporting time zone.
- **No goals yet.** Goals, conversion rates and custom properties are in Plausible's own dashboard. Link it with **Dashboard link**.

## Privacy

The plugin sets no cookies and stores nothing about visitors. The proxy passes each visitor's IP address and browser headers to Plausible and keeps nothing. Plausible combines the IP address and user agent with a salt it deletes every 24 hours, to count unique visitors. It never stores raw IP addresses or user agents (see [Plausible's data policy](https://plausible.io/data-policy)).

## Development

In this monorepo:

```sh
pnpm --filter @cherwell/emdash-plausible validate
pnpm --filter @cherwell/emdash-plausible typecheck
pnpm --filter @cherwell/emdash-plausible test
pnpm --filter @cherwell/emdash-plausible build
```

## Licence

MIT © Cherwell Studio
