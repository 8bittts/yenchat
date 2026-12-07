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

/** The category of a root-relative path, or null when the audit does not scan it. */
export function categoryOf(rel: string, bundles: string[]): Category | null {
	if (bundles.some((b) => rel === b || rel.startsWith(`${b}/`)))
		return "product";
	if (rel.startsWith("out/")) return "product";
	if (rel.startsWith("logs/")) return "build-log";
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

/** Absolute paths of a checkout, the other root or the home folder in the scanned categories. */
export function absolutePathFindings(
	root: string,
	files: string[],
	bundles: string[],
	forbidden: Forbidden[],
	allowed: string[],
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
		const category = categoryOf(rel, bundles);
		if (!category) continue;
		scanned[category]++;
		const hits = forbiddenHits(
			readFileSync(join(root, rel)),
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

const SEARCH_FLAGS = [
	"-I",
	"-F",
	"-L",
	"-isystem",
	"-iframework",
	"-iquote",
	"-fmodule-map-file=",
	"-Xcc -I",
];

/** Search-path arguments of one command line: flag and path pairs. */
export function searchPaths(args: string[]): { flag: string; path: string }[] {
	const out: { flag: string; path: string }[] = [];
	for (let i = 0; i < args.length; i++) {
		const arg = args[i] ?? "";
		for (const flag of SEARCH_FLAGS.filter((f) => !f.includes(" "))) {
			if (arg === flag && i + 1 < args.length) {
				out.push({ flag, path: args[i + 1] ?? "" });
				i++;
				break;
			}
			if (arg.startsWith(flag) && arg.length > flag.length) {
				out.push({ flag, path: arg.slice(flag.length) });
				break;
			}
		}
	}
	return out;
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

/** Search paths in the newest build description outside the root and the declared prefixes. */
export function searchPathFindings(
	root: string,
	description: string,
	declared: string[],
): AuditFinding[] {
	const findings: AuditFinding[] = [];
	const seen = new Set<string>();
	for (const args of commandLines(root, description)) {
		for (const { flag, path } of searchPaths(args)) {
			if (!path.startsWith("/")) continue;
			const ok =
				insideRoot(path, root) || declared.some((d) => insideDir(path, d));
			const key = `${flag}${path}`;
			if (ok || seen.has(key)) continue;
			seen.add(key);
			findings.push({
				reason: "search-path",
				where: `${description}`,
				detail: `${flag} names a folder outside the root and the declared toolchain`,
			});
		}
	}
	return findings;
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

/** An install name without the version the capture appends. */
export function installName(entry: string): string {
	return entry.replace(/ \d+(\.\d+)*$/, "");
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
