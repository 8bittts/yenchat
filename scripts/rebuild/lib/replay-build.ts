// The two cores of the VT core replay (`_docs/16-rebuild.md` → VT core
// replay), built in scratch: the official libghostty-vt release, fetched and
// verified, and the library target of the pinned engine, built from an APFS
// clone of the generated mirror under a sandbox that denies the network and
// every write outside the build root. The same driver source is compiled
// against each. Nothing here writes into the repository or the mirror.

import {
	copyFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { sha256 } from "../../lib/rebuild-data";
import { download, mustRun, REPO_ROOT, run } from "./host";
import {
	headerVersion,
	minisignVerify,
	ROLES,
	releasePin,
	requireMinisign,
	unzipXcframework,
} from "./official-release";
import { readZigManifests, zigContentDigest } from "./zig-cache";

export const MIRROR = "yen-terminal/ghostty";
export const DRIVER_SOURCE = "scripts/rebuild/lib/replay-driver.c";
/** What the reference build copies from the mirror: the library target needs no more. */
export const MIRROR_ENTRIES = [
	"build.zig",
	"build.zig.zon",
	"src",
	"include",
	"pkg",
	"vendor",
	"zig-pkg",
	"dist",
	"deps",
];
/** The release build's engine optimize mode (scripts/lib/build-release-phases/04-build.sh). */
export const REFERENCE_OPTIMIZE = "ReleaseFast";
export const APP_ENGINE_UNIT = "zig:compile:src/main_c.zig";

export interface VtInputs {
	version: string;
	release_dir: string;
	xcframework: { name: string; sha256: string };
	sha256sums_sha256: string;
	minisign_public_key: string;
}

export interface Candidate {
	headers: string;
	library: string;
	xcframework_sha256: string;
	sha256sums_sha256: string;
	trusted_comment: string;
	header_version: string;
}

/** The pinned release of `rebuild/reference.json` and its XCFramework, the candidate core's inputs. */
export function replayPin(root: string = REPO_ROOT): VtInputs {
	const pin = releasePin(root);
	const name = ROLES.find((r) => r.role === "xcframework")?.name(pin.version);
	const xcframework = pin.artifacts.find((a) => a.name === name);
	if (!xcframework)
		throw new Error(`rebuild/reference.json pins no ${String(name)}`);
	return {
		version: pin.version,
		release_dir: pin.release_dir,
		xcframework: { name: xcframework.name, sha256: xcframework.sha256 },
		sha256sums_sha256: pin.sha256sums_sha256,
		minisign_public_key: pin.public_key,
	};
}

/** Download SHA256SUMS and its signature, verify both, then the XCFramework. */
export function fetchCandidate(work: string, minisign: string): Candidate {
	const inputs = replayPin();
	requireMinisign(minisign);
	const sums = download(
		`${inputs.release_dir}SHA256SUMS`,
		work,
		"rpl-sums",
		inputs.sha256sums_sha256,
	);
	const sig = download(
		`${inputs.release_dir}SHA256SUMS.minisig`,
		work,
		"rpl-sig",
	);
	copyFileSync(sig.path, `${sums.path}.minisig`);
	const trusted = minisignVerify(
		minisign,
		inputs.minisign_public_key,
		sums.path,
	);
	const line = `${inputs.xcframework.sha256}  ${inputs.xcframework.name}`;
	if (!readFileSync(sums.path, "utf8").includes(line))
		throw new Error(
			`SHA256SUMS does not list ${inputs.xcframework.name} with its pinned digest`,
		);
	const zip = download(
		`${inputs.release_dir}${inputs.xcframework.name}`,
		work,
		"rpl-xcf",
		inputs.xcframework.sha256,
	);
	const xc = unzipXcframework(zip.path, work);
	const slice = join(xc, "macos-arm64_x86_64");
	const version = headerVersion(join(slice, "Headers"));
	if (version !== inputs.version)
		throw new Error(
			`headers say ${version}, rebuild/reference.json pins ${inputs.version}`,
		);
	return {
		headers: join(slice, "Headers"),
		library: join(slice, "libghostty-vt.a"),
		xcframework_sha256: zip.sha256,
		sha256sums_sha256: sums.sha256,
		trusted_comment: trusted,
		header_version: version,
	};
}

/** The sandbox: no network, and writes only inside the root and the per-user temporary and cache folders, which Apple's tools use whatever TMPDIR says. */
export function sandboxProfile(root: string): string {
	const userDir = (name: string) => {
		const dir = mustRun("/usr/bin/getconf", [name]).trim();
		return mustRun("/bin/sh", ["-c", 'cd "$1" && pwd -P', "sh", dir]).trim();
	};
	const allowed = [
		root,
		userDir("DARWIN_USER_TEMP_DIR"),
		userDir("DARWIN_USER_CACHE_DIR"),
	];
	const text = [
		"(version 1)",
		"(allow default)",
		"(deny network*)",
		"(deny file-write*)",
		`(allow file-write* ${allowed.map((p) => `(subpath ${JSON.stringify(p)})`).join(" ")} (literal "/dev/null") (literal "/dev/dtracehelper") (regex #"^/dev/tty"))`,
		"",
	].join("\n");
	const path = join(root, "sandbox.sb");
	writeFileSync(path, text);
	return path;
}

export function emptyEnv(root: string, zigDir: string): NodeJS.ProcessEnv {
	for (const d of ["home", "tmp", "zig-global-cache"])
		mkdirSync(join(root, d), { recursive: true });
	return {
		NODE_ENV: "production",
		HOME: join(root, "home"),
		CFFIXED_USER_HOME: join(root, "home"),
		TMPDIR: `${join(root, "tmp")}/`,
		PATH: [zigDir, "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
		ZIG_GLOBAL_CACHE_DIR: join(root, "zig-global-cache"),
	};
}

/** APFS clones of the mirror entries the library target reads; the copy fails closed when the mirror is absent. */
export function cloneMirror(root: string): string {
	const src = join(root, "src");
	mkdirSync(src);
	for (const e of MIRROR_ENTRIES)
		mustRun("/bin/cp", ["-cRp", join(REPO_ROOT, MIRROR, e), src]);
	return src;
}

export interface ReferenceBuild {
	out: string;
	local_cache: string;
	global_cache: string;
	zig: string;
	log: string;
}

/** `zig build -Demit-lib-vt=true` in the clone, inside the sandbox; a non-zero exit or a missing archive throws. */
export function buildReference(
	root: string,
	src: string,
	zigExe: string,
): ReferenceBuild {
	const profile = sandboxProfile(root);
	const env = emptyEnv(root, zigExe.replace(/\/zig$/, ""));
	const out = join(root, "out");
	const local = join(root, "zig-local-cache");
	const r = run(
		"/usr/bin/sandbox-exec",
		[
			"-f",
			profile,
			zigExe,
			"build",
			"-Demit-lib-vt=true",
			`-Doptimize=${REFERENCE_OPTIMIZE}`,
			"--prefix",
			out,
			"--cache-dir",
			local,
		],
		{ cwd: src, env },
	);
	const log = join(root, "build.log");
	writeFileSync(log, `${r.stdout}${r.stderr}\nexit=${r.status}\n`);
	if (r.status !== 0)
		throw new Error(`zig build exited ${r.status}; see ${log}`);
	const zig = mustRun(zigExe, ["version"]).trim();
	statSync(join(out, "lib/libyen-vt.a"));
	return {
		out,
		local_cache: local,
		global_cache: env.ZIG_GLOBAL_CACHE_DIR as string,
		zig,
		log,
	};
}

export interface SourceRow {
	path: string;
	root: string;
	sha256: string;
	units: string[];
}

export interface Provenance {
	inputs: number;
	/** Inputs whose bytes the reference app engine compiled (an SRC row with the app engine unit and the same digest). */
	in_app_engine: number;
	/** Inputs of the library target that the app engine did not compile, by path. */
	library_only: string[];
	/** Inputs whose clone bytes differ from the SRC row: the mirror is not at the reference. */
	mismatched: string[];
	/** Inputs whose bytes differ from the digest Zig recorded when it read them. */
	digest_mismatch: string[];
	terminal_options: string;
}

/** A manifest input's path inside the clone: prefix 0 is absolute, prefix 4 is the build root. */
function cloneRelative(
	src: string,
	prefix: number,
	path: string,
): string | null {
	const rel = prefix === 0 ? relative(src, path) : prefix === 4 ? path : null;
	return rel === null || rel.startsWith("..") ? null : rel;
}

function cloneInputs(
	src: string,
	cache: string,
	seen: Map<string, string>,
): void {
	for (const m of readZigManifests(cache)) {
		for (const input of m.inputs) {
			if (input.isDirectory || input.metadataOnly) continue;
			const rel = cloneRelative(src, input.prefix, input.path);
			if (rel !== null) seen.set(rel, input.digest);
		}
	}
}

function terminalOptions(cache: string): string {
	for (const dir of readdirSync(join(cache, "o"))) {
		const p = join(cache, "o", dir, "options.zig");
		if (!existsSync(p)) continue;
		const text = readFileSync(p, "utf8");
		if (text.includes("Options.Artifact")) return text;
	}
	return "";
}

/** Every clone file the library build read, judged against the reference build's source rows (rebuild/rows/source-files.jsonl). */
export function provenance(
	src: string,
	caches: string[],
	rows: SourceRow[],
): Provenance {
	const byPath = new Map(
		rows.filter((r) => r.root === "mirror").map((r) => [r.path, r]),
	);
	const seen = new Map<string, string>();
	let options = "";
	for (const cache of caches) {
		cloneInputs(src, cache, seen);
		options ||= terminalOptions(cache);
	}
	if (seen.size === 0)
		throw new Error("the Zig caches name no input in the clone");
	if (!options)
		throw new Error("no terminal_options module in the build caches");
	const out: Provenance = {
		inputs: seen.size,
		in_app_engine: 0,
		library_only: [],
		mismatched: [],
		digest_mismatch: [],
		terminal_options: options,
	};
	for (const [rel, digest] of [...seen].sort()) {
		const bytes = readFileSync(join(src, rel));
		if (zigContentDigest(bytes) !== digest) out.digest_mismatch.push(rel);
		const row = byPath.get(rel);
		if (!row?.units.includes(APP_ENGINE_UNIT)) out.library_only.push(rel);
		else if (row.sha256 === sha256(bytes)) out.in_app_engine++;
		else out.mismatched.push(rel);
	}
	return out;
}

/** The mirror headers with the branding reversed, so the driver compiles against them unchanged. */
export function debrandHeaders(refInclude: string, dest: string): string {
	const target = join(dest, "ghostty");
	cpSync(join(refInclude, "yen"), target, { recursive: true });
	const walk = (dir: string): void => {
		for (const name of readdirSync(dir)) {
			const p = join(dir, name);
			if (statSync(p).isDirectory()) walk(p);
			else writeFileSync(p, debrand(readFileSync(p, "utf8")));
		}
	};
	walk(target);
	return dest;
}

export function debrand(text: string): string {
	return text
		.replace(/YEN_/g, "GHOSTTY_")
		.replace(/(?<!_)YEN/g, "Ghostty")
		.replace(/\byen_/g, "ghostty_")
		.replace(/yen\//g, "ghostty/")
		.replace(/libyen/g, "libghostty");
}

export interface HeaderComparison {
	files: number;
	version_lines: number;
	comment_lines: number;
	other: string[];
}

/** Line differences between the official and the debranded headers: only version macros and comment lines may differ. */
export function compareHeaders(
	official: string,
	debranded: string,
): HeaderComparison {
	const list = (root: string, rel = ""): string[] =>
		readdirSync(join(root, rel)).flatMap((n) => {
			const r = rel ? `${rel}/${n}` : n;
			return statSync(join(root, r)).isDirectory() ? list(root, r) : [r];
		});
	const a = list(join(official, "ghostty")).sort();
	const b = list(join(debranded, "ghostty")).sort();
	const out: HeaderComparison = {
		files: a.length,
		version_lines: 0,
		comment_lines: 0,
		other: [],
	};
	if (a.join("\n") !== b.join("\n"))
		out.other.push(`file lists differ: ${a.length} vs ${b.length}`);
	for (const f of a.filter((x) => b.includes(x))) {
		const la = readFileSync(join(official, "ghostty", f), "utf8").split("\n");
		const lb = readFileSync(join(debranded, "ghostty", f), "utf8").split("\n");
		if (la.length !== lb.length) {
			out.other.push(`${f}: ${la.length} vs ${lb.length} lines`);
			continue;
		}
		la.forEach((line, i) => {
			const other = lb[i] as string;
			if (line === other) return;
			if (
				/#define GHOSTTY_VT_VERSION/.test(line) &&
				/#define GHOSTTY_VT_VERSION/.test(other)
			)
				out.version_lines++;
			else if (
				/^\s*(\*|\/\/|\/\*)/.test(line) &&
				/^\s*(\*|\/\/|\/\*)/.test(other)
			)
				out.comment_lines++;
			else out.other.push(`${f}:${i + 1}`);
		});
	}
	return out;
}

/** `#define ghostty_X yen_X` for every function the reference archive defines. */
export function renameHeader(
	archive: string,
	dest: string,
): { path: string; functions: number } {
	const names = new Set<string>();
	for (const line of mustRun("/usr/bin/nm", ["-g", archive]).split("\n")) {
		const m = /\sT _(yen_[A-Za-z0-9_]+)$/.exec(line);
		if (m) names.add(m[1] as string);
	}
	if (names.size === 0)
		throw new Error("the reference archive defines no yen_ function");
	const text = [...names]
		.sort()
		.map((n) => `#define ${n.replace(/^yen_/, "ghostty_")} ${n}`)
		.join("\n");
	writeFileSync(dest, `${text}\n`);
	return { path: dest, functions: names.size };
}

export interface DriverBuild {
	binary: string;
	defined_ghostty: number;
	defined_yen: number;
}

/** Compile the driver against one core and count the engine functions the binary defines by prefix. */
export function compileDriver(
	out: string,
	includes: string,
	archive: string,
	rename?: string,
): DriverBuild {
	const args = [
		"-std=c11",
		"-O1",
		"-Wall",
		"-Wextra",
		"-Werror",
		"-DGHOSTTY_STATIC",
	];
	if (rename) args.push("-include", rename);
	args.push(
		`-I${includes}`,
		join(REPO_ROOT, DRIVER_SOURCE),
		archive,
		"-lc++",
		"-o",
		out,
	);
	mustRun("/usr/bin/clang", args);
	const syms = mustRun("/usr/bin/nm", ["-g", out]);
	const count = (re: RegExp) =>
		syms.split("\n").filter((l) => re.test(l)).length;
	return {
		binary: out,
		defined_ghostty: count(/\sT _ghostty_/),
		defined_yen: count(/\sT _yen_/),
	};
}
