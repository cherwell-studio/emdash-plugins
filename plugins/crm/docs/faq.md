## Does it take payments?

No. Memberships are invoiced outside the plugin. Staff record a term with an amount and invoice reference, then mark it paid. Until then it shows as "Awaiting payment" beside the active term.

## How do members sign in?

With a magic link, as EmDash Subscribers. Your sign-in page calls `sendSignInLink`, which checks the address with the server key, creates the Subscriber if needed, and has the CRM email the link. Only people currently in an organisation get one, and links only point to your own host or those in `memberHosts`.

## Why must the claim confirm page post back?

Mail scanners follow links and would confirm claims for people. So the emailed link opens your `/claim/confirm` page, and only its POST calls `confirmClaim`.

## Can the claim form be used to test email addresses?

No. `claims/submit` answers the same whether the claim was accepted, rate-limited or for an unknown entry. Limits: 20 an hour per IP (`claimIpLimit`), 3 a day per address, 5 a day per entry. Turnstile is optional.

## How do I handle a data request?

An administrator searches an email address in **CRM ▸ Data requests**. **Download everything held** gives JSON through a signed link valid for 10 minutes. **Erase** anonymises the person, ends their links, and deletes their own timeline messages and claims. Erasing an organisation's last owner is refused.

## Can other plugins trust CRM membership?

Yes. `crm.me()` returns a member pass for each organisation, signed with HMAC-SHA256 and valid for 15 minutes (`passMinutes`). A plugin with the same **Member pass key** checks it with `verifyPass` from `@cherwell/emdash-crm/assertion`.

## Does it run in a Cloudflare sandbox?

Yes. Each request stays within 28 host calls. Background runs use `callBudget` (default 28), so renewals and imports work in batches; raise it when running in-process.
