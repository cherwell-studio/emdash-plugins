### Why is this separate from the CRM?

So a site can keep contacts without financial plans. EmDash gives each plugin its own storage, so Wealth asks the CRM for client organisations over its service routes, with a key both plugins hold.

### Is this financial advice?

No. It is a planning and record-keeping aid. Projections are estimates from the assumptions you enter, and the checks are fixed rules, not recommendations. Review every figure before relying on it.

### How are the plan checks calculated?

Each check is deterministic. The rule name, threshold and numbers behind a finding are shown on the plan and in the API answer. Changing a setting re-runs the checks for every plan the next time it's read.

### What happens if the CRM can't be reached?

Creating a plan is refused before anything is saved. Updates, reviews and goal changes are still saved; the timeline line and audit record are logged and skipped if the CRM doesn't answer.

### Are goals adjusted for inflation?

No. Goal targets are compared with projected investments at the latest goal year, in today's money.

### How many plans, goals and reviews are kept?

One plan per CRM organisation, up to 8 goals per plan, and the newest 12 reviews. The dashboard and widget read the first 100 plans by review date.

### Does it send webhooks?

It sends `wealth.plan.created`, `.updated`, `.reviewed`, `wealth.goal.added` and `.removed` through the CRM's audit trail and webhooks.
