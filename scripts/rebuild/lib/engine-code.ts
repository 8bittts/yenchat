// The code of two builds of one static library, compared byte for byte
// (`_docs/16-rebuild.md` → Candidate root). A library built in another folder
// has other debug information, so its digest differs; every other section of
// every member must hold the same bytes and the same relocations. Members are
// matched by position and name, because an archive can hold one name twice.

import { readFileSync } from "node:fs";

const MAGIC = "!<arch>\n";
const HEADER = 60;
const MH_MAGIC_64 = 0xfeedfacf;
const LC_SEGMENT_64 = 0x19;
const LC_SYMTAB = 0x2;
/** Sections with no bytes in the file (zero fill). */
const ZERO_FILL = new Set([0x1, 0xc, 0x12]);

export interface Member {
	name: string;
	data: Buffer;
}

/** The object files of a static library, in order, without its symbol index. */
export function archiveMembers(path: string): Member[] {
	const all = readFileSync(path);
	if (all.toString("latin1", 0, MAGIC.length) !== MAGIC)
		throw new Error(`${path}: not a static library`);
	const out: Member[] = [];
	let at = MAGIC.length;
	while (at + HEADER <= all.length) {
		const field = all.toString("latin1", at, at + 16).trimEnd();
		const size = Number(all.toString("latin1", at + 48, at + 58).trim());
		const long = /^#1\/(\d+)$/.exec(field);
		const extra = long ? Number(long[1]) : 0;
		const start = at + HEADER;
		const name = long
			? all.toString("utf8", start, start + extra).replace(/\0+$/, "")
			: field.replace(/\/$/, "");
		if (!name.startsWith("__.SYMDEF"))
			out.push({ data: all.subarray(start + extra, start + size), name });
		at = start + size + (size % 2);
	}
	if (out.length === 0) throw new Error(`${path}: a library with no member`);
	return out;
}

interface Section {
	name: string;
	bytes: Buffer;
	/** Each relocation as text, with the symbol's name in place of its number. */
	relocations: string;
}

interface Symbols {
	offset: number;
	strings: number;
}

function symbolName(m: Buffer, t: Symbols, index: number): string {
	const at = t.strings + m.readUInt32LE(t.offset + index * 16);
	const name = m.toString("utf8", at, m.indexOf(0, at));
	// Zig numbers its anonymous local labels per build.
	return name.replace(/(_*anon_)\d+/g, "$1");
}

function relocations(m: Buffer, at: number, count: number, t: Symbols): string {
	const out: string[] = [];
	for (let i = 0; i < count; i++) {
		const address = m.readUInt32LE(at + i * 8);
		const info = m.readUInt32LE(at + i * 8 + 4);
		const index = info & 0xffffff;
		const external = (info >>> 27) & 1;
		const target = external ? symbolName(m, t, index) : `section ${index}`;
		out.push(`${address} ${info >>> 24} ${target}`);
	}
	return out.join("\n");
}

/** The sections of one object file outside its debug segment. */
function sections(member: Member): Section[] {
	const m = member.data;
	if (m.length < 32 || m.readUInt32LE(0) !== MH_MAGIC_64)
		throw new Error(`${member.name}: not a 64-bit object file`);
	const commands: { at: number; kind: number }[] = [];
	let at = 32;
	for (let i = 0; i < m.readUInt32LE(16); i++) {
		commands.push({ at, kind: m.readUInt32LE(at) });
		at += m.readUInt32LE(at + 4);
	}
	const table = commands.find((c) => c.kind === LC_SYMTAB)?.at;
	const symbols: Symbols =
		table === undefined
			? { offset: 0, strings: 0 }
			: {
					offset: m.readUInt32LE(table + 8),
					strings: m.readUInt32LE(table + 16),
				};
	const text = (from: number) =>
		m.toString("latin1", from, from + 16).replace(/\0.*$/s, "");
	const out: Section[] = [];
	for (const c of commands.filter((x) => x.kind === LC_SEGMENT_64))
		for (let i = 0; i < m.readUInt32LE(c.at + 64); i++) {
			const s = c.at + 72 + i * 80;
			const segment = text(s + 16);
			if (segment === "__DWARF") continue;
			const size = Number(m.readBigUInt64LE(s + 40));
			const offset = m.readUInt32LE(s + 48);
			const empty = ZERO_FILL.has(m.readUInt32LE(s + 64) & 0xff);
			out.push({
				bytes: empty
					? Buffer.from(String(size))
					: m.subarray(offset, offset + size),
				name: `${segment},${text(s)}`,
				relocations: relocations(
					m,
					m.readUInt32LE(s + 56),
					m.readUInt32LE(s + 60),
					symbols,
				),
			});
		}
	return out;
}

/** The bytes of one section of the one member of a static library with that name. */
export function memberSection(
	library: string,
	member: string,
	section: string,
): Buffer {
	const found = archiveMembers(library).filter((m) => m.name === member);
	if (found.length !== 1)
		throw new Error(`${library}: ${found.length} members named ${member}`);
	const s = sections(found[0] as Member).filter((x) => x.name === section);
	if (s.length !== 1)
		throw new Error(`${member}: ${s.length} sections named ${section}`);
	return (s[0] as Section).bytes;
}

export interface CodeDifference {
	/** Bytes compared outside the debug sections, of the declared library. */
	bytes: number;
	/** Section name, or `relocations`, to the members whose content differs. */
	differing: Record<string, string[]>;
	members: number;
	members_only_one_side: number;
}

function memberDifference(a: Member, b: Member): Set<string> {
	const x = sections(a);
	const y = sections(b);
	const out = new Set<string>();
	for (let i = 0; i < Math.max(x.length, y.length); i++) {
		const p = x[i];
		const q = y[i];
		if (!p || !q || p.name !== q.name) {
			out.add(p?.name ?? q?.name ?? "");
			continue;
		}
		if (!p.bytes.equals(q.bytes)) out.add(p.name);
		if (p.relocations !== q.relocations) out.add("relocations");
	}
	return out;
}

/** How the code and data of two static libraries differ, member by member. */
export function codeDifferences(
	declared: string,
	rebuilt: string,
): CodeDifference {
	const a = archiveMembers(declared);
	const b = archiveMembers(rebuilt);
	const differing: Record<string, string[]> = {};
	let bytes = 0;
	let oneSide = Math.abs(a.length - b.length);
	for (let i = 0; i < Math.min(a.length, b.length); i++) {
		const p = a[i] as Member;
		const q = b[i] as Member;
		if (p.name !== q.name) {
			oneSide += 1;
			continue;
		}
		for (const s of sections(p)) bytes += s.bytes.length;
		for (const name of memberDifference(p, q))
			differing[name] = [...(differing[name] ?? []), p.name];
	}
	return {
		bytes,
		differing,
		members: a.length,
		members_only_one_side: oneSide,
	};
}
