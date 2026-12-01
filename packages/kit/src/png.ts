/**
 * A minimal PNG encoder for 1-bit-style images (QR codes), using only Web
 * APIs: CompressionStream("deflate") produces the zlib stream PNG wants.
 */

const CRC_TABLE = (() => {
	const t = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		t[n] = c >>> 0;
	}
	return t;
})();

function crc32(bytes: Uint8Array): number {
	let c = 0xffffffff;
	for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
	const out = new Uint8Array(12 + data.length);
	const view = new DataView(out.buffer);
	view.setUint32(0, data.length);
	const typeBytes = new TextEncoder().encode(type);
	out.set(typeBytes, 4);
	out.set(data, 8);
	view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
	return out;
}

async function deflate(data: Uint8Array): Promise<Uint8Array> {
	const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream("deflate"));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Encode a grid of dark/light cells as a greyscale PNG.
 * `scale` pixels per cell, `margin` light cells around (4 is the QR quiet zone).
 */
export async function gridToPng(isDark: (row: number, col: number) => boolean, size: number, scale = 8, margin = 4, dark = 0x00, light = 0xff): Promise<Uint8Array> {
	const px = (size + margin * 2) * scale;
	const raw = new Uint8Array(px * (px + 1));
	for (let y = 0; y < px; y++) {
		const rowStart = y * (px + 1);
		raw[rowStart] = 0; // filter: none
		const r = Math.floor(y / scale) - margin;
		for (let x = 0; x < px; x++) {
			const c = Math.floor(x / scale) - margin;
			const on = r >= 0 && c >= 0 && r < size && c < size && isDark(r, c);
			raw[rowStart + 1 + x] = on ? dark : light;
		}
	}
	const header = new Uint8Array(13);
	const hv = new DataView(header.buffer);
	hv.setUint32(0, px);
	hv.setUint32(4, px);
	header[8] = 8; // bit depth
	header[9] = 0; // greyscale
	const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	const parts = [signature, chunk("IHDR", header), chunk("IDAT", await deflate(raw)), chunk("IEND", new Uint8Array())];
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let o = 0;
	for (const p of parts) {
		out.set(p, o);
		o += p.length;
	}
	return out;
}
