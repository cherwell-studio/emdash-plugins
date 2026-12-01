**Which networks does it support?**
Awin, CJ, Impact, Partnerize, Booking.com, Viator, GetYourGuide, Tiqets, direct deals and links built in a network's dashboard. Awin, Impact and Tiqets sync daily; the others use CSV import or postbacks.

**What does it record about visitors?**
Per click: the programme, link, page, placement, traffic channel (referring host or UTM tags), device class, country and, for a geo or split link, the destination served. No cookie, visitor ID or IP address. Bots and prefetches aren't counted. Clicks are deleted after `clickDays` (400).

**How do split tests work without cookies?**
Each click goes to one arm, chosen from its random click ID by weight. The report compares arms on clicks, conversions and EPC; end the test to keep the winner.

**How are countries chosen?**
From Cloudflare's country for the request. It only picks among destinations an administrator stored, so it's never an open redirect.

**Where do Opportunities come from?**
Entries' outbound links, noted on save. **Scan published content** adds older entries in the background. Search engines, social sites and public bodies are left out.

**What happens when I pause a programme?**
Its links are plain on the next render. A managed `/go/<slug>` link still reaches the merchant, untracked; `/go/u?to=` returns 404.

**Can I import the same CSV twice?**
Yes. Conversions are keyed by network and transaction ID; statuses only move forward.

**Does it convert currencies?**
Totals stay per currency. Set a reporting currency and your own rates to add a converted total, labelled with the rates' date. Nothing is looked up online.

**Who gets the weekly summary?**
Up to five addresses you set, if your site can send email. It's off by default; alerts also go to your webhooks.

**Does it run in the Cloudflare sandbox?**
Yes. Each run stays within 28 host calls; long work continues the next minute.
