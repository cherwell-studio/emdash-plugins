import type { PluginContext } from "emdash/plugin";

import { Refusal, audit, emit, erasePersonal } from "@cherwell/emdash-kit";
import { type Settings, personFieldDefs, stores } from "./model";
import { currentLinks, personByEmail } from "./records";

/**
 * Data-protection requests for one person: everything held about them
 * (subject access), and erasure. Erasure anonymises rather than deletes the
 * person row, so memberships and history stay consistent, and ends their
 * links; claims they made are deleted outright.
 */

export async function exportPerson(ctx: PluginContext, s: Settings, address: string) {
	const found = await personByEmail(ctx, address);
	const { orgs, memberships, claims, tasks, activities } = stores(ctx);
	const claimRows = await claims.query({ where: { email: address.trim().toLowerCase() }, limit: 50 });
	if (!found && !claimRows.items.length) throw new Refusal("NOT_FOUND");
	const links = found ? (await stores(ctx).links.query({ where: { personId: found.id }, limit: 100 })).items : [];
	const orgNames = await orgs.getMany(links.map((l) => l.data.orgId));
	const [terms, personTasks, written] = found
		? await Promise.all([
				memberships.query({ where: { memberId: found.id }, limit: 50 }),
				tasks.query({ where: { personId: found.id }, limit: 50 }),
				// Timeline entries the person wrote themselves, in the organisations they belong to.
				Promise.all(links.slice(0, 5).map((l) => activities.query({ where: { orgId: l.data.orgId }, orderBy: { createdAt: "desc" }, limit: 100 }))),
			])
		: [{ items: [] }, { items: [] }, []];
	return {
		exportedAt: new Date().toISOString(),
		plugin: "crm",
		person: found ? { id: found.id, ...found.data, custom: found.data.custom } : null,
		organisations: links.map((l) => ({ organisation: orgNames.get(l.data.orgId)?.name ?? l.data.orgId, role: l.data.role, jobTitle: l.data.jobTitle, since: l.data.since, until: l.data.until })),
		memberships: terms.items.map((m) => m.data),
		claims: claimRows.items.map((c) => ({ entry: c.data.entryTitle, status: c.data.status, createdAt: c.data.createdAt, message: c.data.message })),
		tasks: personTasks.items.map((t) => ({ title: t.data.title, dueOn: t.data.dueOn, done: t.data.done })),
		messages: written.flatMap((r) => r.items).filter((a) => found && a.data.by === `member:${found.id}`).map((a) => ({ text: a.data.text, at: a.data.createdAt })),
		fieldsMarkedPersonal: personFieldDefs(s).filter((d) => d.personal).map((d) => d.key),
	};
}

export async function erasePerson(ctx: PluginContext, s: Settings, address: string, actor: string) {
	const { people, links, claims, activities } = stores(ctx);
	const found = await personByEmail(ctx, address);
	const claimRows = await claims.query({ where: { email: address.trim().toLowerCase() }, limit: 100 });
	if (!found && !claimRows.items.length) throw new Refusal("NOT_FOUND");
	if (found) {
		const active = await currentLinks(ctx, { personId: found.id });
		for (const l of active) {
			if (l.data.role === s.ownerRole) {
				const owners = (await currentLinks(ctx, { orgId: l.data.orgId })).filter((x) => x.data.role === s.ownerRole);
				if (owners.length <= 1) throw new Refusal("LAST_OWNER");
			}
		}
		const today = new Date().toISOString().slice(0, 10);
		for (const l of active) await links.put(l.id, { ...l.data, until: today, primary: false });
		await people.put(found.id, {
			...found.data,
			name: "Erased person",
			nameKey: "erased person",
			email: `erased+${found.id}@invalid`,
			phone: null,
			tags: [],
			consent: null,
			custom: erasePersonal(personFieldDefs(s), found.data.custom),
			updatedAt: new Date().toISOString(),
		});
		// Their own words on timelines go too; staff notes about them stay, as the organisation's record.
		for (const l of active.slice(0, 5)) {
			const mine = (await activities.query({ where: { orgId: l.data.orgId }, limit: 100 })).items.filter((a) => a.data.by === `member:${found.id}`);
			if (mine.length) await activities.deleteMany(mine.map((a) => a.id));
		}
	}
	if (claimRows.items.length) await claims.deleteMany(claimRows.items.map((c) => c.id));
	await audit(ctx, actor, "person.erase", found?.id ?? "claims", null, { claims: claimRows.items.length });
	await emit(ctx, "crm.person.erased", { id: found?.id ?? null });
	return { personId: found?.id ?? null, claimsDeleted: claimRows.items.length };
}
