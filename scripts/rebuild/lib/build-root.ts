// The clean-root builder's data (`_docs/16-rebuild.md` → Clean-root builds and
// maps): the declared-inputs manifest, the check that refuses an undeclared
// input, the root layout and its environment, and the listings of the
// operator's build caches taken before and after a build.
//
// A root is one folder outside every checkout with its own HOME, TMPDIR, Zig
// caches, DerivedData, Swift package cache, module cache and output folder.
// The shapes follow the budget harness (`82-budget-build.ts`), which builds the
// same commit with the same environment and the same xcodebuild shim.

import { spawnSync } from "node:child_process";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { canonicalJson, type Row, sha256 } from "../../lib/rebuild-data";

export const BUILD_DIR = "rebuild/build";
export const DECLARED_INPUTS = `${BUILD_DIR}/declared-inputs.json`;

/** One declared file input: what it is, where the build reads it, and its digest. */
export interface DeclaredFile {
	name: string;
	role:
		| "engine-archive"
		| "zmx-archive"
		| "release-record"
		| "vendored"
		| "sparkle-key";
	sha256: string;
}

/** Everything a clean root may read besides the toolchains and the network fetches it names. */
export interface DeclaredInputs {
	schema: 1;
	app_commit: string;
	engine: { commit: string; archive_sha256: string };
	zmx: { commit: string; archive_sha256: string; build_input_id: string };
	release_record: { commit: string; path: string; sha256: string };
	toolchain: { zig: string; xcode_build: string; sdk_build: string };
	files: DeclaredFile[];
	/** Host tools the build runs from PATH, from the trace build (`HOST_TOOLS_TRACE`). */
	host_tools: HostTool[];
	/** Packages the build fetches over the network, by their pinned hash. */
	fetched: { zig_packages: string; swift_packages: string };
}

export interface ReferencePins {
	app: { commit: string };
	engine: { commit: string; source_archive_sha256: string };
	release: { record_commit: string; record_path: string };
	toolchain: {
		zig: { version: string };
		xcode: { build: string };
		sdk: { build: string };
	};
	vendors: Record<string, Record<string, string>>;
}

/** The archive file names the builder looks for in its inputs folder. */
export const ARCHIVE_NAMES = {
	engine: "engine.tar.gz",
	zmx: "zmx.tar.gz",
} as const;

/**
 * The manifest from the reference pins, the release record's digest and the
 * vendored files (path relative to the vendor folder, digest). Each pinned
 * vendored binary must carry its pinned digest.
 */
export function declaredInputsFrom(
	ref: ReferencePins,
	releaseRecordSha256: string,
	vendored: { path: string; sha256: string }[],
	sparkleKeySha256: string,
	hostTools: HostTool[],
): DeclaredInputs {
	const zmx = ref.vendors.zmx ?? {};
	const vendoredDigest = new Map(vendored.map((v) => [v.path, v.sha256]));
	for (const [path, expected] of pinnedVendorDigests(ref)) {
		if (vendoredDigest.get(path) !== expected)
			throw new Error(
				`vendored ${path} does not carry its pinned digest from rebuild/reference.json`,
			);
	}
	const files: DeclaredFile[] = [
		{
			name: ARCHIVE_NAMES.engine,
			role: "engine-archive",
			sha256: ref.engine.source_archive_sha256,
		},
		{
			name: ARCHIVE_NAMES.zmx,
			role: "zmx-archive",
			sha256: String(zmx.source_tarball_sha256),
		},
		{
			name: ref.release.record_path,
			role: "release-record",
			sha256: releaseRecordSha256,
		},
		{ name: "SUPublicEDKey", role: "sparkle-key", sha256: sparkleKeySha256 },
		...vendored.map((v) => ({
			name: `vendor/${v.path}`,
			role: "vendored" as const,
			sha256: v.sha256,
		})),
	];
	return {
		schema: 1,
		app_commit: ref.app.commit,
		engine: {
			commit: ref.engine.commit,
			archive_sha256: ref.engine.source_archive_sha256,
		},
		zmx: {
			commit: String(zmx.source_commit),
			archive_sha256: String(zmx.source_tarball_sha256),
			build_input_id: String(zmx.build_input_id),
		},
		release_record: {
			commit: ref.release.record_commit,
			path: ref.release.record_path,
			sha256: releaseRecordSha256,
		},
		toolchain: {
			zig: ref.toolchain.zig.version,
			xcode_build: ref.toolchain.xcode.build,
			sdk_build: ref.toolchain.sdk.build,
		},
		files: files.sort((a, b) => a.name.localeCompare(b.name)),
		host_tools: [...hostTools].sort((a, b) => a.name.localeCompare(b.name)),
		fetched: {
			zig_packages:
				"the engine's build.zig.zon at the engine pin, each package by its hash (rebuild/reference.json engine.dependencies)",
			swift_packages:
				"Package.resolved at the app commit (Sparkle at the pinned revision)",
		},
	};
}

/** Each pinned vendored binary: its tool, its path under the vendor folder, and the field that pins it. */
const PINNED_VENDOR_FILES: [string, string, string][] = [
	["btop", "btop/btop", "output_sha256"],
	["fastfetch", "fastfetch/fastfetch", "output_sha256"],
	["fd", "fd/fd", "output_sha256"],
	["lazygit", "lazygit/lazygit", "output_sha256"],
	["ripgrep", "ripgrep/rg", "output_sha256"],
	["yazi", "yazi/yazi", "output_sha256"],
	["yazi", "yazi/ya", "companion_output_sha256"],
	["zmx", "zmx/zmx", "output_sha256"],
];

/**
 * The vendored binaries a set of vendor pins names, by path under the vendor
 * folder. A reference root reads the pins from rebuild/reference.json; a
 * candidate root reads them from its commit's baseline files (`baselineVendors`).
 */
export function pinnedVendorDigests(
	pins: Pick<ReferencePins, "vendors">,
): [string, string][] {
	const out: [string, string][] = [];
	for (const [vendor, path, field] of PINNED_VENDOR_FILES) {
		const digest = pins.vendors[vendor]?.[field];
		if (!digest) throw new Error(`the vendor pins name no ${path}`);
		out.push([path, digest]);
	}
	return out;
}

/**
 * The vendor pins of a commit: each tool's `yen-terminal/.<tool>-baseline`
 * (`key=value` lines), read through `read` from the commit's objects. A
 * missing file fails.
 */
export function baselineVendors(
	read: (tool: string) => string | null,
): Record<string, Record<string, string>> {
	const vendors: Record<string, Record<string, string>> = {};
	for (const tool of new Set(PINNED_VENDOR_FILES.map(([t]) => t))) {
		const text = read(tool);
		if (text === null)
			throw new Error(`the commit has no yen-terminal/.${tool}-baseline`);
		const fields: Record<string, string> = {};
		for (const line of text.split("\n")) {
			const m = /^([a-z0-9_]+)=(.*)$/.exec(line.trim());
			if (m?.[1] && m[2] !== undefined) fields[m[1]] = m[2];
		}
		vendors[tool] = fields;
	}
	return vendors;
}

/**
 * The vendored folder (`provided`, paths under it) against pins: each pinned
 * binary present with its digest, and no tool folder without a pin. Files
 * the pins do not name (a tool's `.version`) are not judged.
 */
export function vendoredPinFindings(
	pins: [string, string][],
	provided: ProvidedInput[],
): string[] {
	const out: string[] = [];
	const byName = new Map(provided.map((p) => [p.name, p.sha256]));
	for (const [path, digest] of pins) {
		const actual = byName.get(path);
		if (actual === undefined) out.push(`vendored ${path} is missing`);
		else if (actual !== digest)
			out.push(`vendored ${path} has digest ${actual}, its pin is ${digest}`);
	}
	const tools = new Set(pins.map(([path]) => path.split("/")[0]));
	const unknown = new Set(
		provided
			.map((p) => p.name.split("/")[0] ?? "")
			.filter((tool) => !tools.has(tool)),
	);
	for (const tool of [...unknown].sort())
		out.push(`vendored tool ${tool} has no pin`);
	return out;
}

/**
 * A root's vendored files as its dependency map lists them (`vendor/<path>`
 * and digest, sorted), after each pinned binary is proven to carry its pin;
 * a missing or unpinned binary, or a tool without a pin, throws.
 */
export function rootVendoredMap(
	pins: [string, string][],
	provided: ProvidedInput[],
): { path: string; sha256: string }[] {
	const findings = vendoredPinFindings(pins, provided);
	if (findings.length > 0) throw new Error(findings.join("; "));
	return provided
		.map((p) => ({ path: `vendor/${p.name}`, sha256: p.sha256 }))
		.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * The manifest's vendored files as a candidate is judged by: each pinned
 * binary (`vendor/<path>`) takes its commit pin, every other vendored file
 * keeps its declared digest. A pin the manifest does not declare throws.
 */
export function pinnedVendoredFiles(
	files: DeclaredFile[],
	pins: [string, string][],
): DeclaredFile[] {
	const vendored = files.filter((f) => f.role === "vendored");
	const byName = new Map(
		pins.map(([path, digest]) => [`vendor/${path}`, digest]),
	);
	for (const name of byName.keys())
		if (!vendored.some((f) => f.name === name))
			throw new Error(`the manifest declares no vendored ${name}`);
	return vendored.map((f) => ({
		...f,
		sha256: byName.get(f.name) ?? f.sha256,
	}));
}

/** The vendor pins at `commit` of the repository at `repo`, read from its objects. */
export function commitVendorPins(
	repo: string,
	commit: string,
): [string, string][] {
	return pinnedVendorDigests({
		vendors: baselineVendors((tool) => {
			const r = spawnSync(
				"git",
				["-C", repo, "show", `${commit}:yen-terminal/.${tool}-baseline`],
				{ encoding: "utf8" },
			);
			return r.status === 0 ? r.stdout : null;
		}),
	});
}

/** The digest a root record holds for the pins it was checked against. */
export function vendoredPinsSha256(pins: [string, string][]): string {
	return sha256(canonicalJson(Object.fromEntries(pins)));
}

/** A provided input: a name in the manifest's terms and the digest of its bytes. */
export interface ProvidedInput {
	name: string;
	sha256: string;
}

/**
 * Compare the inputs a root was given with the manifest. Every provided input
 * must be declared with the same digest, and every declared input must be
 * provided. Returns one sentence per finding; none means the set is exact.
 */
export function inputFindings(
	declared: DeclaredInputs,
	provided: ProvidedInput[],
): string[] {
	const findings: string[] = [];
	const byName = new Map(declared.files.map((f) => [f.name, f]));
	const seen = new Set<string>();
	for (const input of provided) {
		seen.add(input.name);
		const spec = byName.get(input.name);
		if (!spec) findings.push(`undeclared input ${input.name}`);
		else if (spec.sha256 !== input.sha256)
			findings.push(
				`input ${input.name} has digest ${input.sha256}, the manifest declares ${spec.sha256}`,
			);
	}
	for (const name of byName.keys())
		if (!seen.has(name))
			findings.push(`declared input ${name} was not provided`);
	if (provided.length === 0) findings.push("no input was provided");
	return findings;
}

/** Every regular file under a folder, as a path relative to it and its digest. */
export function digestTree(dir: string): ProvidedInput[] {
	const out: ProvidedInput[] = [];
	const walk = (rel: string) => {
		for (const name of readdirSync(join(dir, rel)).sort()) {
			const child = rel ? `${rel}/${name}` : name;
			const st = lstatSync(join(dir, child));
			if (st.isDirectory()) walk(child);
			else if (st.isFile())
				out.push({
					name: child,
					sha256: sha256(readFileSync(join(dir, child))),
				});
			else throw new Error(`${child}: an input is neither a file nor a folder`);
		}
	};
	walk("");
	return out;
}

// ---------------------------------------------------------------- root layout

export interface RootLayout {
	root: string;
	src: string;
	home: string;
	tmp: string;
	shim: string;
	logs: string;
	out: string;
	zmx: string;
	/** The folder that stands where Homebrew stood on PATH: declared tools, or trace wrappers. */
	tools: string;
}

/** The file a builder writes into each root it creates; removal requires it. */
export const ROOT_MARKER = ".yen-clean-root";

/** The root folder for one name inside a work folder. */
export function rootIn(work: string, name: string): string {
	if (!/^[a-z]$/.test(name)) throw new Error("a root name is one letter");
	return join(work, `root-${name}`);
}

function markerText(name: string): string {
	return `clean-root ${name}\n`;
}

/** Create the root inside the work folder and write its marker; the root must not exist. */
export function createRoot(work: string, name: string): string {
	const root = rootIn(realpathSync(work), name);
	if (existsSync(root)) throw new Error(`${root} already exists`);
	mkdirSync(root);
	writeFileSync(join(root, ROOT_MARKER), markerText(name));
	return root;
}

/**
 * Why a folder must not be removed as the named root: it is not directly in
 * the work folder, it is a symlink or not a folder, or it lacks the marker
 * the builder wrote. An empty list means it may be removed.
 */
export function removalRefusals(
	work: string,
	name: string,
	root: string,
): string[] {
	if (!existsSync(work)) return ["the work folder does not exist"];
	let st: ReturnType<typeof lstatSync>;
	try {
		st = lstatSync(root);
	} catch {
		return ["the root does not exist"];
	}
	const out: string[] = [];
	if (root !== rootIn(realpathSync(work), name))
		out.push(
			`the root is not ${`root-${name}`} directly inside the work folder`,
		);
	if (st.isSymbolicLink()) out.push("the root is a symlink");
	else if (!st.isDirectory()) out.push("the root is not a folder");
	const marker = join(root, ROOT_MARKER);
	const ok =
		!st.isSymbolicLink() &&
		existsSync(marker) &&
		lstatSync(marker).isFile() &&
		readFileSync(marker, "utf8") === markerText(name);
	if (!ok) out.push(`the root holds no ${ROOT_MARKER} marker for ${name}`);
	return out;
}

/** Remove a root this builder created, after removalRefusals finds nothing. */
export function removeRoot(work: string, name: string, root: string): void {
	const refusals = removalRefusals(work, name, root);
	if (refusals.length > 0) throw new Error(refusals.join("; "));
	rmSync(root, { recursive: true, force: true });
}

export function layoutOf(root: string): RootLayout {
	return {
		root,
		src: join(root, "src"),
		home: join(root, "home"),
		tmp: join(root, "tmp"),
		shim: join(root, "shim"),
		logs: join(root, "logs"),
		out: join(root, "out"),
		zmx: join(root, "zmx"),
		tools: join(root, "host-tools"),
	};
}

function inside(child: string, parent: string): boolean {
	const rel = relative(parent, child);
	return rel === "" || (!rel.startsWith("..") && !rel.startsWith(sep));
}

/**
 * A root must be a new or empty folder that is neither inside nor around any
 * checkout, the home folder or another root.
 */
export function rootLocationFindings(
	root: string,
	forbidden: { label: string; path: string }[],
): string[] {
	const findings: string[] = [];
	if (existsSync(root) && readdirSync(root).length > 0)
		findings.push("the root folder is not empty");
	const real = existsSync(root) ? realpathSync(root) : root;
	for (const f of forbidden) {
		if (inside(real, f.path) || inside(root, f.path))
			findings.push(`the root is inside ${f.label}`);
		else if (inside(f.path, real) || inside(f.path, root))
			findings.push(`the root contains ${f.label}`);
	}
	return findings;
}

/** The environment variable names a root build sets; values are never recorded. */
export const ENV_NAMES = [
	"CFFIXED_USER_HOME",
	"HOME",
	"LANG",
	"NODE_ENV",
	"PATH",
	"SHELL",
	"TMPDIR",
	"YEN_PREBUILD_COMPONENT_GATE_MODE",
	"YEN_ZIP_NOTIFY",
] as const;

/**
 * The build environment: the root's HOME and TMPDIR, no operator variable.
 * `zig build` starts xcodebuild with PATH alone, so HOME would fall back to
 * the account's home and its DerivedData; the shim pins the root's home.
 */
export function rootEnv(layout: RootLayout, zigDir: string): NodeJS.ProcessEnv {
	for (const d of [layout.shim, layout.tmp, layout.home])
		mkdirSync(d, { recursive: true });
	writeFileSync(
		join(layout.shim, "xcodebuild"),
		`#!/bin/bash\nexport HOME=${JSON.stringify(layout.home)} CFFIXED_USER_HOME=${JSON.stringify(layout.home)} TMPDIR=${JSON.stringify(`${layout.tmp}/`)}\nexec /usr/bin/xcodebuild "$@"\n`,
		{ mode: 0o755 },
	);
	const env: NodeJS.ProcessEnv = {
		CFFIXED_USER_HOME: layout.home,
		HOME: layout.home,
		LANG: "en_US.UTF-8",
		NODE_ENV: "production",
		PATH: [
			layout.shim,
			zigDir,
			dirname(process.execPath),
			layout.tools,
			"/usr/bin",
			"/bin",
			"/usr/sbin",
			"/sbin",
		].join(":"),
		SHELL: "/bin/bash",
		TMPDIR: `${layout.tmp}/`,
		YEN_PREBUILD_COMPONENT_GATE_MODE: "off",
		YEN_ZIP_NOTIFY: "off",
	};
	const names = Object.keys(env).sort();
	if (names.join(",") !== [...ENV_NAMES].join(","))
		throw new Error("the root environment and ENV_NAMES disagree");
	return env;
}

// ---------------------------------------------------------------- operator caches

/** One top-level entry of a watched location: names stay in scratch, counts are recorded. */
export interface EntrySummary {
	files: number;
	bytes: number;
	newest_ms: number;
}

export type LocationListing = Map<string, EntrySummary>;

/** The operator's build caches and checkouts a root build must not read or write. */
export function watchedLocations(
	canonical: string,
	worktree: string,
	userCacheDir: string,
): { label: string; path: string; names: NameRule }[] {
	const home = homedir();
	return [
		{
			label: "operator DerivedData",
			path: join(home, "Library/Developer/Xcode/DerivedData"),
			names: "yen",
		},
		{
			label: "operator Zig global cache",
			path: join(home, ".cache/zig"),
			names: "none",
		},
		{
			label: "operator Swift package cache",
			path: join(home, "Library/Caches/org.swift.swiftpm"),
			names: "none",
		},
		{
			label: "operator Swift package configuration",
			path: join(home, "Library/org.swift.swiftpm"),
			names: "none",
		},
		{
			label: "operator Xcode caches",
			path: join(home, "Library/Caches/com.apple.dt.Xcode"),
			names: "none",
		},
		{
			label: "canonical engine mirror",
			path: join(canonical, "yen-terminal/ghostty"),
			names: "all",
		},
		{
			label: "canonical vendored tools",
			path: join(canonical, "yen-terminal/customizations/vendor"),
			names: "all",
		},
		{
			label: "worktree engine mirror",
			path: join(worktree, "yen-terminal/ghostty"),
			names: "all",
		},
		{ label: "per-user cache folder", path: userCacheDir, names: "tool" },
	];
}

function summarize(path: string): EntrySummary {
	const s: EntrySummary = { files: 0, bytes: 0, newest_ms: 0 };
	const visit = (p: string) => {
		let st: ReturnType<typeof lstatSync>;
		try {
			st = lstatSync(p);
		} catch {
			return;
		}
		s.newest_ms = Math.max(s.newest_ms, st.mtimeMs);
		if (st.isDirectory()) {
			let names: string[] = [];
			try {
				names = readdirSync(p);
			} catch {
				return;
			}
			for (const n of names) visit(join(p, n));
		} else {
			s.files++;
			s.bytes += st.size;
		}
	};
	visit(path);
	return s;
}

/** Per top-level entry of a location: files, bytes and newest modification time. */
export function listLocation(path: string): LocationListing | null {
	if (!existsSync(path)) return null;
	const out: LocationListing = new Map();
	for (const name of readdirSync(path).sort())
		out.set(name, summarize(join(path, name)));
	return out;
}

/** The entries added, removed or changed between two listings. */
export function listingChanges(
	before: LocationListing | null,
	after: LocationListing | null,
): { added: string[]; removed: string[]; changed: string[] } {
	const b = before ?? new Map();
	const a = after ?? new Map();
	const added = [...a.keys()].filter((k) => !b.has(k));
	const removed = [...b.keys()].filter((k) => !a.has(k));
	const changed = [...a.keys()].filter((k) => {
		const x = b.get(k);
		const y = a.get(k);
		return (
			x &&
			y &&
			(x.files !== y.files ||
				x.bytes !== y.bytes ||
				x.newest_ms !== y.newest_ms)
		);
	});
	return { added, removed, changed };
}

/** Which entry names of a location a committed record may hold. */
export type NameRule = "tool" | "yen" | "all" | "none";

/**
 * Files under the given entries of a location written at or after `sinceMs`,
 * and how many of them hold one of the needles (the root's path spellings).
 * A change no written file attributes to the root came from another process
 * on the shared Mac; the record keeps both counts.
 */
export function attributeChanges(
	location: string,
	entries: string[],
	sinceMs: number,
	needles: string[],
): { written_files: number; files_naming_root: number } {
	let written = 0;
	let naming = 0;
	const bufs = needles.map((n) => Buffer.from(n));
	const visit = (p: string) => {
		let st: ReturnType<typeof lstatSync>;
		try {
			st = lstatSync(p);
		} catch {
			return;
		}
		if (st.isDirectory()) {
			for (const n of readdirSync(p)) visit(join(p, n));
			return;
		}
		if (!st.isFile() || st.mtimeMs < sinceMs) return;
		written++;
		if (st.size > 256 * 1024 * 1024) return;
		const data = readFileSync(p);
		if (bufs.some((b) => data.includes(b))) naming++;
	};
	for (const e of entries) visit(join(location, e));
	return { written_files: written, files_naming_root: naming };
}

/** Developer-tool folders of the per-user cache folder, whose names may be recorded. */
export const TOOL_FOLDER =
	/^(com\.apple\.(DeveloperTools|dt\.[\w.-]+|xcodebuild|ibtool[\w.-]*|actool|swift[\w.-]*)|org\.llvm\.clang[\w.-]*|org\.swift\.[\w.-]+|clang|swift[\w.-]*)$/;

/** A name that may appear in a committed record for a location's naming rule. */
export function recordableName(name: string, rule: NameRule): boolean {
	if (rule === "none") return false;
	if (rule === "tool") return TOOL_FOLDER.test(name);
	if (rule === "yen") return /^YEN-[a-z]+$/.test(name);
	return /^[\w.-]+$/.test(name);
}

// ---------------------------------------------------------------- tool locations

/** Xcode settings that name a folder the build writes, which must resolve inside the root. */
export const ROOT_SETTINGS = [
	"HOME",
	"BUILD_DIR",
	"BUILD_ROOT",
	"OBJROOT",
	"SYMROOT",
	"PROJECT_TEMP_DIR",
	"TEMP_ROOT",
	"TEMP_DIR",
	"CONFIGURATION_BUILD_DIR",
	"TARGET_TEMP_DIR",
	"TEMP_SANDBOX_DIR",
] as const;

/** Xcode settings that name Xcode's own caches, which live in the per-user cache folder. */
export const USER_CACHE_SETTINGS = [
	"CACHE_ROOT",
	"SDK_STAT_CACHE_DIR",
	"COMPILATION_CACHE_CAS_PATH",
] as const;

export interface ToolLocations {
	/** Xcode build settings of the app target under the root's environment. */
	settings: Record<string, string>;
	/** global_cache_dir as `zig env` prints it, per environment label. */
	zig: Record<string, string>;
	/** Symlinks the Swift package manager made in the root's home, by name. */
	swiftpm: Record<string, string>;
	/** `getconf DARWIN_USER_CACHE_DIR` under the root's environment. */
	user_cache: string;
}

function within(path: string, dir: string): boolean {
	const norm = (p: string) => p.replace(/^\/private(?=\/(tmp|var)\/)/, "");
	const rel = relative(norm(dir), norm(path));
	return rel === "" || (!rel.startsWith("..") && !rel.startsWith(sep));
}

/** The zig env field that names the global cache folder. */
export function zigGlobalCache(envText: string): string | null {
	return /\.global_cache_dir\s*=\s*"([^"]+)"/.exec(envText)?.[1] ?? null;
}

/**
 * Where the tools say they keep their files, against the root: every build
 * folder, HOME, each Zig global cache and each Swift package link resolves
 * inside the root; Xcode's own caches resolve inside the per-user cache
 * folder, the one folder HOME and TMPDIR do not move; the compilation cache
 * is off, explicit modules are on (so the module cache is in the build
 * folder), and DSTROOT is not a deployment location.
 */
export function toolLocationFindings(t: ToolLocations, root: string): string[] {
	return [...xcodeFindings(t, root), ...zigAndPackageFindings(t, root)];
}

function xcodeFindings(t: ToolLocations, root: string): string[] {
	const s = t.settings;
	const out: string[] = ROOT_SETTINGS.flatMap((key) => {
		const v = s[key];
		if (v === undefined) return [`Xcode names no ${key}`];
		return within(v, root) ? [] : [`Xcode ${key} is outside the root`];
	});
	for (const key of USER_CACHE_SETTINGS) {
		const v = s[key];
		if (v !== undefined && !within(v, t.user_cache))
			out.push(`Xcode ${key} is outside the per-user cache folder`);
	}
	if (s.COMPILATION_CACHE_ENABLE_CACHING === "YES")
		out.push("the compilation cache is on, and its store is outside the root");
	const implicitOutside =
		s.SWIFT_ENABLE_EXPLICIT_MODULES !== "YES" &&
		!within(s.MODULE_CACHE_DIR ?? "/", root);
	if (implicitOutside)
		out.push("implicit modules use a module cache outside the root");
	if (s.DEPLOYMENT_LOCATION !== "NO")
		out.push("DSTROOT is a deployment location outside the root");
	return out;
}

function zigAndPackageFindings(t: ToolLocations, root: string): string[] {
	const out: string[] = [];
	if (Object.keys(t.zig).length === 0) out.push("zig env was not read");
	for (const [label, dir] of Object.entries(t.zig))
		if (!within(dir, root))
			out.push(`zig global cache (${label}) is outside the root`);
	if (Object.keys(t.swiftpm).length === 0)
		out.push("the Swift package manager made no link in the root's home");
	for (const [name, target] of Object.entries(t.swiftpm))
		if (!within(target, root))
			out.push(`swiftpm ${name} links outside the root`);
	return out;
}

/** The locations with the root and the per-user folder replaced by labels, for a committed record. */
export function recordableLocations(t: ToolLocations, root: string): Row {
	const strip = (p: string) => p.replace(/^\/private(?=\/(tmp|var)\/)/, "");
	const under = (v: string, dir: string, name: string) =>
		`<${name}>/${relative(strip(dir), strip(v))}`.replace(/\/$/, "");
	// The root's home is labeled on its own: "<root>/home/x" reads as a home path.
	const label = (v: string) => {
		const home = join(root, "home");
		if (within(v, home)) return under(v, home, "root home");
		if (within(v, root)) return under(v, root, "root");
		if (within(v, t.user_cache))
			return under(v, t.user_cache, "per-user cache");
		return "<outside>";
	};
	const s = t.settings;
	const pick = (keys: readonly string[]) =>
		Object.fromEntries(
			keys
				.filter((k) => s[k] !== undefined)
				.map((k) => [k, label(s[k] as string)]),
		);
	const relabel = (o: Record<string, string>) =>
		Object.fromEntries(Object.entries(o).map(([k, v]) => [k, label(v)]));
	return {
		swiftpm_links: relabel(t.swiftpm),
		xcode_root_settings: pick(ROOT_SETTINGS),
		xcode_switches: {
			COMPILATION_CACHE_ENABLE_CACHING:
				s.COMPILATION_CACHE_ENABLE_CACHING ?? null,
			DEPLOYMENT_LOCATION: s.DEPLOYMENT_LOCATION ?? null,
			SWIFT_ENABLE_EXPLICIT_MODULES: s.SWIFT_ENABLE_EXPLICIT_MODULES ?? null,
		},
		xcode_user_cache_settings: pick(USER_CACHE_SETTINGS),
		zig_global_cache: relabel(t.zig),
	};
}

// ---------------------------------------------------------------- host tools

/** Where Homebrew installs the tools a build could find on PATH. */
export const HOMEBREW_BIN = "/opt/homebrew/bin";

/**
 * System tools outside Xcode that the trace build also logs. A build needs
 * /usr/bin on PATH, so these stay reachable; a declared one is checked by digest.
 */
export const TRACED_SYSTEM_TOOLS = [
	"/usr/bin/curl",
	"/usr/bin/git",
	"/usr/bin/make",
	"/usr/bin/perl",
	"/usr/bin/python3",
	"/usr/bin/rsync",
	"/usr/bin/ruby",
] as const;

/** The trace build's record: which host tools the build ran from PATH. */
export const HOST_TOOLS_TRACE = `${BUILD_DIR}/host-tools-trace.json`;

/** A host tool the build runs from PATH, as declared: its PATH name, the file it resolves to, its version line and digest. */
export interface HostTool {
	name: string;
	path: string;
	version: string;
	sha256: string;
}

/** A tool on PATH the trace can wrap: its name and the file it resolves to. */
export interface ToolCandidate {
	name: string;
	real: string;
}

function executableFile(path: string): boolean {
	try {
		const st = statSync(path);
		return st.isFile() && (st.mode & 0o111) !== 0;
	} catch {
		return false;
	}
}

/** Every executable in the Homebrew folder and each traced system tool that exists. */
export function traceCandidates(
	homebrew: string = HOMEBREW_BIN,
	system: readonly string[] = TRACED_SYSTEM_TOOLS,
): ToolCandidate[] {
	const out: ToolCandidate[] = [];
	if (existsSync(homebrew))
		for (const name of readdirSync(homebrew).sort()) {
			const path = join(homebrew, name);
			if (executableFile(path)) out.push({ name, real: realpathSync(path) });
		}
	// Homebrew stood before /usr/bin on PATH, so a name in both resolves to Homebrew's file.
	for (const path of system) {
		const name = path.slice(path.lastIndexOf("/") + 1);
		if (executableFile(path) && !out.some((c) => c.name === name))
			out.push({ name, real: path });
	}
	return out;
}

function wrapper(real: string, log: string | null, name: string): string {
	const line =
		log === null
			? ""
			: `printf '%s\\n' ${JSON.stringify(name)} >> ${JSON.stringify(log)}\n`;
	return `#!/bin/bash\n${line}exec ${JSON.stringify(real)} "$@"\n`;
}

/**
 * The trace folder: one wrapper per candidate that appends its name to the
 * log and runs the real file. It stands where Homebrew stood on PATH, so a
 * system tool's wrapper also comes before /usr/bin. A call by absolute path
 * bypasses it.
 */
export function writeTraceFolder(
	dir: string,
	log: string,
	candidates: ToolCandidate[],
): number {
	mkdirSync(dir, { recursive: true });
	for (const c of candidates)
		writeFileSync(join(dir, c.name), wrapper(c.real, log, c.name), {
			mode: 0o755,
		});
	return candidates.length;
}

/** Names the trace log holds, with call counts. */
export function tracedNames(logText: string): Record<string, number> {
	const out: Record<string, number> = {};
	for (const name of logText.split("\n").filter(Boolean))
		out[name] = (out[name] ?? 0) + 1;
	return Object.fromEntries(
		Object.entries(out).sort(([a], [b]) => a.localeCompare(b)),
	);
}

/** Each declared tool whose file is missing or no longer carries its declared digest. */
export function hostToolFindings(
	declared: HostTool[],
	digestOf: (path: string) => string | null,
): string[] {
	const out: string[] = [];
	for (const t of declared) {
		const found = digestOf(t.path);
		if (found === null) out.push(`host tool ${t.name}: ${t.path} is missing`);
		else if (found !== t.sha256)
			out.push(
				`host tool ${t.name}: ${t.path} no longer has its declared digest`,
			);
	}
	return out;
}

/** The digest of a file, or null when it is not there. */
export function fileDigest(path: string): string | null {
	return existsSync(path) ? sha256(readFileSync(path)) : null;
}

/**
 * The declared-tools folder: one wrapper per declared tool that runs the
 * declared file, after every digest matches. Nothing else from Homebrew is
 * on PATH. Wrappers, not symlinks, keep every symlink of the root inside it.
 */
export function writeToolsFolder(
	dir: string,
	declared: HostTool[],
	digestOf: (path: string) => string | null = fileDigest,
): void {
	const findings = hostToolFindings(declared, digestOf);
	if (findings.length > 0) throw new Error(findings.join("; "));
	mkdirSync(dir, { recursive: true });
	for (const t of declared)
		writeFileSync(join(dir, t.name), wrapper(t.path, null, t.name), {
			mode: 0o755,
		});
}

/** Names that resolve into the Homebrew prefix under a PATH: each one is an undeclared tool the build could run. */
export function reachableFromHomebrew(
	names: string[],
	path: string,
	prefix = "/opt/homebrew",
): string[] {
	const script = 'for n in "$@"; do command -v -- "$n" || true; done';
	const r = spawnSync("/bin/bash", ["-c", script, "probe", ...names], {
		encoding: "utf8",
		env: { NODE_ENV: "production", PATH: path },
	});
	if (r.status !== 0) throw new Error(`the PATH probe exited ${r.status}`);
	return r.stdout.split("\n").filter((l) => l.startsWith(`${prefix}/`));
}
