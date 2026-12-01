import type { PluginContext } from "emdash/plugin";

import { Refusal, audit, emit, erasePersonal } from "@cherwell/emdash-kit";
import { type Settings, personFieldDefs, stores } from "./model";
import { currentLinks, personByEmail } from "./records";

/**
 * Data-protection requests for one person: everything held about them
 * (subject access), and erasure. Erasure anonymises rather than deletes the
 * person row, so history stays consistent, and ends their links. Plugins
 * built on the CRM (Memberships, claims) answer for their own records.
 */

export async function exportPerson(ctx: PluginContext, s: Settings, address: string) {
	const found = await personByEmail(ctx, address);
	if (!found) throw new Refusal("NOT_FOUND");
	const { orgs, tasks, activities } = stores(ctx);
	const links = (await stores(ctx).links.query({ where: { personId: found.id }, limit: 100 })).items;
	const orgNames = await orgs.getMany(links.map((l) => l.data.orgId));
	const [personTasks, written] = await Promise.all([
		tasks.query({ where: { personId: found.id }, limit: 50 }),
		// Timeline entries the person wrote themselves, in the organisations they belong to.
		Promise.all(links.slice(0, 5).map((l) => activities.query({ where: { orgId: l.data.orgId }, orderBy: { createdAt: "desc" }, limit: 100 }))),
	]);
	return {
		exportedAt: new Date().toISOString(),
		plugin: "crm",
		person: { id: found.id, ...found.data },
		organisations: links.map((l) => ({ organisation: orgNames.get(l.data.orgId)?.name ?? l.data.orgId, role: l.data.role, jobTitle: l.data.jobTitle, since: l.data.since, until: l.data.until })),
		tasks: personTasks.items.map((t) => ({ title: t.data.title, dueOn: t.data.dueOn, done: t.data.done })),
		messages: written.flatMap((r) => r.items).filter((a) => a.data.by === `member:${found.id}`).map((a) => ({ text: a.data.text, at: a.data.createdAt })),
		fieldsMarkedPersonal: personFieldDefs(s).filter((d) => d.personal).map((d) => d.key),
	};
}

export async function erasePerson(ctx: PluginContext, s: Settings, address: string, actor: string) {
	const { people, links, activities } = stores(ctx);
	const found = await personByEmail(ctx, address);
	if (!found) throw new Refusal("NOT_FOUND");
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
	await audit(ctx, actor, "person.erase", found.id);
	await emit(ctx, "crm.person.erased", { id: found.id });
	return { personId: found.id };
}
