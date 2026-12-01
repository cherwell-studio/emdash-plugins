import type { EmailCatalogue } from "@cherwell/emdash-kit";

/**
 * The emails Affiliate Links sends, as templates a site can rewrite on the
 * plugin's Emails screen (kit email.ts). The weekly summary's figures come
 * pre-formatted, as text and as HTML.
 */
export const EMAILS: EmailCatalogue = [
	{
		key: "weekly-summary",
		label: "Weekly summary",
		description: "To the addresses in `summaryTo`, on the chosen weekday, when the weekly summary is on.",
		vars: {
			site: { description: "The site's name, or its address", example: "Hooky" },
			from: { description: "First day of the week (UTC)", example: "24 Nov 2026" },
			to: { description: "Last day of the week (UTC)", example: "30 Nov 2026" },
			clicks: { description: "Clicks, with the change on the week before", example: "412 (+12%)" },
			conversions: { description: "Conversions, with the change on the week before", example: "9 (-10%)" },
			commission: { description: "Commission by currency", example: "£84.20" },
			alertCount: { description: "How many alerts (empty when none)", example: "2" },
			summary: { description: "The whole summary as plain text", example: "Affiliate summary for Hooky…" },
			summaryHtml: { description: "The whole summary as HTML: figures, top pages, top programmes and alerts", example: "<p>Clicks: 412</p>", html: true },
		},
		subject: "Affiliate summary for {{site}}: {{from}} to {{to}}",
		text: "{{summary}}",
		html: '<h1 style="font-size: 24px; margin-bottom: 20px;">{{subject}}</h1>\n{{{summaryHtml}}}',
	},
];
