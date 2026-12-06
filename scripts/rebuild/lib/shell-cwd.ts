// The working folder of each line of a gate shell script, so that a path
// written relative to it (`ghostty/src/...` from `yen-terminal/`, or
// `macos/...` after `cd ghostty`) can be resolved to a repository path
// (`_docs/16-rebuild.md` → Generated-tree predicates).
//
// A folder is known from three sources only:
// - a top-level `cd` line whose target resolves: a relative literal from a
//   known folder, or `$REPO_ROOT`, `$PROJECT_ROOT`, `$SCRIPT_DIR` or a
//   variable assigned from one of these in the same shell;
// - a phase driver in PHASE_DRIVERS: its phases are sourced in its order, in
//   one shell, so each phase starts in the folder the previous one ended in;
// - a function: its body runs in the folder of its call sites, when every
//   call site with a known folder agrees.
// Anything else is unknown, and a relative generated-tree path on an unknown
// line is reported instead of resolved.

import { posix } from "node:path";

export type Cwd = string | null;

export interface Driver {
	driver: string;
	dir: string;
	/** The line that opens the phase list in the driver. */
	start: RegExp;
}

export const PHASE_DRIVERS: Driver[] = [
	{
		driver: "yen-terminal/apply-overlays.sh",
		dir: "scripts/lib/overlay-phases",
		start: /^OVERLAY_PHASES=\($/,
	},
	{
		driver: "yen-terminal/customizations/build-release.sh",
		dir: "scripts/lib/build-release-phases",
		start: /^BUILD_RELEASE_PHASES=\($/,
	},
	{
		driver: "yen-terminal/customizations/finalize-build.sh",
		dir: "scripts/lib/finalize-build-phases",
		start: /^FINALIZE_BUILD_PHASES=\($/,
	},
	{
		driver: "yen-terminal/customizations/bundle-yen-resources.sh",
		dir: "scripts/lib/bundle-resource-phases",
		start: /^for bundle_phase in \\$/,
	},
];

const ROOT_VARS = ["REPO_ROOT", "PROJECT_ROOT", "REPO_DIR"];

export interface ShellState {
	cwd: Cwd;
	vars: Map<string, string>;
}

export interface LineFacts {
	cwd: Cwd;
	vars: Map<string, string>;
}

/** A repository-relative folder, or null when the path leaves the repository. */
export function normalizePath(path: string): string | null {
	const n = posix.normalize(path === "" ? "." : path);
	if (n === ".") return "";
	if (n.startsWith("..") || n.startsWith("/")) return null;
	return n.replace(/\/$/, "");
}

function unquote(text: string): string {
	const t = text.trim();
	if (/^".*"$/.test(t) || /^'.*'$/.test(t)) return t.slice(1, -1);
	return t;
}

/** `$(cd "X" && pwd)` and `$(cd -P "X" && pwd -P)` resolve to X. */
const CD_PWD = /^\$\(cd\s+(?:-P\s+)?(.+?)\s*&&\s*pwd(?:\s+-P)?\)$/;
const DIRNAME_SELF =
	/^\$\(dirname\s+"?\$(?:\{BASH_SOURCE\[0\]\}|0)"?\)(\/.*)?$/;

/** Resolve a shell path expression to a repository path, or null. */
export function resolveExpr(
	expr: string,
	state: ShellState,
	file: string,
): string | null {
	const text = unquote(expr);
	const cdPwd = CD_PWD.exec(text);
	if (cdPwd) return resolveExpr(cdPwd[1] as string, state, file);
	const self = DIRNAME_SELF.exec(text);
	if (self) {
		const rest = (self[1] ?? "").replace(/^\//, "");
		return normalizePath(posix.join(posix.dirname(file), rest));
	}
	const v = /^\$\{?(\w+)\}?(\/.*)?$/.exec(text);
	if (v) {
		const base = state.vars.get(v[1] as string);
		if (base === undefined) return null;
		return normalizePath(posix.join(base, (v[2] ?? "").replace(/^\//, "")));
	}
	// A relative path; a variable after its first segment stays as written.
	if (/^[\w.][\w./ +-]*(?:\/[\w./ +${}-]*)?$/.test(text)) {
		if (state.cwd === null) return null;
		return normalizePath(posix.join(state.cwd, text));
	}
	return null;
}

const ASSIGN =
	/^\s*(?:local\s+|export\s+|readonly\s+|declare\s+(?:-\w+\s+)?)?([A-Za-z_]\w*)=(\S.*?)?\s*$/;
const CD_LINE = /^\s*cd\s+(".*?"|[^\s;&|]+)\s*(?:$|\|\||&&|;)/;

/** Apply one top-level line: a path assignment or a `cd`. */
export function step(line: string, state: ShellState, file: string): void {
	const a = ASSIGN.exec(line);
	if (a) {
		const name = a[1] as string;
		const value = resolveExpr(a[2] ?? "", state, file);
		if (value === null) state.vars.delete(name);
		else state.vars.set(name, value);
		return;
	}
	const cd = CD_LINE.exec(line);
	if (cd) state.cwd = resolveExpr(cd[1] as string, state, file);
	else if (/^\s*(?:cd|pushd|popd)\b/.test(line)) state.cwd = null;
}

export interface FunctionBody {
	name: string;
	file: string;
	from: number;
	to: number;
}

/** `name() {` at column 0 through the next `}` at column 0. */
export function functionBodies(file: string, lines: string[]): FunctionBody[] {
	const out: FunctionBody[] = [];
	for (let i = 0; i < lines.length; i++) {
		const m = /^(?:function\s+)?([A-Za-z_][\w-]*)\s*\(\)\s*\{\s*$/.exec(
			lines[i] as string,
		);
		if (!m) continue;
		let end = i + 1;
		while (end < lines.length && !/^\}/.test(lines[end] as string)) end++;
		out.push({ name: m[1] as string, file, from: i, to: end });
		i = end;
	}
	return out;
}

function initialState(file: string): ShellState {
	const vars = new Map<string, string>();
	for (const name of ROOT_VARS) vars.set(name, "");
	vars.set("SCRIPT_DIR", posix.dirname(file));
	return { cwd: null, vars };
}

function copy(state: ShellState): ShellState {
	return { cwd: state.cwd, vars: new Map(state.vars) };
}

function insideBody(bodies: FunctionBody[], index: number): boolean {
	return bodies.some((b) => index >= b.from && index <= b.to);
}

/** Walk a file's top level from `state`, recording each line's facts. */
export function walk(
	file: string,
	lines: string[],
	state: ShellState,
	record: (index: number, facts: LineFacts) => void,
	from = 0,
	to = lines.length - 1,
): ShellState {
	// A top-level walk starts at line 0; a function body's walk does not.
	const bodies = from === 0 ? functionBodies(file, lines) : [];
	for (let i = from; i <= to; i++) {
		const inBody = insideBody(bodies, i);
		record(i, { cwd: inBody ? null : state.cwd, vars: state.vars });
		if (inBody) continue;
		const line = lines[i] as string;
		if (/^\s*#/.test(line)) continue;
		const before = state.vars;
		state.vars = new Map(before);
		step(line, state, file);
	}
	return state;
}

/** The phase file names a driver lists, in order. */
export function phaseList(text: string, driver: Driver): string[] {
	const lines = text.split("\n");
	const start = lines.findIndex((l) => driver.start.test(l));
	if (start < 0) return [];
	const out: string[] = [];
	for (let i = start + 1; i < lines.length; i++) {
		const m = /^\s*"?(\d\d-[\w-]+\.sh)"?\s*\\?\s*$/.exec(lines[i] as string);
		if (!m) break;
		out.push(m[1] as string);
	}
	return out;
}

/** The line of a driver that sources its phases. */
function sourceLine(lines: string[]): number {
	return lines.findIndex((l) =>
		/^\s*source\s+"[^"]*\$\{?\w*phase\w*\}?"\s*$/.test(l),
	);
}

export interface CwdMap {
	facts: Map<string, LineFacts[]>;
	problems: string[];
}

function driverPass(
	files: Map<string, string[]>,
	facts: Map<string, LineFacts[]>,
	problems: string[],
): void {
	for (const driver of PHASE_DRIVERS) {
		const lines = files.get(driver.driver);
		if (!lines) {
			problems.push(`phase driver ${driver.driver} is not a gate file`);
			continue;
		}
		const phases = phaseList(lines.join("\n"), driver);
		const at = sourceLine(lines);
		if (phases.length === 0 || at < 0) {
			problems.push(
				`phase driver ${driver.driver}: no phase list or source line`,
			);
			continue;
		}
		let state = initialState(driver.driver);
		walk(driver.driver, lines, state, () => undefined, 0, at);
		for (const phase of phases) {
			const file = `${driver.dir}/${phase}`;
			const phaseLines = files.get(file);
			if (!phaseLines) {
				problems.push(
					`${driver.driver} sources ${file}, which is not a gate file`,
				);
				continue;
			}
			const own = facts.get(file) as LineFacts[];
			state = walk(file, phaseLines, copy(state), (i, f) => {
				own[i] = f;
			});
		}
	}
}

function callSites(name: string): RegExp {
	return new RegExp(`(?:^|[\\s;&|(!])${name}(?=\\s|$|;|\\))`);
}

function functionPass(
	files: Map<string, string[]>,
	facts: Map<string, LineFacts[]>,
): boolean {
	let changed = false;
	const bodies = [...files].flatMap(([file, lines]) =>
		functionBodies(file, lines),
	);
	for (const body of bodies) {
		const re = callSites(body.name);
		const seen = new Map<string, LineFacts>();
		for (const [file, lines] of files) {
			const own = facts.get(file) as LineFacts[];
			lines.forEach((line, i) => {
				if (/^\s*#/.test(line) || !re.test(line)) return;
				if (file === body.file && i === body.from) return;
				const f = own[i];
				if (f?.cwd !== null && f?.cwd !== undefined) seen.set(f.cwd, f);
			});
		}
		if (seen.size !== 1) continue;
		const start = [...seen.values()][0] as LineFacts;
		const own = facts.get(body.file) as LineFacts[];
		if (own[body.from + 1]?.cwd === start.cwd) continue;
		const lines = files.get(body.file) as string[];
		walk(
			body.file,
			lines,
			{ cwd: start.cwd, vars: new Map(start.vars) },
			(i, f) => {
				own[i] = f;
			},
			body.from + 1,
			body.to,
		);
		changed = true;
	}
	return changed;
}

/** Each shell file's per-line working folder and path variables. */
export function shellCwds(files: Map<string, string[]>): CwdMap {
	const facts = new Map<string, LineFacts[]>();
	const problems: string[] = [];
	for (const [file, lines] of files) {
		const own: LineFacts[] = [];
		walk(file, lines, initialState(file), (i, f) => {
			own[i] = f;
		});
		facts.set(file, own);
	}
	driverPass(files, facts, problems);
	for (let round = 0; round < 4 && functionPass(files, facts); round++);
	return { facts, problems };
}
