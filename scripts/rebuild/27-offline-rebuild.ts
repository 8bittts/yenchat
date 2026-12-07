// Rebuild libghostty-vt from the two verified release tarballs with the
// network denied to the build (`_docs/16-rebuild.md` → Clean-root builds and
// maps), and compare the result with the official XCFramework's macOS slice.
//
// The release folder must hold SHA256SUMS, the source tarball, the dependency
// tarball and the XCFramework zip with their signatures; each signature is
// checked with minisign and each file against the digest rebuild/reference.json
// pins. The build runs as upstream's PACKAGING-LIBGHOSTTY.md describes (an
// empty global cache, --system <deps>) under sandbox-exec with a deny-network
// profile, from an empty environment with the root's own HOME and TMPDIR.
// Two controls prove the denial: curl and `zig fetch` of a package URL fail
// inside the same profile.
//
// Usage: bun scripts/rebuild/27-offline-rebuild.ts --root <empty dir> --release <dir> [--check]
// Prints RAN|offline-rebuild|zig=<v> public_symbols_equal=1 header=<v> library=<v> ..., or FAIL and exit 1.

import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { canonicalJson, type Row, sha256 } from "../lib/rebuild-data";
import { unregisterUnder } from "./lib/app-registration";
import { BUILD_DIR, digestTree, rootLocationFindings } from "./lib/build-root";
import { fileSha } from "./lib/build-steps";
import { type Unregister, unregisterAfter } from "./lib/build-unregister";
import { headerLibraryVersion } from "./lib/build-version";
import { writeOrCheck } from "./lib/exit-data";
import { argValue, mustRun, REPO_ROOT } from "./lib/host";
import {
	minisignVerify,
	type ReleasePin,
	releasePin,
	requireMinisign,
} from "./lib/official-release";

export const OFFLINE_RECORD = `${BUILD_DIR}/offline-rebuild.json`;

/** The sandbox profile: everything a build needs except the network. */
export const DENY_NETWORK = "(version 1)\n(allow default)\n(deny network*)\n";

const MACOS_SLICE = "macos-arm64_x86_64";

interface Names {
	source: string;
	deps: string;
	xcframework: string;
}

function namesFor(version: string): Names {
	return {
		source: `libghostty-vt-${version}.tar.gz`,
		deps: `libghostty-vt-${version}-deps.tar.gz`,
		xcframework: `ghostty-vt-${version}.xcframework.zip`,
	};
}

/** Each input's signature and its pinned digest; returns the verified digests. */
function verifyInputs(
	release: string,
	pin: ReleasePin,
	names: Names,
): Record<string, string> {
	requireMinisign("minisign");
	const sumsSha = fileSha(join(release, "SHA256SUMS"));
	if (sumsSha !== pin.sha256sums_sha256)
		throw new Error("SHA256SUMS does not carry its pinned digest");
	minisignVerify("minisign", pin.public_key, join(release, "SHA256SUMS"));
	const out: Record<string, string> = {};
	for (const name of Object.values(names)) {
		const path = join(release, name);
		const pinned = pin.artifacts.find((a) => a.name === name)?.sha256;
		const actual = fileSha(path);
		if (!pinned || actual !== pinned)
			throw new Error(`${name} does not carry its pinned digest`);
		minisignVerify("minisign", pin.public_key, path);
		out[name] = actual;
	}
	return out;
}

/** `major.minor` must match exactly and the patch must be at least the minimum. */
export function zigSatisfies(found: string, minimum: string): boolean {
	const f = found.split(".").map(Number);
	const m = minimum.split(".").map(Number);
	if (f.length < 3 || m.length < 3 || [...f, ...m].some(Number.isNaN))
		return false;
	return f[0] === m[0] && f[1] === m[1] && (f[2] ?? 0) >= (m[2] ?? 0);
}

function sandboxed(
	profile: string,
	env: NodeJS.ProcessEnv,
	cwd: string,
	cmd: string[],
): { status: number | null; text: string } {
	const r = spawnSync("/usr/bin/sandbox-exec", ["-f", profile, ...cmd], {
		cwd,
		env,
		encoding: "utf8",
		maxBuffer: 256 * 1024 * 1024,
	});
	if (r.error) throw r.error;
	return { status: r.status, text: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

/** The controls: a fetch inside the profile fails, and the same fetch outside it is answered. */
function denialControls(
	profile: string,
	env: NodeJS.ProcessEnv,
	root: string,
	url: string,
): Row {
	const curl = sandboxed(profile, env, root, [
		"/usr/bin/curl",
		"-fsS",
		"-o",
		"/dev/null",
		url,
	]);
	const zig = sandboxed(profile, env, root, ["zig", "fetch", url]);
	if (curl.status === 0 || zig.status === 0)
		throw new Error(
			"a fetch succeeded inside the deny-network profile, so the build could reach the network",
		);
	const outside = spawnSync(
		"/usr/bin/curl",
		["-sS", "-o", "/dev/null", "-I", "-w", "%{http_code}", url],
		{
			encoding: "utf8",
			env: { NODE_ENV: "production", PATH: "/usr/bin:/bin" },
		},
	);
	return {
		curl_inside: { exit: curl.status, reason: firstLine(curl.text) },
		url,
		zig_fetch_inside: { exit: zig.status, reason: firstLine(zig.text) },
		curl_outside_http_status:
			outside.status === 0 ? (outside.stdout ?? "").trim() : "no answer",
	};
}

function firstLine(text: string): string {
	return (
		text
			.split("\n")
			.map((l) => l.trim())
			.find((l) => l.length > 0) ?? ""
	)
		.replace(/\/\S+/g, "<path>")
		.slice(0, 160);
}

/** Exported symbols defined in one arch of an archive, from nm. */
function exported(archive: string, arch: string): string[] {
	const text = mustRun("nm", ["-gU", "-arch", arch, archive]);
	const names = new Set<string>();
	for (const line of text.split("\n")) {
		const [, kind, name] = line.trim().split(/\s+/);
		if (name && kind && /^[TDSB]$/.test(kind)) names.add(name);
	}
	return [...names].sort();
}

function symbolComparison(rebuilt: string, official: string): Row {
	const out: Row = {};
	const archs = mustRun("lipo", ["-archs", rebuilt]).trim().split(" ").sort();
	const officialArchs = mustRun("lipo", ["-archs", official])
		.trim()
		.split(" ")
		.sort();
	if (archs.join() !== officialArchs.join())
		throw new Error(
			`the rebuilt slice holds ${archs}, the official ${officialArchs}`,
		);
	for (const arch of archs) {
		const a = exported(rebuilt, arch);
		const b = exported(official, arch);
		const pub = (l: string[]) => l.filter((s) => s.startsWith("_ghostty_"));
		out[arch] = {
			public_rebuilt: pub(a).length,
			public_official: pub(b).length,
			public_equal: pub(a).join("\n") === pub(b).join("\n"),
			only_official: b.filter((s) => !a.includes(s)),
			only_rebuilt: a.filter((s) => !b.includes(s)),
		};
	}
	return { archs, by_arch: out };
}

/** The version check passes on the rebuilt slice and fails on a header of another version. */
function versionChecks(scratch: string, slice: string): Row {
	const headers = join(slice, "Headers");
	const library = join(slice, "libghostty-vt.a");
	const good = headerLibraryVersion(scratch, headers, library);
	if (good.finding) throw new Error(good.finding);
	const other = join(scratch, "other-version-headers");
	mustRun("/bin/cp", ["-R", headers, other]);
	const versionH = join(other, "ghostty/vt/version.h");
	const text = readFileSync(versionH, "utf8");
	const changed = text.replace(
		/#define GHOSTTY_VT_VERSION "[^"]+"/,
		'#define GHOSTTY_VT_VERSION "1.0.1"',
	);
	if (changed === text) throw new Error("version.h has no GHOSTTY_VT_VERSION");
	writeFileSync(versionH, changed);
	const bad = headerLibraryVersion(scratch, other, library);
	if (!bad.finding)
		throw new Error(
			"the version check passed a header from another version (control failed)",
		);
	return {
		header_version: good.header_version,
		library_version: good.library_version,
		other_version_control: {
			header_version: bad.header_version,
			finding: bad.finding,
		},
	};
}

function build(
	root: string,
	profile: string,
	env: NodeJS.ProcessEnv,
	version: string,
): string {
	const src = join(root, `libghostty-vt-${version}`);
	const prefix = join(root, "out");
	const r = sandboxed(profile, env, src, [
		"zig",
		"build",
		"--prefix",
		prefix,
		"--system",
		join(root, `libghostty-vt-${version}-deps`),
		"-Doptimize=ReleaseFast",
		"-Dcpu=baseline",
		"-Demit-xcframework=true",
	]);
	writeFileSync(join(root, "build.log"), `${r.text}\nexit=${r.status}\n`);
	if (r.status !== 0)
		throw new Error(`zig build exited ${r.status}; see build.log`);
	const slice = join(prefix, "lib/ghostty-vt.xcframework", MACOS_SLICE);
	if (!existsSync(join(slice, "libghostty-vt.a")))
		throw new Error("the build made no macOS XCFramework slice");
	return slice;
}

/** Build in the root; its LaunchServices records go on every exit path (lib/build-unregister.ts). */
export function buildOffline(
	root: string,
	profile: string,
	env: NodeJS.ProcessEnv,
	version: string,
	steps: () => string = () => build(root, profile, env, version),
	unregister: Unregister = unregisterUnder,
): { value: string; field: string } {
	return unregisterAfter(root, steps, unregister);
}

function emptyEnv(root: string, zig: string): NodeJS.ProcessEnv {
	for (const d of ["home", "tmp", "zig-global-cache"])
		mkdirSync(join(root, d), { recursive: true });
	return {
		NODE_ENV: "production",
		HOME: join(root, "home"),
		CFFIXED_USER_HOME: join(root, "home"),
		TMPDIR: `${join(root, "tmp")}/`,
		PATH: [zig, "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
		ZIG_GLOBAL_CACHE_DIR: join(root, "zig-global-cache"),
	};
}

function main(): void {
	const check = process.argv.includes("--check");
	const rootArg = argValue("--root");
	const releaseArg = argValue("--release");
	if (!rootArg || !releaseArg)
		throw new Error("--root <empty dir> and --release <dir> are required");
	const where = rootLocationFindings(rootArg, [
		{ label: "the worktree", path: REPO_ROOT },
		{ label: "the home folder", path: homedir() },
	]);
	if (where.length > 0) throw new Error(where.join("; "));
	mkdirSync(rootArg, { recursive: true });
	const root = realpathSync(rootArg);
	const release = realpathSync(releaseArg);
	const pin = releasePin();
	const names = namesFor(pin.version);
	const digests = verifyInputs(release, pin, names);
	for (const n of [names.source, names.deps])
		mustRun("tar", ["-xzf", join(release, n), "-C", root]);
	const src = join(root, `libghostty-vt-${pin.version}`);
	const zon = readFileSync(join(src, "build.zig.zon"), "utf8");
	const minimum = /\.minimum_zig_version\s*=\s*"([^"]+)"/.exec(zon)?.[1] ?? "";
	const zigExe = mustRun("/bin/sh", ["-c", "command -v zig"]).trim();
	const zig = mustRun(zigExe, ["version"]).trim();
	if (!zigSatisfies(zig, minimum))
		throw new Error(
			`the release needs Zig ${minimum} (same major and minor); zig on PATH is ${zig}`,
		);
	const profile = join(root, "deny-network.sb");
	writeFileSync(profile, DENY_NETWORK);
	const env = emptyEnv(root, zigExe.replace(/\/zig$/, ""));
	const depsList = readFileSync(join(src, "deps/libghostty-vt.txt"), "utf8")
		.split("\n")
		.filter((l) => l.startsWith("https://"));
	const controls = denialControls(profile, env, root, depsList[0] ?? "");
	const { value: slice, field: unregistered } = buildOffline(
		root,
		profile,
		env,
		pin.version,
	);
	const officialDir = join(root, "official");
	mkdirSync(officialDir);
	mustRun("unzip", ["-q", join(release, names.xcframework), "-d", officialDir]);
	const officialSlice = join(
		officialDir,
		"ghostty-vt.xcframework",
		MACOS_SLICE,
	);
	const headersEqual =
		canonicalJson(digestTree(join(slice, "Headers"))) ===
		canonicalJson(digestTree(join(officialSlice, "Headers")));
	const symbols = symbolComparison(
		join(slice, "libghostty-vt.a"),
		join(officialSlice, "libghostty-vt.a"),
	);
	const byArch = symbols.by_arch as Record<string, { public_equal: boolean }>;
	const publicEqual = Object.values(byArch).every((a) => a.public_equal);
	const rebuiltSha = fileSha(join(slice, "libghostty-vt.a"));
	const officialSha = fileSha(join(officialSlice, "libghostty-vt.a"));
	const version = versionChecks(root, slice);
	const record: Row = {
		build: {
			command:
				"zig build --prefix <root>/out --system <root>/libghostty-vt-<version>-deps -Doptimize=ReleaseFast -Dcpu=baseline -Demit-xcframework=true",
			cwd: "<root>/libghostty-vt-<version>",
			env_names: Object.keys(env).sort(),
			sandbox_profile: DENY_NETWORK,
			zig,
			zig_minimum: minimum,
		},
		comparison: {
			byte_identical: rebuiltSha === officialSha,
			headers_equal: headersEqual,
			official_sha256: officialSha,
			// The rebuilt digest is left out: five rebuilds gave five digests,
			// both at one root path and at another, so --check compares only what repeats.
			slice: MACOS_SLICE,
			symbols,
		},
		evidence: "executed",
		inputs: Object.entries(digests)
			.map(([name, digest]) => ({ name, sha256: digest }))
			.sort((a, b) => a.name.localeCompare(b.name)),
		network_denial: controls,
		status: publicEqual && headersEqual ? "rebuilt" : "differs",
		version: pin.version,
		version_check: version,
	};
	const text = canonicalJson(record);
	const stale = writeOrCheck(REPO_ROOT, [[OFFLINE_RECORD, text]], check);
	if (check && stale > 0) throw new Error(`stale=${stale}`);
	if (record.status !== "rebuilt")
		throw new Error(
			"the rebuilt slice's public symbols or headers differ from the official slice",
		);
	console.log(
		`RAN|offline-rebuild|rebuilt_sha256=${rebuiltSha.slice(0, 12)} zig=${zig} public_symbols_equal=1 headers_equal=1 byte_identical=${rebuiltSha === officialSha ? 1 : 0} header=${version.header_version} library=${version.library_version} other_version_control=fails ${unregistered} sha256=${sha256(text).slice(0, 12)} ${check ? "stale=0" : `written=${stale}`}`,
	);
}

if (import.meta.main) {
	try {
		main();
	} catch (error) {
		console.error(`FAIL|offline-rebuild|${(error as Error).message}`);
		process.exit(1);
	}
}
