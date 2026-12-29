// Which terminal engine each Mach-O file of a bundle contains or links
// (`_docs/16-rebuild.md` → zmx and linked engines), and the rules a bundle must
// meet. Pure functions over `nm -g` and `otool -L` text and the engine marker
// strings found in a file, so tests/216 runs every rule on small fixtures.
//
// Engine families:
// - `internal-framework`: the embedder API of the generated engine (`yen_*`
//   functions of the mirror's `include/yen.h`), defined or imported.
// - `release-static`: a function the released `libghostty-vt` headers declare,
//   defined in the file.
// - `release-dynamic`: the released library linked as a dylib, or one of its
//   declared functions imported.
// - `zig-module`: the VT engine compiled in from the Zig module of the
//   released source, seen only through its strings (zmx, which is stripped).
// - `prepared-module`: the same module of the generated engine.
//
// A file holds a static engine copy when every marker string is in its bytes.

/** Literal strings of the VT engine's Zig sources that survive stripping. */
export const ENGINE_MARKERS = [
	"stream_terminal",
	"failed to restore compressed terminal page",
	"kitty_keyboard_push",
	"conemu_guimacro",
] as const;

/**
 * The name an engine gives in its default reply to a version query
 * (`src/terminal/stream_terminal.zig`): the released source keeps upstream's,
 * and `prepare-engine.sh` puts YEN's there.
 */
const RELEASE_NAME = "libghostty";
const PREPARED_NAME = "libyen";

export type Family =
	| "internal-framework"
	| "release-static"
	| "release-dynamic"
	| "zig-module"
	| "prepared-module";

export type Role = "app-main" | "separate-process" | "other";

export interface Symbols {
	defined: Set<string>;
	undefined: Set<string>;
}

/** `nm` output: external symbols, and with `hidden` also the private definitions; leading underscore removed. */
export function parseNm(text: string, hidden = false): Symbols {
	const defined = new Set<string>();
	const undef = new Set<string>();
	for (const line of text.split("\n")) {
		const m = /^(?:[0-9a-f]+)?\s+([A-Za-z])\s+(\S+)$/.exec(line.trimEnd());
		if (!m) continue;
		const name = (m[2] as string).replace(/^_/, "");
		if (m[1] === "U") undef.add(name);
		else if (hidden || m[1] === (m[1] as string).toUpperCase())
			defined.add(name);
	}
	return { defined, undefined: undef };
}

/** `otool -L` output: the install name of each linked library. */
export function parseOtoolL(text: string): string[] {
	return text
		.split("\n")
		.filter((l) => /^\s+\S/.test(l))
		.map((l) => l.trim().replace(/ \(compatibility version.*$/, ""));
}

export interface FileFacts {
	path: string;
	role: Role;
	symbols: Symbols;
	dylibs: string[];
	markers: string[];
}

export interface Surfaces {
	/** The embedder API functions of the generated engine (`yen_*`). */
	embedder: Set<string>;
	/** The functions the released `libghostty-vt` headers declare. */
	released: Set<string>;
}

/**
 * The embedder functions under both spellings, the mirror's branded name and
 * upstream's, so a static copy of the unbranded internal engine counts as the
 * internal framework too. A name the released headers declare is left out.
 */
export function embedderNames(
	functions: { name: string; mirror_name: string }[],
	released: Set<string>,
): Set<string> {
	return new Set(
		functions
			.flatMap((f) => [f.mirror_name, f.name])
			.filter((name) => !released.has(name)),
	);
}

const ENGINE_PREFIXES = [/^ghostty_/, /^yen_/];
const RELEASE_DYLIB = /(^|\/)libghostty-vt[.\d]*\.dylib$|ghostty-vt\.framework/;
const INTERNAL_FRAMEWORK =
	/(YENKit|GhosttyKit)\.framework|libyen\.dylib|libghostty\.dylib/;

function intersects(a: Set<string>, b: Set<string>): string[] {
	return [...a].filter((x) => b.has(x)).sort();
}

export interface Classified {
	families: Family[];
	static_copy: boolean;
	private_imports: string[];
}

export function classify(f: FileFacts, s: Surfaces): Classified {
	const embedderDefined = intersects(f.symbols.defined, s.embedder);
	const embedderImported = intersects(f.symbols.undefined, s.embedder);
	const releasedDefined = intersects(f.symbols.defined, s.released);
	const releasedImported = intersects(f.symbols.undefined, s.released);
	const staticCopy = ENGINE_MARKERS.every((m) => f.markers.includes(m));
	const families: Family[] = [];
	if (
		embedderDefined.length > 0 ||
		embedderImported.length > 0 ||
		f.dylibs.some((d) => INTERNAL_FRAMEWORK.test(d))
	)
		families.push("internal-framework");
	if (releasedDefined.length > 0) families.push("release-static");
	if (
		releasedImported.length > 0 ||
		f.dylibs.some((d) => RELEASE_DYLIB.test(d))
	)
		families.push("release-dynamic");
	const ownsStatic =
		families.includes("internal-framework") ||
		families.includes("release-static");
	const released =
		f.markers.includes(RELEASE_NAME) && !f.markers.includes(PREPARED_NAME);
	if (staticCopy && !ownsStatic)
		families.push(released ? "zig-module" : "prepared-module");
	// The released library names itself libghostty and never holds this name.
	else if (
		families.includes("release-static") &&
		f.markers.includes(PREPARED_NAME)
	)
		families.push("prepared-module");
	const privateImports = [...f.symbols.undefined]
		.filter((n) => ENGINE_PREFIXES.some((p) => p.test(n)) && !s.released.has(n))
		.sort();
	return {
		families,
		static_copy: staticCopy,
		private_imports: privateImports,
	};
}

/**
 * How many engines a file holds: one per family. A static copy beside a
 * dynamic link of the released library is two, and so is the internal
 * framework beside the released library.
 */
export function engineCount(c: Classified): number {
	return c.families.length;
}

export interface Verdict {
	path: string;
	role: Role;
	families: Family[];
	problems: string[];
}

function fileProblems(c: Classified, role: Role): string[] {
	const out: string[] = [];
	const count = engineCount(c);
	if (count > 1)
		out.push(`two engines in one executable: ${c.families.join(", ")}`);
	if (c.private_imports.length > 0)
		out.push(`private import: ${c.private_imports.join(", ")}`);
	const module = c.families.some((family) => family.endsWith("-module"));
	if (role === "app-main" && module) out.push("missing engine API symbols");
	if (role === "separate-process" && c.families.includes("prepared-module"))
		out.push("not the released engine");
	if (role !== "other" && count === 0) out.push("missing engine");
	if (role === "other" && count > 0)
		out.push(
			`duplicate engine outside the app and zmx: ${c.families.join(", ")}`,
		);
	return out;
}

/** Judge every file; the bundle passes when no verdict has a problem. */
export function judge(files: FileFacts[], s: Surfaces): Verdict[] {
	const verdicts = files.map((f) => {
		const c = classify(f, s);
		return {
			path: f.path,
			role: f.role,
			families: c.families,
			problems: fileProblems(c, f.role),
		};
	});
	for (const [role, label] of [
		["app-main", "app main"],
		["separate-process", "zmx"],
	] as const) {
		const count = files.filter((file) => file.role === role).length;
		if (count !== 1) {
			verdicts.push({
				path: "(bundle)",
				role,
				families: [],
				problems: [`expected one ${label} executable, found ${count}`],
			});
		}
	}
	return verdicts;
}

/** Role of a bundle path: the main executable, zmx, or anything else. */
export function roleOf(path: string, mainExecutable: string): Role {
	if (path === `Contents/MacOS/${mainExecutable}`) return "app-main";
	if (path === "Contents/Resources/bin/zmx") return "separate-process";
	return "other";
}

/** The marker strings present in a file's bytes, and each engine name that is a whole string there. */
export function markersIn(bytes: Uint8Array): string[] {
	const text = Buffer.from(bytes).toString("latin1");
	const names = [RELEASE_NAME, PREPARED_NAME].filter((name) =>
		new RegExp(`(?<![ -~])${name}(?![ -~])`).test(text),
	);
	return [...ENGINE_MARKERS.filter((m) => text.includes(m)), ...names];
}
