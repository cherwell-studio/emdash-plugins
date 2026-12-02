# Changelog

## 0.1.1

### Patch Changes

- 0cbf15e: Published from GitHub Actions with npm trusted publishing, so each release carries a provenance statement linking it to its source commit.

## 0.1.0

First release.

- **Signups:** double opt-in with stored consent evidence, the same answer for every address, rate limits, a honeypot and optional Turnstile.
- **Preference centre:** topics, all emails or digests only, pause, unsubscribe. Links are signed.
- **Campaigns:**
  - light Markdown, sent as text and HTML
  - topic targeting
  - test sends
  - scheduling, pause, resume and cancel
  - batched background sending under a lease, with retries
- **Digests** of newly published entries.
- **Bounces and complaints** webhook, and a hashed suppression list.
- **Privacy:** export and erasure. Unconfirmed signups are deleted after a set time.
- **Site helpers:** `@cherwell/emdash-newsletter/astro`.
- **For teams and tools:**
  - JSON API
  - MCP tools
  - signed webhooks
  - CSV import and export
  - custom fields
  - audit trail
- **Emails** (confirmation and the campaign frame) are templates a site can rewrite on its Emails screen.
