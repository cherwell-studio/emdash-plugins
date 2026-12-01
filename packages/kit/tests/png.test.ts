import { crc32, inflateSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import { gridToPng } from "../src/png";

interface Chunk {
	type: string;
	data: Uint8Array;
	crc: number;
}

function chunks(png: Uint8Array): Chunk[] {
	const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
	const out: Chunk[] = [];
	for (let o = 8; o < png.length; ) {
		const len = view.getUint32(o);
		const type = new TextDecoder().decode(png.subarray(o + 4, o + 8));
		out.push({ type, data: png.subarray(o + 8, o + 8 + len), crc: view.getUint32(o + 8 + len) });
		o += 12 + len;
	}
	return out;
}

/** Decode our own output: greyscale, 8-bit, filter 0 on every row. */
function pixels(png: Uint8Array) {
	const cs = chunks(png);
	const ihdr = new DataView(cs[0]!.data.buffer, cs[0]!.data.byteOffset, 13);
	const width = ihdr.getUint32(0);
	const height = ihdr.getUint32(4);
	const raw = inflateSync(Buffer.concat(cs.filter((c) => c.type === "IDAT").map((c) => c.data)));
	const rows: number[][] = [];
	for (let y = 0; y < height; y++) {
		expect(raw[y * (width + 1)]).toBe(0);
		rows.push([...raw.subarray(y * (width + 1) + 1, (y + 1) * (width + 1))]);
	}
	return { width, height, rows };
}

describe("gridToPng", () => {
	it("writes a valid PNG: signature, IHDR, IDAT, IEND, all with correct CRCs", async () => {
		const png = await gridToPng(() => true, 3);
		expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
		const cs = chunks(png);
		expect(cs.map((c) => c.type)).toEqual(["IHDR", "IDAT", "IEND"]);
		for (const c of cs) expect(c.crc, c.type).toBe(crc32(Buffer.concat([Buffer.from(c.type), c.data])));
		const ihdr = cs[0]!.data;
		expect(ihdr).toHaveLength(13);
		// (3 + 2 × 4 margin) × 8 = 88 px square, 8-bit greyscale, deflate, no filter, no interlace.
		const v = new DataView(ihdr.buffer, ihdr.byteOffset, 13);
		expect([v.getUint32(0), v.getUint32(4), ihdr[8], ihdr[9], ihdr[10], ihdr[11], ihdr[12]]).toEqual([88, 88, 8, 0, 0, 0, 0]);
		expect(cs[2]!.data).toHaveLength(0);
	});

	it("draws a known grid with its scale and quiet zone", async () => {
		// A 2×2 checkerboard: dark at (0,0) and (1,1).
		const png = await gridToPng((r, c) => (r + c) % 2 === 0, 2, 2, 1);
		const { width, height, rows } = pixels(png);
		expect([width, height]).toEqual([8, 8]);
		const W = 0xff;
		const D = 0x00;
		const expected = [
			[W, W, W, W, W, W, W, W],
			[W, W, W, W, W, W, W, W],
			[W, W, D, D, W, W, W, W],
			[W, W, D, D, W, W, W, W],
			[W, W, W, W, D, D, W, W],
			[W, W, W, W, D, D, W, W],
			[W, W, W, W, W, W, W, W],
			[W, W, W, W, W, W, W, W],
		];
		expect(rows).toEqual(expected);
	});

	it("takes custom shades, and never asks about cells outside the grid", async () => {
		const asked: Array<[number, number]> = [];
		const png = await gridToPng(
			(r, c) => {
				asked.push([r, c]);
				return r === 0;
			},
			2,
			1,
			3,
			0x20,
			0xe0,
		);
		const { width, rows } = pixels(png);
		expect(width).toBe(8);
		expect(rows[3]).toEqual([0xe0, 0xe0, 0xe0, 0x20, 0x20, 0xe0, 0xe0, 0xe0]);
		expect(rows[4]).toEqual([0xe0, 0xe0, 0xe0, 0xe0, 0xe0, 0xe0, 0xe0, 0xe0]);
		expect(asked.every(([r, c]) => r >= 0 && r < 2 && c >= 0 && c < 2)).toBe(true);
	});

	it("uses scale 8 and a 4-cell margin by default (the QR quiet zone)", async () => {
		const { width, rows } = pixels(await gridToPng(() => true, 21));
		expect(width).toBe((21 + 8) * 8);
		expect(rows[31]![31]).toBe(0xff);
		expect(rows[32]![32]).toBe(0x00);
	});
});
