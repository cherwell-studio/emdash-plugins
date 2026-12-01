**Which networks does it support?**
Awin, CJ, Impact, Partnerize, Booking.com, Viator, GetYourGuide, Tiqets, direct deals with one business, and tracked links built in a network's own dashboard (such as Expedia Group). Awin, Impact and Tiqets can sync conversions daily through their reporting APIs; the others use CSV import or postbacks.

**What does it record about visitors?**
Per click: the programme, the managed link if any, the page on your site, the device class, the country and the time. No visitor identifier, IP address or cookie. Bots, link previews, prefetches and `HEAD` requests are not counted. Clicks are deleted after 400 days (`clickDays`).

**What happens when I pause a programme?**
On the next render its links are plain links again, with no `rel="sponsored"`. A managed `/go/<slug>` link of a paused programme, or a retired one, still redirects to the merchant, untracked. A `/go/u?to=` link to a host no active programme covers returns 404.

**Can `/go/u` be used as an open redirect?**
No. The plugin checks the host against active programmes on every click and answers 404 for anything else.

**Why doesn't the Pages linking screen show my older pages?**
Entries are noted when they are saved. Save an entry again to add it.

**Can I import the same CSV twice?**
Yes. Conversions are keyed by network and transaction ID, so a repeat changes nothing. Statuses only move forward, and negative amounts are kept as reversals. An import takes up to 5,000 rows. For UK or EU exports with dates like `02/11/2026`, set `dateOrder` to day first.

**Does it run in the Cloudflare sandbox?**
Yes. Each background run stays within 28 host calls (`callBudget`). Imports, syncs and link checks continue on the next minute's run. Raise the budget when running in-process.

**Does it convert currencies?**
No. Commission is totalled per currency. `currency` (default `GBP`) applies only when a network sends none.
