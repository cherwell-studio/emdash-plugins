/**
 * Managed-link tools: per-country destinations, split tests and tags, through the routes, the click, the
 * report and the Managed links screen.
 */
import { callRoute } from "@cherwell/emdash-kit/testing";
import { describe, expect, it } from "vitest";

import { EDITOR, KEY, POSTBACK, api, awin, click, clickRef, noOverrun, page, plugin, postback, setup, submit, text } from "./helpers";
import { bucketOf, countryOf, parseGeoText, parseVariantsText, pickTarget, servedLabel, tagsOf, variantFor } from "../../src/routing";
import type { Variant } from "../../src/model";

/** Awin for Sykes and Booking.com, plus a managed link to a Sykes cottage. */
async function twoProgrammes(t: Awaited<ReturnType<typeof setup>>) {
	const sykes = await awin(t);
	await submit(t, "account:booking", { aid: "123" });
	const booking = (await api(t, "programmes/save", { name: "Booking.com", network: "booking", status: "active" })).id as string;
	await api(t, "links/create", { destination: "https://www.sykescottages.co.uk/cottage/x", slug: "cottage-x", tags: ["Cottages", "newsletter", "bad tag!"] });
	return { sykes, booking };
}

describe("routing, pure", () => {
	it("reads tags, countries, geo lines and split-test lines", () => {
		expect(tagsOf("Cottages, spring offers, , -bad, cottages")).toEqual(["cottages", "spring-offers"]);
		expect(tagsOf(Array.from({ length: 12 }, (_, i) => `t${i}`))).toHaveLength(10);
		expect(tagsOf(undefined)).toEqual([]);
		expect([countryOf("de"), countryOf(" UK "), countryOf("XX"), countryOf("T1"), countryOf(4)]).toEqual(["DE", "GB", null, null, null]);
		expect(parseGeoText("de=https://a.example/\nUS https://b.example/\n\nnope\nZZ1=x")).toEqual({ geo: { DE: "https://a.example/", US: "https://b.example/" }, problems: ["nope", "ZZ1=x"] });
		expect(parseGeoText(undefined as never)).toEqual({ geo: {}, problems: [] });
		expect(parseVariantsText("50 https://a.example/\n30% https://b.example/\nhttps://c.example/\n\ntwo words here")).toEqual({
			variants: [
				{ url: "https://a.example/", weight: 50 },
				{ url: "https://b.example/", weight: 30 },
				{ url: "https://c.example/", weight: 1 },
			],
			problems: ["two words here"],
		});
		expect(parseVariantsText(undefined as never).variants).toEqual([]);
	});

	it("picks an arm from the click ID alone, in proportion to the weights", () => {
		const arms: Variant[] = [
			{ key: "a", url: "https://a.example/", programmeId: "p", weight: 3 },
			{ key: "b", url: "https://b.example/", programmeId: "p", weight: 1 },
		];
		expect(bucketOf("aaaa")).toBe(0);
		expect(bucketOf("baaa")).toBe(32 ** 3);
		expect(variantFor("aaaaaaaaaaaaaaaa", arms).key).toBe("a");
		expect(variantFor("aaadaaaaaaaaaaaa", arms).key).toBe("b");
		expect(variantFor("aaadaaaaaaaaaaaa", arms)).toBe(variantFor("aaadaaaaaaaaaaaa", arms));
		// Over many IDs the split follows the weights (3:1).
		const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
		let b = 0;
		for (let i = 0; i < 1024; i++) if (variantFor(`aa${alphabet[i % 32]}${alphabet[(i >> 5) % 32]}`, arms).key === "b") b++;
		expect(b / 1024).toBe(0.25);
		// Zero weights count as one; past the end falls back to the last arm.
		expect(variantFor("aaab", [{ ...arms[0]!, weight: 0 }, { ...arms[1]!, weight: 0 }]).key).toBe("b");
		const link = { destination: "https://d.example/", programmeId: "p", geo: { DE: { url: "https://de.example/", programmeId: null } }, split: { id: 2, startedAt: "", variants: arms } };
		expect(pickTarget(link, "de", "aaaa")).toEqual({ url: "https://de.example/", programmeId: null, served: "geo:DE" });
		expect(pickTarget(link, "FR", "aaaa")).toMatchObject({ url: "https://a.example/", served: "split2:a" });
		expect(pickTarget({ ...link, split: null }, null, "aaaa")).toEqual({ url: "https://d.example/", programmeId: "p", served: "default" });
		expect(pickTarget({ destination: "https://d.example/", programmeId: "p" }, "DE", "aaaa").served).toBeNull();
		expect([servedLabel("geo:DE"), servedLabel("split2:b"), servedLabel("default")]).toEqual(["DE", "test 2, B", "default"]);
	});
});

describe("per-country destinations", () => {
	it("sends each country to its destination through the right programme, records it, and falls back to the default", async () => {
		const t = await setup();
		const { booking } = await twoProgrammes(t);
		expect(await api(t, "links/update", { slug: "cottage-x", geo: { DE: "https://www.booking.com/de.html" } }, EDITOR)).toEqual({ ok: false, error: "FORBIDDEN" });
		const res = await api(t, "links/update", { slug: "cottage-x", geo: { de: "https://www.booking.com/de.html", uk: "https://www.sykescottages.co.uk/uk", FR: "https://gites.example/fr" } });
		expect(res.link.geo).toEqual({ DE: { url: "https://www.booking.com/de.html", programmeId: booking }, GB: { url: "https://www.sykescottages.co.uk/uk", programmeId: expect.stringMatching(/^prg_/) }, FR: { url: "https://gites.example/fr", programmeId: null } });
		t.calls.reset();
		const de = await click(t, { slug: "cottage-x", visitor: { human: true, page: "/p", country: "de", device: "desktop" } });
		expect(t.calls.count).toBeLessThanOrEqual(28);
		expect(de).toMatchObject({ ok: true, tracked: true });
		expect(new URL(de.url).hostname).toBe("www.booking.com");
		expect(new URL(de.url).searchParams.get("aid")).toBe("123");
		const gb = await click(t, { slug: "cottage-x", visitor: { human: true, country: "GB" } });
		expect(gb.url).toContain("awin1.com");
		expect(decodeURIComponent(gb.url)).toContain("sykescottages.co.uk/uk");
		// No programme covers it: sent untracked, not counted.
		expect(await click(t, { slug: "cottage-x", visitor: { human: true, country: "FR" } })).toEqual({ ok: true, tracked: false, url: "https://gites.example/fr" });
		const us = await click(t, { slug: "cottage-x", visitor: { human: true, country: "US" } });
		expect(decodeURIComponent(us.url)).toContain("cottage/x");
		const clicks = Object.fromEntries(t.storage.clicks!.all().map((c) => [c.id, c.data as Record<string, unknown>]));
		expect(clicks[new URL(de.url).searchParams.get("label")!]).toMatchObject({ served: "geo:DE", country: "DE", programmeId: booking, linkId: "lnk_cottage-x", tags: ["cottages", "newsletter"] });
		expect(clicks[clickRef(us.url)]).toMatchObject({ served: "default" });
		const rep = await api(t, "report", { days: 1 }, EDITOR);
		expect(rep.breakdowns.target.map((r: { label: string; clicks: number }) => [r.label, r.clicks]).sort()).toEqual([
			["/go/cottage-x · DE", 1],
			["/go/cottage-x · GB", 1],
			["/go/cottage-x · default", 1],
		]);
		// A retired link still sends each country to its own destination, untracked.
		await api(t, "links/retire", { slug: "cottage-x" });
		expect(await click(t, { slug: "cottage-x", visitor: { human: true, country: "DE" } })).toEqual({ ok: true, tracked: false, url: "https://www.booking.com/de.html" });
		noOverrun(t);
	});

	it("validates destinations and countries, and never takes one from the visitor", async () => {
		const t = await setup();
		await twoProgrammes(t);
		const upd = (geo: unknown) => api(t, "links/update", { slug: "cottage-x", geo });
		expect(await upd({ DE: "javascript:alert(1)" })).toEqual({ ok: false, error: "DESTINATION_INVALID" });
		expect(await upd({ DE: "https://user:pw@www.booking.com/" })).toEqual({ ok: false, error: "DESTINATION_INVALID" });
		expect(await upd({ DE: "not a url" })).toEqual({ ok: false, error: "DESTINATION_INVALID" });
		expect(await upd({ XX: "https://www.booking.com/" })).toEqual({ ok: false, error: "COUNTRY_INVALID" });
		expect(await upd(Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`A${String.fromCharCode(65 + (i % 26))}${i}`.slice(0, 2) + i, "https://x.example/"])))).toMatchObject({ ok: false });
		const many = Object.fromEntries("ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("").flatMap((a) => ["A", "B"].map((b) => [`${a}${b}`, "https://www.booking.com/"])));
		expect(await upd(many)).toEqual({ ok: false, error: "TOO_MANY_COUNTRIES" });
		expect(await api(t, "links/update", { slug: "nope", geo: {} })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect((await upd({ DE: "https://www.booking.com/de" })).ok).toBe(true);
		expect((await upd(null)).link.geo).toBeNull();
		expect((await api(t, "links/update", { slug: "cottage-x", name: "", tags: ["spring"] })).link).toMatchObject({ name: null, tags: ["spring"], geo: null });
		// Whatever the visitor sends, /go/u still only goes to an active programme's hosts.
		expect(await click(t, { to: "https://gites.example/fr", visitor: { human: true, country: "FR" } })).toEqual({ ok: false, error: "NOT_FOUND" });
		noOverrun(t);
	});

	it("lets administrators, not editors, create a link with countries and a split test", async () => {
		const t = await setup();
		await twoProgrammes(t);
		const input = { destination: "https://www.sykescottages.co.uk/y", slug: "cottage-y", geo: { DE: "https://www.booking.com/y" }, variants: [{ url: "https://www.sykescottages.co.uk/y1" }, { url: "https://www.sykescottages.co.uk/y2", weight: 3 }] };
		expect(await api(t, "links/create", input, EDITOR)).toEqual({ ok: false, error: "FORBIDDEN" });
		expect(await api(t, "links/create", input)).toMatchObject({ ok: true, path: "/go/cottage-y" });
		const link = t.storage.links!.all().find((l) => l.id === "lnk_cottage-y")!.data as Record<string, any>;
		expect(link.split).toMatchObject({ id: 1, variants: [{ key: "a", weight: 1 }, { key: "b", weight: 3 }] });
		expect(link.geo.DE.url).toBe("https://www.booking.com/y");
	});
});

describe("split tests", () => {
	it("rotates by click ID, records the arm, compares arms on earnings and keeps the winner", async () => {
		const t = await setup();
		const { booking } = await twoProgrammes(t);
		const arms = [{ url: "https://www.sykescottages.co.uk/a", weight: 1 }, { url: "https://www.booking.com/b.html", weight: 1 }];
		expect(await api(t, "links/update", { slug: "cottage-x", variants: [arms[0]] })).toEqual({ ok: false, error: "VARIANTS_COUNT" });
		expect(await api(t, "links/update", { slug: "cottage-x", variants: [arms[0], { url: "https://gites.example/" }] })).toEqual({ ok: false, error: "DESTINATION_NOT_MERCHANT" });
		const started = await api(t, "links/update", { slug: "cottage-x", variants: arms });
		expect(started.link.split).toMatchObject({ id: 1, variants: [{ key: "a", programmeId: expect.any(String) }, { key: "b", programmeId: booking }] });
		// The same arms again leave the running test alone.
		expect((await api(t, "links/update", { slug: "cottage-x", variants: arms })).link.split.startedAt).toBe(started.link.split.startedAt);
		const seen = new Set<string>();
		let sale: string | null = null;
		for (let i = 0; i < 16; i++) {
			const r = await click(t, { slug: "cottage-x", visitor: { human: true, page: "/p", country: "GB" } });
			const host = new URL(r.url).hostname;
			seen.add(host);
			if (!sale && host.includes("awin1")) sale = clickRef(r.url);
		}
		expect(seen.size).toBe(2);
		for (const c of t.storage.clicks!.all()) {
			const d = c.data as Record<string, unknown>;
			const want = variantFor(c.id, started.link.split.variants).key;
			expect(d.served).toBe(`split1:${want}`);
		}
		await postback(t, `network=awin&token=${POSTBACK}&id=S1&click=${sale}&commission=20&amount=200&status=approved`);
		expect(t.storage.conversions!.all()[0]!.data).toMatchObject({ served: "split1:a", tags: ["cottages", "newsletter"] });
		const rep = await api(t, "report", { days: 1 });
		const a = rep.breakdowns.target.find((r: { key: string }) => r.key === "lnk_cottage-x:split1:a");
		expect(a.earnings.GBP.commission).toBe(2000);
		expect(rep.breakdowns.tag.map((r: { key: string }) => r.key).sort()).toEqual(["cottages", "newsletter"]);
		const screen = text(await page(t, "/links"));
		expect(screen).toContain("Split test 1 on /go/cottage-x");
		expect(screen).toContain("£20.00");
		expect(screen).toContain("End test");
		expect(text(await page(t, "/links", EDITOR))).not.toContain("End test");
		expect(await api(t, "links/split/end", { slug: "cottage-x", keep: "b" }, EDITOR)).toEqual({ ok: false, error: "FORBIDDEN" });
		expect(await api(t, "links/split/end", { slug: "nope", keep: "b" })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await api(t, "links/split/end", { slug: "cottage-x", keep: "d" })).toEqual({ ok: false, error: "VARIANT_UNKNOWN" });
		const ended = await api(t, "links/split/end", { slug: "cottage-x", keep: "b" });
		expect(ended.link).toMatchObject({ destination: "https://www.booking.com/b.html", programmeId: booking, split: null, lastSplit: { id: 1, kept: "b" } });
		expect((await click(t, { slug: "cottage-x" })).url).toContain("booking.com/b.html");
		// A new test is numbered on; stopping one without a winner keeps the destination.
		const next = await api(t, "links/update", { slug: "cottage-x", variants: arms });
		expect(next.link.split.id).toBe(2);
		const stopped = await api(t, "links/update", { slug: "cottage-x", variants: [] });
		expect(stopped.link).toMatchObject({ split: null, lastSplit: { id: 2, kept: null }, destination: "https://www.booking.com/b.html" });
		expect((await api(t, "links/update", { slug: "cottage-x", variants: null })).link.split).toBeNull();
		const audit = t.storage.audit!.all().map((x) => (x.data as { action: string }).action);
		expect(audit).toContain("affiliates.split.end");
		noOverrun(t);
	});

	it("is run from the Managed links screen by administrators", async () => {
		const t = await setup();
		await twoProgrammes(t);
		expect(text(await submit(t, "edit_link", { slug: "cottage-x" }))).toContain("Edit /go/cottage-x");
		expect(text(await submit(t, "edit_link", { slug: "cottage-x" }, EDITOR))).not.toContain("Split test arms");
		const bad = await submit(t, "update_link:cottage-x", { geo: "Germany https://www.booking.com/" });
		expect(bad.toast.message).toContain("Germany https://www.booking.com/");
		expect((await submit(t, "update_link:cottage-x", { variants: "lots https://x\n50 https://y" })).toast.message).toContain("can't be read");
		expect((await submit(t, "update_link:cottage-x", { variants: "500 https://www.sykescottages.co.uk/a\n50 https://www.booking.com/b" })).toast.message).toContain("1 to 100");
		expect((await submit(t, "update_link:cottage-x", { geo: "DE=https://www.booking.com/de" }, EDITOR)).toast).toMatchObject({ type: "error", message: "Only administrators can do that." });
		const saved = await submit(t, "update_link:cottage-x", { name: "Cottage X", tags: "cottages, summer", geo: "DE=https://www.booking.com/de\nUS https://www.booking.com/us", variants: "70 https://www.sykescottages.co.uk/a\n30 https://www.booking.com/b" });
		expect(saved.toast).toMatchObject({ type: "success", message: "Saved /go/cottage-x" });
		const view = text(saved);
		expect(view).toContain("DE=https://www.booking.com/de");
		expect(view).toContain("70 https://www.sykescottages.co.uk/a");
		expect(view).toContain("2 countries · Split test, 2 arms");
		expect((await submit(t, "end_split:cottage-x", { keep: "a" }, EDITOR)).toast.type).toBe("error");
		expect((await submit(t, "end_split:cottage-x", { keep: "a" })).toast.message).toContain("Arm A");
		await submit(t, "update_link:cottage-x", { geo: "DE=https://www.booking.com/de", variants: "70 https://www.sykescottages.co.uk/a\n30 https://www.booking.com/b" });
		expect((await submit(t, "end_split:cottage-x", { keep: "none" })).toast.message).toBe("Test ended.");
		expect((await submit(t, "end_split:cottage-x", { keep: "none" })).toast).toMatchObject({ type: "error", message: "Not found." });
		expect(text(await page(t, "/links"))).toContain("1 country");
	});
});

describe("tags", () => {
	it("filters links by tag on the screen and the API, and breaks the report down by tag", async () => {
		const t = await setup();
		await twoProgrammes(t);
		await api(t, "links/create", { destination: "https://www.sykescottages.co.uk/z", slug: "plain-z" });
		await submit(t, "add_link", { destination: "https://www.sykescottages.co.uk/w", slug: "tagged-w", tags: "Summer" }, EDITOR);
		expect((await api(t, "links/list", { tag: "COTTAGES" }, EDITOR)).links.map((l: { slug: string }) => l.slug)).toEqual(["cottage-x"]);
		expect((await api(t, "links/list", { tag: "summer" })).links.map((l: { slug: string }) => l.slug)).toEqual(["tagged-w"]);
		expect((await api(t, "links/list", { tag: 4 })).ok).toBe(false);
		const filtered = text(await submit(t, "filter_links", { tag: "summer" }, EDITOR));
		expect(filtered).toContain('"path":"/go/tagged-w"');
		expect(filtered).not.toContain('"path":"/go/cottage-x"');
		expect(text(await submit(t, "filter_links", { tag: "none-here" }))).toContain("No links on this page are tagged none-here.");
		await click(t, { slug: "cottage-x" });
		await click(t, { slug: "plain-z" });
		const rep = await api(t, "report", { days: 1 });
		expect(rep.breakdowns.tag.map((r: { key: string; label: string | null; clicks: number }) => [r.key, r.label, r.clicks]).sort()).toEqual([
			["_", null, 1],
			["cottages", "cottages", 1],
			["newsletter", "newsletter", 1],
		]);
		expect(text(await submit(t, "period", { days: "7", by: "tag" }))).toContain("Untagged");
		expect(text(await submit(t, "period", { days: "7", by: "target" }))).toContain("geo or split destination");
		const csv = await callRoute(t, plugin, "click", { slug: "cottage-x" }, { headers: { "x-server-key": KEY } });
		expect(csv.ok).toBe(true);
	});
});
