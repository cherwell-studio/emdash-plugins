import type { EmailCatalogue } from "@cherwell/emdash-kit";

/**
 * The emails Memberships sends, as templates a site can rewrite on the
 * plugin's Emails screen (kit email.ts). There is one: the renewal reminder.
 * Exactly one of `daysLeft`, `dueToday` and `overdue` is set, so the subject
 * and text can say "renews in 30 days", "renews today" or "is overdue".
 */

export const EMAILS: EmailCatalogue = [
	{
		key: "renewal-reminder",
		label: "Renewal reminder",
		description: "At each reminder day before renewal, to an organisation's billing contacts (else its primary contacts, three at most) or to an individual member.",
		vars: {
			name: { description: "The person's name, from the CRM", example: "Sam" },
			member: { description: "The member: the organisation's or person's name", example: "Hook Norton Brewery" },
			plan: { description: "The plan", example: "gold" },
			scope: { description: "What the membership covers (empty when scopes aren't used)", example: "cotswolds" },
			renewsOn: { description: "The renewal date (YYYY-MM-DD)", example: "2027-03-01" },
			daysLeft: { description: "Days until renewal (empty on the day and after)", example: "30" },
			dueToday: { description: "Set on the renewal day (empty otherwise)", example: "" },
			overdue: { description: "Days since the renewal date (empty until then)", example: "" },
			amount: { description: "Last term's amount (empty when none was recorded)", example: "£250.00" },
			note: { description: "The extra paragraph from the settings", example: "Pay by bank transfer to 12-34-56, 12345678." },
			sender: { description: "Signature from the settings", example: "The membership team" },
		},
		subject: "{{member}}: membership {{#daysLeft}}renews in {{daysLeft}} days{{/daysLeft}}{{#dueToday}}renews today{{/dueToday}}{{#overdue}}renewal is overdue{{/overdue}}",
		text: "Hello {{name}},\n\nYour {{plan}}{{#scope}} ({{scope}}){{/scope}} membership {{#overdue}}was due to renew{{/overdue}}{{^overdue}}renews{{/overdue}} on {{renewsOn}}{{#amount}} ({{amount}} last term){{/amount}}.\n\n{{#note}}{{note}}\n\n{{/note}}Reply to this email if anything has changed.{{#sender}}\n\n{{sender}}{{/sender}}",
	},
];
