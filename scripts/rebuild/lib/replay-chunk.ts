// Chunkings of the VT core replay (`_docs/16-rebuild.md` → VT core replay):
// how each write of a stream is split before the driver feeds it to a core,
// the ops file the driver reads, and a small lexer that says whether a cut
// falls inside an escape sequence or inside a UTF-8 sequence, so a run can
// prove its chunkings cut there.

import type { Op, ReplayStream } from "./replay-streams";

export interface Chunking {
	name: string;
	/** Fixed piece size; 0 means the whole write. */
	size?: number;
	/** Seed of a random split into pieces of 1 to 13 bytes. */
	seed?: number;
}

export const CHUNKINGS: Chunking[] = [
	{ name: "whole", size: 0 },
	{ name: "byte", size: 1 },
	{ name: "fixed-2", size: 2 },
	{ name: "fixed-3", size: 3 },
	{ name: "fixed-7", size: 7 },
	{ name: "fixed-64", size: 64 },
	{ name: "random-1", seed: 1 },
	{ name: "random-2", seed: 2 },
	{ name: "random-3", seed: 3 },
	{ name: "random-4", seed: 4 },
];

/** mulberry32: a small seeded generator, so a split is the same on every run. */
function generator(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** The pieces one write becomes under a chunking; their concatenation is the write. */
export function split(
	bytes: Uint8Array,
	c: Chunking,
	random?: () => number,
): Uint8Array[] {
	if (bytes.length === 0) return [bytes];
	const pieces: Uint8Array[] = [];
	let at = 0;
	while (at < bytes.length) {
		let n: number;
		if (c.seed !== undefined && random) n = 1 + Math.floor(random() * 13);
		else n = c.size && c.size > 0 ? c.size : bytes.length;
		pieces.push(bytes.subarray(at, Math.min(bytes.length, at + n)));
		at += n;
	}
	return pieces;
}

/** Every write of a stream split under a chunking, with the other operations in place. */
export function chunkOps(s: ReplayStream, c: Chunking): Op[] {
	const random = c.seed !== undefined ? generator(c.seed) : undefined;
	return s.ops.flatMap((op): Op[] =>
		"write" in op
			? split(op.write, c, random).map((p) => ({ write: p }))
			: [op],
	);
}

/** The driver's ops file: "YRP1", u16 cols, u16 rows, then one record per op. */
export function encodeOps(cols: number, rows: number, ops: Op[]): Uint8Array {
	const out: number[] = [0x59, 0x52, 0x50, 0x31];
	const u = (v: number, width: number) => {
		let x = BigInt(v);
		for (let i = 0; i < width; i++) {
			out.push(Number(x & 0xffn));
			x >>= 8n;
		}
	};
	u(cols, 2);
	u(rows, 2);
	for (const op of ops) {
		if ("write" in op) {
			out.push(0x57);
			u(op.write.length, 4);
			for (const b of op.write) out.push(b);
		} else if ("resize" in op) {
			out.push(0x52);
			u(op.resize[0], 2);
			u(op.resize[1], 2);
		} else {
			out.push(0x4c);
			u(op.storageLimit, 8);
		}
	}
	return Uint8Array.from(out);
}

type LexState = "ground" | "esc" | "csi" | "string" | "string-esc";

const STRING_INTRODUCERS = [0x5d, 0x50, 0x5f, 0x58, 0x5e];

function utf8Owed(b: number, owed: number): number {
	if (owed > 0 && (b & 0xc0) === 0x80) return owed - 1;
	if (b < 0xc2 || b > 0xf4) return 0;
	if (b >= 0xf0) return 3;
	return b >= 0xe0 ? 2 : 1;
}

const STEP: Record<Exclude<LexState, "ground">, (b: number) => LexState> = {
	esc: (b) => {
		if (b === 0x5b) return "csi";
		if (STRING_INTRODUCERS.includes(b)) return "string";
		return b >= 0x20 && b <= 0x2f ? "esc" : "ground";
	},
	csi: (b) => {
		if ((b >= 0x40 && b <= 0x7e) || b === 0x18 || b === 0x1a) return "ground";
		return b === 0x1b ? "esc" : "csi";
	},
	string: (b) => {
		if (b === 0x07 || b === 0x18 || b === 0x1a) return "ground";
		return b === 0x1b ? "string-esc" : "string";
	},
	"string-esc": (b) => (b === 0x5c ? "ground" : b === 0x5b ? "csi" : "esc"),
};

function step(state: Exclude<LexState, "ground">, b: number): LexState {
	return STEP[state](b);
}

/** The lexer state after each byte: inside an escape sequence, and UTF-8 bytes still owed. */
export function lexStates(
	bytes: Uint8Array,
): { escape: boolean; utf8: boolean }[] {
	let state: LexState = "ground";
	let owed = 0;
	const out: { escape: boolean; utf8: boolean }[] = [];
	for (const b of bytes) {
		if (state !== "ground") state = step(state, b);
		else if (b === 0x1b) {
			owed = 0;
			state = "esc";
		} else owed = utf8Owed(b, owed);
		out.push({ escape: state !== "ground", utf8: owed > 0 });
	}
	return out;
}

export interface CutCounts {
	cuts: number;
	inside_escape: number;
	inside_utf8: number;
}

/** How many cuts a chunking makes in a stream, and how many fall inside an escape or a UTF-8 sequence. */
export function cutCounts(s: ReplayStream, c: Chunking): CutCounts {
	const counts: CutCounts = { cuts: 0, inside_escape: 0, inside_utf8: 0 };
	const random = c.seed !== undefined ? generator(c.seed) : undefined;
	for (const op of s.ops) {
		if (!("write" in op)) continue;
		const states = lexStates(op.write);
		let at = 0;
		const pieces = split(op.write, c, random);
		for (const p of pieces.slice(0, -1)) {
			at += p.length;
			const st = states[at - 1];
			counts.cuts++;
			if (st?.escape) counts.inside_escape++;
			if (st?.utf8) counts.inside_utf8++;
		}
	}
	return counts;
}
