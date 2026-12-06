// Resolve a Swift key expression to the string literals it can name, for the
// persisted-state extraction (`scripts/rebuild/lib/upgrade-extract.ts`).
//
// Each `let` or `var` is indexed with the type it sits in (the nearest type
// declaration above it, which ignores nesting depth), its literal value, the
// identifier it copies, or neither. A computed right side still shadows an
// earlier literal of the same name, so it never borrows one.

export const LITERAL = String.raw`"((?:[^"\\\n]|\\.)*)"`;

export interface SwiftSource {
	path: string;
	text: string;
}

/** The value of a Swift literal body, with each interpolation as `*`. */
export function swiftLiteral(body: string): string {
	let out = "";
	for (let i = 0; i < body.length; i++) {
		if (body[i] === "\\" && body[i + 1] === "(") {
			i = interpolationEnd(body, i + 1);
			out += "*";
		} else if (body[i] === "\\" && i + 1 < body.length) {
			out += body[i + 1];
			i++;
		} else {
			out += body[i];
		}
	}
	return out;
}

function interpolationEnd(body: string, open: number): number {
	let depth = 0;
	for (let j = open; j < body.length; j++) {
		if (body[j] === "(") depth++;
		else if (body[j] === ")") {
			depth--;
			if (depth === 0) return j;
		}
	}
	return body.length;
}

interface Declaration {
	file: string;
	owner: string;
	value: string | null;
	alias: string | null;
	index: number;
}

interface TypeStart {
	index: number;
	name: string;
}

export interface SwiftIndex {
	decls: Map<string, Declaration[]>;
	types: Map<string, TypeStart[]>;
}

const LITERAL_DECLARATIONS = [
	new RegExp(
		String.raw`\b(?:let|var)\s+(\w+)\s*(?::\s*[\w.]+\s*)?=\s*${LITERAL}\s*(?=$|[\n;,)}\]])`,
		"gm",
	),
	new RegExp(
		String.raw`\bvar\s+(\w+)\s*:\s*String\s*\{\s*(?:return\s+)?${LITERAL}\s*\}`,
		"g",
	),
];
const OTHER_DECLARATION =
	/\b(?:let|var)\s+(\w+)\s*(?::\s*[\w.]+\s*)?=\s*([^\n]*)/g;
const PURE_LITERAL = new RegExp(String.raw`^${LITERAL}\s*(?:$|[;,)}\]])`);
const IDENTIFIER_CHAIN = /^(?:[A-Za-z_]\w*\.)*[A-Za-z_]\w*$/;
const TYPE_START =
	/\b(?:enum|struct|class|extension|protocol|actor)\s+([A-Z][\w.]*)/g;

function ownerAt(types: TypeStart[], index: number): string {
	let owner = "";
	for (const start of types) {
		if (start.index > index) break;
		owner = start.name;
	}
	return owner;
}

function push(
	decls: Map<string, Declaration[]>,
	name: string,
	decl: Declaration,
): void {
	const list = decls.get(name) ?? [];
	list.push(decl);
	decls.set(name, list);
}

function indexFile(
	source: SwiftSource,
	types: TypeStart[],
	decls: Map<string, Declaration[]>,
): void {
	const at = (index: number) => ({
		file: source.path,
		owner: ownerAt(types, index),
		index,
	});
	for (const pattern of LITERAL_DECLARATIONS) {
		for (const m of source.text.matchAll(pattern)) {
			push(decls, m[1] as string, {
				...at(m.index ?? 0),
				value: swiftLiteral(m[2] as string),
				alias: null,
			});
		}
	}
	for (const m of source.text.matchAll(OTHER_DECLARATION)) {
		const rhs = (m[2] as string).trim();
		if (PURE_LITERAL.test(rhs)) continue;
		push(decls, m[1] as string, {
			...at(m.index ?? 0),
			value: null,
			alias: IDENTIFIER_CHAIN.test(rhs) ? rhs : null,
		});
	}
}

export function indexSwift(sources: SwiftSource[]): SwiftIndex {
	const decls = new Map<string, Declaration[]>();
	const types = new Map<string, TypeStart[]>();
	for (const source of sources) {
		const starts = [...source.text.matchAll(TYPE_START)].map((m) => ({
			index: m.index ?? 0,
			// `extension Foo.Bar` owns what `Bar` declares.
			name: String(m[1]).split(".").pop() as string,
		}));
		types.set(source.path, starts);
		indexFile(source, starts, decls);
	}
	return { decls, types };
}

/** One value when every declaration is the same literal, else null. */
function onlyLiteral(decls: Declaration[]): string[] | null {
	if (decls.length === 0 || decls.some((d) => d.value === null)) return null;
	const values = [...new Set(decls.map((d) => d.value as string))];
	return values.length === 1 ? values : null;
}

const MAX_ALIAS_DEPTH = 4;

interface Use {
	file: string;
	index: number;
	depth: number;
}

function pick(candidates: Declaration[], use: Use, swift: SwiftIndex) {
	const sameFile = candidates.filter((d) => d.file === use.file);
	const nearest = sameFile.filter((d) => d.index < use.index).pop();
	if (nearest) return declarationValue(nearest, swift, use.depth);
	if (candidates.length === 1) {
		return declarationValue(candidates[0] as Declaration, swift, use.depth);
	}
	return onlyLiteral(candidates);
}

/**
 * The values an identifier names. `Type.name` and `Self.name` look in that
 * type; a bare name looks in the type of the use site, then the nearest
 * declaration above it in the file; another file's constant counts only
 * when its name has one literal value everywhere.
 */
function resolveIdentifier(
	expr: string,
	use: Use,
	swift: SwiftIndex,
): string[] | null {
	if (use.depth > MAX_ALIAS_DEPTH) return null;
	const parts = expr.split(".");
	const name = parts[parts.length - 1] as string;
	const all = swift.decls.get(name) ?? [];
	const useOwner = ownerAt(swift.types.get(use.file) ?? [], use.index);
	const qualifier = parts.length > 1 ? (parts[parts.length - 2] as string) : "";
	const owner = qualifier === "Self" || qualifier === "" ? useOwner : qualifier;
	const owned = all.filter((d) => d.owner === owner);
	if (owned.length > 0) return pick(owned, use, swift);
	if (qualifier !== "" && qualifier !== "Self") return onlyLiteral(all);
	const local = all.filter((d) => d.file === use.file);
	if (local.length > 0) return pick(local, use, swift);
	return onlyLiteral(all);
}

function declarationValue(
	decl: Declaration,
	swift: SwiftIndex,
	depth: number,
): string[] | null {
	if (decl.value !== null) return [decl.value];
	if (decl.alias === null) return null;
	return resolveIdentifier(
		decl.alias,
		{ file: decl.file, index: decl.index, depth: depth + 1 },
		swift,
	);
}

/** The literals an argument can name, or null when it names none statically. */
export function resolveExpression(
	expr: string,
	file: string,
	index: number,
	swift: SwiftIndex,
): string[] | null {
	const trimmed = expr.trim();
	const literal = new RegExp(`^${LITERAL}$`).exec(trimmed);
	if (literal) return [swiftLiteral(literal[1] as string)];
	if (IDENTIFIER_CHAIN.test(trimmed)) {
		return resolveIdentifier(trimmed, { file, index, depth: 0 }, swift);
	}
	return null;
}
