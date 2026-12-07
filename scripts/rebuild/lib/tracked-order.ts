// Member-level admission order for the tracked host (`_docs/16-rebuild.md` →
// Tracked host). The recorded order (`37-admission-order.ts`) resolves type
// names only, so a file that reads a member an extension declares, or a
// global, can sit in a step before the file that declares it. This resolver
// adds those dependencies and moves such a file to the step of its latest
// dependency; it can only move a file later, never earlier.
//
// A dotted name counts only when the reader also names the extended type, and
// a bare name only when the reader declares no local, label or closure
// parameter of that name and the name is not a main.swift script variable,
// because names such as `title` or `close` belong to many SDK types. The
// build of each step remains the final check.

import { lexSwift } from "./swift-lex";

export interface OrderFile {
	path: string;
	targets: string[];
	order: number;
	text: string;
}

export interface Moved {
	path: string;
	recorded_order: number;
	admitted_order: number;
	/** The dependencies that set the new order: `name@path`. */
	because: string[];
}

interface Decls {
	/** Member name to the type names of the extensions that declare it. */
	members: Map<string, Set<string>>;
	globals: Set<string>;
	/** Types declared at the top level or one block down, so a move carries the files that name them. */
	types: Set<string>;
}

const DECL = /\b(?:func|var|let|case)\s+`?([A-Za-z_][A-Za-z0-9_]*)/g;
const TYPE_DECL =
	/\b(?:class|struct|enum|protocol|actor|typealias)\s+([A-Z][A-Za-z0-9_]*)/g;

function blockHeader(code: string, at: number): string {
	const start = Math.max(
		code.lastIndexOf("}", at),
		code.lastIndexOf(";", at),
		code.lastIndexOf("{", at - 1),
	);
	return code.slice(start + 1, at);
}

function names(segment: string): string[] {
	return [...segment.matchAll(DECL)].map((m) => m[1] as string);
}

/** The type names an extension header names before any conformance or `where`. */
function extendedTypes(header: string): string[] {
	const m = /\bextension\s+([A-Za-z0-9_.]+)/.exec(header);
	return m ? (m[1] as string).split(".").filter(Boolean) : [];
}

function addMembers(decls: Decls, ext: string[], segment: string): void {
	for (const n of names(segment)) {
		const set = decls.members.get(n) ?? new Set<string>();
		for (const t of ext) set.add(t);
		decls.members.set(n, set);
	}
}

/** Record the declarations in the code between two braces at the given depth. */
function addSegment(decls: Decls, segment: string, stack: string[][]): void {
	if (stack.length === 0) for (const n of names(segment)) decls.globals.add(n);
	// A type nested one level down (`extension Ghostty { class SurfaceView }`) is named bare inside its namespace.
	if (stack.length <= 1)
		for (const m of segment.matchAll(TYPE_DECL))
			decls.types.add(m[1] as string);
	const ext = stack.length === 1 ? (stack[0] as string[]) : [];
	if (ext.length > 0) addMembers(decls, ext, segment);
}

/** Names declared at the top level and as direct members of an extension. */
export function declarations(text: string): Decls {
	const code = lexSwift(text).code;
	const decls: Decls = {
		members: new Map(),
		globals: new Set(),
		types: new Set(),
	};
	const stack: string[][] = [];
	let from = 0;
	for (let i = 0; i < code.length; i += 1) {
		const c = code[i];
		if (c !== "{" && c !== "}") continue;
		addSegment(decls, code.slice(from, i), stack);
		if (c === "{")
			stack.push(stack.length === 0 ? extendedTypes(blockHeader(code, i)) : []);
		else stack.pop();
		from = i + 1;
	}
	if (stack.length === 0) addSegment(decls, code.slice(from), stack);
	return decls;
}

interface Refs {
	dotted: Set<string>;
	bare: Set<string>;
	types: Set<string>;
	locals: Set<string>;
}

/** Names a file reads after a dot, bare names, type names and its own locals and labels. */
export function references(text: string): Refs {
	const code = lexSwift(text).code;
	const refs: Refs = {
		dotted: new Set(),
		bare: new Set(),
		types: new Set(),
		locals: new Set(),
	};
	for (const m of code.matchAll(/(\.?)\b([A-Za-z_][A-Za-z0-9_]*)\b/g)) {
		const name = m[2] as string;
		if (/^[A-Z]/.test(name)) refs.types.add(name);
		else (m[1] ? refs.dotted : refs.bare).add(name);
	}
	for (const m of code.matchAll(
		/\b(?:let|var)\s+([a-z_][A-Za-z0-9_]*)|\b([a-z_][A-Za-z0-9_]*)\s*:|\b([a-z_][A-Za-z0-9_]*)\s*[,)]?\s*in\b/g,
	)) {
		refs.locals.add((m[1] ?? m[2] ?? m[3]) as string);
	}
	return refs;
}

function visible(target: string): string[] {
	return target === "YENTests" ? ["YENTests", "YEN"] : [target];
}

function sees(reader: OrderFile, decl: OrderFile): boolean {
	return reader.targets.some((t) =>
		visible(t).some((m) => decl.targets.includes(m)),
	);
}

function namesRead(refs: Refs, own: Decls, dd: Decls): string[] {
	const out: string[] = [];
	for (const [name, types] of dd.members) {
		if (!refs.dotted.has(name) || own.members.has(name)) continue;
		if ([...types].some((t) => refs.types.has(t))) out.push(name);
	}
	for (const name of dd.types) {
		if (refs.types.has(name) && !own.types.has(name)) out.push(name);
	}
	for (const name of dd.globals) {
		if (refs.bare.has(name) && !own.globals.has(name) && !refs.locals.has(name))
			out.push(name);
	}
	return [...new Set(out)].sort();
}

/** For each file, the files whose members or globals it reads, with the names. */
export function memberDependencies(
	files: OrderFile[],
): Map<string, Map<string, string[]>> {
	const decls = new Map(files.map((f) => [f.path, declarations(f.text)]));
	// main.swift's top-level code declares script variables such as `index`;
	// another file naming one means its own local, not that global.
	for (const f of files)
		if (f.path.endsWith("/main.swift"))
			(decls.get(f.path) as Decls).globals.clear();
	const out = new Map<string, Map<string, string[]>>();
	for (const f of files) {
		const refs = references(f.text);
		const own = decls.get(f.path) as Decls;
		const deps = new Map<string, string[]>();
		for (const d of files) {
			if (d.path === f.path || !sees(f, d)) continue;
			const read = namesRead(refs, own, decls.get(d.path) as Decls);
			if (read.length > 0) deps.set(d.path, read);
		}
		out.set(f.path, deps);
	}
	return out;
}

function settle(
	files: OrderFile[],
	deps: Map<string, Map<string, string[]>>,
): Map<string, number> {
	const order = new Map(files.map((f) => [f.path, f.order]));
	for (let changed = true; changed; ) {
		changed = false;
		for (const f of files) {
			const current = order.get(f.path) as number;
			let want = current;
			for (const d of (deps.get(f.path) as Map<string, string[]>).keys())
				want = Math.max(want, order.get(d) as number);
			if (want > current) {
				order.set(f.path, want);
				changed = true;
			}
		}
	}
	return order;
}

/** Move each file to the step of its latest member dependency, to a fixpoint. */
export function memberOrder(files: OrderFile[]): Moved[] {
	const deps = memberDependencies(files);
	const order = settle(files, deps);
	const moved: Moved[] = [];
	for (const f of files) {
		const now = order.get(f.path) as number;
		if (now === f.order) continue;
		const because = [...(deps.get(f.path) as Map<string, string[]>)]
			.filter(([d]) => order.get(d) === now)
			.map(([d, n]) => `${n.slice(0, 3).join(",")}@${d}`)
			.sort();
		moved.push({
			path: f.path,
			recorded_order: f.order,
			admitted_order: now,
			because,
		});
	}
	return moved.sort((a, b) => a.path.localeCompare(b.path));
}
