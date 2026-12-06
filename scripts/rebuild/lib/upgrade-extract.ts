// Mechanical extraction of the persisted state a source file names: preference
// keys, preference domains, keychain services and path fragments. The
// persisted-state generator (`scripts/rebuild/60-persisted-state.ts`) runs it
// over the reference app's sources, and
// `tests/196-rebuild-upgrade-fixtures.test.ts` runs it again, so a key or path
// nobody classified fails (`_docs/16-rebuild.md` → Upgrade from 1.313).
//
// Each finding is a token `<category>:<value>`. A Swift string interpolation
// becomes `*`, so `"zmx-\(digest)"` is `path:zmx-*`.

import {
	indexSwift,
	LITERAL,
	resolveExpression,
	type SwiftIndex,
	swiftLiteral,
} from "./upgrade-swift-names";

export type Lang = "swift" | "zig" | "shell";

export interface SourceText {
	/** Repo-relative path, or `yen-terminal/ghostty/<path>` for a mirror file. */
	path: string;
	lang: Lang;
	text: string;
}

/** Token → the sorted files that name it. */
export type TokenMap = Map<string, string[]>;

export type Role = "read" | "write";

/** Token → role → the files that read or write it; preference keys only. */
export type RoleMap = Map<string, Record<Role, string[]>>;

const LITERAL_AT_START = new RegExp(`^${LITERAL}`);

// Blank line and block comments outside literals, keeping offsets.
export function blankSwiftComments(text: string): string {
	let out = "";
	let i = 0;
	while (i < text.length) {
		const next = commentOrLiteral(text, i);
		out += next.text;
		i = next.end;
	}
	return out;
}

function commentOrLiteral(
	text: string,
	i: number,
): { text: string; end: number } {
	const two = text.slice(i, i + 2);
	if (two === "//") {
		const nl = text.indexOf("\n", i);
		const end = nl < 0 ? text.length : nl;
		return { text: " ".repeat(end - i), end };
	}
	if (two === "/*") {
		const close = text.indexOf("*/", i + 2);
		const end = close < 0 ? text.length : close + 2;
		return { text: text.slice(i, end).replace(/[^\n]/g, " "), end };
	}
	if (text[i] === '"') {
		const m = LITERAL_AT_START.exec(text.slice(i, i + 4096));
		const len = m ? m[0].length : 1;
		return { text: text.slice(i, i + len), end: i + len };
	}
	return { text: text[i] ?? "", end: i + 1 };
}

function add(map: TokenMap, token: string, file: string): void {
	const files = map.get(token) ?? [];
	if (!files.includes(file)) files.push(file);
	map.set(token, files);
}

function addRole(
	roles: RoleMap,
	token: string,
	role: Role,
	file: string,
): void {
	const entry = roles.get(token) ?? { read: [], write: [] };
	if (!entry[role].includes(file)) entry[role].push(file);
	roles.set(token, entry);
}

// ---------------------------------------------------------------------------
// Swift preference keys, domains and keychain services

const ARG = String.raw`([^,()\n]+(?:\([^()\n]*\))?[^,()\n]*)`;
const READ_METHODS =
	"object|string|bool|integer|double|float|array|dictionary|data|stringArray|url|value";
const WRITE_METHODS = "set|setValue|removeObject";

// A bare call counts too: inside `extension UserDefaults` the receiver is implicit.
const KEY_USES: [RegExp, Role[]][] = [
	[
		new RegExp(
			String.raw`(?<![\w$])(?:${READ_METHODS})\(forKey:\s*${ARG}\s*\)`,
			"g",
		),
		["read"],
	],
	[
		// A value that spans lines may hold calls one level deep.
		new RegExp(
			String.raw`(?<![\w$])(?:${WRITE_METHODS})\((?:[^\n]*?,\s*|(?:[^{}()]|\([^{}()]*\))*?,\s*)?forKey:\s*${ARG}\s*\)`,
			"g",
		),
		["write"],
	],
	[new RegExp(String.raw`@AppStorage\(\s*${ARG}\)`, "g"), ["read", "write"]],
	// Settings tables hand each key to `StoredPreference`, which reads and writes it.
	[
		new RegExp(String.raw`\bStoredPreference\(\s*${ARG},`, "g"),
		["read", "write"],
	],
];

function swiftKeyTokens(
	source: SourceText,
	swift: SwiftIndex,
	out: TokenMap,
	roles: RoleMap,
): void {
	for (const [pattern, kinds] of KEY_USES) {
		for (const m of source.text.matchAll(pattern)) {
			const expr = m[1] as string;
			const values = resolveExpression(expr, source.path, m.index ?? 0, swift);
			const tokens = values
				? values.map((value) => `pref:${value}`)
				: [`pref-dynamic:${source.path}#${expr.trim()}`];
			for (const token of tokens) {
				add(out, token, source.path);
				for (const kind of kinds) addRole(roles, token, kind, source.path);
			}
		}
	}
	for (const key of registeredDefaults(source.text)) {
		add(out, `pref-registered:${key}`, source.path);
	}
}

/** The literal keys of a `register(defaults: [...])` dictionary. */
function registeredDefaults(text: string): string[] {
	const keys: string[] = [];
	for (const m of text.matchAll(/register\(defaults:\s*\[/g)) {
		const start = (m.index ?? 0) + m[0].length;
		let depth = 1;
		let end = start;
		for (; end < text.length && depth > 0; end++) {
			if (text[end] === "[") depth++;
			else if (text[end] === "]") depth--;
		}
		const body = text.slice(start, end);
		for (const k of body.matchAll(new RegExp(`${LITERAL}\\s*:`, "g"))) {
			keys.push(swiftLiteral(k[1] as string));
		}
	}
	return keys;
}

const DOMAIN_FORMS = [
	new RegExp(String.raw`UserDefaults\(suiteName:\s*${LITERAL}`, "g"),
	new RegExp(String.raw`persistentDomain\(forName:\s*${LITERAL}`, "g"),
];
const KEYCHAIN_SERVICE = new RegExp(
	String.raw`kSecAttrService[^\n]*?${LITERAL}\)?\s*\+\s*${LITERAL}`,
	"g",
);

function swiftDomainTokens(source: SourceText, out: TokenMap): void {
	for (const pattern of DOMAIN_FORMS) {
		for (const m of source.text.matchAll(pattern)) {
			add(out, `domain:${swiftLiteral(m[1] as string)}`, source.path);
		}
	}
	for (const m of source.text.matchAll(KEYCHAIN_SERVICE)) {
		const value = `${swiftLiteral(m[1] as string)}${swiftLiteral(m[2] as string)}`;
		add(out, `keychain:${value}`, source.path);
	}
	// AppKit stores a window frame or a status item position in the app's
	// defaults under a key it derives from this name.
	for (const m of source.text.matchAll(AUTOSAVE_NAME)) {
		const value = swiftLiteral(m[1] as string);
		if (value !== "") add(out, `autosave:${value}`, source.path);
	}
}

const AUTOSAVE_NAME = new RegExp(
	String.raw`[Aa]utosaveName\b[^"\n]{0,60}${LITERAL}`,
	"g",
);

/** A call or label before a literal that makes it an in-process identifier, not stored data. */
const IDENTIFIER_CONTEXT =
	/(?:Notification\.Name|Name|Identifier|DispatchQueue|Logger|OSLog|label|subsystem|identifier|withIdentifier|forIdentifier)\(?\s*(?:rawValue:\s*|label:\s*|subsystem:\s*)?$/;
const NAMESPACED =
	/"(com\.yenchat\.yen[.-][^"\\\n]*(?:\\\([^)]*\)[^"\\\n]*)*)"/g;

/**
 * Every other literal in YEN's own namespace, so a key that reaches the
 * defaults through a helper parameter still needs a classification.
 */
function swiftNamespaceTokens(source: SourceText, out: TokenMap): void {
	for (const m of source.text.matchAll(NAMESPACED)) {
		const at = m.index ?? 0;
		const before = source.text.slice(Math.max(0, at - 48), at);
		if (IDENTIFIER_CONTEXT.test(before)) continue;
		add(out, `name:${swiftLiteral(m[1] as string)}`, source.path);
	}
}

// ---------------------------------------------------------------------------
// Paths

/** Home-relative locations and other tools' stores, wherever a literal names them. */
const HOME_FRAGMENT =
	/(^|\/)(\.config|\.local|\.cache|Library|\.claude|\.claude\.json|\.codex|\.cursor|\.grok|\.ssh|\.zshrc|\.bashrc|\.profile|\.terminfo|Application Support|Saved Application State|Preferences|Caches|Desktop)(\/|$)/;

const PATH_APIS = new RegExp(
	String.raw`(?:appendingPathComponent|appending)\(\s*(?:path:\s*|component:\s*)?${ARG}`,
	"g",
);
const ANY_LITERAL = new RegExp(LITERAL, "g");

function swiftPathTokens(
	source: SourceText,
	swift: SwiftIndex,
	out: TokenMap,
): void {
	for (const m of source.text.matchAll(PATH_APIS)) {
		const at = m.index ?? 0;
		const values = resolveExpression(m[1] as string, source.path, at, swift);
		for (const value of values ?? []) add(out, `path:${value}`, source.path);
	}
	for (const m of source.text.matchAll(ANY_LITERAL)) {
		const value = swiftLiteral(m[1] as string);
		if (HOME_FRAGMENT.test(value) && !/\s{2}/.test(value)) {
			add(out, `path:${value}`, source.path);
		}
	}
}

// ---------------------------------------------------------------------------
// Zig

function zigTokens(source: SourceText, out: TokenMap): void {
	const text = source.text.replace(/\/\/[^\n]*/g, "");
	for (const m of text.matchAll(/\bxdg\.(config|state|cache|data)\(/g)) {
		const window = text.slice(m.index ?? 0, (m.index ?? 0) + 400);
		const subdir = /\.subdir\s*=\s*"([^"]*)"/.exec(window);
		add(out, `xdg-${m[1]}:${subdir ? subdir[1] : "*"}`, source.path);
	}
	for (const m of text.matchAll(
		/\b(appSupportDir|cacheDir)\(\s*\w+\s*,\s*"([^"]*)"/g,
	)) {
		add(out, `${m[1]}:${m[2]}`, source.path);
	}
}

// ---------------------------------------------------------------------------
// Shell and Python

const SHELL_HOME =
	/(?:\$\{HOME\}|\$HOME|(?<![\w/.$-])~)(\/(?:\\ |[^\s"'`)};|,\]<>*])*)/g;
const SHELL_XDG = /\$\{(XDG_[A-Z_]+)(?::-[^}]*)?\}(\/[^\s"'`)};]*)?/g;
const SHELL_DEFAULTS =
	/\bdefaults\s+(?:read|write|delete|import|export)\s+("?)([\w.$-]+)\1/g;

function shellTokens(source: SourceText, out: TokenMap): void {
	const text = source.text
		.split("\n")
		.filter((line) => !/^\s*#/.test(line))
		.join("\n");
	for (const m of text.matchAll(SHELL_HOME)) {
		const rest = (m[1] as string).replace(/\\ /g, " ").replace(/[.:]+$/, "");
		if (rest === "/" || rest === "") continue;
		add(out, `path:$HOME${rest}`, source.path);
	}
	for (const m of text.matchAll(SHELL_XDG)) {
		add(out, `path:$${m[1]}${m[2] ?? ""}`, source.path);
	}
	for (const m of text.matchAll(SHELL_DEFAULTS)) {
		add(out, `defaults:${m[2]}`, source.path);
	}
}

// ---------------------------------------------------------------------------

/**
 * Every state token the sources name. A key argument that resolves to no
 * literal (a parameter, a computed value) becomes
 * `pref-dynamic:<file>#<expression>`, so a reviewer classifies it instead of
 * the extraction dropping it.
 */
export function extractState(texts: SourceText[]): {
	tokens: TokenMap;
	roles: RoleMap;
} {
	const cleaned = texts.map((source) =>
		source.lang === "swift"
			? { ...source, text: blankSwiftComments(source.text) }
			: source,
	);
	const swift = indexSwift(cleaned.filter((s) => s.lang === "swift"));
	const out: TokenMap = new Map();
	const roles: RoleMap = new Map();
	for (const source of cleaned) {
		if (source.lang === "swift") {
			swiftKeyTokens(source, swift, out, roles);
			swiftDomainTokens(source, out);
			swiftNamespaceTokens(source, out);
			swiftPathTokens(source, swift, out);
		} else if (source.lang === "zig") {
			zigTokens(source, out);
		} else {
			shellTokens(source, out);
		}
	}
	const sorted: TokenMap = new Map();
	for (const token of [...out.keys()].sort()) {
		sorted.set(token, [...(out.get(token) ?? [])].sort());
	}
	for (const entry of roles.values()) {
		entry.read.sort();
		entry.write.sort();
	}
	return { tokens: sorted, roles };
}

export function langOf(path: string): Lang | null {
	if (path.endsWith(".swift")) return "swift";
	if (path.endsWith(".zig")) return "zig";
	if (/\.(sh|bash|zsh|fish|elv|nu|py)$/.test(path)) return "shell";
	return null;
}
