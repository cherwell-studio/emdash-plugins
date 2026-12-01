**What consent evidence does it keep?**
For each signup: the consent wording from settings, the time, the source page, the method (`double-opt-in` or `imported`) and a network prefix (IPv4 `203.0.113.0`, never the full IP). The subscriber CSV export includes these columns.

**Which email provider does it use?**
None of its own. It calls `ctx.email.send`, which EmDash hands to the site's email transport plugin. Emails have no custom headers, so there is no one-click `List-Unsubscribe` yet; every footer has an unsubscribe link.

**How do bounces get in?**
Your provider, or a small adapter, posts `{ "email": "…", "type": "bounce" | "soft_bounce" | "complaint" }` to `/_emdash/api/plugins/newsletter/bounce` with the `X-Bounce-Secret` header. Hard bounces and complaints suppress at once; soft bounces after `softBounceLimit` (default 3).

**Will mail scanners confirm or unsubscribe people?**
No. Links open your site's confirm and manage pages, and only a POST from those pages changes anything.

**How fast does it send in a Cloudflare sandbox?**
One batch a minute. A batch is the smaller of `batchSize` (default 20) and what the call budget leaves: with `callBudget` 28, about 9 emails. Raise `callBudget` when running in-process.

**Can I import an existing list?**
Administrators can, under **Subscribers ▸ Import subscribers**. Columns: `email`, `name`, `topics` (separated by `;`), `consent_at` (a date, required), `consent_wording`, `source`. Rows without a valid `consent_at`, known addresses and suppressed addresses are skipped. Imported people are confirmed without an email. Rows that don't fit in one run are queued.

**Can someone who unsubscribed come back?**
Yes, by signing up and confirming again. Bounced, complained and erased addresses can't.

**What does erasure remove?**
The subscriber and their send records. A hashed suppression stays so the address is never mailed again.
