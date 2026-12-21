// The link-variant rule of a later build (`_docs/16-rebuild.md` → Clean-root
// builds and maps → Candidate root → Second build). On Xcode 27.3 two builds of
// one commit at one path differ in the app executable: in LC_UUID, and in which
// of two GOT slots that both bind `_objc_msgSend` each stub loads. The linker
// gives the plain `_objc_msgSend` stub and the selector stubs one slot each,
// and the order of the two slots changes from build to build.
//
// `linkVariantProof` judges two executables without signatures: it admits the
// later one only when every differing byte is inside LC_UUID or is the GOT
// load of a stub whose two slots bind one symbol of one library ordinal, both
// proven by the chained fixups of both files. Anything it cannot read fails.
// `linkForm` is the same rule for one file alone, so each build can record it:
// the digest of the file with those bytes set aside and each stub's binding
// listed. Of a signed file it also sets aside the code hashes of the pages
// that hold a set-aside byte, and compares every other signature byte.
// The files are only read.

import { sha256 } from "../../lib/rebuild-data";

const MH_MAGIC_64 = 0xfeedfacf;
const CPU_TYPE_ARM64 = 0x0100000c;
const LC_SEGMENT_64 = 0x19;
const LC_UUID = 0x1b;
const LC_CODE_SIGNATURE = 0x1d;
const LC_DYLD_CHAINED_FIXUPS = 0x80000034;
/** LC_LOAD_DYLIB, LC_LOAD_WEAK_DYLIB, LC_REEXPORT_DYLIB, LC_LAZY_LOAD_DYLIB, LC_LOAD_UPWARD_DYLIB: one library ordinal each, in order. */
const DYLIB_COMMANDS = new Set([0xc, 0x80000018, 0x8000001f, 0x20, 0x80000023]);
const S_NON_LAZY_SYMBOL_POINTERS = 0x6;
const S_SYMBOL_STUBS = 0x8;
const ZEROFILL = new Set([0x1, 0xc, 0x12]);
const BR_X16 = 0xd61f0200;
const BRK_1 = 0xd4200020;
/** The stub sections and the bytes of one stub; another layout is not read. */
const STUB_SECTIONS = { __stubs: 12, __objc_stubs: 32 } as const;
type StubSection = keyof typeof STUB_SECTIONS;
const LISTED_FINDINGS = 20;

const hex = (n: number): string => `0x${n.toString(16)}`;

interface Segment {
	name: string;
	vmaddr: number;
	fileoff: number;
	filesize: number;
}

interface Section {
	segment: string;
	name: string;
	addr: number;
	size: number;
	offset: number;
	type: number;
	stubSize: number;
}

interface Bind {
	ordinal: number;
	library: string;
	symbol: string;
	weak: boolean;
	addend: bigint;
}

interface Range {
	at: number;
	size: number;
}

interface Image {
	bytes: Buffer;
	commandsEnd: number;
	uuid: number | null;
	segments: Segment[];
	sections: Section[];
	libraries: string[];
	/** Each chained-fixup location by address: its bind, or null for a rebase. */
	fixups: Map<number, Bind | null>;
	signature: Range | null;
}

interface Stub {
	section: StubSection;
	at: number;
	addr: number;
	/** The file offset of the adrp and ldr that load the GOT slot. */
	load: number;
	/** The GOT address the stub loads, or null when it is not a GOT load and a branch. */
	slot: number | null;
}

function need(b: Buffer, at: number, size: number, what: string): void {
	if (at < 0 || size < 0 || at + size > b.length)
		throw new Error(`${what} past the file`);
}

const fixedName = (b: Buffer, at: number): string =>
	b
		.subarray(at, at + 16)
		.toString("latin1")
		.replace(/\0.*$/s, "");

function cString(b: Buffer, at: number, end: number, what: string): string {
	const stop = b.indexOf(0, at);
	if (at >= end || stop < 0 || stop >= end)
		throw new Error(`${what} is not a terminated name`);
	return b.subarray(at, stop).toString("latin1");
}

const u64 = (b: Buffer, at: number): number => Number(b.readBigUInt64LE(at));

// ------------------------------------------------------------ load commands

function segmentOf(img: Image, at: number, size: number): void {
	const b = img.bytes;
	if (size < 72) throw new Error("a segment command is too short");
	const seg: Segment = {
		name: fixedName(b, at + 8),
		vmaddr: u64(b, at + 24),
		fileoff: u64(b, at + 40),
		filesize: u64(b, at + 48),
	};
	need(b, seg.fileoff, seg.filesize, `the segment ${seg.name} ends`);
	img.segments.push(seg);
	const count = b.readUInt32LE(at + 64);
	if (72 + count * 80 > size)
		throw new Error(`the sections of ${seg.name} would end past its command`);
	for (let i = 0; i < count; i++) {
		const s = at + 72 + i * 80;
		const section: Section = {
			segment: fixedName(b, s + 16),
			name: fixedName(b, s),
			addr: u64(b, s + 32),
			size: u64(b, s + 40),
			offset: b.readUInt32LE(s + 48),
			type: b.readUInt32LE(s + 64) & 0xff,
			stubSize: b.readUInt32LE(s + 72),
		};
		if (!ZEROFILL.has(section.type))
			need(b, section.offset, section.size, `the section ${section.name} ends`);
		img.sections.push(section);
	}
}

function linkeditData(b: Buffer, at: number, what: string): Range {
	const range = { at: b.readUInt32LE(at + 8), size: b.readUInt32LE(at + 12) };
	need(b, range.at, range.size, what);
	return range;
}

function command(
	img: Image,
	at: number,
	size: number,
	ctx: { fixups: Range | null },
): void {
	const b = img.bytes;
	const cmd = b.readUInt32LE(at);
	if (cmd === LC_SEGMENT_64) segmentOf(img, at, size);
	else if (cmd === LC_UUID && size >= 24) img.uuid = at + 8;
	else if (DYLIB_COMMANDS.has(cmd))
		img.libraries.push(
			cString(b, at + b.readUInt32LE(at + 8), at + size, "a library name"),
		);
	else if (cmd === LC_DYLD_CHAINED_FIXUPS)
		ctx.fixups = linkeditData(b, at, "the chained fixups end");
	else if (cmd === LC_CODE_SIGNATURE)
		img.signature = linkeditData(b, at, "the code signature ends");
}

/** Whether a file starts as a thin 64-bit arm64 Mach-O file, the only kind the rule reads. */
export function isThinArm64(bytes: Buffer): boolean {
	return (
		bytes.length >= 32 &&
		bytes.readUInt32LE(0) === MH_MAGIC_64 &&
		bytes.readUInt32LE(4) === CPU_TYPE_ARM64
	);
}

function readImage(bytes: Buffer): Image {
	if (!isThinArm64(bytes)) throw new Error("not a thin arm64 Mach-O file");
	const commandsEnd = 32 + bytes.readUInt32LE(20);
	need(bytes, 32, commandsEnd - 32, "the load commands end");
	const img: Image = {
		bytes,
		commandsEnd,
		uuid: null,
		segments: [],
		sections: [],
		libraries: [],
		fixups: new Map(),
		signature: null,
	};
	const ctx: { fixups: Range | null } = { fixups: null };
	let at = 32;
	for (let i = 0; i < bytes.readUInt32LE(16); i++) {
		if (at + 8 > commandsEnd) throw new Error("the load commands overrun");
		const size = bytes.readUInt32LE(at + 4);
		if (size < 8 || at + size > commandsEnd)
			throw new Error("the load commands overrun");
		command(img, at, size, ctx);
		at += size;
	}
	if (ctx.fixups) chainedFixups(img, ctx.fixups);
	return img;
}

// ------------------------------------------------------------ chained fixups

function libraryName(img: Image, ordinal: number): string {
	const special: Record<number, string> = {
		0: "self",
		[-1]: "main executable",
		[-2]: "flat lookup",
		[-3]: "weak lookup",
	};
	const name = ordinal > 0 ? img.libraries[ordinal - 1] : special[ordinal];
	if (name === undefined)
		throw new Error(`library ordinal ${ordinal} names no library`);
	return name;
}

/** One import of the table in format 1, 2 or 3 (`dyld_chained_import*`). */
function importAt(
	b: Buffer,
	at: number,
	format: number,
): { ordinal: number; weak: boolean; name: number; addend: bigint } {
	if (format === 3) {
		const w = b.readBigUInt64LE(at);
		return {
			ordinal: Number(BigInt.asIntN(16, w & 0xffffn)),
			weak: ((w >> 16n) & 1n) === 1n,
			name: Number(w >> 32n),
			addend: b.readBigUInt64LE(at + 8),
		};
	}
	const w = b.readUInt32LE(at);
	const lib = w & 0xff;
	return {
		ordinal: lib >= 0xf0 ? lib - 0x100 : lib,
		weak: ((w >>> 8) & 1) === 1,
		name: w >>> 9,
		addend: format === 2 ? BigInt(b.readInt32LE(at + 4)) : 0n,
	};
}

function importsOf(img: Image, data: Range): Bind[] {
	const b = img.bytes;
	const end = data.at + data.size;
	const imports = data.at + b.readUInt32LE(data.at + 8);
	const symbols = data.at + b.readUInt32LE(data.at + 12);
	const count = b.readUInt32LE(data.at + 16);
	const format = b.readUInt32LE(data.at + 20);
	if (b.readUInt32LE(data.at + 24) !== 0)
		throw new Error("compressed chained-fixup names are not read");
	const stride = { 1: 4, 2: 8, 3: 16 }[format];
	if (stride === undefined)
		throw new Error(`chained-fixup import format ${format} is not read`);
	if (imports + count * stride > end)
		throw new Error("the chained-fixup imports end past the fixups");
	return Array.from({ length: count }, (_, i) => {
		const imp = importAt(b, imports + i * stride, format);
		return {
			ordinal: imp.ordinal,
			library: libraryName(img, imp.ordinal),
			symbol: cString(b, symbols + imp.name, end, "a chained-fixup symbol"),
			weak: imp.weak,
			addend: imp.addend,
		};
	});
}

function walkChain(
	img: Image,
	seg: Segment,
	start: number,
	imports: Bind[],
): void {
	const b = img.bytes;
	let addr = start;
	for (let steps = 0; steps <= seg.filesize / 4; steps++) {
		const at = seg.fileoff + (addr - seg.vmaddr);
		if (addr < seg.vmaddr || at + 8 > seg.fileoff + seg.filesize)
			throw new Error(`a fixup chain leaves the segment ${seg.name}`);
		const raw = b.readBigUInt64LE(at);
		if (raw >> 63n === 1n) {
			const imp = imports[Number(raw & 0xffffffn)];
			if (!imp) throw new Error(`a bind at ${hex(addr)} names no import`);
			img.fixups.set(addr, {
				...imp,
				addend: imp.addend + ((raw >> 24n) & 0xffn),
			});
		} else img.fixups.set(addr, null);
		const next = Number((raw >> 51n) & 0xfffn);
		if (next === 0) return;
		addr += next * 4;
	}
	throw new Error(`a fixup chain in ${seg.name} does not end`);
}

/** The binds and rebases of a `dyld_chained_starts_in_segment` of pointer format 2 or 6. */
function segmentStarts(
	img: Image,
	at: number,
	seg: Segment,
	imports: Bind[],
	base: number,
): void {
	const b = img.bytes;
	need(b, at, 22, "the chained-fixup starts end");
	const pageSize = b.readUInt16LE(at + 4);
	const format = b.readUInt16LE(at + 6);
	if (format !== 2 && format !== 6)
		throw new Error(`chained-fixup pointer format ${format} is not read`);
	const offset = u64(b, at + 8);
	const pages = b.readUInt16LE(at + 20);
	need(b, at + 22, pages * 2, "the chained-fixup page starts end");
	for (let p = 0; p < pages; p++) {
		const start = b.readUInt16LE(at + 22 + p * 2);
		if (start === 0xffff) continue;
		if (start & 0x8000) throw new Error("multiple chain starts are not read");
		walkChain(img, seg, base + offset + p * pageSize + start, imports);
	}
}

function chainedFixups(img: Image, data: Range): void {
	const b = img.bytes;
	if (data.size < 28) throw new Error("the chained fixups are too short");
	const imports = importsOf(img, data);
	const base = img.segments.find(
		(s) => s.fileoff === 0 && s.filesize > 0,
	)?.vmaddr;
	if (base === undefined) throw new Error("no segment maps the header");
	const starts = data.at + b.readUInt32LE(data.at + 4);
	need(b, starts, 4, "the chained-fixup starts end");
	const count = b.readUInt32LE(starts);
	need(b, starts + 4, count * 4, "the chained-fixup starts end");
	for (let i = 0; i < count; i++) {
		const info = b.readUInt32LE(starts + 4 + i * 4);
		if (info === 0) continue;
		const seg = img.segments[i];
		if (!seg) throw new Error(`chained-fixup segment ${i} is not in the file`);
		segmentStarts(img, starts + info, seg, imports, base);
	}
}

// ------------------------------------------------------------ stubs

function adrpTarget(w: number, pc: number, rd: number): number | null {
	if ((w & 0x9f000000) >>> 0 !== 0x90000000 || (w & 0x1f) !== rd) return null;
	const imm = (((w >>> 5) & 0x7ffff) << 2) | ((w >>> 29) & 3);
	const signed = imm & 0x100000 ? imm - 0x200000 : imm;
	return Math.floor(pc / 0x1000) * 0x1000 + signed * 0x1000;
}

function ldrOffset(w: number, rt: number, rn: number): number | null {
	if ((w & 0xffc00000) >>> 0 !== 0xf9400000) return null;
	if ((w & 0x1f) !== rt || ((w >>> 5) & 0x1f) !== rn) return null;
	return ((w >>> 10) & 0xfff) * 8;
}

/** The GOT address of `adrp x16; ldr x16, [x16, #off]` at `at`, or null. */
function gotLoad(b: Buffer, at: number, pc: number): number | null {
	const page = adrpTarget(b.readUInt32LE(at), pc, 16);
	const off = ldrOffset(b.readUInt32LE(at + 4), 16, 16);
	return page === null || off === null ? null : page + off;
}

function stubOf(b: Buffer, sec: Section, i: number): Stub {
	const size = STUB_SECTIONS[sec.name as StubSection];
	const at = sec.offset + i * size;
	const addr = sec.addr + i * size;
	if (sec.name === "__stubs") {
		const slot =
			b.readUInt32LE(at + 8) === BR_X16 ? gotLoad(b, at, addr) : null;
		return { section: "__stubs", at, addr, load: at, slot };
	}
	const selector =
		adrpTarget(b.readUInt32LE(at), addr, 1) !== null &&
		ldrOffset(b.readUInt32LE(at + 4), 1, 1) !== null;
	const tail = [BR_X16, BRK_1, BRK_1, BRK_1].every(
		(w, k) => b.readUInt32LE(at + 16 + k * 4) === w,
	);
	const slot = selector && tail ? gotLoad(b, at + 8, addr + 8) : null;
	return { section: "__objc_stubs", at, addr, load: at + 8, slot };
}

/** The stubs of one stub section, or none when its layout is not the one read. */
function stubsIn(img: Image, sec: Section): Stub[] {
	const size = STUB_SECTIONS[sec.name as StubSection];
	const plain =
		sec.name !== "__stubs" ||
		(sec.type === S_SYMBOL_STUBS && sec.stubSize === size);
	if (!plain || sec.size % size !== 0) return [];
	return Array.from({ length: sec.size / size }, (_, i) =>
		stubOf(img.bytes, sec, i),
	);
}

const isStubSection = (s: Section): boolean =>
	s.segment === "__TEXT" && s.name in STUB_SECTIONS;

function stubSections(img: Image): { section: Section; stubs: Stub[] }[] {
	return img.sections
		.filter(isStubSection)
		.map((section) => ({ section, stubs: stubsIn(img, section) }));
}

const bindingName = (b: Bind): string =>
	`${b.library}(${b.ordinal}) ${b.symbol}${b.weak ? " weak" : ""}${b.addend ? ` +${b.addend}` : ""}`;

/** What a GOT slot binds, or why it is no bound GOT slot. */
function slotBinding(
	img: Image,
	slot: number,
): { name: string } | { why: string } {
	const got = img.sections.some(
		(s) =>
			s.type === S_NON_LAZY_SYMBOL_POINTERS &&
			slot >= s.addr &&
			slot + 8 <= s.addr + s.size &&
			(slot - s.addr) % 8 === 0,
	);
	if (!got) return { why: `${hex(slot)} is not a GOT slot` };
	const bind = img.fixups.get(slot);
	return bind
		? { name: bindingName(bind) }
		: { why: `slot ${hex(slot)} is not a bind` };
}

// ------------------------------------------------------------ the pair rule

export interface LinkFacts {
	size: number;
	differing_bytes: number;
	uuid_bytes: number;
	stub_load_bytes: number;
	/** Per stub section: the stubs read as a GOT load and a branch, and those whose load differs. */
	stubs: Record<StubSection, { examined: number; differing: number }>;
	/** Each pair of slots the differing stubs load, with what both bind. */
	slots: { first: string; later: string; binding: string; stubs: number }[];
}

export interface LinkProof {
	findings: string[];
	facts: LinkFacts;
}

function where(img: Image, at: number): string {
	if (at < img.commandsEnd) return "load commands";
	const sec = img.sections.find(
		(s) => !ZEROFILL.has(s.type) && at >= s.offset && at < s.offset + s.size,
	);
	if (sec) return `${sec.segment},${sec.name}`;
	const seg = img.segments.find(
		(s) => at >= s.fileoff && at < s.fileoff + s.filesize,
	);
	return seg ? seg.name : "no segment";
}

function differingOffsets(a: Buffer, b: Buffer): number[] {
	const out: number[] = [];
	const step = 4096;
	for (let at = 0; at < a.length; at += step) {
		const end = Math.min(a.length, at + step);
		if (a.subarray(at, end).equals(b.subarray(at, end))) continue;
		for (let i = at; i < end; i++) if (a[i] !== b[i]) out.push(i);
	}
	return out;
}

interface Pair {
	first: Image;
	later: Image;
	firstStubs: { section: Section; stubs: Stub[] }[];
	laterStubs: Map<number, Stub>;
	findings: Set<string>;
	facts: LinkFacts;
	/** The differing stubs by file offset, with the later build's stub. */
	differing: Map<number, [Stub, Stub]>;
}

function emptyFacts(size: number): LinkFacts {
	return {
		size,
		differing_bytes: 0,
		uuid_bytes: 0,
		stub_load_bytes: 0,
		stubs: {
			__stubs: { examined: 0, differing: 0 },
			__objc_stubs: { examined: 0, differing: 0 },
		},
		slots: [],
	};
}

/** Sort one differing byte into LC_UUID, a stub's GOT load, or a finding. */
function classify(p: Pair, at: number): void {
	const uuid = p.first.uuid;
	if (uuid !== null && at >= uuid && at < uuid + 16) {
		p.facts.uuid_bytes++;
		return;
	}
	const place = `${hex(at)} (${where(p.first, at)})`;
	const group = p.firstStubs.find(
		({ section: s }) => at >= s.offset && at < s.offset + s.size,
	);
	if (!group) {
		p.findings.add(
			`${place}: a byte outside LC_UUID and the stubs' GOT loads differs`,
		);
		return;
	}
	if (group.stubs.length === 0) {
		p.findings.add(
			`${place}: the section differs, and none of its stubs was read`,
		);
		return;
	}
	const size = STUB_SECTIONS[group.section.name as StubSection];
	const stub = group.stubs[Math.floor((at - group.section.offset) / size)];
	if (!stub) throw new Error(`no stub holds ${hex(at)}`);
	if (at < stub.load || at >= stub.load + 8) {
		p.findings.add(
			`${place}: a byte of the stub at ${hex(stub.addr)} outside its GOT load differs`,
		);
		return;
	}
	const later = p.laterStubs.get(stub.at);
	if (stub.slot === null || !later || later.slot === null) {
		p.findings.add(
			`${place}: the stub at ${hex(stub.addr)} is not a GOT load and a branch`,
		);
		return;
	}
	p.facts.stub_load_bytes++;
	p.differing.set(stub.at, [stub, later]);
}

/**
 * Both slots of a differing stub bound to one symbol of one library ordinal.
 * Each slot is read in its own file: the GOT and the fixups are compared byte
 * by byte, so a slot that binds otherwise in the other file is a finding of
 * its own.
 */
function judgeStub(p: Pair, first: Stub, later: Stub): string | null {
	const a = first.slot ?? 0;
	const b = later.slot ?? 0;
	const of = `the stub at ${hex(first.addr)}`;
	const seen = [slotBinding(p.first, a), slotBinding(p.later, b)];
	const broken = seen.find((s) => "why" in s);
	if (broken && "why" in broken) {
		p.findings.add(`${of}: ${broken.why}`);
		return null;
	}
	const names = seen.map((s) => ("name" in s ? s.name : ""));
	if (new Set(names).size !== 1) {
		p.findings.add(
			`${of}: slot ${hex(a)} binds ${names[0]} and slot ${hex(b)} binds ${names[1]}`,
		);
		return null;
	}
	return names[0] ?? null;
}

function slotFacts(p: Pair): void {
	const groups = new Map<string, LinkFacts["slots"][number]>();
	for (const [first, later] of p.differing.values()) {
		p.facts.stubs[first.section].differing++;
		const binding = judgeStub(p, first, later);
		if (binding === null) continue;
		const key = `${first.slot}|${later.slot}|${binding}`;
		const g = groups.get(key) ?? {
			first: hex(first.slot ?? 0),
			later: hex(later.slot ?? 0),
			binding,
			stubs: 0,
		};
		g.stubs++;
		groups.set(key, g);
	}
	p.facts.slots = [...groups.values()].sort((x, y) =>
		x.first < y.first ? -1 : 1,
	);
}

function readBoth(first: Buffer, later: Buffer): [Image, Image] | string[] {
	const out: (Image | string)[] = [first, later].map((bytes, i) => {
		try {
			return readImage(bytes);
		} catch (error) {
			return `the ${i === 0 ? "first" : "later"} file cannot be read: ${(error as Error).message}`;
		}
	});
	const errors = out.filter((x): x is string => typeof x === "string");
	return errors.length > 0 ? errors : (out as [Image, Image]);
}

const capped = (list: string[]): string[] =>
	list.length <= LISTED_FINDINGS
		? list
		: [
				...list.slice(0, LISTED_FINDINGS),
				`and ${list.length - LISTED_FINDINGS} more findings`,
			];

/**
 * Whether the later executable is the first one up to LC_UUID and the stubs'
 * choice between GOT slots bound to one symbol. Both files are without code
 * signatures; a byte of any other kind, a file either side cannot read, or a
 * stub that is not read is a finding.
 */
export function linkVariantProof(first: Buffer, later: Buffer): LinkProof {
	const facts = emptyFacts(first.length);
	const images = readBoth(first, later);
	if (typeof images[0] === "string")
		return { findings: images as string[], facts };
	if (first.length !== later.length)
		return {
			findings: [
				`the files differ in size: ${first.length} and ${later.length} bytes`,
			],
			facts,
		};
	const [a, b] = images as [Image, Image];
	const firstStubs = stubSections(a);
	const laterStubs = new Map(
		stubSections(b).flatMap((g) => g.stubs.map((s) => [s.at, s] as const)),
	);
	for (const g of firstStubs) {
		const name = g.section.name as StubSection;
		facts.stubs[name].examined += g.stubs.filter((s) => s.slot !== null).length;
	}
	const p: Pair = {
		first: a,
		later: b,
		firstStubs,
		laterStubs,
		findings: new Set(),
		facts,
		differing: new Map(),
	};
	const offsets = differingOffsets(first, later);
	facts.differing_bytes = offsets.length;
	for (const at of offsets) classify(p, at);
	slotFacts(p);
	return { findings: capped([...p.findings]), facts };
}

// ------------------------------------------------------------ one file alone

export interface LinkForm {
	/** The digest of the file with LC_UUID, the bound stubs' GOT loads and their pages' code hashes set aside, and each such stub's binding. */
	sha256: string;
	/** The stubs whose GOT load is set aside. */
	stubs: number;
	/** The CodeDirectory code hashes set aside. */
	code_pages: number;
}

/** The CodeDirectories of an embedded signature: each one's code-hash table. */
function codeDirectories(
	b: Buffer,
	sig: Range,
): { slots: number; size: number; page: number; limit: number; at: number }[] {
	const end = sig.at + sig.size;
	need(b, sig.at, 12, "the signature's index ends");
	if (b.readUInt32BE(sig.at) !== 0xfade0cc0)
		throw new Error("the signature is not an embedded signature");
	const count = b.readUInt32BE(sig.at + 8);
	if (sig.at + 12 + count * 8 > end)
		throw new Error("the signature's index ends past the signature");
	const out = [];
	for (let i = 0; i < count; i++) {
		const type = b.readUInt32BE(sig.at + 12 + i * 8);
		if (type !== 0 && (type < 0x1000 || type > 0x1004)) continue;
		const cd = sig.at + b.readUInt32BE(sig.at + 16 + i * 8);
		if (cd + 40 > end || b.readUInt32BE(cd) !== 0xfade0c02)
			throw new Error("a CodeDirectory is not where the index says");
		const dir = {
			at: cd + b.readUInt32BE(cd + 16),
			slots: b.readUInt32BE(cd + 28),
			limit: b.readUInt32BE(cd + 32),
			size: b.readUInt8(cd + 36),
			page: b.readUInt8(cd + 39),
		};
		if (
			dir.at + dir.slots * dir.size >
			Math.min(end, cd + b.readUInt32BE(cd + 4))
		)
			throw new Error("a CodeDirectory's code hashes end past it");
		out.push(dir);
	}
	return out;
}

/** Set aside the code hash of each page that holds a set-aside byte; returns how many. */
function maskCodePages(out: Buffer, sig: Range, ranges: Range[]): number {
	let masked = 0;
	for (const cd of codeDirectories(out, sig)) {
		const pageSize = cd.page === 0 ? Math.max(cd.limit, 1) : 2 ** cd.page;
		const pages = new Set<number>();
		for (const r of ranges)
			for (let at = r.at; at < r.at + r.size && at < cd.limit; at++)
				pages.add(Math.floor(at / pageSize));
		for (const page of pages) {
			if (page >= cd.slots)
				throw new Error("a set-aside page has no code hash");
			out.fill(0, cd.at + page * cd.size, cd.at + (page + 1) * cd.size);
			masked++;
		}
	}
	return masked;
}

/**
 * The link form of one executable, signed or not: two builds that differ only
 * in LC_UUID and in which bound slot each stub loads have one link form.
 * Throws when the file cannot be read.
 */
export function linkForm(bytes: Buffer): LinkForm {
	const img = readImage(bytes);
	const out = Buffer.from(bytes);
	const ranges: Range[] = [];
	if (img.uuid !== null) ranges.push({ at: img.uuid, size: 16 });
	const listed: string[] = [];
	for (const { stubs } of stubSections(img))
		for (const stub of stubs) {
			if (stub.slot === null) continue;
			const bound = slotBinding(img, stub.slot);
			if (!("name" in bound)) continue;
			ranges.push({ at: stub.load, size: 8 });
			listed.push(`${hex(stub.addr)} ${bound.name}`);
		}
	for (const r of ranges) out.fill(0, r.at, r.at + r.size);
	const code_pages = img.signature
		? maskCodePages(out, img.signature, ranges)
		: 0;
	return {
		sha256: sha256(`${sha256(out)}\n${listed.join("\n")}\n`),
		stubs: listed.length,
		code_pages,
	};
}
