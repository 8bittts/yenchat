// Find every gate predicate that depends on a generated-tree path
// (`_docs/16-rebuild.md` → Generated-tree predicates). The generated trees
// are the untracked engine mirror `yen-terminal/ghostty/` and the vendored
// binaries under `yen-terminal/customizations/vendor/`.
//
// A gate file is a tracked `.ts`, `.tsx`, `.sh` or `.py` file under
// `scripts/`, `tests/` or `.agents/skills/update-yen/scripts/`. A tree
// reference is the literal path, its `join(...)` form, or a variable for the
// `yen-terminal` or `customizations` folder followed by `/ghostty` or
// `/vendor`. A tree variable is a name assigned from a tree reference or from
// another tree variable in the same file. A predicate site is a line that
// tests a path's existence (`existsSync`, `statSync`, `skipIf`, `[ -d ... ]`,
// `test -f`, `os.path.exists`, ...) and names a tree reference or a tree
// variable. A path built any other way is not found; the doc says so.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "../../lib/rebuild-data";
import { git } from "./host";

export const GATE_ROOTS = [
	"scripts/",
	"tests/",
	".agents/skills/update-yen/scripts/",
];
const GATE_EXT = /\.(ts|tsx|sh|py)$/;

const TREE_REFS: RegExp[] = [
	/yen-terminal\/ghostty(?![\w.-])/,
	/customizations\/vendor(?![\w.-])/,
	/["']yen-terminal["']\s*,\s*["']ghostty["']/,
	/["']customizations["']\s*,\s*["']vendor["']/,
	/\$\{?\w*(?:TERMINAL|REPO_DIR)\w*\}?\/ghostty(?![\w.-])/,
	/\$\{?\w*CUSTOMIZATIONS\w*\}?\/vendor(?![\w.-])/,
	/\$\{?PWD\}?\/ghostty(?![\w.-])/,
];

const EXISTENCE: Record<string, RegExp[]> = {
	ts: [
		/\b(?:existsSync|statSync|lstatSync|accessSync)\s*\(/,
		/\.exists\(\s*\)/,
		/\.(?:skipIf|if|todoIf|runIf)\s*\(/,
		/\brequireGeneratedPath\s*\(/,
	],
	sh: [/\[\[?\s+(?:!\s+)?-[edfxsLrwh]\s/, /\btest\s+(?:!\s+)?-[edfxsLrwh]\s/],
	py: [
		/\bos\.path\.(?:exists|isdir|isfile|islink)\s*\(/,
		/\.(?:exists|is_dir|is_file)\(\s*\)/,
	],
};

const ASSIGN: Record<string, RegExp> = {
	ts: /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(.+)/,
	sh: /^\s*(?:local\s+|export\s+|readonly\s+|declare\s+(?:-\w+\s+)?)?([A-Za-z_]\w*)=(.+)/,
	py: /^\s*([A-Za-z_]\w*)\s*(?::[^=]+)?=\s*(.+)/,
};

function langOf(path: string): string {
	if (path.endsWith(".sh")) return "sh";
	if (path.endsWith(".py")) return "py";
	return "ts";
}

export function gateFiles(root: string): string[] {
	return git(["ls-files", "--", ...GATE_ROOTS], root)
		.split("\n")
		.filter((p) => GATE_EXT.test(p))
		.sort();
}

function usesVar(text: string, name: string, lang: string): boolean {
	const escaped = name.replace(/\$/g, "\\$");
	const re =
		lang === "sh"
			? new RegExp(`\\$\\{?${escaped}\\b`)
			: new RegExp(`(?<![\\w$.])${escaped}(?![\\w$])`);
	return re.test(text);
}

function namesTree(
	text: string,
	vars: Set<string>,
	lang: string,
): string | null {
	for (const re of TREE_REFS) {
		const m = re.exec(text);
		if (m) return m[0];
	}
	for (const name of vars) if (usesVar(text, name, lang)) return name;
	return null;
}

/** Names assigned from a tree reference, directly or through another such name. */
export function treeVariables(
	lines: string[],
	lang: string,
	seed: Iterable<string> = [],
): Set<string> {
	const vars = new Set<string>(seed);
	let grew = true;
	while (grew) {
		grew = false;
		for (let i = 0; i < lines.length; i++) {
			const m = ASSIGN[lang]?.exec(statement(lines, i));
			if (!m || vars.has(m[1] as string)) continue;
			if (namesTree(m[2] as string, vars, lang) !== null) {
				vars.add(m[1] as string);
				grew = true;
			}
		}
	}
	return vars;
}

/** A predicate line plus its continuation while its parentheses stay open. */
function statement(lines: string[], index: number): string {
	let text = lines[index] as string;
	let depth = 0;
	for (let k = index; k < Math.min(lines.length, index + 6); k++) {
		if (k > index) text += ` ${(lines[k] as string).trim()}`;
		const line = lines[k] as string;
		depth +=
			(line.match(/\(/g) ?? []).length - (line.match(/\)/g) ?? []).length;
		if (depth <= 0) break;
	}
	return text;
}

function isComment(line: string, lang: string): boolean {
	const t = line.trim();
	return lang === "ts"
		? t.startsWith("//") || t.startsWith("*")
		: t.startsWith("#");
}

export interface Site {
	key: string;
	file: string;
	line: number;
	text: string;
	tree_ref: string;
}

/** Normalized text of a predicate statement: trimmed, inner whitespace collapsed. */
export function normalize(text: string): string {
	return text.trim().replace(/\s+/g, " ");
}

export function siteKey(
	file: string,
	text: string,
	occurrence: number,
): string {
	const slug = file.replace(/\.[a-z]+$/, "").replace(/[^A-Za-z0-9]+/g, "-");
	const digest = sha256(normalize(text)).slice(0, 10);
	return occurrence > 0
		? `${slug}.${digest}.${occurrence + 1}`
		: `${slug}.${digest}`;
}

/** Exported TypeScript names whose value is a tree reference, by name. */
export function exportedTreeNames(files: [string, string][]): Set<string> {
	const out = new Set<string>();
	for (const [file, text] of files) {
		if (langOf(file) !== "ts") continue;
		const lines = text.split("\n");
		const vars = treeVariables(lines, "ts");
		for (const name of vars) {
			if (new RegExp(`^\\s*export\\s+const\\s+${name}\\b`, "m").test(text)) {
				out.add(name);
			}
		}
	}
	return out;
}

/** The exported tree names a file imports. */
function importedTreeNames(text: string, exported: Set<string>): string[] {
	const imports = [
		...text.matchAll(/\bimport\s*(?:type\s*)?\{([^}]*)\}\s*from/g),
	]
		.flatMap((m) => (m[1] as string).split(","))
		.map(
			(n) =>
				n
					.trim()
					.split(/\s+as\s+/)
					.pop() ?? "",
		);
	return imports.filter((n) => exported.has(n));
}

/** Every predicate site of one file's text. */
export function fileSites(
	file: string,
	text: string,
	exported: Set<string> = new Set(),
): Site[] {
	const lang = langOf(file);
	const lines = text.split("\n");
	const seed = lang === "ts" ? importedTreeNames(text, exported) : [];
	const vars = treeVariables(lines, lang, seed);
	const seen = new Map<string, number>();
	const out: Site[] = [];
	lines.forEach((line, index) => {
		if (isComment(line, lang)) return;
		if (!(EXISTENCE[lang] ?? []).some((re) => re.test(line))) return;
		const full = statement(lines, index);
		const ref = namesTree(full, vars, lang);
		if (ref === null) return;
		const norm = normalize(full);
		const occurrence = seen.get(norm) ?? 0;
		seen.set(norm, occurrence + 1);
		out.push({
			file,
			key: siteKey(file, norm, occurrence),
			line: index + 1,
			text: norm,
			tree_ref: ref,
		});
	});
	return out;
}

export function findSites(root: string): Site[] {
	const files: [string, string][] = gateFiles(root).map((file) => [
		file,
		readFileSync(join(root, file), "utf8"),
	]);
	const exported = exportedTreeNames(files);
	return files.flatMap(([file, text]) => fileSites(file, text, exported));
}
