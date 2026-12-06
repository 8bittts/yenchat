// Read the input lists Zig records for every cached build step
// (`<cache>/h/<digest>`), and recompute the content digest Zig stored for
// each input, so a source row can prove the compiler read exactly these bytes.
//
// The format comes from `std/Build/Cache.zig` (Zig 0.17): a manifest is a
// series of entries, each `size u64, inode u64, mtime i64, digest [16]u8,
// flags u8` followed by a NUL-terminated path, then one terminating zero byte.
// `flags` holds `is_directory` (bit 0), `metadata_only` (bit 1) and the prefix
// index (bits 2..7). The digest is SipHash-128 with c=1, d=3 and the fixed
// key `Cache.hasher_init` uses.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface ZigCacheInput {
	size: number;
	digest: string;
	isDirectory: boolean;
	metadataOnly: boolean;
	prefix: number;
	path: string;
}

export interface ZigCacheManifest {
	name: string;
	/** False for an empty file: Zig never finalized that step. */
	finalized: boolean;
	inputs: ZigCacheInput[];
}

const HEADER = 41;

export function parseZigManifest(
	name: string,
	data: Uint8Array,
): ZigCacheManifest {
	if (data.length === 0) return { name, finalized: false, inputs: [] };
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	const inputs: ZigCacheInput[] = [];
	let offset = 0;
	while (offset + HEADER <= data.length) {
		const size = Number(view.getBigUint64(offset, true));
		const digest = Buffer.from(
			data.subarray(offset + 24, offset + 40),
		).toString("hex");
		const flags = data[offset + 40] ?? 0;
		const end = data.indexOf(0, offset + HEADER);
		if (end < 0) throw new Error(`zig manifest ${name}: unterminated path`);
		const path = Buffer.from(data.subarray(offset + HEADER, end)).toString(
			"utf8",
		);
		inputs.push({
			size,
			digest,
			isDirectory: (flags & 1) === 1,
			metadataOnly: (flags & 2) === 2,
			prefix: flags >> 2,
			path,
		});
		offset = end + 1;
	}
	if (offset !== data.length - 1 || data[offset] !== 0) {
		throw new Error(
			`zig manifest ${name}: ${data.length - offset} trailing bytes`,
		);
	}
	return { name, finalized: true, inputs };
}

/** Every manifest in a Zig cache directory, in name order. */
export function readZigManifests(cacheDir: string): ZigCacheManifest[] {
	const dir = join(cacheDir, "h");
	return readdirSync(dir)
		.filter((name) => /^[0-9a-f]{32}$/.test(name))
		.sort()
		.map((name) => parseZigManifest(name, readFileSync(join(dir, name))));
}

// SipHash on two 32-bit halves per 64-bit word, so a large source tree hashes
// without BigInt arithmetic.
type Word = [number, number]; // [high, low], unsigned 32-bit each

function add(a: Word, b: Word): Word {
	const low = a[1] + b[1];
	const high = (a[0] + b[0] + (low > 0xffffffff ? 1 : 0)) >>> 0;
	return [high, low >>> 0];
}

function xor(a: Word, b: Word): Word {
	return [(a[0] ^ b[0]) >>> 0, (a[1] ^ b[1]) >>> 0];
}

function rotl(a: Word, n: number): Word {
	if (n === 32) return [a[1], a[0]];
	if (n > 32) return rotl([a[1], a[0]], n - 32);
	return [
		((a[0] << n) | (a[1] >>> (32 - n))) >>> 0,
		((a[1] << n) | (a[0] >>> (32 - n))) >>> 0,
	];
}

function readWord(bytes: Uint8Array, offset: number): Word {
	const low =
		((bytes[offset] ?? 0) |
			((bytes[offset + 1] ?? 0) << 8) |
			((bytes[offset + 2] ?? 0) << 16) |
			((bytes[offset + 3] ?? 0) << 24)) >>>
		0;
	const high =
		((bytes[offset + 4] ?? 0) |
			((bytes[offset + 5] ?? 0) << 8) |
			((bytes[offset + 6] ?? 0) << 16) |
			((bytes[offset + 7] ?? 0) << 24)) >>>
		0;
	return [high, low];
}

function wordBytes(w: Word): number[] {
	const out: number[] = [];
	for (const part of [w[1], w[0]]) {
		for (let i = 0; i < 4; i++) out.push((part >>> (8 * i)) & 0xff);
	}
	return out;
}

const KEY = Uint8Array.from([
	0x02, 0xe9, 0xfa, 0xfe, 0xe0, 0x95, 0x81, 0x55, 0xf5, 0x5a, 0x15, 0xcb, 0x4a,
	0xf4, 0x00, 0x09,
]);

/** Zig's `Cache.hasher_init` digest of a file's bytes, as hex. */
export function zigContentDigest(message: Uint8Array): string {
	const k0 = readWord(KEY, 0);
	const k1 = readWord(KEY, 8);
	let v0 = xor(k0, [0x736f6d65, 0x70736575]);
	let v1 = xor(k1, [0x646f7261, 0x6e646f6d]);
	let v2 = xor(k0, [0x6c796765, 0x6e657261]);
	let v3 = xor(k1, [0x74656462, 0x79746573]);
	v1 = xor(v1, [0, 0xee]);
	const sipRound = () => {
		v0 = add(v0, v1);
		v1 = rotl(v1, 13);
		v1 = xor(v1, v0);
		v0 = rotl(v0, 32);
		v2 = add(v2, v3);
		v3 = rotl(v3, 16);
		v3 = xor(v3, v2);
		v0 = add(v0, v3);
		v3 = rotl(v3, 21);
		v3 = xor(v3, v0);
		v2 = add(v2, v1);
		v1 = rotl(v1, 17);
		v1 = xor(v1, v2);
		v2 = rotl(v2, 32);
	};
	const compress = (m: Word) => {
		v3 = xor(v3, m);
		sipRound();
		v0 = xor(v0, m);
	};
	const aligned = message.length - (message.length % 8);
	for (let off = 0; off < aligned; off += 8) compress(readWord(message, off));
	const last = new Uint8Array(8);
	last.set(message.subarray(aligned));
	last[7] = message.length & 0xff;
	compress(readWord(last, 0));
	v2 = xor(v2, [0, 0xee]);
	for (let i = 0; i < 3; i++) sipRound();
	const b1 = xor(xor(v0, v1), xor(v2, v3));
	v1 = xor(v1, [0, 0xdd]);
	for (let i = 0; i < 3; i++) sipRound();
	const b2 = xor(xor(v0, v1), xor(v2, v3));
	return Buffer.from([...wordBytes(b1), ...wordBytes(b2)]).toString("hex");
}
