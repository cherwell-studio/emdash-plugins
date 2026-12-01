# Newsletter for EmDash

<img src="assets/icon.png" alt="" width="96" align="right">

**Double opt-in signups, a preference centre and batched campaigns, stored in your own EmDash site.**

A consent-first newsletter that runs inside your EmDash site. People sign up on your pages, confirm by email, and choose their topics in a preference centre. You write campaigns in the admin, send yourself a test, then send now or schedule. Sending runs in the background in small batches, within Cloudflare's sandbox limits. Nobody gets an email twice, and failed sends are retried.

- **Double opt-in, with evidence.** Each signup stores the consent wording shown, when they agreed, the page they signed up on and a shortened network address (never the full IP). Unconfirmed signups are deleted after 14 days by default.
- **Nothing to learn from the form.** The signup form gives the same answer for new and known addresses. It's rate-limited, has a honeypot field and can use Cloudflare Turnstile.
- **Links that scanners can't trigger.** Confirmation and preference links open pages on your site that post back. Mail-security scanners that follow links can't confirm or unsubscribe anyone. Confirmation tokens are stored hashed and expire after 7 days by default.
- **Preference centre.** Subscribers choose topics, all emails or digests only, pause for a while, or unsubscribe. The link is signed and needs no password.
- **Campaigns.** Write in light Markdown: headings, lists, links, bold. Each email goes out with text and HTML versions. Send to everyone or to chosen topics; schedule (in your site's time zone), pause, resume or cancel. Sending needs your sender name and postal address, which go in every footer.
- **Digests.** Entries published in the collections you choose are collected for the next digest. One click turns them into a draft.
- **Bounces and complaints.** Your email provider posts them to a webhook. Hard bounces and complaints suppress the address at once, soft bounces after a limit you set.
- **Suppression and privacy.** Unsubscribed, bounced and erased addresses go on a suppression list kept as one-way hashes. Campaigns and imports skip them. Someone who unsubscribed can come back by signing up and confirming again; bounced, complained and erased addresses can't. Administrators can download what's held about someone, or erase them, from **Data requests**.
- **For teams and tools:**
  - a JSON API
  - MCP tools for drafting, scheduling and reporting
  - signed webhooks
  - CSV import (administrators only; needs a consent date for every row) and export
  - custom fields on subscribers
  - an audit trail

## Documentation

- [Overview](docs/overview.md): what it does and who it's for.
- [Installation](docs/install.md): the minimal setup and a check that it works.
- [FAQ](docs/faq.md): consent evidence, bounces, sending limits, imports.
- [Reference](docs/reference.md): every setting, route, MCP tool and storage collection, generated from the build.
- [llms.txt](llms.txt): the same facts in one file for AI agents.

## Install

From the EmDash registry: **Admin ▸ Plugins ▸ Browse**, search for *Newsletter*, and approve its capabilities. You also need an email transport plugin (Resend, SMTP or Cloudflare Email).

From npm (your site needs the package for the helpers either way):

```sh
npm install @cherwell/emdash-newsletter
```

```ts
// astro.config.mjs
import newsletter from "@cherwell/emdash-newsletter";
emdash({ sandboxed: [newsletter] }); // or plugins: [newsletter]
```

Then fill in **Sender name** and **Postal address** in the plugin's settings. Campaigns won't send without them.

## Site pages

The plugin needs three pages on your site. The helper calls the plugin in-process.

```ts
// src/pages/newsletter/subscribe.ts: your signup forms post here
import { newsletter } from "@cherwell/emdash-newsletter/astro";
export const POST = (ctx) => newsletter(ctx).subscribeFromForm();
```

```html
<form method="post" action="/newsletter/subscribe">
  <input type="email" name="email" required>
  <label><input type="checkbox" name="topics" value="events"> Events</label>
  <input type="text" name="website" hidden tabindex="-1" autocomplete="off"> <!-- honeypot -->
  <p>Send me the newsletter. I can unsubscribe at any time.</p> <!-- match the Consent wording setting -->
  <button>Subscribe</button>
</form>
```

```astro
---
// src/pages/newsletter/confirm.astro: the emailed link opens this; the button confirms
import { newsletter } from "@cherwell/emdash-newsletter/astro";
const result = Astro.request.method === "POST" ? await newsletter(Astro).confirmFromForm() : null;
---
{result?.ok ? <p>You're subscribed. <a href={result.manage}>Choose your topics</a></p> : (
  <form method="post"><input type="hidden" name="s" value={Astro.url.searchParams.get("s")}>
  <input type="hidden" name="t" value={Astro.url.searchParams.get("t")}><button>Confirm my subscription</button></form>
)}
```

```astro
---
// src/pages/newsletter/manage.astro: the preference centre
import { newsletter } from "@cherwell/emdash-newsletter/astro";
const nl = newsletter(Astro);
if (Astro.request.method === "POST") await nl.updateFromForm();
const prefs = await nl.preferences();
---
```

The preference form posts `s` and `k` (from the link), `topics` (checkboxes, plus a hidden `topicsShown` so clearing every box counts), `frequency` (`all` or `digest`), `pauseDays`, and `unsubscribe`.

Set the paths in settings if yours differ (**Confirm page**, **Preference centre page**); emailed links use them. After signing up, `subscribeFromForm()` redirects to the form's `next` field, else the `thanks` option of `newsletter(ctx, { thanks })`, else the **Thanks page** setting (`thanksPath`, default `/newsletter/thanks`). The `subscribe` route returns that setting as `thanks`, so this costs no extra call. If the signup was refused (a malformed address, a failed Turnstile check), the redirect adds `?error=<CODE>` so the page can say so. Only paths on your own site are followed.

## Email templates

The confirmation email and the frame around every campaign (the footer with your sender name, postal address and the link to change or stop) are templates you can rewrite on the plugin's **Emails** screen, with the layout around them. See [Email templates](../../docs/emails.md). The older `confirmSubject` and `confirmEmail` settings still work; what you save on the Emails screen wins over them.

## Bounces

Point your provider's webhook (or a small adapter) at `POST /_emdash/api/plugins/newsletter/bounce` with the header `X-Bounce-Secret: <your Bounce webhook secret>` and the body `{ "email": "…", "type": "bounce" | "soft_bounce" | "complaint" }`.

## Several sites

Signups remember the site address they came from, and their emails link back there, as long as that address is in **Other site addresses**. Anything else falls back to the site URL.

## Settings

| Setting | Default | What it does |
|---|---|---|
| Sender name, Postal address | — | Shown in every email; required to send. |
| Reply-to | — | Where replies go. |
| Topics | — | Comma-separated topics people can choose. |
| Consent wording | "Send me the newsletter…" | Stored with each signup as evidence. Match what your form shows. |
| Confirm page, Preference centre page, Thanks page | `/newsletter/confirm`, `/newsletter/manage`, `/newsletter/thanks` | Paths on your site. See Site pages. |
| Most emails per minute | 20 | Batch size. In a Cloudflare sandbox the call budget caps it further (about 9 with a budget of 28). |
| Soft bounces before suppression | 3 | |
| Delete unconfirmed signups after | 14 days | |
| Confirmation links work for (`confirmDays`) | 7 days | Never longer than the unconfirmed-signup limit. |
| Signups per hour from one network address (`signupsPerIp`) | 20 | Raise it for event kiosks or shared Wi-Fi. Each address can also ask at most three times a day. |
| Time zone (`timeZone`) | UTC | How a send time typed without an offset (`2027-01-05 09:00`) is read, e.g. `Europe/London`. A send time that isn't a date and time is refused (`INVALID_SEND_AT`), never sent at once. |
| Confirmation subject (`confirmSubject`) | "Please confirm your subscription to …" | `{sender}` is the sender name. Empty uses the built-in wording. |
| Confirmation text (`confirmEmail`) | built-in English | Placeholders: `{name}` (a space and their name, when it's plain letters), `{link}`, `{days}`, `{sender}`. The link is added if you leave `{link}` out. Your name and address follow it. |
| Footer link text (`unsubscribeText`) | "Change what you get, or unsubscribe" | In every campaign. |
| Digest subject (`digestSubject`) | "What's new" | The default subject for digest drafts. |
| Digest collections | — | Collections whose new entries feed the digest. |
| Bounce secret | — | Checked against the `X-Bounce-Secret` header. See Bounces. |
| Turnstile secret | — | When set, signups need a valid `cf-turnstile-response` from your form's Turnstile widget. |
| Webhook secret | — | Signs outgoing webhooks (`X-Webhook-Signature`). |
| Custom fields | — | JSON array of `{ "key", "label", "type" }` (types: `text`, `longtext`, `number`, `date`, `select`, `multiselect`, `boolean`, `email`, `url`, `phone`; optional `options`, `required`, `personal`, `help`). Signups pass values as `custom` (the `subscribe()` helper or route). |
| Call budget | 28 | Host calls per background run. Raise it when running in-process. |
| Audit trail | 365 days | |

## API and MCP

Routes live under `/_emdash/api/plugins/newsletter/`. `subscribe` answers `{ ok: true, thanks }` for new and known addresses alike. `campaigns/send` takes `sendAt` as an ISO time with `Z` or an offset. Signed-in editors can call `campaigns/list`, `campaigns/get`, `campaigns/draft`, `campaigns/update`, `campaigns/digest`, `campaigns/state` and `subscribers/stats`. Administrators also get `campaigns/send`, `privacy/export` and `privacy/erase`. Every response is `{ ok: true, … }` or `{ ok: false, error: "CODE" }`.

MCP tools: `newsletter_campaigns_list`, `newsletter_campaign_get`, `newsletter_campaign_draft`, `newsletter_campaign_update`, `newsletter_digest_draft`, `newsletter_campaign_send` (destructive), `newsletter_campaign_state` (destructive), `newsletter_subscriber_stats`.

Webhook events: `newsletter.subscriber.confirmed`, `.unsubscribed`, `.updated`, `.suppressed`, `newsletter.campaign.started`, `.sent`.

## Limits

- EmDash's email API doesn't allow custom headers, so emails can't carry a one-click `List-Unsubscribe` header yet. Every email has an unsubscribe link in its footer instead.
- Subscriber CSV export covers up to 2,000 confirmed subscribers per download.
- Digests are drafted by hand (one click); there's no automatic digest schedule.
- Settings saved through the API are checked when read: numbers are kept within the ranges above, paths must stay on your site, and an invalid reply-to address or time zone falls back to none and UTC.

## Development

In this monorepo:

```sh
pnpm --filter @cherwell/emdash-newsletter validate
pnpm --filter @cherwell/emdash-newsletter typecheck
pnpm --filter @cherwell/emdash-newsletter test
pnpm --filter @cherwell/emdash-newsletter build
pnpm run docs   # at the repo root: regenerates docs/reference.md and llms.txt
```

## Licence

MIT © Cherwell Studio
