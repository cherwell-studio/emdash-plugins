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
- **A click ID on every click.** Each click carries a fresh 16-character ID in the network's sub-ID field. When the network reports a sale, it's matched back to the click, and so to the programme, page, managed link, placement and traffic source, even when the click ID arrives in a later report. Status changes and reversals move the totals for each.
- **Placement tracking.** Say where on the page a link sits (`hero`, `cottages`, `inline`…) and see which spots earn. See [Placements](#placements).
- **Traffic sources, without cookies.** Each click is counted under a channel: search, social, email, referral (other sites), internal (your own pages), direct or campaign (UTM tags). See [The tracking and privacy model](#the-tracking-and-privacy-model).
- **Reports affiliates expect.** Clicks, conversions, conversion rate, commission, approved commission, EPC (earnings per click) and average order value, for 7, 30, 90 or 365 days or your own dates, each compared with the period before. Break them down by programme, network, page, placement, traffic source, managed link, link tag, geo or split destination, campaign or day, with a trend chart. Totals are per currency; set a reporting currency and your own exchange rates to add a converted total. See [Reporting currency](#reporting-currency).
- **Opportunities.** The merchants your content already links to that earn nothing, most links first, with example pages and a flag where you have a paused or ended programme for them: the list of programmes to join next. See [Opportunities](#opportunities).
- **Per-country destinations.** A managed link can send visitors from Germany to one page and everyone else to another, each through the right programme's tracking. See [Per-country destinations and split tests](#per-country-destinations-and-split-tests).
- **Split tests.** A managed link can share its clicks between 2 to 4 destinations by weight; the report compares their clicks, conversions and EPC, and you end the test keeping the winner. No cookies.
- **Link tags.** Tag managed links (`cottages`, `newsletter`), filter the links screen by tag and break the report down by tag.
- **Editor panel.** Beside each saved entry: its outbound links and the programme (if any) behind each, what the entry earned in 30 days, and links to merchants with no programme.
- **Weekly summary and alerts.** Optional: a weekly email of clicks, conversions and commission against the week before, top pages and programmes, and alerts for failing managed links, programmes ending within 14 days, programmes with clicks and no conversions, and a sharp drop in clicks. The alerts also go out as webhook events. See [Weekly summary and alerts](#weekly-summary-and-alerts).
- **CSV exports.** Administrators download clicks (totals by day and dimension, never one row per visitor) and conversions (one per row, with the placement and source they came from) through ten-minute signed links.
- **Conversions four ways:**
  - a daily sync from Awin's, Impact's and Tiqets' reporting APIs (add the token in settings)
  - paste the network's CSV export (imported in the background, the same file twice changes nothing)
  - a postback URL the network calls (GET or POST, JSON or form)
  - the JSON API
- **Statuses only move forward.** Pending → approved → paid; a decline can follow anything but paid. A stale row (an older status than the one held) changes nothing, except to link a click that wasn't known before. Negative amounts are kept as reversals.
- **Amounts and dates read carefully.** `1,234.50`, `1.234,50`, `£12`, `(3.20)` and `3.20-` are all read exactly, without floating-point rounding. A date-time without a zone is UTC; a date with slashes follows `dateOrder`. A currency symbol becomes its ISO code.
- **Never an open redirect.** `/go/u?to=` only redirects to a host an active programme covers; anything else is a 404. A retired managed link, or a managed link whose programme is paused, still reaches the merchant, untracked, so a page never breaks.
- **Privacy by default.** A click records the programme, the page, the placement, the traffic channel (with the referring site's host name, or the UTM tags), the device class, the country and, for a geo or split link, which destination served. No visitor identifier, IP address or cookie. Bots, link previews, prefetches and `HEAD` requests aren't counted.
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

`decorate(href, rel?, { placement? })` returns `{ href, rel, isAffiliate, programme, placement, attributes }`; an affiliate link's `rel` gains `sponsored noopener`. `affiliates(Astro, { hosts })` takes your own hosts, so `/go/` links written as absolute URLs are recognised (the request's host by default). The helper reads the active programmes once a minute per Worker, so marking links adds nothing to a page's render time.

### Placements

Give a link its place on the page, and the report splits clicks and earnings by it:

```astro
---
const book = aff.decorate(entry.data.booking_url, null, { placement: "hero" });
---
<a href={book.href} rel={book.rel} {...book.attributes}>Book</a>
<PortableText value={aff.decoratePortableText(entry.data.body, { placement: "inline" })} />
```

A placement is up to 40 lowercase letters, digits and hyphens; anything else is left off. It travels as `?pl=` on the `/go/` link and stops there: the merchant never sees it. With the source snippet below, a template can instead mark a whole section, and every tracked link inside it takes that placement when clicked:

```html
<section data-affiliate-placement="cottages">…</section>
```

### Data attributes for your analytics

Every tracked link rendered with `{...book.attributes}` (and every Portable Text link mark, as `markDef.attributes`) carries:

| Attribute | Value |
|---|---|
| `data-affiliate-programme` | The programme's name |
| `data-affiliate-placement` | The placement, when it has one |

The plugin loads no analytics script. To send an event from your own, read the attributes on click, for example with Plausible:

```js
document.addEventListener("click", (e) => {
	const a = e.target.closest?.("a[data-affiliate-programme]");
	if (a) plausible("Affiliate click", { props: { programme: a.dataset.affiliateProgramme, placement: a.dataset.affiliatePlacement ?? "" } });
});
```

With GA4, call `gtag("event", "affiliate_click", { programme: …, placement: … })` the same way.

### The source snippet (optional)

```astro
<script is:inline set:html={aff.sourceScript} />
```

A few hundred bytes of first-party script, no cookies and no storage. When a tracked link is clicked, it adds the host name of the site that sent the visitor to the page (`?ref=`, never the path or query) and the placement of the nearest `data-affiliate-placement` section. If your site sends a Content Security Policy, give the tag your nonce. Without the snippet, a click from one of your pages counts as direct unless the page's address has UTM tags.

## The tracking and privacy model

The plugin sets no cookies, keeps no visitor ID and stores no IP address. Each click is worked out from its own request: the `/go/` route reads the page (its Referer, which must be your own site), the placement (`?pl=`), the page's UTM tags, and the referring host (`?ref=`, or the Referer when another site links to `/go/` directly). The click then gets one channel:

1. **campaign** when the page's address, or the `/go/` link, has `utm_source`, `utm_medium` or `utm_campaign` (the three values are kept, trimmed to 100 characters);
2. **internal** when the visitor came from another of your pages;
3. **search**, **social** or **email** when the referring host is a known search engine, social network or webmail host, or **referral** for any other site; the **Extra traffic sources** setting (`sourceHosts`) adds or overrides hosts;
4. **direct** when nothing says where the visitor came from.

Only host names and paths are stored, never a full referring address. The country (from Cloudflare's `request.cf.country` or `CF-IPCountry` header) is a two-letter code; it chooses among a link's stored destinations and is counted with the click. A split test's arm follows from the click's own random ID, so nothing is stored in the browser, and the same person may land on different arms on different clicks. A click is only ever linked to the visit that made it, so a visitor who arrives from a search engine and clicks on their third page counts as internal. Keep the default `Referrer-Policy` (`strict-origin-when-cross-origin`) or a same-origin one, or `/go/` can't see the page. Clicks are deleted after `clickDays`; the daily totals behind reports hold counts only.

## Reports

**Affiliates ▸ Performance** shows the period you choose (7, 30, 90 or 365 days, or from and to dates, at most 400 days, in UTC) against the period of the same length before it: clicks, conversions, conversion rate, commission, approved commission, EPC and average order value, a chart of clicks and conversions (weekly past 90 days), and a table for the breakdown you pick. EPC is commission divided by clicks; average order value counts only conversions whose network reported a sale amount. Conversions count on the day they happened; declined ones count nothing.

The same report is the `report` route and the `affiliate_report` MCP tool (`days`, or `from` and `to`, and `top` rows per breakdown). Reports read daily totals kept as clicks and conversions arrive, so a year's report costs a handful of host calls. Clicks recorded before version 1.1 have no placement or source and show as **not recorded**; conversions recorded before 1.1 are added to the daily totals in the background after you upgrade (the screen says while that's running).

CSV exports are for administrators: the links on the Performance screen, or `export/link` (`affiliate_export_link`), each valid for ten minutes. A conversions file holds up to 2,000 rows; a longer period's file is named `-partial`, so choose shorter dates.

## Opportunities

**Affiliates ▸ Opportunities** (the `opportunities` route, `affiliate_opportunities`) lists the sites your entries link to that no active programme tracks, ranked by links and then by entries, with up to three example entries each. Hosts are grouped by site (`secure.booking.com` under `booking.com`). A site where you already have a programme says so: **paused**, **ended**, **not started**, or **managed links only** (active, but **Track every link to its hosts** is off).

Left out: your own site, search engines, social networks and webmail, public bodies and reference sites (`gov.uk`, `wikipedia.org`…), links already through a network's tracking host (`awin1.com`, `prf.hn`…), and the hosts in the **Opportunities: hosts to leave out** setting (`opportunityIgnore`).

Each entry's outbound links (up to 60) are noted when it is saved. For entries saved before you installed the plugin, or before this version, an administrator presses **Scan published content**: the plugin lists every collection (`schema:read`) and reads published entries in the background, a page a minute within the call budget. A scan also starts once on its own after installing or upgrading, when `schema:read` is granted.

## Per-country destinations and split tests

Administrators set these on **Managed links ▸ Edit a link**, or with `links/update` (`affiliate_link_update`):

- **Destinations by country**, one per line as `DE=https://…` (ISO 3166 two-letter codes; `UK` is read as `GB`). Visitors from other countries get the link's default destination. A destination on a programme's hosts goes through that programme's tracking, even if it's a different programme from the link's; one no programme covers is sent untracked and not counted. The `/go/` helper passes the country from `request.cf.country` or the `CF-IPCountry` header.
- **A split test**, 2 to 4 lines as `weight address` (`50 https://…`; weights 1 to 100, default 1). Every arm must be on a programme's hosts, so each is tracked. Each click goes to one arm, picked from its click ID in proportion to the weights; the click and any conversion from it record the arm (`split1:a`). Saving different arms starts a new numbered test, so tests never mix. The links screen compares each running test's arms on clicks, conversions, conversion rate, commission and EPC since it started. **End test** keeps an arm as the link's destination (and its programme as the link's), or keeps the current destination.

A country's destination wins over a split test. A retired link still sends each country to its own destination, untracked. The visitor's country only chooses among destinations an administrator stored, so neither is an open redirect.

## Weekly summary and alerts

Off by default. Turn on **Send a weekly summary and alerts** (`weeklySummary`), add up to five addresses (`summaryTo`) and choose the day (`summaryDay`, UTC). On that day the plugin builds a summary of the last full week (Monday to Sunday if the day is Monday) against the week before:

- clicks, conversions and commission per currency, with the converted total when a reporting currency is set;
- the top five pages and programmes by clicks;
- alerts: managed links whose destination failed its last health check, programmes ending within 14 days, active programmes (older than `quietDays`) with clicks but no conversions in the last `quietDays` days (default 30), and weekly clicks down by `dropPercent` or more (default 50%) on a week of at least 20 clicks.

It's emailed to each address separately when the site has an email transport (`email:send`); without one, the email is skipped. Its subject, text and HTML are a template you can rewrite on the plugin's **Emails** screen (see [Email templates](../../docs/emails.md)). Either way the summary and each kind of alert go to your webhooks. The `alerts` route (`affiliate_alerts`) shows the summary as it stands, and the Performance screen shows current alerts.

## Reporting currency

Totals stay per currency. To add a converted total, set **Reporting currency** (`reportCurrency`, such as `GBP`), the **Exchange rates** (`exchangeRates`) as `CODE=rate` lines, where one unit of CODE is worth `rate` of the reporting currency (`EUR=0.85`), or as a JSON object (`{"EUR": 0.85}`), and the date they're from (`ratesDate`). The report (`converted`), the Performance screen and the weekly email then show commission, approved commission and EPC in that currency, labelled with the rates and their date. Currencies without a rate are left out and named. Rates are never looked up online; lines that can't be read are shown on the Performance screen.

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
| Extra traffic sources (`sourceHosts`) | — | One `host=channel` per line (`search`, `social`, `email` or `referral`), such as `perplexity.ai=search` or `newsletter.example=email`. `name.*` covers every country domain (`google.*`). These win over the built-in lists. |
| Opportunities: hosts to leave out (`opportunityIgnore`) | — | One host per line; `name.*` for every country domain. |
| Weekly summary and alerts (`weeklySummary`) | off | Email the summary and send alert webhooks once a week. |
| Recipients (`summaryTo`) | — | Up to five email addresses. |
| Day (`summaryDay`) | Monday | The day (UTC) the summary goes. |
| No conversions for (`quietDays`) | 30 days | Alert on an active programme with clicks and no conversions for this long (7 to 180). |
| Clicks drop (`dropPercent`) | 50% | Alert when a week's clicks fall this much on the week before (10 to 95). |
| Reporting currency (`reportCurrency`) | — | An ISO code; empty shows original currencies only. |
| Exchange rates (`exchangeRates`) | — | `CODE=rate` lines or a JSON object, into the reporting currency. |
| Rates date (`ratesDate`) | — | `YYYY-MM-DD`, shown with every converted total. |

Numbers out of range, a currency that isn't a three-letter code and a path with other characters fall back to their defaults; a reporting currency that isn't a three-letter code turns conversion off.

## API and MCP

Routes live under `/_emdash/api/plugins/affiliates/`. Editors: `programmes/list`, `links/list` (with an optional `tag`), `links/create` (with optional `tags`), `links/retire`, `links/decorate` (with an optional `placement`), `report`, `pages`, `opportunities`, `alerts`, `conversions/list`, and `panel` (the editor panel). Administrators: `programmes/save`, `export/link`, `links/update` (name, `tags`, `geo`, `variants`), `links/split/end` (`slug`, `keep`), `opportunities/scan`, and `links/create` with `geo` or `variants`. Public: `config`, `click` (server key), `postback` (token) and `export` (a signed link). On the admin screens, too, only administrators can save programmes, network accounts and webhooks, import a CSV, download exports, change a link's countries or split test, and start a scan; editors can see the rest.

MCP tools: `affiliate_programmes_list`, `affiliate_links_list`, `affiliate_link_create`, `affiliate_link_update`, `affiliate_split_end` (destructive), `affiliate_link_retire` (destructive), `affiliate_links_decorate`, `affiliate_report`, `affiliate_export_link`, `affiliate_pages`, `affiliate_opportunities`, `affiliate_alerts`, `affiliate_conversions_list`.

Webhook events:

| Event | When |
|---|---|
| `affiliates.programme.saved` | A programme is added or changed. |
| `affiliates.link.created`, `affiliates.link.updated`, `affiliates.link.retired` | A managed link is added, its tags, countries or split test change, or it's retired. |
| `affiliates.split.ended` | A split test ends (`kept` is the arm kept, or null). |
| `affiliates.conversion.created`, `affiliates.conversion.updated` | A conversion arrives or changes, with its `placement`, `channel`, `served` and `tags`. |
| `affiliates.import.finished` | A CSV import or sync finishes. |
| `affiliates.summary.weekly` | The weekly summary (when on): the totals, top pages and programmes, and the number of alerts. |
| `affiliates.alert.link_failing` | Managed links whose destination failed its last health check (`links`). |
| `affiliates.alert.programme_ending` | Active programmes ending within 14 days (`programmes`). |
| `affiliates.alert.no_conversions` | Active programmes with clicks and no conversions for `quietDays` (`programmes`). |
| `affiliates.alert.clicks_dropped` | A week's clicks fell by `dropPercent` or more (`clicks`, `previous`, `change`). |

The alert events go with the weekly summary, so only while it's on. Each request carries `X-Webhook-Event`, `X-Webhook-Id` and `X-Webhook-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "<t>.<body>">`.

## Limits

- Reporting-API sync covers Awin, Impact (reads by last change, so reversals arrive) and Tiqets (orders and refunds). Booking.com's API needs managed-partner status, GetYourGuide has none and Viator's has no amounts, so those use CSV exports. Each sync reads the last 30 days (Sync days setting; a failed sync is made good by the next day's overlapping window), one network per minute; Impact reads up to 5,000 actions per sync, and Tiqets up to 300 orders and 300 refunds.
- A CSV import takes up to 5,000 rows, one import at a time; a longer file's import says how many rows were left out.
- Clicks older than `clickDays` are removed 100 per two host calls, carrying on every minute until done, so a busy site keeps up.
- The helper marks up to 100 managed links per site; links to programme hosts have no limit.
- Daily totals keep up to 300 pages and managed links, 100 placements and 100 campaigns a day; beyond that, clicks count under "not recorded" for that dimension. Raw clicks keep everything.
- Network export headings vary; the mappings take the common ones. Rows that can't be read are listed on the import.
- Health checks cover a managed link's default destination, not its per-country or split-test destinations.
- The tag filter on the links screen and `links/list` filters one page of links (100 on the screen, 50 through the API).
- Opportunities keep up to 60 outbound links per entry. Tags and geo or split destinations count in the daily totals from this version; earlier clicks show as untagged.

## Development

```sh
pnpm --filter @cherwell/emdash-affiliates validate
pnpm --filter @cherwell/emdash-affiliates typecheck
pnpm --filter @cherwell/emdash-affiliates test
pnpm --filter @cherwell/emdash-affiliates build
```

## Licence

MIT © Cherwell Studio
