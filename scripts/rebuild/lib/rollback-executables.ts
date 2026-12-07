// Explain every byte in which two links of one arm64 executable differ
// (`_docs/16-rebuild.md` → Rollback archive). Both files are compared as copies
// without signature and debug map, and each differing byte must lie in the
// UUID, in the name of a Zig cache folder, in a constant that differs by the
// length of the source folder's path, or in a stub that loads the other of two
// slots that bind the same function. Any other byte has no proven cause.

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

export interface BinaryFacts {
	path: string;
	/** Bytes compared: the size of the offline copy. */
	bytes: number;
	equal_size: boolean;
	differing: number;
	uuid: number;
	zig_cache_name: number;
	length_constants: { bytes: number; deltas: number[] };
	/** The symbols the two slots bind, offline and other, once per pair of slots. */
	import_slots: { bytes: number; symbols: [string, string][] };
	unexplained: number;
	fixups_equal: boolean;
	/** The debug maps before they were removed; null when neither file has one. */
	debug_map: {
		entries: number;
		objects_equal: boolean;
		folder_delta: number;
	} | null;
}

interface Section {
	name: string;
	from: number;
	to: number;
	address: number;
}

interface Image {
	data: Buffer;
	sections: Section[];
	uuid: { from: number; to: number };
}

/** The value and register of a 32-bit `movz` without shift, or null. */
export function movzValue(
	word: number,
): { register: number; value: number } | null {
	return word >>> 21 === 0x294
		? { register: word & 31, value: (word >>> 5) & 0xffff }
		: null;
}

/** The address that `adrp x, page` and `ldr x, [x, #n]` load from, or null for other instructions. */
export function slotAddress(
	adrp: number,
	ldr: number,
	pc: number,
): number | null {
	if ((adrp & 0x9f000000) >>> 0 !== 0x90000000 || ldr >>> 22 !== 0x3e5)
		return null;
	const raw = (((adrp >>> 5) & 0x7ffff) << 2) | ((adrp >>> 29) & 3);
	const pages = raw >= 1 << 20 ? raw - (1 << 21) : raw;
	return pc - (pc % 4096) + pages * 4096 + ((ldr >>> 10) & 0xfff) * 8;
}

/** Where a file holds the name of a Zig cache folder: the 32 digits of `.zig-cache/o/<name>/`. */
export function zigCacheNames(data: Buffer): { from: number; to: number }[] {
	const text = data.toString("latin1");
	return [...text.matchAll(/\.zig-cache\/o\/([0-9a-f]{32})\//g)].map((m) => {
		const from = m.index + ".zig-cache/o/".length;
		return { from, to: from + 32 };
	});
}

/** The folder all objects of a debug map (`nm -ap`) share, and each object below it. */
export function debugFolder(
	nm: string,
): { folder: string; objects: string[] } | null {
	const paths = [...nm.matchAll(/ OSO (\/.+)$/gm)].map((m) => m[1] as string);
	const first = paths[0]?.split("/");
	if (!first) return null;
	let depth = first.length - 1;
	while (
		!paths.every((p) => p.startsWith(`${first.slice(0, depth).join("/")}/`))
	)
		depth--;
	const folder = first.slice(0, depth).join("/");
	return { folder, objects: paths.map((p) => p.slice(folder.length)).sort() };
}

function segmentSections(data: Buffer, at: number): Section[] {
	return Array.from({ length: data.readUInt32LE(at + 64) }, (_, i) => {
		const s = at + 72 + 80 * i;
		const from = data.readUInt32LE(s + 48);
		return {
			name: data.toString("latin1", s, s + 16).replace(/\0.*$/, ""),
			from,
			to: from + Number(data.readBigUInt64LE(s + 40)),
			address: Number(data.readBigUInt64LE(s + 32)),
		};
	}).filter((s) => s.from > 0);
}

function parse(data: Buffer): Image {
	if (data.readUInt32LE(0) !== 0xfeedfacf)
		throw new Error("not a thin 64-bit Mach-O file");
	const sections: Section[] = [];
	let uuid = { from: 0, to: 0 };
	let at = 32;
	for (let i = data.readUInt32LE(16); i > 0; i--) {
		const command = data.readUInt32LE(at);
		if (command === 0x19) sections.push(...segmentSections(data, at));
		if (command === 0x1b) uuid = { from: at + 8, to: at + 24 };
		at += data.readUInt32LE(at + 4);
	}
	if (sections.length === 0 || uuid.to === 0)
		throw new Error("the Mach-O file has no section or no UUID");
	return { data, sections, uuid };
}

function tool(cmd: string, args: string[]): string {
	const r = spawnSync(cmd, args, {
		encoding: "utf8",
		maxBuffer: 512 * 1024 * 1024,
	});
	if (r.status !== 0)
		throw new Error(`${cmd} ${args[0]} exited ${r.status}: ${r.stderr}`);
	return r.stdout;
}

interface Copy {
	image: Image;
	fixups: string;
	map: ReturnType<typeof debugFolder>;
}

/** Read a copy without its signature and debug map; the file itself is never changed or run. */
function readCopy(file: string, scratch: string): Copy {
	const dir = mkdtempSync(join(scratch, "link-"));
	const copy = join(dir, "file");
	copyFileSync(file, copy);
	tool("/usr/bin/codesign", ["--remove-signature", copy]);
	const map = debugFolder(tool("/usr/bin/nm", ["-ap", copy]));
	// zmx has no debug map, and strip refuses the layout Zig links.
	if (map) tool("/usr/bin/strip", ["-S", copy]);
	const printed = tool("/usr/bin/xcrun", ["dyld_info", "-fixups", copy]);
	const out = {
		image: parse(readFileSync(copy)),
		// The first line names the file.
		fixups: printed.slice(printed.indexOf("\n") + 1),
		map,
	};
	rmSync(dir, { recursive: true, force: true });
	return out;
}

function boundSymbols(fixups: string): Map<number, string> {
	const out = new Map<number, string>();
	for (const m of fixups.matchAll(
		/(0x[0-9A-Fa-f]+)\s+(?:auth-)?bind\s+(.+)$/gm,
	))
		out.set(Number(m[1]), (m[2] as string).trim());
	return out;
}

/** The slot a stub loads, when the word at `at` is the `ldr` after its `adrp`. */
function slotAt(image: Image, section: Section, at: number): number | null {
	return slotAddress(
		image.data.readUInt32LE(at - 4),
		image.data.readUInt32LE(at),
		section.address + at - 4 - section.from,
	);
}

/** Put one differing instruction word under its cause; false when it has none. */
function explainWord(
	facts: BinaryFacts,
	a: Copy,
	b: Copy,
	section: Section,
	at: number,
	bytes: number,
	symbols: [Map<number, string>, Map<number, string>],
): boolean {
	if (section.name === "__text") {
		const x = movzValue(a.image.data.readUInt32LE(at));
		const y = movzValue(b.image.data.readUInt32LE(at));
		if (!x || !y || x.register !== y.register) return false;
		facts.length_constants.bytes += bytes;
		facts.length_constants.deltas.push(x.value - y.value);
		return true;
	}
	if (!/^__(objc_)?stubs$/.test(section.name) || at - 4 < section.from)
		return false;
	const x = slotAt(a.image, section, at);
	const y = slotAt(b.image, section, at);
	if (x === null || y === null) return false;
	const pair: [string, string] = [
		symbols[0].get(x) ?? "",
		symbols[1].get(y) ?? "",
	];
	facts.import_slots.bytes += bytes;
	if (!facts.import_slots.symbols.some((s) => s.join() === pair.join()))
		facts.import_slots.symbols.push(pair);
	return true;
}

/** The offsets in which two buffers of one size differ. */
function differingOffsets(a: Buffer, b: Buffer): number[] {
	const out: number[] = [];
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) out.push(i);
	return out;
}

function mapFacts(a: Copy, b: Copy): BinaryFacts["debug_map"] {
	if (!a.map && !b.map) return null;
	return {
		entries: a.map?.objects.length ?? 0,
		objects_equal: a.map?.objects.join("\n") === b.map?.objects.join("\n"),
		folder_delta: (a.map?.folder.length ?? 0) - (b.map?.folder.length ?? 0),
	};
}

function within(list: { from: number; to: number }[], at: number): boolean {
	return list.some((r) => at >= r.from && at < r.to);
}

/** Compare two links of one executable and put each differing byte under its cause. */
export function compareLinks(
	path: string,
	offline: string,
	other: string,
	scratch: string,
): BinaryFacts {
	const a = readCopy(offline, scratch);
	const b = readCopy(other, scratch);
	const facts: BinaryFacts = {
		path,
		bytes: a.image.data.length,
		equal_size: a.image.data.length === b.image.data.length,
		differing: 0,
		uuid: 0,
		zig_cache_name: 0,
		length_constants: { bytes: 0, deltas: [] },
		import_slots: { bytes: 0, symbols: [] },
		unexplained: 0,
		fixups_equal: a.fixups.length > 0 && a.fixups === b.fixups,
		debug_map: mapFacts(a, b),
	};
	if (!facts.equal_size) return facts;
	const names = zigCacheNames(a.image.data);
	const otherNames = zigCacheNames(b.image.data);
	const symbols: [Map<number, string>, Map<number, string>] = [
		boundSymbols(a.fixups),
		boundSymbols(b.fixups),
	];
	const words = new Map<number, number>();
	for (const at of differingOffsets(a.image.data, b.image.data)) {
		facts.differing++;
		if (within([a.image.uuid], at)) facts.uuid++;
		else if (within(names, at) && within(otherNames, at))
			facts.zig_cache_name++;
		else words.set(at - (at % 4), (words.get(at - (at % 4)) ?? 0) + 1);
	}
	for (const [at, bytes] of words) {
		const section = a.image.sections.find((s) => at >= s.from && at < s.to);
		if (!section || !explainWord(facts, a, b, section, at, bytes, symbols))
			facts.unexplained += bytes;
	}
	return facts;
}

/** Why two links are not the same program but for the folder they were built in. */
export function binaryFindings(f: BinaryFacts): string[] {
	const out: string[] = [];
	const say = (problem: string) => out.push(`${f.path}: ${problem}`);
	if (!(f.bytes > 0)) say("no byte was compared");
	if (!f.equal_size) say("the sizes differ");
	if (f.unexplained > 0)
		say(`${f.unexplained} differing bytes have no proven cause`);
	const sum =
		f.uuid +
		f.zig_cache_name +
		f.length_constants.bytes +
		f.import_slots.bytes +
		f.unexplained;
	if (sum !== f.differing) say("the causes do not add up to the bytes");
	const delta = f.debug_map?.folder_delta ?? 0;
	if (f.length_constants.deltas.some((d) => d !== delta))
		say("a constant does not differ by the folder's length");
	if (f.import_slots.symbols.some(([x, y]) => x === "" || x !== y))
		say("a stub reaches another function");
	if (!f.fixups_equal) say("the fixups differ");
	if (f.debug_map && !f.debug_map.objects_equal)
		say("the debug maps name other objects");
	return out;
}
