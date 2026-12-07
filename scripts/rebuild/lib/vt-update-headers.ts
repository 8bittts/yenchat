// The public C surface of a libghostty-vt release and the difference between
// two releases (`_docs/16-rebuild.md` → Library update rehearsal). Pure: it
// reads header text, never a file, so tests/230 runs it on made-up headers.
//
// The surface maps `<kind>:<name>` to the header that declares it and a short
// digest of the declaration with comments and spacing removed, so a change in
// a signature, a struct body, an enum value or a macro value is a change, and
// a change in a comment is not.

import { sha256 } from "../../lib/rebuild-data";
import { headerFacts, maskComments } from "./vt-release";
import { fileDigest } from "./vt-update-suite";

export type SurfaceKind =
	| "function"
	| "type"
	| "callback"
	| "option"
	| "data"
	| "constant"
	| "macro";

export interface Declaration {
	kind: SurfaceKind;
	name: string;
	header: string;
	text: string;
}

/** `<kind>:<name>` → `<header>|<digest of the declaration text>`. */
export type Surface = Record<string, string>;

const squash = (text: string): string => text.replace(/\s+/g, " ").trim();

function matchingBrace(masked: string, open: number): number {
	let depth = 0;
	for (let k = open; k < masked.length; k++) {
		if (masked[k] === "{") depth++;
		if (masked[k] === "}") depth--;
		if (depth === 0) return k;
	}
	throw new Error("unbalanced braces");
}

function constantKind(enumName: string): SurfaceKind {
	if (/Options?$/.test(enumName)) return "option";
	if (/Data$/.test(enumName)) return "data";
	return "constant";
}

/** Code with comments and preprocessor lines blanked, keeping every offset. */
function codeOnly(text: string): string {
	return maskComments(text).replace(/^[ \t]*#[^\n]*(?:\\\n[^\n]*)*/gm, (m) =>
		m.replace(/[^\n]/g, " "),
	);
}

function functions(code: string, header: string): Declaration[] {
	return [
		...code.matchAll(
			/\bGHOSTTY_API\b([^;{}]*?)\b(ghostty_[a-z0-9_]+)\s*\(([^;]*);/g,
		),
	].map((m) => ({
		kind: "function",
		name: m[2] as string,
		header,
		text: squash(`${m[1]} ${m[2]}(${m[3]}`),
	}));
}

/** Each constant's value: its own expression, or the last explicit one plus its distance. */
function enumMembers(body: string, enumName: string, header: string) {
	const out: Declaration[] = [];
	let base = "0";
	let step = -1;
	for (const m of body.matchAll(
		/\b(GHOSTTY_[A-Z0-9_]+)\b\s*(?:=([^,]*))?(?:,|$)/g,
	)) {
		const name = m[1] as string;
		if (m[2] !== undefined) {
			base = squash(m[2]);
			step = 0;
		} else step++;
		if (/_MAX_VALUE$/.test(name)) continue;
		out.push({
			kind: constantKind(enumName),
			name,
			header,
			text: step === 0 ? base : `${base}+${step}`,
		});
	}
	return out;
}

function enums(code: string, header: string): Declaration[] {
	const out: Declaration[] = [];
	for (const m of code.matchAll(/\btypedef\s+enum\b[^{;]*\{/g)) {
		const open = (m.index ?? 0) + m[0].length - 1;
		const close = matchingBrace(code, open);
		const name = code.slice(close + 1).match(/^\s*(Ghostty\w+)\s*;/)?.[1];
		if (!name) continue;
		const body = code.slice(open + 1, close);
		out.push({ kind: "type", name, header, text: squash(`enum {${body}}`) });
		out.push(...enumMembers(body, name, header));
	}
	return out;
}

function types(code: string, header: string): Declaration[] {
	const out: Declaration[] = [];
	for (const m of code.matchAll(/\btypedef\s+(struct|union)\b[^{;]*\{/g)) {
		const open = (m.index ?? 0) + m[0].length - 1;
		const close = matchingBrace(code, open);
		const name = code.slice(close + 1).match(/^\s*(Ghostty\w+)\s*;/)?.[1];
		if (name)
			out.push({
				kind: "type",
				name,
				header,
				text: squash(`${m[1]} {${code.slice(open + 1, close)}}`),
			});
	}
	for (const m of code.matchAll(/\btypedef\s+([^;{}()]*?)\b(Ghostty\w+)\s*;/g))
		out.push({
			kind: "type",
			name: m[2] as string,
			header,
			text: squash(m[1] as string),
		});
	for (const m of code.matchAll(
		/\btypedef\b([^;{}]*?)\(\s*\*\s*(Ghostty\w+)\s*\)\s*\(([^;]*);/g,
	))
		out.push({
			kind: "callback",
			name: m[2] as string,
			header,
			text: squash(`${m[1]}(*)(${m[3]}`),
		});
	return out;
}

/** Every `#define` of a header; a name defined under several conditions keeps every value. */
function macros(text: string, header: string): Declaration[] {
	const byName = new Map<string, string[]>();
	for (const m of maskComments(text).matchAll(
		/^[ \t]*#[ \t]*define[ \t]+(\w+(?:\([^)]*\))?)([^\n]*)/gm,
	)) {
		const name = m[1] as string;
		byName.set(name, [...(byName.get(name) ?? []), squash(m[2] as string)]);
	}
	return [...byName].map(([name, values]) => ({
		kind: "macro",
		name,
		header,
		text: values.join(" | "),
	}));
}

/** Every public declaration of one header. */
export function declarations(text: string, header: string): Declaration[] {
	const code = codeOnly(text);
	return [
		...functions(code, header),
		...enums(code, header),
		...types(code, header),
		...macros(text, header),
	];
}

/**
 * The surface of a header set. A name declared twice with one text counts
 * once; declared twice with two texts it throws, because a diff by name could
 * not tell which one changed. The names must equal those `vt-release.ts`
 * reads (`headerFacts`), so the two parsers cannot drift apart unseen.
 */
export function surfaceOf(headers: Record<string, string>): Surface {
	const out: Surface = {};
	const texts = new Map<string, string>();
	for (const [header, text] of Object.entries(headers).sort()) {
		for (const d of declarations(text, header)) {
			const key = `${d.kind}:${d.name}`;
			const seen = texts.get(key);
			if (seen !== undefined && seen !== d.text)
				throw new Error(`${key} is declared twice with different text`);
			if (seen !== undefined) continue;
			texts.set(key, d.text);
			out[key] = `${header}|${sha256(d.text).slice(0, 16)}`;
		}
		const facts = new Set(headerFacts(text, header).map((f) => f.name));
		const mine = new Set(
			declarations(text, header)
				.filter((d) => d.kind !== "macro")
				.map((d) => d.name),
		);
		const missing = [...facts].filter((n) => !mine.has(n));
		const extra = [...mine].filter((n) => !facts.has(n));
		if (missing.length > 0 || extra.length > 0)
			throw new Error(
				`${header}: the surface and vt-release.ts disagree (missing ${missing.join(",")}; extra ${extra.join(",")})`,
			);
	}
	return out;
}

/** Comments and spacing removed: two headers equal under it differ only in comments. */
export function codeText(text: string): string {
	return squash(maskComments(text));
}

export interface HeaderDiff {
	added: string[];
	removed: string[];
	changed: string[];
	files_added: string[];
	files_removed: string[];
	/** Files whose bytes changed and whose code did too. */
	files_changed: string[];
	/** Files whose bytes changed in comments or spacing only. */
	comment_only_files: string[];
}

export interface HeaderSide {
	/** Header path → `sha256:<hex>` of its bytes. */
	files: Record<string, string>;
	/** Header path → `sha256:<hex>` of its code with comments and spacing removed. */
	code: Record<string, string>;
	surface: Surface;
}

export function headerSide(headers: Record<string, string>): HeaderSide {
	const files: Record<string, string> = {};
	const code: Record<string, string> = {};
	for (const [path, text] of Object.entries(headers).sort()) {
		files[path] = fileDigest(text);
		code[path] = fileDigest(codeText(text));
	}
	return { files, code, surface: surfaceOf(headers) };
}

const sorted = (xs: Iterable<string>): string[] => [...xs].sort();

/** What changed from one side to the other, by declaration and by file. */
export function diffHeaders(from: HeaderSide, to: HeaderSide): HeaderDiff {
	return { ...surfaceDiff(from, to), ...fileDiff(from, to) };
}

function surfaceDiff(from: HeaderSide, to: HeaderSide) {
	const keys = new Set([
		...Object.keys(from.surface),
		...Object.keys(to.surface),
	]);
	const added: string[] = [];
	const removed: string[] = [];
	const changed: string[] = [];
	for (const k of keys) {
		const a = from.surface[k];
		const b = to.surface[k];
		if (a === undefined) added.push(k);
		else if (b === undefined) removed.push(k);
		else if (a.split("|")[1] !== b.split("|")[1]) changed.push(k);
	}
	return {
		added: sorted(added),
		removed: sorted(removed),
		changed: sorted(changed),
	};
}

function fileDiff(from: HeaderSide, to: HeaderSide) {
	const paths = new Set([...Object.keys(from.files), ...Object.keys(to.files)]);
	const out = {
		files_added: [] as string[],
		files_removed: [] as string[],
		files_changed: [] as string[],
		comment_only_files: [] as string[],
	};
	for (const p of sorted(paths)) {
		if (from.files[p] === undefined) out.files_added.push(p);
		else if (to.files[p] === undefined) out.files_removed.push(p);
		else if (from.files[p] === to.files[p]) continue;
		else if (from.code[p] === to.code[p]) out.comment_only_files.push(p);
		else out.files_changed.push(p);
	}
	return out;
}

/** Declaration counts by kind, for the record and the report. */
export function surfaceCounts(surface: Surface): Record<string, number> {
	const out: Record<string, number> = {};
	for (const k of Object.keys(surface)) {
		const kind = k.split(":")[0] as string;
		out[kind] = (out[kind] ?? 0) + 1;
	}
	return out;
}
