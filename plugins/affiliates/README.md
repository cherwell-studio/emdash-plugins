# Affiliate Links for EmDash

<img src="assets/icon.png" alt="" width="96" align="right">

**Turn the merchant links your editors already write into tracked, `rel="sponsored"` affiliate links, and see what each page earns.**

Earn commission from the links you already write. Editors paste the merchant's own page as an ordinary link, for example a hotel on Booking.com or a tour on Viator. While you have an active programme with that merchant, your site renders the link as a tracked `/go/` link marked `rel="sponsored"`. Pause or end the programme and the links are plain again. Nothing stored in your content changes.

## Documentation

- [Overview](docs/overview.md): what it does and who it is for
- [Installation](docs/install.md): install and wire up the site
- [FAQ](docs/faq.md)
- [Reference](docs/reference.md): every setting, route, MCP tool and storage collection, generated from the manifest
- [llms.txt](llms.txt): a summary for AI agents

## Features

- **Ten networks built in:** Awin, CJ, Impact, Partnerize, Booking.com, Viator, GetYourGuide, Tiqets, direct deals, and links built in a network's own dashboard (Expedia Group). The table under [Setting up a programme](#setting-up-a-programme) lists each one's account and programme settings. An active programme is checked by building a sample link when you save it, so a missing ID is caught at the form, not at the first click.
- **A click ID on every click.** Each click carries a fresh 16-character ID in the network's sub-ID field. When the network reports a sale, it's matched back to the click, and so to the programme and the page the visitor came from.
- **Earnings by page.** Clicks, conversions and commission by programme and by page, over 30, 90 or 365 days. Commission is totalled per currency, not converted.
- **Conversions four ways:**
  - a daily sync from Awin's, Impact's and Tiqets' reporting APIs (add the token in settings)
  - paste the network's CSV export (imported in the background, the same file twice changes nothing)
  - a postback URL the network calls (GET or POST, JSON or form)
  - the JSON API
- **Statuses only move forward.** Pending → approved → paid; a decline can follow anything but paid. A stale row (an older status than the one held) changes nothing, except to link a click that wasn't known before. Negative amounts are kept as reversals.
- **Amounts and dates read carefully.** `1,234.50`, `1.234,50`, `£12`, `(3.20)` and `3.20-` are all read exactly, without floating-point rounding. A date-time without a zone is UTC; a date with slashes follows `dateOrder`. A currency symbol becomes its ISO code.
- **Never an open redirect.** `/go/u?to=` only redirects to a host an active programme covers; anything else is a 404. A retired managed link, or a managed link whose programme is paused, still reaches the merchant, untracked, so a page never breaks.
- **Privacy by default.** A click records the programme, the page, the device class and the country. No visitor identifier, IP address or cookie. Bots, link previews, prefetches and `HEAD` requests aren't counted.
- **Disclosure.** `hasAffiliateLinks()` tells a page whether to show your disclosure line, so it appears only where it's needed.
- **Pages linking.** See which entries link to a merchant before you switch a programme on. Entries are noted when they are saved, so content saved before you installed the plugin appears once it is saved again.
- **Link health.** Each managed link's destination is checked every 7 days (`healthDays`), asking with `GET` when a merchant refuses `HEAD`.
- **For teams and tools:**
  - a JSON API
  - MCP tools
  - signed webhooks for new and updated conversions
  - an audit trail

## Install

From the EmDash registry: **Admin ▸ Plugins ▸ Browse**, search for *Affiliate Links*, and approve its capabilities. Then, for the site helpers:

```sh
npm install @cherwell/emdash-affiliates
```

### The /go/ route

```ts
// src/pages/go/[...path].ts
import { goRoute } from "@cherwell/emdash-affiliates/astro";
export const { GET, HEAD } = goRoute({ key: import.meta.env.AFFILIATES_KEY });
```

Set `AFFILIATES_KEY` to a long random value and enter the same value as the plugin's **Server key**. EmDash doesn't let a plugin redirect to another site, so your site does the redirect after asking the plugin where to go. Without the key, or if the plugin doesn't recognise the link, the route answers 404.

### Marking links

```astro
---
import { affiliates } from "@cherwell/emdash-affiliates/astro";
const aff = await affiliates(Astro);
const book = aff.decorate(entry.data.booking_url);
---
{aff.hasAffiliateLinks(entry.data) && <p class="disclosure">{aff.disclosure}</p>}
<a href={book.href} rel={book.rel}>Book</a>
<PortableText value={aff.decoratePortableText(entry.data.body)} />
```

`decorate(href, rel?)` returns `{ href, rel, isAffiliate, programme }`; an affiliate link's `rel` gains `sponsored noopener`. `affiliates(Astro, { hosts })` takes your own hosts, so `/go/` links written as absolute URLs are recognised (the request's host by default). The helper reads the active programmes once a minute per Worker, so marking links adds nothing to a page's render time.

## Setting up a programme

1. **Networks:** fill in your account on the network (your Awin publisher ID, your Booking.com `aid`…).
2. **Programmes:** add the programme. Give its name, network and merchant hosts, plus its settings, one per line as `key=value` (for Awin, `advertiser_id=3317`). Booking.com, GetYourGuide, Viator and Tiqets know their own hosts, so you can leave hosts empty. Leave **Track every link to its hosts** on to earn from links already in your content.
3. **Pages linking:** check which pages it will switch on.
4. **Activate it.**

| Network | Account | Programme | Click ID travels as |
|---|---|---|---|
| Awin | `publisher_id` | `advertiser_id` | `clickref` |
| Impact | `media_partner_id`, `account_sid` (for the API) | `tracking_domain`, `ad_id`, `campaign_id` | `subId1` |
| CJ | `website_id` | `ad_id`, `tracking_domain` (optional) | `sid` |
| Partnerize | — | `camref` | `pubref` |
| Booking.com | `aid` | — | `label` |
| GetYourGuide | `partner_id` | — | `cmp` |
| Viator | `pid`, `mcid` | — | `campaign` |
| Tiqets | `partner` | — | `tq_click_id` |
| Direct deal | — | `click_param` (default `ref`) or `template` (`{url}`, `{click}`) | your choice |
| Tracked link | — | — | not carried (add managed links whose destination is the network's link) |

## Postbacks

Point the network at:

```
https://example.com/_emdash/api/plugins/affiliates/postback?network=awin&token=YOUR_POSTBACK_TOKEN
```

The token can also go in an `X-Postback-Token` header. Fields may use our names (`id`, `click`, `status`, `amount`, `commission`, `currency`, `occurred_at`) or the network's own export headings.

## Settings

| Setting | Default | What it does |
|---|---|---|
| Path | `/go/` | Where your site serves tracked links. |
| Disclosure | "We earn a commission…" | Shown on pages with affiliate links. |
| Default currency | `GBP` | For networks that send none. |
| Server key, Postback token, Webhook secret | — | See above. |
| Keep clicks for | 400 days | Long enough for a stay booked a year ahead. |
| Link health checks | on | Weekly check of managed links' destinations. |
| Sync days | 30 | Days of transactions each reporting-API sync reads. |
| Awin, Impact and Tiqets API tokens | — | Turn on the daily sync for that network. |
| Call budget | 28 | Host calls per background run. Raise it when running in-process. |
| Keep the audit trail for | 365 days | How long audit entries are kept. |
| Dates with slashes (`dateOrder`) | Month first | `02/11/2026` in a CSV or postback is 11 February. Choose **Day first** for UK and EU exports. |
| Check each link every (`healthDays`) | 7 days | How often a managed link's destination is checked. |
| Keep webhook records for (`deliveryDays`) | 30 days | Delivered and failed webhook records older than this are removed. |

Numbers out of range, a currency that isn't a three-letter code and a path with other characters fall back to their defaults.

## API and MCP

Routes live under `/_emdash/api/plugins/affiliates/`. Editors: `programmes/list`, `links/list`, `links/create`, `links/retire`, `links/decorate`, `report`, `pages`, `conversions/list`. Administrators: `programmes/save`. On the admin screens, too, only administrators can save programmes, network accounts and webhooks, or import a CSV; editors can see them.

MCP tools: `affiliate_programmes_list`, `affiliate_link_create`, `affiliate_link_retire` (destructive), `affiliate_links_decorate`, `affiliate_report`, `affiliate_pages`, `affiliate_conversions_list`.

Webhook events: `affiliates.programme.saved`, `affiliates.link.created`, `affiliates.link.retired`, `affiliates.conversion.created`, `affiliates.conversion.updated`, `affiliates.import.finished`. Each request carries `X-Webhook-Event`, `X-Webhook-Id` and `X-Webhook-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "<t>.<body>">`.

## Limits

- Reporting-API sync covers Awin, Impact (reads by last change, so reversals arrive) and Tiqets (orders and refunds). Booking.com's API needs managed-partner status, GetYourGuide has none and Viator's has no amounts, so those use CSV exports. Each sync reads the last 30 days (Sync days setting; a failed sync is made good by the next day's overlapping window), one network per minute; Impact reads up to 5,000 actions per sync, and Tiqets up to 300 orders and 300 refunds.
- A CSV import takes up to 5,000 rows, one import at a time; a longer file's import says how many rows were left out.
- Clicks older than `clickDays` are removed 100 per two host calls, carrying on every minute until done, so a busy site keeps up.
- The helper marks up to 100 managed links per site; links to programme hosts have no limit.
- Network export headings vary; the mappings take the common ones. Rows that can't be read are listed on the import.

## Development

```sh
pnpm --filter @cherwell/emdash-affiliates validate
pnpm --filter @cherwell/emdash-affiliates typecheck
pnpm --filter @cherwell/emdash-affiliates test
pnpm --filter @cherwell/emdash-affiliates build
```

## Licence

MIT © Cherwell Studio
