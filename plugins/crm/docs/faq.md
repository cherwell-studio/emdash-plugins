## Where did memberships, claims and the members area go?

Out of the CRM. Memberships is its own plugin, `@cherwell/emdash-memberships`, which builds on the CRM. Listing claims and a members area are plugins you build on the CRM's service API. The CRM keeps organisations, people and roles.

## How do other plugins use the CRM?

EmDash keeps each plugin's storage to itself, so they call the CRM's `service/*` routes over HTTP with the header `x-crm-service-key`. It must match the CRM's **Service key**. Each call is one host call for the caller.

## What do permissions do?

The CRM stores them with each role and hands them to plugins built on it, which decide what each one allows. Names are free text, so add the ones your plugins check. The CRM itself enforces only one rule: an organisation keeps at least one owner.

## Can another plugin's events go to my webhooks?

Yes. A plugin sends them through `service/record`, under its own name (e.g. `memberships.term.lapsed`), and they go to the CRM's webhooks. Names starting `crm.` are refused.

## How do I handle a data request?

An administrator searches an email address in **CRM ▸ Data requests**. **Download everything held** gives JSON through a signed link valid for 10 minutes. **Erase** anonymises the person, ends their links and deletes their own timeline messages. Erasing an organisation's last owner is refused. Plugins built on the CRM answer for their own records.

## Does it run in a Cloudflare sandbox?

Yes. Each request stays within 28 host calls. Background runs use `callBudget` (default 28), so imports work in batches; raise it when running in-process.
