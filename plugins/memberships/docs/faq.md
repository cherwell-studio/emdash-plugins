### Why is this separate from the CRM?

So a site can keep contacts without memberships, and so memberships can change without touching the CRM. EmDash gives each plugin its own storage, so Memberships asks the CRM for organisations and people over its service routes, with a key both plugins hold.

### Where do people's names and emails come from?

The CRM. Memberships keeps each term with the member's CRM id and name, for lists. Reminder addresses are read from the CRM each time.

### Who gets renewal reminders?

For an organisation, people in the CRM's billing role (set in the CRM's settings), or its primary contacts if it has none. At most three. For an individual member, that person.

### Can I change the reminder's wording?

Yes. **Membership emails** edits its subject, text and HTML, and the layout around it.

### What happens if the CRM can't be reached?

Nothing is lost. Recording a term is refused. A renewals run stops early and tries again next hour, and the Renewals page says why. A plan update the CRM misses is queued and sent on the next run.

### Does recording a renewal end the current term?

No. It waits as "awaiting payment" beside the active term. Marking it paid activates it and ends the earlier term for the same member and scope.

### Can I import existing members?

Yes. **Import terms** takes CSV with `org_id`, `plan`, `scope`, `starts_on`, `paid`, `amount` and `invoice_ref`. A row is skipped when the organisation already has a pending or active term for that scope, so importing twice is safe.

### Does it take payments?

No. Terms are invoiced and marked paid by staff, from the admin or with the `memberships_term_pay` MCP tool.

### Which webhooks does it send?

`memberships.term.created`, `.activated`, `.lapsed` and `.cancelled`, through the CRM's webhooks, with the CRM's audit trail.
