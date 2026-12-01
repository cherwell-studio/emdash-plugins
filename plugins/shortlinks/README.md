# Short Links for EmDash

<img src="assets/icon.png" alt="" width="96" align="right">

**Short, trackable links and QR codes for print, social and email, served from your own site.**

Short, trackable links and QR codes for print, social and email. Each link points at a web address or at an entry on your site, and follows the entry if its address changes. Reports show clicks, QR scans, countries and referrers per day. No cookies, no IP addresses kept, bots counted separately.

- **Links and codes.** Random codes leave out lookalike characters (no 0/o or 1/l/i), or you choose your own. Links can carry UTM tags and expire on a set date. Disable a link without losing its numbers.
- **QR codes.** A PNG for every link, made on your own site with no outside service. Scans are counted separately from clicks.
- **Reports.** Clicks per day with a 30-day chart, plus top countries and referrers. People are counted once a minute per address. Bots, link previews and prefetches don't count as clicks.
- **Safe redirects.** The link's own UTM tags always win, so a visitor can't rewrite a campaign. Only allow-listed visitor parameters pass through (`ref`, `gclid`, `fbclid` and others), so links can't be used to send parameters to partner sites.
- **Several sites.** When one install serves several sites, codes can belong to one site (`visit` on one site, `visit` on another) or be shared by every site. Each site can have its own short domain.
- **For teams and tools:**
  - a JSON API with cursor paging
  - MCP tools for AI agents
  - signed webhooks
  - CSV import (in the background) and export
  - custom fields on links
  - an audit trail of every change

## Documentation

- [Overview](docs/overview.md): what it does and who it is for
- [Installation](docs/install.md): add the plugin, wire the site route, check it works
- [FAQ](docs/faq.md): privacy, QR codes, bots, importing, several sites
- [Reference](docs/reference.md): generated list of settings, routes, MCP tools and storage
- [llms.txt](llms.txt): a summary for AI agents

## Install

From the EmDash registry: **Admin ▸ Plugins ▸ Browse**, search for *Short Links*, and approve its capabilities.

From npm, for the site route:

```sh
npm install @cherwell/emdash-shortlinks
```

```ts
// astro.config.mjs: only if you install the plugin from npm rather than the registry
import shortlinks from "@cherwell/emdash-shortlinks";
emdash({ plugins: [shortlinks] }); // or sandboxed: [shortlinks] on Workers Paid
```

The site needs the npm package for the route below even when the plugin comes from the registry.

Then add the route that serves links. EmDash doesn't let a plugin redirect to another site, so your site does the redirect:

```ts
// src/pages/s/[code].ts
import { shortlinkRoute } from "@cherwell/emdash-shortlinks/astro";

export const { GET, HEAD } = shortlinkRoute({ key: import.meta.env.SHORTLINKS_KEY });
```

Set `SHORTLINKS_KEY` to a long random value. Then enter the same value as the plugin's **Server key** setting. Without it, the plugin answers nothing, so nobody can inflate your numbers by calling it directly.

When one install serves several sites, scope codes by site (`ctx.locals.site` is whatever your middleware sets):

```ts
export const { GET, HEAD } = shortlinkRoute({
	key: import.meta.env.SHORTLINKS_KEY,
	scope: (ctx) => ctx.locals.site?.key,
});
```

`shortlinkRoute` also takes `fallback` (where to go if the plugin can't be reached, default `/`) and `pluginId` (default `shortlinks`). Live links answer with the **Redirect status** setting (`302` unless you change it); missing, disabled and expired ones always get a `302`. Every answer has `Cache-Control: no-store`, `X-Robots-Tag: noindex, nofollow` and an `X-Shortlink` header of `active`, `inactive` or `missing`. It only ever redirects to an `http(s)` address or a path on your own site, and trims over-long query strings and headers rather than failing the redirect.

## Settings

| Setting | Default | What it does |
|---|---|---|
| Path | `/s/` | The path your site serves links on. It must match where you put the route. |
| Fallback | `/` | Where a missing, disabled or expired link goes. |
| Visitor parameters | `ref,gclid,fbclid,msclkid,utm_content,utm_term` | Query parameters passed through to the destination. |
| Public address | the site address | The origin used in QR codes and copy links, for example a short domain. |
| Per-site addresses | none | JSON, for example `{"north": "https://exm.pl"}`. |
| Server key | none | The site route's key. Required. |
| Webhook signing secret | none | Signs webhook requests. |
| Keep statistics | 24 months | Older monthly statistics are deleted. |
| Keep audit trail | 365 days | |
| Host calls per background run | 28 | The call budget for cron runs (imports, webhook deliveries). 28 suits a Cloudflare sandbox; raise it when running in-process. |
| Custom fields | none | JSON field definitions. See below. |
| Length of random codes (`codeLength`) | 7 | 4 to 32. Shorter codes are easier to type but easier to guess. |
| Characters random codes use (`codeAlphabet`) | `abcdefghjkmnpqrstuvwxyz23456789` | Lowercase letters and digits only, at least 10 different ones; anything else is ignored. The default leaves out lookalikes. |
| Reserved codes (`reservedCodes`) | none | Comma-separated codes nobody can create, for example `admin,login` when links are served at the root of a domain. |
| Redirect status (`redirectStatus`) | `302` | `301`, `302`, `307` or `308` for live links. A permanent redirect (`301`/`308`) tells search engines the short link is the destination's address; responses still carry `no-store`, so browsers ask each time and clicks keep counting. |
| Repeat window (`repeatSeconds`) | 60 | A person's repeat click on the same link from the same address within this many seconds isn't counted. `0` counts every click. |
| Record countries (`recordCountries`) | on | Turn off to keep no country codes. |
| Record referring sites (`recordReferrers`) | on | Turn off to keep no referrer hostnames. |
| Time zone (`timeZone`) | `UTC` | An IANA zone such as `Europe/London`. Daily statistics follow its calendar days, and a link set to expire on a date works until the end of that day there. Unknown zones fall back to UTC. Changing it doesn't move clicks already recorded. |
| QR error correction (`qrLevel`) | `M` | `L`, `M`, `Q` or `H`. Use `H` if you'll print a logo over the code. |
| QR pixels per module (`qrScale`) | 8 | 1 to 40. Raise it for large print. |
| QR quiet zone (`qrMargin`) | 4 | Light modules around the code, 0 to 16. Four is the standard; use less only if your design adds its own margin. |

Out-of-range values fall back to the nearest allowed value (or the default, for text), so a typo can't break redirects.

### Custom fields

Add your own fields to links (shown in the admin, validated, and exported):

```json
[
  { "key": "costCentre", "label": "Cost centre", "type": "select", "options": ["Marketing", "Events"] },
  { "key": "printRun", "label": "Print run", "type": "number" }
]
```

Types: `text`, `longtext`, `number`, `date`, `select`, `multiselect`, `boolean`, `email`, `url`, `phone`. Add `"required": true` to make a field mandatory.

## Capabilities

| Capability | Why |
|---|---|
| `content:read` | To resolve links that point at an entry, so they follow it when its address changes. |
| `network:request:unrestricted` | To deliver webhooks to addresses you enter. |

## API

Private routes are under `/_emdash/api/plugins/shortlinks/` and need an editor's session or an API token. Every response is `{ ok: true, … }` or `{ ok: false, error: CODE, fields? }`.

| Route | Input | Returns |
|---|---|---|
| `links/list` | `campaign?`, `status?`, `scope?`, `cursor?`, `limit?` (≤ 100) | `links`, `cursor` |
| `links/get` | `code`, `scope?`, `days?` (≤ 366) | `link`, `report` (daily series, total, QR, bots, countries, referrers) |
| `links/create` | `target`, `code?`, `scope?`, `title?`, `campaign?`, `utmSource?`, `utmMedium?`, `utmCampaign?`, `expiresOn?`, `custom?` | `link` |
| `links/update` | `code`, `scope?`, `changes` (any create field except code and scope, plus `status`) | `link` |
| `links/delete` | `code`, `scope?` | — |

Error codes:

- `INVALID_INPUT` (with `fields`)
- `TARGET_INVALID`
- `ENTRY_NOT_FOUND`
- `CODE_INVALID`
- `CODE_TAKEN`
- `CODE_RESERVED`
- `CODE_EXHAUSTED`
- `NOT_FOUND`
- `FORBIDDEN`
- `INTERNAL`

### MCP tools

Turn them on in **Admin ▸ Plugins ▸ Short Links ▸ MCP**.

- **Read:** `shortlinks_list`, `shortlink_get`
- **Marked destructive** (an agent must confirm, because they change what visitors see): `shortlink_create`, `shortlink_update`, `shortlink_delete`

## Webhooks

Add endpoints on the **Webhooks** page (administrators only; editors can see the page and its delivery log). The events are `shortlink.created`, `shortlink.updated` and `shortlink.deleted`. Use `shortlink.*` or `*` to subscribe to several.

Each delivery is a JSON `POST`:

```json
{ "id": "whd_…", "event": "shortlink.created", "createdAt": "2026-12-01T09:00:00.000Z",
  "data": { "code": "spring", "path": "/s/spring", "target": "https://…", "status": "active", … } }
```

**Headers:**

- `X-Webhook-Event`
- `X-Webhook-Id`, which stays the same across retries, so you can deduplicate on it
- `X-Webhook-Signature: t=<unix>,v1=<hex>`

**To verify a delivery,** compute HMAC-SHA256 of `"<t>.<raw body>"` using your signing secret, compare it with `v1`, and reject requests where `t` is more than five minutes old.

**Retries:** failed deliveries are retried after 1, 5 and 30 minutes, then 2, 6, 12 and 24 hours, before they're marked failed. Retry them from the **Webhooks** page.

## Limits

- **Work runs in batches.** In a sandbox each request may make about 30 calls to EmDash, so each request and background run stops at a budget (28 calls by default). Imports run in the background, a few rows a minute, and you can push them along from the **Import and export** page. Exports stop at 2,000 links per download (100 more for each call **Host calls per background run** allows above 28, for in-process installs).
- **Approximate counting.** Counts are approximate under very heavy, simultaneous traffic to a single link. A repeat from the same address within the repeat window (a minute by default) isn't counted. Totals are exact otherwise.
- **No visitor data.** Countries come from Cloudflare's own header; referrers are recorded as hostnames only.

## Privacy

The plugin stores no personal data about visitors: no IP addresses, cookies or full referrer URLs. To drop repeat clicks, a truncated SHA-256 hash of the IP address becomes part of a rate-limit row in the plugin's `rate_limits` storage, one row per link and address, reused each window. The minute cron deletes expired rows, and the daily cron clears keys earlier versions kept in plugin KV. Set **Repeat window** to `0` to keep none, and turn off **Record countries** or **Record referring sites** to keep less. Links record the EmDash user id of whoever made them, never their email.

## Upgrading

1.0 is the first release. Future changes to stored data migrate automatically when the plugin is activated or updated.

## Development

In this monorepo:

```sh
pnpm --filter @cherwell/emdash-shortlinks validate
pnpm --filter @cherwell/emdash-shortlinks typecheck
pnpm --filter @cherwell/emdash-shortlinks test
pnpm --filter @cherwell/emdash-shortlinks build
```

## Licence

MIT © Cherwell Studio
