# Changelog

## 0.1.1

### Patch Changes

- 0cbf15e: Published from GitHub Actions with npm trusted publishing, so each release carries a provenance statement linking it to its source commit.

## 0.1.0

First release.

- **Networks:** Awin, Impact, CJ, Partnerize, Booking.com, GetYourGuide, Viator, Tiqets, direct deals and network-built tracked links. Settings are checked when a programme is saved.
- **Links:**
  - links are marked on render with `rel="sponsored"`
  - managed links
  - `/go/u` is checked against the programme's hosts, so it is never an open redirect
  - retired and paused links still work, untracked
- **Click IDs on every click, matched to conversions.** Clicks are reported by programme and by page.
- **Conversions:**
  - daily sync from the Awin, Impact and Tiqets reporting APIs
  - CSV import in the background
  - postbacks by GET or POST with a constant-time token check
  - statuses only move forward
  - reversals
  - currency per conversion
- **Bots, previews, prefetches and HEAD requests are not counted.** A failure to record a click never breaks the redirect.
- **Pages:** a Pages linking screen, link health checks and a disclosure helper.
- **For teams and tools:**
  - JSON API
  - MCP tools
  - signed webhooks
  - audit trail
  - call-budget safe in a Cloudflare sandbox
- **Tracking and reports:**
  - placements and cookie-free traffic channels
  - conversion rate, EPC and period comparison, broken down by programme, page, placement, channel, link and campaign
  - signed CSV exports
- **Link tools:**
  - opportunities: merchants your content links to that no programme tracks
  - per-country destinations, split tests and tags on managed links
  - an editor panel for each entry
- **Weekly summary and alerts** by email and webhook, and a reporting currency with manual exchange rates.
- **Emails** are templates a site can rewrite on its Emails screen.
