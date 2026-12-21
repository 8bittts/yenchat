import { createHash } from "node:crypto";

// A small thin arm64 executable for the link-variant rule
// (`scripts/rebuild/lib/link-variant.ts`): a __TEXT page with `__stubs` and
// `__objc_stubs`, a __DATA_CONST page whose `__got` slots are chained-fixup
// binds, a __LINKEDIT with the fixups, LC_UUID, two libraries, and an optional
// ad hoc code signature. Only the parts the rule reads are real.

export const PAGE = 0x4000;
export const BASE = 0x1_0000_0000;
export const STUBS_AT = 0x1000;
export const OBJC_STUBS_AT = 0x2000;
export const GOT_AT = PAGE;
/** Where a slot index that is no GOT slot points: past the GOT, in the same page. */
export const NOT_GOT = PAGE + 0x800;
export const UUID_AT = 32 + 72 + 80 * 2 + 8;
const LINKEDIT_AT = PAGE * 2;
const SIGNATURE_PAGE = 0x1000;

export interface Import {
	library: number;
	name: string;
	weak?: boolean;
}

export interface Spec {
	imports: Import[];
	/** The import each GOT slot binds; null makes the slot a rebase. */
	slots: (number | null)[];
	/** The GOT slot each `__stubs` stub loads; -1 loads `NOT_GOT`. */
	stubs: number[];
	/** The GOT slot each `__objc_stubs` stub loads; -1 loads `NOT_GOT`. */
	objc: number[];
	uuid: number;
	/** Add an ad hoc signature with this entitlements text. */
	signed?: string;
	/** The signature record whose SHA-256 the signature holds in its resources slot. */
	record?: string;
	/** Bytes of `__objc_stubs` per stub; a size the rule does not read is refused when it differs. */
	objcSize?: number;
}

export const MSGSEND: Import = { library: 1, name: "_objc_msgSend" };
export const OTHER: Import = { library: 1, name: "_objc_retain" };
export const LIBRARIES = [
	"/usr/lib/libobjc.A.dylib",
	"/usr/lib/libSystem.B.dylib",
];

/** Two slots that bind `_objc_msgSend`; the stub loads one, the selector stubs the other. */
export function variant(swap: boolean, extra: Partial<Spec> = {}): Spec {
	const [a, b] = swap ? [1, 0] : [0, 1];
	return {
		imports: [MSGSEND, OTHER],
		slots: [0, 0, 1],
		stubs: [a, 2],
		objc: [b, b, b],
		uuid: swap ? 2 : 1,
		...extra,
	};
}

const adrp = (rd: number, pc: number, target: number): number => {
	const imm =
		(Math.floor(target / 0x1000) - Math.floor(pc / 0x1000)) & 0x1fffff;
	return (0x90000000 | ((imm & 3) << 29) | ((imm >> 2) << 5) | rd) >>> 0;
};
const ldr = (rt: number, rn: number, target: number): number =>
	(0xf9400000 | (((target & 0xfff) / 8) << 10) | (rn << 5) | rt) >>> 0;
const BR_X16 = 0xd61f0200;
const BRK_1 = 0xd4200020;

function slotAddress(slot: number): number {
	return BASE + (slot < 0 ? NOT_GOT : GOT_AT + slot * 8);
}

function writeStubs(buf: Buffer, spec: Spec): void {
	spec.stubs.forEach((slot, i) => {
		const at = STUBS_AT + i * 12;
		const pc = BASE + at;
		buf.writeUInt32LE(adrp(16, pc, slotAddress(slot)), at);
		buf.writeUInt32LE(ldr(16, 16, slotAddress(slot)), at + 4);
		buf.writeUInt32LE(BR_X16, at + 8);
	});
	const size = spec.objcSize ?? 32;
	spec.objc.forEach((slot, i) => {
		const at = OBJC_STUBS_AT + i * size;
		const pc = BASE + at;
		const selref = BASE + PAGE + 0xc00 + i * 8;
		const words = [
			adrp(1, pc, selref),
			ldr(1, 1, selref),
			adrp(16, pc + 8, slotAddress(slot)),
			ldr(16, 16, slotAddress(slot)),
			BR_X16,
			BRK_1,
			BRK_1,
			BRK_1,
		].slice(0, size / 4);
		words.forEach((w, k) => {
			buf.writeUInt32LE(w, at + k * 4);
		});
	});
}

/** The chained fixups of the GOT page: a header, the starts, the imports and the names. */
function fixups(spec: Spec): Buffer {
	const names: number[] = [];
	let symbols = "\0";
	for (const imp of spec.imports) {
		names.push(symbols.length);
		symbols += `${imp.name}\0`;
	}
	const startsAt = 32;
	// seg_count and one offset per segment: __TEXT, __DATA_CONST, __LINKEDIT.
	const segStarts = 4 + 3 * 4;
	const pageStartsAt = startsAt + segStarts;
	const pageStartsSize = 22 + 2;
	const importsAt = pageStartsAt + pageStartsSize + 8;
	const symbolsAt = importsAt + spec.imports.length * 4;
	const out = Buffer.alloc(symbolsAt + symbols.length + 8);
	out.writeUInt32LE(0, 0);
	out.writeUInt32LE(startsAt, 4);
	out.writeUInt32LE(importsAt, 8);
	out.writeUInt32LE(symbolsAt, 12);
	out.writeUInt32LE(spec.imports.length, 16);
	out.writeUInt32LE(1, 20);
	out.writeUInt32LE(0, 24);
	out.writeUInt32LE(3, startsAt);
	out.writeUInt32LE(segStarts, startsAt + 4 + 4 * 1);
	out.writeUInt32LE(pageStartsSize, pageStartsAt);
	out.writeUInt16LE(PAGE, pageStartsAt + 4);
	out.writeUInt16LE(6, pageStartsAt + 6);
	out.writeBigUInt64LE(BigInt(PAGE), pageStartsAt + 8);
	out.writeUInt32LE(0, pageStartsAt + 16);
	out.writeUInt16LE(1, pageStartsAt + 20);
	out.writeUInt16LE(GOT_AT - PAGE, pageStartsAt + 22);
	spec.imports.forEach((imp, i) => {
		const word =
			(imp.library & 0xff) | ((imp.weak ? 1 : 0) << 8) | ((names[i] ?? 0) << 9);
		out.writeUInt32LE(word >>> 0, importsAt + i * 4);
	});
	out.write(symbols, symbolsAt, "latin1");
	return out;
}

function writeGot(buf: Buffer, spec: Spec): void {
	spec.slots.forEach((imp, i) => {
		const next = i < spec.slots.length - 1 ? 2n : 0n;
		const raw =
			imp === null
				? (next << 51n) | 0x1000n
				: (1n << 63n) | (next << 51n) | BigInt(imp);
		buf.writeBigUInt64LE(raw, GOT_AT + i * 8);
	});
}

class Commands {
	readonly parts: Buffer[] = [];
	count = 0;
	length = 0;
	/** Add a load command; returns the file offset of its body. */
	add(cmd: number, body: Buffer): number {
		const head = Buffer.alloc(8);
		head.writeUInt32LE(cmd, 0);
		head.writeUInt32LE(body.length + 8, 4);
		this.parts.push(head, body);
		this.count++;
		this.length += body.length + 8;
		return 32 + this.length - body.length;
	}
	get bytes(): Buffer {
		return Buffer.concat(this.parts);
	}
}

function segment(
	name: string,
	vm: number,
	file: number,
	size: number,
	sections: [string, number, number, number][],
): Buffer {
	const b = Buffer.alloc(64 + 80 * sections.length);
	b.write(name, 0, "latin1");
	b.writeBigUInt64LE(BigInt(BASE + vm), 16);
	b.writeBigUInt64LE(BigInt(size), 24);
	b.writeBigUInt64LE(BigInt(file), 32);
	b.writeBigUInt64LE(BigInt(size), 40);
	b.writeUInt32LE(5, 48);
	b.writeUInt32LE(5, 52);
	b.writeUInt32LE(sections.length, 56);
	sections.forEach(([sect, at, length, flags], i) => {
		const s = 64 + i * 80;
		b.write(sect, s, "latin1");
		b.write(name, s + 16, "latin1");
		b.writeBigUInt64LE(BigInt(BASE + at), s + 32);
		b.writeBigUInt64LE(BigInt(length), s + 40);
		b.writeUInt32LE(at, s + 48);
		b.writeUInt32LE(flags, s + 64);
		if (sect === "__stubs") b.writeUInt32LE(12, s + 72);
	});
	return b;
}

function dylib(path: string): Buffer {
	const name = Buffer.from(
		`${path}\0\0\0\0\0\0\0\0`.slice(0, (path.length + 8) & ~7),
	);
	const b = Buffer.alloc(16 + name.length);
	b.writeUInt32LE(24, 0);
	name.copy(b, 16);
	return b;
}

const linkedit = (at: number, size: number): Buffer => {
	const b = Buffer.alloc(8);
	b.writeUInt32LE(at, 0);
	b.writeUInt32LE(size, 4);
	return b;
};

/** An ad hoc signature: one CodeDirectory over `limit` bytes, and an entitlements blob. */
function signature(
	code: Buffer,
	limit: number,
	entitlements: string,
	record = "",
): Buffer {
	const ent = Buffer.from(entitlements);
	const entBlob = Buffer.alloc(8 + ent.length);
	entBlob.writeUInt32BE(0xfade7171, 0);
	entBlob.writeUInt32BE(entBlob.length, 4);
	ent.copy(entBlob, 8);
	const ident = Buffer.from("com.example.yen\0");
	const nSpecial = 7;
	const nCode = Math.ceil(limit / SIGNATURE_PAGE);
	const hashOffset = 88 + ident.length + nSpecial * 32;
	const cd = Buffer.alloc(hashOffset + nCode * 32);
	cd.writeUInt32BE(0xfade0c02, 0);
	cd.writeUInt32BE(cd.length, 4);
	cd.writeUInt32BE(0x20400, 8);
	cd.writeUInt32BE(0x10002, 12);
	cd.writeUInt32BE(hashOffset, 16);
	cd.writeUInt32BE(88, 20);
	cd.writeUInt32BE(nSpecial, 24);
	cd.writeUInt32BE(nCode, 28);
	cd.writeUInt32BE(limit, 32);
	cd.writeUInt8(32, 36);
	cd.writeUInt8(2, 37);
	cd.writeUInt8(12, 39);
	ident.copy(cd, 88);
	const sha = (b: Buffer) => createHash("sha256").update(b).digest();
	sha(entBlob).copy(cd, hashOffset - 5 * 32);
	if (record) sha(Buffer.from(record)).copy(cd, hashOffset - 3 * 32);
	for (let i = 0; i < nCode; i++)
		sha(
			code.subarray(
				i * SIGNATURE_PAGE,
				Math.min(limit, (i + 1) * SIGNATURE_PAGE),
			),
		).copy(cd, hashOffset + i * 32);
	const head = Buffer.alloc(12 + 2 * 8);
	head.writeUInt32BE(0xfade0cc0, 0);
	head.writeUInt32BE(head.length + cd.length + entBlob.length, 4);
	head.writeUInt32BE(2, 8);
	head.writeUInt32BE(0, 12);
	head.writeUInt32BE(head.length, 16);
	head.writeUInt32BE(5, 20);
	head.writeUInt32BE(head.length + cd.length, 24);
	return Buffer.concat([head, cd, entBlob]);
}

/** The bytes of the executable `spec` describes. */
export function machoOf(spec: Spec): Buffer {
	const fix = fixups(spec);
	const sigAt = LINKEDIT_AT + Math.ceil(fix.length / 16) * 16;
	const sigSize =
		spec.signed === undefined
			? 0
			: signature(Buffer.alloc(sigAt), sigAt, spec.signed).length;
	const cmds = new Commands();
	const objcSize = (spec.objcSize ?? 32) * spec.objc.length;
	cmds.add(
		0x19,
		segment("__TEXT", 0, 0, PAGE, [
			["__stubs", STUBS_AT, spec.stubs.length * 12, 0x80000408],
			["__objc_stubs", OBJC_STUBS_AT, objcSize, 0x80000400],
		]),
	);
	cmds.add(0x1b, Buffer.alloc(16, spec.uuid));
	cmds.add(
		0x19,
		segment("__DATA_CONST", PAGE, PAGE, PAGE, [
			["__got", GOT_AT, spec.slots.length * 8, 0x6],
		]),
	);
	const linkeditSize =
		sigSize === 0 ? fix.length : sigAt - LINKEDIT_AT + sigSize;
	cmds.add(
		0x19,
		segment("__LINKEDIT", LINKEDIT_AT, LINKEDIT_AT, linkeditSize, []),
	);
	for (const lib of LIBRARIES) cmds.add(0xc, dylib(lib));
	cmds.add(0x80000028, Buffer.alloc(16));
	cmds.add(0x80000034, linkedit(LINKEDIT_AT, fix.length));
	if (spec.signed !== undefined) cmds.add(0x1d, linkedit(sigAt, sigSize));
	const lc = cmds.bytes;
	const code = Buffer.alloc(
		spec.signed === undefined ? LINKEDIT_AT + fix.length : sigAt,
	);
	code.writeUInt32LE(0xfeedfacf, 0);
	code.writeUInt32LE(0x0100000c, 4);
	code.writeUInt32LE(0, 8);
	code.writeUInt32LE(2, 12);
	code.writeUInt32LE(cmds.count, 16);
	code.writeUInt32LE(lc.length, 20);
	code.writeUInt32LE(0x00200085, 24);
	lc.copy(code, 32);
	writeStubs(code, spec);
	writeGot(code, spec);
	fix.copy(code, LINKEDIT_AT);
	if (spec.signed === undefined) return code;
	return Buffer.concat([
		code,
		signature(code, sigAt, spec.signed, spec.record),
	]);
}

/** The file offset of each CodeDirectory code-slot hash of a signed `machoOf` file, by page. */
export function codeSlotAt(file: Buffer, page: number): number {
	const sigAt = file.indexOf(Buffer.from([0xfa, 0xde, 0x0c, 0xc0]));
	const cd = sigAt + file.readUInt32BE(sigAt + 16);
	return cd + file.readUInt32BE(cd + 16) + page * 32;
}

export const STUB_LOAD = (i: number) => STUBS_AT + i * 12 + 4;
export const OBJC_LOAD = (i: number) => OBJC_STUBS_AT + i * 32 + 12;
export const OBJC_SELECTOR = (i: number) => OBJC_STUBS_AT + i * 32 + 4;
export const OBJC_BRANCH = (i: number) => OBJC_STUBS_AT + i * 32 + 16;
