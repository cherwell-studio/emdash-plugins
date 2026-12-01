import type { EmailCatalogue, EmailOverride } from "@cherwell/emdash-kit";

/**
 * The emails the Newsletter sends, as templates a site can rewrite on the
 * plugin's Emails screen (kit email.ts). Campaigns are written in the
 * Campaigns screen; their template is the frame around each one: the footer
 * with the sender, postal address and the link to change or stop.
 */

const SENDER = "{{#sender}}{{sender}}{{#postalAddress}}, {{postalAddress}}{{/postalAddress}}{{/sender}}";

export const EMAILS: EmailCatalogue = [
	{
		key: "confirm",
		label: "Confirm your subscription",
		description: "To someone who signs up, with the link that confirms it (double opt-in).",
		vars: {
			name: { description: "Their name, when it's safe to greet them with (empty otherwise)", example: "Sam" },
			link: { description: "The confirmation link", example: "https://example.com/newsletter/confirm?s=sub_1&t=abc" },
			days: { description: "Days the link works", example: "7" },
			sender: { description: "Sender name from the settings", example: "The Cotswolds team" },
			postalAddress: { description: "Postal address from the settings", example: "1 High Street, Broadway WR12 7DU" },
		},
		subject: "Please confirm your subscription{{#sender}} to {{sender}}{{/sender}}",
		text: `Hello{{#name}} {{name}}{{/name}},\n\nPlease confirm you'd like our newsletter:\n\n{{link}}\n\nThe link works for {{days}} days. If you didn't ask for this, ignore this email and you won't hear from us.{{#sender}}\n\n${SENDER}{{/sender}}`,
		button: { label: "Confirm", url: "link" },
	},
	{
		key: "campaign",
		label: "Campaign",
		description: "Each campaign and digest, to every subscriber it goes to (and test sends). The body is the campaign you write.",
		vars: {
			title: { description: "The campaign's subject", example: "What's on this weekend" },
			body: { description: "The campaign as plain text", example: "Three walks for a frosty morning." },
			bodyHtml: { description: "The campaign as HTML", example: "<p>Three walks for a frosty morning.</p>", html: true },
			sender: { description: "Sender name from the settings", example: "The Cotswolds team" },
			postalAddress: { description: "Postal address from the settings", example: "1 High Street, Broadway WR12 7DU" },
			manage: { description: "The subscriber's own link to change what they get or unsubscribe", example: "https://example.com/newsletter/manage?s=sub_1&t=abc" },
			unsubscribeText: { description: "The words for that link, from the settings", example: "Change what you get, or unsubscribe" },
		},
		subject: "{{title}}",
		text: `{{body}}\n\n—\n${SENDER}\n{{unsubscribeText}}: {{manage}}\n`,
		html: `{{{bodyHtml}}}\n<hr style="border: 0; border-top: 1px solid #ddd; margin: 32px 0 16px;">\n<p style="color: #666; font-size: 14px;">${SENDER}<br><a href="{{manage}}">{{unsubscribeText}}</a></p>`,
	},
];

/**
 * The confirmation email's older settings (`confirmSubject`, `confirmEmail`, with {name}, {link}, {days} and
 * {sender}) as an override under the Emails screen's, so sites that set them keep their wording.
 */
export function legacyConfirm(s: { confirmSubject: string; confirmEmail: string }): EmailOverride | null {
	const o: EmailOverride = {};
	if (s.confirmSubject.trim()) o.subject = s.confirmSubject.replace(/\{sender\}/g, "{{sender}}");
	const body = s.confirmEmail.trim();
	if (body) {
		const text = body.replace(/\{name\}/g, "{{#name}} {{name}}{{/name}}").replace(/\{(link|days|sender)\}/g, "{{$1}}");
		o.text = `${text}${body.includes("{link}") ? "" : "\n\n{{link}}"}{{#sender}}\n\n${SENDER}{{/sender}}`;
	}
	return o.subject || o.text ? o : null;
}
