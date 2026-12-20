// The build audit of one clean root (`_docs/16-rebuild.md` → Clean-root builds
// and maps). Every check returns findings with a fixed reason, so a negative
// control can require the reason it expects, not any failure.
//
// The checks read only files: the root's products, build logs, dependency
// files, module maps, generated headers, the Xcode build description, the Zig
// cache manifests, its symlinks, and the declared link map and resource list.
// The Mach-O facts come from the caller, so the logic runs on synthetic roots.

import {
	existsSync,
	lstatSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	statSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { stringArrays } from "./build-msgpack";

export const REASONS = [
	"absolute-path",
	"symlink-leaves-root",
	"search-path",
	"undeclared-macho",
	"undeclared-link",
	"link-map-uuid",
	"undeclared-resource",
	"missing-resource",
	"stale-product",
	"stale-source",
	"foreign-header",
	"version-mismatch",
	"unresolved-relative-path",
	"unclassified-path-flag",
	"zig-input",
] as const;

export type Reason = (typeof REASONS)[number];

export interface AuditFinding {
	reason: Reason;
	/** Root-relative path, never absolute. */
	where: string;
	detail: string;
}

/** A path the root must never mention, with paths that may start with it. */
export interface Forbidden {
	label: string;
	path: string;
}

/** What a file category is, by root-relative path. */
export type Category =
	| "product"
	| "build-log"
	| "dependency-file"
	| "module-map"
	| "generated-header"
	| "build-description"
	| "zig-manifest";

/**
 * The category of a root-relative path, or null when the audit does not scan
 * it. `logDirs` are the root's log folders (a candidate root adds its host
 * build's log folder).
 */
export function categoryOf(
	rel: string,
	bundles: string[],
	logDirs: string[] = ["logs/"],
): Category | null {
	if (bundles.some((b) => rel === b || rel.startsWith(`${b}/`)))
		return "product";
	if (rel.startsWith("out/")) return "product";
	if (logDirs.some((d) => rel.startsWith(d))) return "build-log";
	if (rel.endsWith(".d")) return "dependency-file";
	if (rel.endsWith(".modulemap")) return "module-map";
	if (/\/XCBuildData\//.test(rel)) return "build-description";
	if (/(^|\/)(\.zig-cache|[^/]*zig-global-cache)\/h\/[^/]+$/.test(rel))
		return "zig-manifest";
	if (
		rel.endsWith(".h") &&
		/(^|\/)(build|zig-out|[^/]+\.xcframework|DerivedData)\//.test(rel)
	)
		return "generated-header";
	return null;
}

/** Every file and symlink under a root, as root-relative paths. */
export function walkRoot(root: string): { files: string[]; links: string[] } {
	const files: string[] = [];
	const links: string[] = [];
	const visit = (rel: string) => {
		for (const name of readdirSync(join(root, rel))) {
			const child = rel ? `${rel}/${name}` : name;
			const st = lstatSync(join(root, child));
			if (st.isSymbolicLink()) links.push(child);
			else if (st.isDirectory()) visit(child);
			else if (st.isFile()) files.push(child);
		}
	};
	visit("");
	return { files: files.sort(), links: links.sort() };
}

/** The spellings of a path a file may hold: as given, resolved, and /tmp for /private/tmp. */
export function spellings(path: string): string[] {
	const out = new Set([path]);
	if (existsSync(path)) out.add(realpathSync(path));
	for (const p of [...out]) {
		if (p.startsWith("/private/tmp/")) out.add(p.slice("/private".length));
		if (p.startsWith("/tmp/")) out.add(`/private${p}`);
		if (p.startsWith("/private/var/")) out.add(p.slice("/private".length));
	}
	return [...out].filter((p) => p.length > 1);
}

/**
 * Occurrences of a forbidden path in bytes. An occurrence that starts one of
 * the allowed prefixes (a declared toolchain under the home folder, say) is
 * not a finding.
 */
export function forbiddenHits(
	data: Buffer,
	forbidden: Forbidden[],
	allowed: string[],
): string[] {
	const hits = new Set<string>();
	for (const f of forbidden) {
		for (const spelling of spellings(f.path)) {
			const needle = Buffer.from(spelling);
			let at = data.indexOf(needle);
			while (at >= 0) {
				const rest = data.subarray(at, at + 4096).toString("latin1");
				if (!allowed.some((a) => rest.startsWith(a))) {
					hits.add(f.label);
					break;
				}
				at = data.indexOf(needle, at + 1);
			}
		}
	}
	return [...hits].sort();
}

/**
 * The disk watchdog around a build (`DISK_WATCHDOG` in `budget-host.ts`) writes
 * the busy programs that are not the build's into the build's log, and one of
 * them can run from the home folder. Only a line of that whole form is left out.
 */
const OTHER_PROGRAMS = /^BUDGET_OTHER \d+(?: \S+:\d+(?:\.\d+)?)*$/gm;

/** A build log without the watchdog's lines about other programs; each byte of every other line stays. */
export function withoutOtherPrograms(log: Buffer): Buffer {
	return Buffer.from(
		log.toString("latin1").replace(OTHER_PROGRAMS, "BUDGET_OTHER"),
		"latin1",
	);
}

/** Absolute paths of a checkout, the other root or the home folder in the scanned categories. */
export function absolutePathFindings(
	root: string,
	files: string[],
	bundles: string[],
	forbidden: Forbidden[],
	allowed: string[],
	logDirs: string[] = ["logs/"],
): { findings: AuditFinding[]; scanned: Record<Category, number> } {
	const findings: AuditFinding[] = [];
	const scanned = {
		product: 0,
		"build-log": 0,
		"dependency-file": 0,
		"module-map": 0,
		"generated-header": 0,
		"build-description": 0,
		"zig-manifest": 0,
	} as Record<Category, number>;
	for (const rel of files) {
		const category = categoryOf(rel, bundles, logDirs);
		if (!category) continue;
		scanned[category]++;
		const data = readFileSync(join(root, rel));
		const hits = forbiddenHits(
			category === "build-log" ? withoutOtherPrograms(data) : data,
			forbidden,
			allowed,
		);
		for (const label of hits)
			findings.push({
				reason: "absolute-path",
				where: rel,
				detail: `${category} holds a path of ${label}`,
			});
	}
	return { findings, scanned };
}

function insideDir(path: string, dir: string): boolean {
	const rel = relative(dir, path);
	return rel === "" || (!rel.startsWith("..") && !rel.startsWith(sep));
}

/** Whether a path is inside the root under any spelling of the root (Xcode records /tmp for /private/tmp). */
export function insideRoot(path: string, root: string): boolean {
	return spellings(root).some((r) => insideDir(path, r));
}

/** A path relative to the root, under whichever spelling of the root it uses. */
export function relativeToRoot(path: string, root: string): string {
	const r = spellings(root).find((x) => insideDir(path, x)) ?? root;
	return relative(r, path);
}

/** Every symlink must resolve inside the root. */
export function symlinkFindings(root: string, links: string[]): AuditFinding[] {
	const findings: AuditFinding[] = [];
	for (const rel of links) {
		const target = readlinkSync(join(root, rel));
		const resolved = resolve(dirname(join(root, rel)), target);
		if (!insideRoot(resolved, root))
			findings.push({
				reason: "symlink-leaves-root",
				where: rel,
				detail: target.startsWith("/")
					? "an absolute symlink outside the root"
					: "a relative symlink that climbs out of the root",
			});
	}
	return findings;
}

/** The newest Xcode build description folder under a root, or null. */
export function buildDescriptions(root: string, files: string[]): string[] {
	const dirs = new Set<string>();
	for (const rel of files) {
		const m = /^(.*\/XCBuildData\/[^/]+\.xcbuilddata)\/manifest\.json$/.exec(
			rel,
		);
		if (m?.[1] && existsSync(join(root, rel))) dirs.add(m[1]);
	}
	return [...dirs].sort(
		(a, b) =>
			statSync(join(root, b, "manifest.json")).mtimeMs -
			statSync(join(root, a, "manifest.json")).mtimeMs,
	);
}

interface Command {
	description?: string;
	args?: string[];
	inputs?: string[];
	outputs?: string[];
}

function commandsOf(root: string, description: string): Command[] {
	const manifest = JSON.parse(
		readFileSync(join(root, description, "manifest.json"), "utf8"),
	) as { commands?: Record<string, Command> };
	return Object.values(manifest.commands ?? {});
}

/**
 * Every command line of a build description: the args manifest.json lists,
 * and the all-string arrays of task-store.msgpack, where Xcode keeps the
 * compile commands that manifest.json lists without args.
 */
export function commandLines(root: string, description: string): string[][] {
	const lines = commandsOf(root, description)
		.map((c) => c.args ?? [])
		.filter((a) => a.length > 0);
	const store = join(root, description, "task-store.msgpack");
	if (existsSync(store)) lines.push(...stringArrays(readFileSync(store)));
	return lines;
}

/**
 * Every flag the reference build passes a path with, decided one by one from
 * the real build description, scan files and response files of a clean root
 * (`25-build-audit.ts` prints an unclassified one as a finding).
 * `read`: an input; it may be inside the root or under a declared read-only
 * prefix (the developer folder and SDK, the Zig folder, the Swift runtime).
 * `write`: an output, a cache or a working folder; it must be inside the root.
 */
const VALUE_FLAGS: Record<string, "read" | "write"> = {
	"-I": "read",
	"-F": "read",
	"-L": "read",
	"-isystem": "read",
	"-iframework": "read",
	"-iquote": "read",
	"-idirafter": "read",
	"-internal-isystem": "read",
	"-internal-externc-isystem": "read",
	"-internal-iframework": "read",
	"-isysroot": "read",
	"-sdk": "read",
	"--sdk-root": "read",
	"--toolchain-dir": "read",
	"-resource-dir": "read",
	"-include": "read",
	"-ivfsoverlay": "read",
	"-ivfsstatcache": "read",
	"-import-objc-header": "read",
	"-fmodule-map-file=": "read",
	"-fmodule-file=": "read",
	"-fdepfile-entry=": "read",
	"-filelist": "read",
	"--source-file-list": "read",
	"--metadata-file-list": "read",
	"--static-metadata-file-list": "read",
	"--swift-const-vals-list": "read",
	"-const-gather-protocols-list": "read",
	"-output-file-map": "read",
	"-add_ast_path": "read",
	"-clang-build-session-file": "read",
	"-fbuild-session-file=": "read",
	"-working-directory": "write",
	"-fdebug-compilation-dir=": "write",
	"-fcoverage-compilation-dir=": "write",
	"-module-cache-path": "write",
	// The tracked host's Swift driver names both module caches; the reference does not.
	"-clang-scanner-module-cache-path": "write",
	"-sdk-module-cache-path": "write",
	"-fmodules-cache-path=": "write",
	"-o": "write",
	"-MF": "write",
	"--output": "write",
	"--compile": "write",
	"--binary-file": "write",
	"--dependency-file": "write",
	"-dependency-file": "write",
	"--export-dependency-info": "write",
	"-dependency_info": "write",
	"-object_path_lto": "write",
	"--output-partial-info-plist": "write",
	"--generate-asset-symbol-index": "write",
	"--generate-objc-asset-symbols": "write",
	"--generate-swift-asset-symbols": "write",
	"--stringsdata-file": "write",
	"--serialize-diagnostics": "write",
	"-serialize-diagnostic-file": "write",
	"-dependency-scan-serialize-diagnostics-path": "write",
	"-emit-module-path": "write",
	"-emit-objc-header-path": "write",
	"-emit-localized-strings-path": "write",
};

/** Flags that take no value: an absolute path after one is a positional input. */
const MODE_FLAGS = new Set(["--", "-c", "-i"]);

/** Flags whose relative value is a search path, resolved against the task's working folder. */
const RELATIVE_SEARCH = new Set([
	"-I",
	"-F",
	"-L",
	"-isystem",
	"-iframework",
	"-iquote",
	"-idirafter",
	"-include",
	"-ivfsoverlay",
	"-import-objc-header",
	"-fmodule-map-file=",
	"-fmodule-file=",
]);

/**
 * Flags that may name the per-user cache folder, with the reason: Xcode keeps
 * the SDK stat cache and the clang build-session stamp there for every build
 * of this user, and `-o` names it only where clang-stat-cache writes that
 * stat cache. A module cache or any other output there is a finding.
 */
const USER_CACHE_FLAGS: { tool: string | null; flag: string }[] = [
	{ tool: null, flag: "-ivfsstatcache" },
	{ tool: null, flag: "-clang-build-session-file" },
	{ tool: null, flag: "-fbuild-session-file=" },
	{ tool: "clang-stat-cache", flag: "-o" },
];

const WRAPPERS = new Set(["-Xcc", "-Xclang", "-Xlinker", "-Xfrontend"]);
const JOINED = /^(-[IFL]|-{1,2}[A-Za-z][A-Za-z0-9_-]*=)(.+)$/;

/** One path argument: the flag before it (or "positional") and its value. */
export interface PathArg {
	flag: string;
	value: string;
}

/**
 * The path arguments of one command line, after dropping -Xcc-style wrappers:
 * every value of a known path flag, joined or separate (a named module file's
 * value is the path after its name), and every other absolute token with the
 * flag before it. The first token is the tool and is not read.
 */
export function pathArgs(raw: string[]): PathArg[] {
	const args = raw.slice(1).filter((a) => !WRAPPERS.has(a));
	const out: PathArg[] = [];
	for (let i = 0; i < args.length; i++) {
		const { arg, consumed } = pathArgAt(args, i);
		if (arg) out.push(arg);
		i += consumed;
	}
	return out;
}

/** The path argument at one position, and how many following tokens it consumed. */
function pathArgAt(
	args: string[],
	i: number,
): { arg: PathArg | null; consumed: number } {
	const a = args[i] ?? "";
	const joined = JOINED.exec(a);
	if (joined) {
		const flag = joined[1] ?? "";
		const value = (joined[2] ?? "").replace(/^[^/=]+=(?=.)/, "");
		const known = flag in VALUE_FLAGS || value.startsWith("/");
		return { arg: known ? { flag, value } : null, consumed: 0 };
	}
	if (a in VALUE_FLAGS && i + 1 < args.length)
		return { arg: { flag: a, value: args[i + 1] ?? "" }, consumed: 1 };
	if (!a.startsWith("/")) return { arg: null, consumed: 0 };
	const prev = args[i - 1] ?? "";
	return {
		arg: { flag: prev.startsWith("-") ? prev : "positional", value: a },
		consumed: 0,
	};
}

/** Where a path argument may point. */
export interface PathScope {
	/** Read-only prefixes an input may be under. */
	read: string[];
	/** The per-user cache folder (getconf DARWIN_USER_CACHE_DIR). */
	userCache: string;
}

function insideAny(path: string, dirs: string[]): boolean {
	return dirs.some((d) => spellings(d).some((s) => insideDir(path, s)));
}

function toolName(args: string[]): string {
	const first = args[0] ?? "";
	return first.slice(first.lastIndexOf("/") + 1);
}

/** The finding for one path argument, or null when its location is allowed. */
function flagClass(flag: string): "read" | "write" | null {
	if (flag in VALUE_FLAGS) return VALUE_FLAGS[flag] ?? null;
	return MODE_FLAGS.has(flag) || flag === "positional" ? "read" : null;
}

/** The absolute path an argument names, null when it names none, or a finding when it cannot be resolved. */
function argPath(
	a: PathArg,
	cwd: string | null,
): { path: string | null } | Omit<AuditFinding, "where"> {
	if (a.value.startsWith("/")) return { path: a.value };
	if (!RELATIVE_SEARCH.has(a.flag)) return { path: null };
	if (!cwd)
		return {
			reason: "unresolved-relative-path",
			detail: `${a.flag} ${a.value} is relative and the task names no working folder`,
		};
	return { path: resolve(cwd, a.value) };
}

function allowedLocation(
	path: string,
	cls: "read" | "write",
	flag: string,
	tool: string,
	root: string,
	scope: PathScope,
): boolean {
	if (path === "/dev/null" || insideRoot(path, root)) return true;
	if (cls === "read" && insideAny(path, scope.read)) return true;
	const cacheFlag = USER_CACHE_FLAGS.some(
		(u) => u.flag === flag && (u.tool === null || u.tool === tool),
	);
	return cacheFlag && insideAny(path, [scope.userCache]);
}

/** The finding for one path argument, or null when its location is allowed. */
function pathArgFinding(
	a: PathArg,
	tool: string,
	cwd: string | null,
	root: string,
	scope: PathScope,
): Omit<AuditFinding, "where"> | null {
	const cls = flagClass(a.flag);
	if (!cls)
		return {
			reason: "unclassified-path-flag",
			detail: `${a.flag} names an absolute path and the audit has not classified the flag`,
		};
	const resolved = argPath(a, cwd);
	if (!("path" in resolved)) return resolved;
	const path = resolved.path;
	if (path === null || allowedLocation(path, cls, a.flag, tool, root, scope))
		return null;
	return {
		reason: "search-path",
		detail: `${a.flag} (${cls}) names ${path}, outside the root${cls === "read" ? " and the declared read-only folders" : ""}`,
	};
}

/** A command line's path arguments whose location is not allowed. */
function lineFindings(
	args: string[],
	root: string,
	scope: PathScope,
): Omit<AuditFinding, "where">[] {
	const parsed = pathArgs(args);
	const cwd =
		parsed.find((a) => a.flag === "-working-directory")?.value ?? null;
	const tool = toolName(args);
	return parsed
		.map((a) => pathArgFinding(a, tool, cwd, root, scope))
		.filter((f): f is Omit<AuditFinding, "where"> => f !== null);
}

function isTool(first: string): boolean {
	if (first.startsWith("builtin-")) return true;
	if (!first.startsWith("/") || !existsSync(first)) return false;
	const st = statSync(first);
	return st.isFile() && (st.mode & 0o111) !== 0;
}

/**
 * Every command line the audit reads, with the root-relative file it came
 * from: the args manifest.json lists; the arrays of task-store.msgpack whose
 * first item is a tool (the store also holds file lists and setting tables);
 * every array of the dependency-scan files (*.scan), which carry the explicit
 * module commands; and each response file (*.resp), whose tokens are one
 * command's arguments.
 */
export function commandSources(
	root: string,
	description: string,
	files: string[],
): { where: string; args: string[] }[] {
	const out = commandsOf(root, description)
		.map((c) => c.args ?? [])
		.filter((a) => a.length > 0)
		.map((args) => ({ where: `${description}/manifest.json`, args }));
	const store = join(root, description, "task-store.msgpack");
	if (existsSync(store))
		for (const args of stringArrays(readFileSync(store)))
			if (isTool(args[0] ?? ""))
				out.push({ where: `${description}/task-store.msgpack`, args });
	for (const rel of files.filter((f) => f.endsWith(".scan")))
		for (const args of stringArrays(readFileSync(join(root, rel))))
			out.push({ where: rel, args });
	for (const rel of files.filter((f) => f.endsWith(".resp")))
		out.push({
			where: rel,
			args: [
				"<response-file>",
				...readFileSync(join(root, rel), "utf8").split(/\s+/).filter(Boolean),
			],
		});
	return out;
}

/** Path arguments of every command line whose location the scope does not allow. */
export function searchPathFindings(
	root: string,
	description: string,
	files: string[],
	scope: PathScope,
): AuditFinding[] {
	const findings: AuditFinding[] = [];
	const seen = new Set<string>();
	for (const { where, args } of commandSources(root, description, files))
		for (const f of lineFindings(args, root, scope)) {
			const key = `${f.reason}|${f.detail}`;
			if (seen.has(key)) continue;
			seen.add(key);
			findings.push({ ...f, where });
		}
	return findings;
}

const ZIG_INPUT =
	/\/(?:Users|Applications|Library|System|Volumes|opt|usr|private|tmp|var|home|nix|bin|sbin|etc)\/[\x21-\x7e]*/g;

/**
 * Absolute inputs a Zig cache manifest records: each must be inside the
 * root or under an allowed folder (the Zig installation and the SDK). The
 * manifests are binary, so a path is read only where it starts with a
 * top-level folder name; a path under another top-level folder is not seen.
 */
export function zigInputFindings(
	root: string,
	files: string[],
	allowed: string[],
): AuditFinding[] {
	return zigInputs(root, files)
		.filter(({ path }) => !insideRoot(path, root) && !insideAny(path, allowed))
		.map(({ where, path }) => ({
			reason: "zig-input" as const,
			where,
			detail: `records the input ${path}, outside the root, the Zig folder and the SDK`,
		}));
}

/** Every absolute input path the Zig cache manifests record, with its manifest. */
export function zigInputs(
	root: string,
	files: string[],
): { where: string; path: string }[] {
	const out: { where: string; path: string }[] = [];
	for (const rel of files.filter((f) => categoryOf(f, []) === "zig-manifest")) {
		const text = readFileSync(join(root, rel)).toString("latin1");
		for (const m of text.matchAll(ZIG_INPUT))
			out.push({ where: rel, path: m[0] });
	}
	return out;
}

/** How much the path checks read: command lines and path arguments by source kind, and Zig inputs. */
export function pathCheckCounts(
	root: string,
	description: string,
	files: string[],
): Record<string, number> {
	const counts: Record<string, number> = {};
	for (const { where, args } of commandSources(root, description, files)) {
		const kind = where.endsWith(".scan")
			? "scan"
			: where.endsWith(".resp")
				? "resp"
				: (where.split("/").pop() ?? "");
		counts[`lines_${kind}`] = (counts[`lines_${kind}`] ?? 0) + 1;
		counts.path_args = (counts.path_args ?? 0) + pathArgs(args).length;
	}
	counts.zig_inputs = zigInputs(root, files).length;
	return counts;
}

/**
 * Files a task rewrites in place: a file one task both reads and writes, and
 * every file inside a bundle a CodeSign task signs (it writes the signature
 * into each Mach-O file but declares only the bundle and its
 * _CodeSignature). Their modification time follows that rewrite, so they say
 * nothing about whether another output is stale.
 */
export function inPlaceFiles(commands: Command[]): (path: string) => boolean {
	const files = new Set<string>();
	for (const c of commands) {
		const outs = new Set(c.outputs ?? []);
		for (const i of (c.inputs ?? []).filter((x) => outs.has(x))) files.add(i);
	}
	const signed = commands
		.filter((c) => c.description?.startsWith("CodeSign "))
		.flatMap((c) => c.outputs ?? [])
		.filter((o) => o.endsWith("/_CodeSignature"))
		.map((o) => dirname(o));
	return (path) =>
		files.has(path) || signed.some((b) => path.startsWith(`${b}/`));
}

function mtimeOf(p: string): number | null {
	try {
		const st = statSync(p);
		return st.isFile() ? st.mtimeMs : null;
	} catch {
		return null;
	}
}

/** Tasks whose existing output file is older than an existing input file that no task rewrites in place. */
export function staleProductFindings(
	root: string,
	description: string,
): AuditFinding[] {
	const findings: AuditFinding[] = [];
	const commands = commandsOf(root, description);
	const inPlace = inPlaceFiles(commands);
	const own = (p: string) => p.startsWith("/") && insideRoot(p, root);
	for (const command of commands) {
		const ins = (command.inputs ?? [])
			.filter((p) => own(p) && !inPlace(p))
			.map(mtimeOf)
			.filter((m): m is number => m !== null);
		if (ins.length === 0) continue;
		const newest = Math.max(...ins);
		for (const out of (command.outputs ?? []).filter(own)) {
			const m = mtimeOf(out);
			if (m !== null && m + 1 < newest)
				findings.push({
					reason: "stale-product",
					where: relativeToRoot(out, root),
					detail: "older than an input of the task that produces it",
				});
		}
	}
	return findings;
}

/** One Mach-O of a bundle: its architectures, linked libraries, rpaths and UUIDs. */
export interface MachoFacts {
	path: string;
	archs: string[];
	linked: string[];
	rpaths: string[];
	uuids: { arch: string; uuid: string }[];
}

/** The declared link map entry; `uuid_must_match` holds for a copied, prebuilt binary. */
export interface DeclaredMacho {
	path: string;
	linked: string[];
	uuids: { arch: string; uuid: string }[];
	uuid_must_match: boolean;
}

/** An install name without the version the capture appends; a weak link keeps its ", weak" marker. */
export function installName(entry: string): string {
	return entry.replace(/ \d+(\.\d+)*(, weak)?$/, "$2");
}

/** Mach-O files, linked libraries and UUIDs against the declared link map. */
export function linkMapFindings(
	machos: MachoFacts[],
	declared: DeclaredMacho[],
): AuditFinding[] {
	const findings: AuditFinding[] = [];
	const byPath = new Map(declared.map((d) => [d.path, d]));
	for (const m of machos) {
		const d = byPath.get(m.path);
		if (!d) {
			findings.push({
				reason: "undeclared-macho",
				where: m.path,
				detail: "a Mach-O file the declared link map does not list",
			});
			continue;
		}
		const allowed = new Set(d.linked.map(installName));
		for (const lib of m.linked.map(installName))
			if (!allowed.has(lib))
				findings.push({
					reason: "undeclared-link",
					where: m.path,
					detail: `links ${lib}, which the declared link map does not list`,
				});
		if (d.uuid_must_match) findings.push(...uuidSetFindings(m, d));
	}
	return findings;
}

/** A copied binary must carry exactly the declared (arch, UUID) pairs: no fewer, no more, none empty. */
function uuidSetFindings(m: MachoFacts, d: DeclaredMacho): AuditFinding[] {
	const pair = (u: { arch: string; uuid: string }) => `${u.arch} ${u.uuid}`;
	const want = new Set(d.uuids.map(pair));
	const have = new Set(m.uuids.map(pair));
	const finding = (detail: string): AuditFinding => ({
		reason: "link-map-uuid",
		where: m.path,
		detail,
	});
	if (have.size === 0 || want.size === 0)
		return [finding("no UUID to compare with the declared prebuilt copy")];
	const missing = [...want].filter((p) => !have.has(p));
	const extra = [...have].filter((p) => !want.has(p));
	if (missing.length === 0 && extra.length === 0) return [];
	return [
		finding(
			`the (arch, UUID) set differs from the declared prebuilt copy: missing ${missing.join(", ") || "none"}; extra ${extra.join(", ") || "none"}`,
		),
	];
}

/** Bundle paths against the declared resource list. */
export function resourceFindings(
	actual: string[],
	declared: string[],
): AuditFinding[] {
	const want = new Set(declared);
	const have = new Set(actual);
	return [
		...actual
			.filter((p) => !want.has(p))
			.map((p) => ({
				reason: "undeclared-resource" as const,
				where: p,
				detail: "a bundle path the declared resource list does not hold",
			})),
		...declared
			.filter((p) => !have.has(p))
			.map((p) => ({
				reason: "missing-resource" as const,
				where: p,
				detail: "a declared bundle path the build did not produce",
			})),
	];
}

/** Every path of a bundle (files, folders and symlinks), relative to the bundle. */
export function bundlePaths(bundle: string): string[] {
	const out: string[] = [];
	const visit = (rel: string) => {
		for (const name of readdirSync(join(bundle, rel))) {
			const child = rel ? `${rel}/${name}` : name;
			out.push(child);
			const st = lstatSync(join(bundle, child));
			if (st.isDirectory() && !st.isSymbolicLink()) visit(child);
		}
	};
	visit("");
	return out.sort();
}

/** Compiled sources the declared fresh list does not hold: a stale file kept by an incremental build. */
export function staleSourceFindings(
	compiled: string[],
	fresh: string[],
): AuditFinding[] {
	const want = new Set(fresh);
	return compiled
		.filter((p) => !want.has(p))
		.map((p) => ({
			reason: "stale-source" as const,
			where: p,
			detail:
				"compiled, but a fresh build from the declared inputs has no such source",
		}));
}

/** The sources the Swift compiler read, from every SwiftFileList, relative to the root. */
export function compiledSwiftSources(root: string, files: string[]): string[] {
	const out = new Set<string>();
	for (const rel of files.filter((f) => f.endsWith(".SwiftFileList"))) {
		for (const line of readFileSync(join(root, rel), "utf8").split("\n")) {
			const p = line.trim().replace(/\\ /g, " ");
			if (p.startsWith("/") && insideRoot(p, root))
				out.add(relativeToRoot(p, root));
		}
	}
	return [...out].sort();
}

/**
 * Header copies the build made (an XCFramework's `Headers` and the build
 * products' `include`) must be byte copies of the engine tree's own
 * `include/` file, so a header from another build fails.
 */
export function foreignHeaderFindings(
	root: string,
	files: string[],
	engineTree: string,
): AuditFinding[] {
	const findings: AuditFinding[] = [];
	const copy =
		/^(?:macos\/[^/]+\.xcframework\/[^/]+\/Headers|macos\/build\/[^/]+\/include)\/(.+)$/;
	for (const rel of files) {
		if (!rel.startsWith(`${engineTree}/`)) continue;
		const m = copy.exec(rel.slice(engineTree.length + 1));
		if (!m?.[1]) continue;
		const source = join(root, engineTree, "include", m[1]);
		const same =
			existsSync(source) &&
			readFileSync(join(root, rel)).equals(readFileSync(source));
		if (!same)
			findings.push({
				reason: "foreign-header",
				where: rel,
				detail: `not a byte copy of the engine's include/${m[1]}`,
			});
	}
	return findings;
}

/** Group findings by reason, for receipts and controls. */
export function reasonsOf(findings: AuditFinding[]): Reason[] {
	return [...new Set(findings.map((f) => f.reason))].sort();
}
