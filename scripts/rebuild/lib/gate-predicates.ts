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
import { type LineFacts, resolveExpr, shellCwds } from "./shell-cwd";

export const GATE_ROOTS = [
	"scripts/",
	"tests/",
	".agents/skills/update-yen/scripts/",
	"yen-terminal/apply-overlays.sh",
	"yen-terminal/customizations/",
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
	/** Every generated-tree path the line tests, resolved (shell only). */
	paths?: string[];
	/** Set when the site cannot be resolved; the generator reports it. */
	problem?: string;
}

const SHELL_OPERAND =
	/(?:\[\[?|\btest)\s+(?:!\s+)?-[edfxsLrwh]\s+("[^"]*"|'[^']*'|[^\s\]]+)/g;
const SHELL_ARG = /"[^"]*"|'[^']*'|[^\s;&|)]+/g;
const RELATIVE_TREE = /^(?:\.\/)?(?:ghostty|customizations\/vendor)(?:\/|$)/;

export function isTreePath(path: string): boolean {
	return /^yen-terminal\/(?:ghostty|customizations\/vendor)(?:\/|$)/.test(path);
}

/** Variables assigned from a relative generated-tree literal anywhere in the file. */
function relativeTreeVars(lines: string[]): Set<string> {
	const out = new Set<string>();
	for (const line of lines) {
		const m =
			/^\s*(?:local\s+|export\s+|readonly\s+)?([A-Za-z_]\w*)=["']?(?:\.\/)?(?:ghostty|customizations\/vendor)(?:\/|["'\s]|$)/.exec(
				line,
			);
		if (m) out.add(m[1] as string);
	}
	return out;
}

/**
 * Functions of a shell file that test a path given as an argument, such as
 * `subject_present f "ghostty/..."`: a call is an existence test of its
 * arguments. Helpers defined in another file are not followed.
 */
export function existenceHelpers(lines: string[]): string[] {
	const out: string[] = [];
	for (let i = 0; i < lines.length; i++) {
		const m = /^(?:function\s+)?([A-Za-z_][\w-]*)\s*\(\)\s*\{/.exec(
			lines[i] as string,
		);
		if (!m) continue;
		let end = i + 1;
		while (end < lines.length && !/^\}/.test(lines[end] as string)) end++;
		const body = lines.slice(i + 1, end).join("\n");
		const params = new Set(
			[...body.matchAll(/\b(\w+)="\$\{?[1-9]\}?"/g)].map((p) => p[1] as string),
		);
		const tested = [...body.matchAll(SHELL_OPERAND)].some((o) => {
			const name = /^"?\$\{?(\w+)\}?"?$/.exec(o[1] as string)?.[1];
			return name !== undefined && (/^[1-9]$/.test(name) || params.has(name));
		});
		if (tested) out.push(m[1] as string);
		i = end;
	}
	return out;
}

function helperPattern(helpers: string[]): RegExp | null {
	if (helpers.length === 0) return null;
	return new RegExp(`(?:^|[\\s;&|(!])(${helpers.join("|")})\\s+(.*)$`);
}

/** The operands a shell line tests: test expressions and helper arguments. */
function shellOperands(line: string, helper: RegExp | null): string[] {
	const out = [...line.matchAll(SHELL_OPERAND)].map((m) => m[1] as string);
	const call = helper?.exec(line);
	if (call) {
		const args =
			(call[2] as string).split(/\s*(?:;|&&|\|\||\bthen\b)/)[0] ?? "";
		// A helper argument counts only when it looks like a path.
		out.push(
			...[...args.matchAll(SHELL_ARG)]
				.map((m) => m[0])
				.filter((arg) => /^["']?\$|\//.test(arg)),
		);
	}
	return out.map((o) => o.replace(/^["']|["']$/g, ""));
}

export interface ShellRef {
	paths: string[];
	problem?: string;
}

/**
 * The generated-tree paths a shell line tests, resolved against the line's
 * working folder and path variables, or a problem when a relative
 * generated-tree path is on a line whose folder is unknown.
 */
export function shellTreeRefs(
	line: string,
	facts: LineFacts | undefined,
	file: string,
	relVars: Set<string>,
	helper: RegExp | null = null,
): ShellRef {
	const state = { cwd: facts?.cwd ?? null, vars: facts?.vars ?? new Map() };
	const paths: string[] = [];
	for (const operand of shellOperands(line, helper)) {
		const resolved = resolveExpr(operand, state, file);
		if (resolved !== null && isTreePath(resolved)) {
			paths.push(resolved);
			continue;
		}
		const name = /^\$\{?(\w+)/.exec(operand)?.[1];
		const relative =
			RELATIVE_TREE.test(operand) || (name !== undefined && relVars.has(name));
		if (resolved === null && relative) {
			return {
				paths,
				problem: `\`${operand}\` is a relative generated-tree path, but the line's working folder is unknown`,
			};
		}
	}
	return { paths };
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

interface FileContext {
	file: string;
	lang: string;
	lines: string[];
	vars: Set<string>;
	relVars: Set<string>;
	helper: RegExp | null;
	facts: LineFacts[];
}

function isExistenceLine(ctx: FileContext, line: string): boolean {
	if (isComment(line, ctx.lang)) return false;
	if ((EXISTENCE[ctx.lang] ?? []).some((re) => re.test(line))) return true;
	return ctx.helper?.test(line) ?? false;
}

/** The site fields of one existence line, or null when it names no tree path. */
function lineSite(
	ctx: FileContext,
	index: number,
): {
	full: string;
	tree_ref: string;
	paths?: string[];
	problem?: string;
} | null {
	const full = statement(ctx.lines, index);
	const ref = namesTree(full, ctx.vars, ctx.lang);
	if (ctx.lang !== "sh") return ref === null ? null : { full, tree_ref: ref };
	const shell = shellTreeRefs(
		ctx.lines[index] as string,
		ctx.facts[index],
		ctx.file,
		ctx.relVars,
		ctx.helper,
	);
	const first = ref ?? shell.paths[0] ?? (shell.problem ? "unknown" : null);
	if (first === null) return null;
	return {
		full,
		tree_ref: first,
		paths: shell.paths,
		...(shell.problem ? { problem: shell.problem } : {}),
	};
}

/** Every predicate site of one file's text. */
export function fileSites(
	file: string,
	text: string,
	exported: Set<string> = new Set(),
	facts: LineFacts[] = [],
): Site[] {
	const lang = langOf(file);
	const lines = text.split("\n");
	const seed = lang === "ts" ? importedTreeNames(text, exported) : [];
	const ctx: FileContext = {
		file,
		lang,
		lines,
		vars: treeVariables(lines, lang, seed),
		relVars: lang === "sh" ? relativeTreeVars(lines) : new Set<string>(),
		helper: lang === "sh" ? helperPattern(existenceHelpers(lines)) : null,
		facts,
	};
	const seen = new Map<string, number>();
	const out: Site[] = [];
	lines.forEach((line, index) => {
		if (!isExistenceLine(ctx, line)) return;
		const site = lineSite(ctx, index);
		if (site === null) return;
		const norm = normalize(site.full);
		const occurrence = seen.get(norm) ?? 0;
		seen.set(norm, occurrence + 1);
		out.push({
			file,
			key: siteKey(file, norm, occurrence),
			line: index + 1,
			text: norm,
			tree_ref: site.tree_ref,
			...(site.paths ? { paths: site.paths } : {}),
			...(site.problem ? { problem: site.problem } : {}),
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
	const shell = shellCwds(
		new Map(
			files
				.filter(([file]) => langOf(file) === "sh")
				.map(([file, text]) => [file, text.split("\n")]),
		),
	);
	const sites = files.flatMap(([file, text]) =>
		fileSites(file, text, exported, shell.facts.get(file)),
	);
	for (const problem of shell.problems) {
		sites.push({
			file: "scripts/rebuild/lib/shell-cwd.ts",
			key: siteKey("shell-cwd", problem, 0),
			line: 0,
			text: problem,
			tree_ref: "unknown",
			problem,
		});
	}
	return sites;
}
