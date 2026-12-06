// The official libghostty-vt distribution (`_docs/16-rebuild.md` → Official
// distribution): verify a folder that holds one release's files exactly as
// upstream publishes them, and read the facts the rebuild pins from it.
//
// Every check fails closed and throws with its reason: a missing signature
// tool, a missing or extra file, a SHA256SUMS that is not the pinned one or
// that the pinned key did not sign, a file whose digest or signature does not
// match, a source tarball that is the archive GitHub generates for a tag, a
// version anywhere that differs from the pin, a dependency tarball that does
// not hold exactly the packages the source lists, and an XCFramework slice
// whose architectures differ from its Info.plist.
//
// Archives are untrusted data: tarballs are only listed and read member by
// member to standard output, and the XCFramework is unzipped into a fresh
// folder after its listing is checked; nothing from them is run.

import {
	lstatSync,
	readdirSync,
	readFileSync,
	realpathSync,
	statSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { type Row, sha256 } from "../../lib/rebuild-data";
import { freshDir, mustRun, REPO_ROOT, run } from "./host";

export const OFFICIAL_RECORD = "rebuild/artifact/official-distribution.json";
export const OFD_ROWS = "rebuild/rows/official-distribution.jsonl";
export const OWNER_DOC = "_docs/16-rebuild.md";

/** The key upstream signs every libghostty-vt and Ghostty release with. */
export const UPSTREAM_PUBLIC_KEY =
	"RWQlAjJC23149WL2sEpT/l0QKy7hMIFhYdQOFy0Z7z7PbneUgvlsnYcV";

/**
 * Independent official pages that publish the key. `10-official-artifact.ts`
 * fetches each and requires the key in it. `{v}` is the pinned version.
 */
export const KEY_SOURCES = [
	"https://lib.ghostty.org/vt/{v}/installing.html",
	"https://raw.githubusercontent.com/ghostty-org/ghostty/vt-{v}/PACKAGING-LIBGHOSTTY.md",
	"https://ghostty.org/docs/install/build",
] as const;

export interface ReleasePin {
	version: string;
	release_dir: string;
	sha256sums_sha256: string;
	artifacts: { name: string; sha256: string }[];
	public_key: string;
}

/** The pin in `rebuild/reference.json`, with the key it must name. */
export function releasePin(root: string = REPO_ROOT): ReleasePin {
	const record = JSON.parse(
		readFileSync(join(root, "rebuild/reference.json"), "utf8"),
	) as {
		libghostty_vt: Omit<ReleasePin, "public_key"> & {
			signature: { public_key: string };
		};
	};
	const vt = record.libghostty_vt;
	if (vt.signature.public_key !== UPSTREAM_PUBLIC_KEY) {
		throw new Error(
			"rebuild/reference.json names a different minisign key than the pinned upstream key",
		);
	}
	return {
		version: vt.version,
		release_dir: vt.release_dir,
		sha256sums_sha256: vt.sha256sums_sha256,
		artifacts: vt.artifacts,
		public_key: UPSTREAM_PUBLIC_KEY,
	};
}

interface RoleSpec {
	role: string;
	name: (v: string) => string;
	used_by_yen: boolean;
}

/** Every file upstream publishes per release ("Release Files" on installing.html). */
export const ROLES: RoleSpec[] = [
	{
		role: "source-tarball",
		name: (v) => `libghostty-vt-${v}.tar.gz`,
		used_by_yen: true,
	},
	{
		role: "dependency-tarball",
		name: (v) => `libghostty-vt-${v}-deps.tar.gz`,
		used_by_yen: true,
	},
	{
		role: "docs",
		name: (v) => `libghostty-vt-${v}-docs.zip`,
		used_by_yen: true,
	},
	{
		role: "xcframework",
		name: (v) => `ghostty-vt-${v}.xcframework.zip`,
		used_by_yen: true,
	},
	{ role: "wasm", name: (v) => `ghostty-vt-${v}.wasm`, used_by_yen: false },
	{
		role: "wasm",
		name: (v) => `ghostty-vt-${v}-small.wasm`,
		used_by_yen: false,
	},
	{
		role: "windows-library",
		name: (v) => `ghostty-vt-${v}-x86_64-windows-gnu.zip`,
		used_by_yen: false,
	},
	{
		role: "windows-library",
		name: (v) => `ghostty-vt-${v}-aarch64-windows-gnu.zip`,
		used_by_yen: false,
	},
];

function roleOf(name: string, version: string): RoleSpec {
	const spec = ROLES.find((r) => r.name(version) === name);
	if (!spec) {
		throw new Error(
			`${name} is not a release file of version ${version}: version mismatch or unknown file`,
		);
	}
	return spec;
}

/** The work folder must exist, be empty, and sit outside the repository and the home folder. */
export function checkEmptyWork(work: string | undefined): string {
	if (!work) throw new Error("--work <empty scratch directory> is required");
	const real = realpathSync(work);
	for (const [label, base] of [
		["repository", REPO_ROOT],
		["home folder", realpathSync(homedir())],
	] as const) {
		if (!relative(base, real).startsWith("..")) {
			throw new Error(`--work must be outside the ${label}`);
		}
	}
	if (readdirSync(real).length > 0) throw new Error("--work must be empty");
	return real;
}

/** `minisign -v`, or a throw that names the missing tool. */
export function requireMinisign(tool: string): string {
	let result: ReturnType<typeof run>;
	try {
		result = run(tool, ["-v"]);
	} catch {
		throw new Error(`minisign is not installed (${tool} cannot run)`);
	}
	if (result.status !== 0) {
		throw new Error(`minisign is not installed (${tool} -v failed)`);
	}
	return (result.stdout || result.stderr).trim();
}

/** Verify `<file>.minisig` with the pinned key; return its trusted comment. */
export function minisignVerify(
	tool: string,
	key: string,
	file: string,
): string {
	const result = run(tool, [
		"-V",
		"-x",
		`${file}.minisig`,
		"-P",
		key,
		"-m",
		file,
	]);
	const name = file.split("/").pop();
	if (result.status !== 0) {
		throw new Error(
			`${name}: signature does not verify with the pinned key: ${(result.stderr || result.stdout).trim()}`,
		);
	}
	const trusted = /Trusted comment: (.+)/.exec(result.stdout + result.stderr);
	return trusted?.[1]?.trim() ?? "";
}

/** The release folder must hold exactly SHA256SUMS, each pinned file and their signatures. */
export function checkFolder(dir: string, names: string[]): void {
	const expected = new Set(
		["SHA256SUMS", ...names].flatMap((n) => [n, `${n}.minisig`]),
	);
	const actual = new Set(readdirSync(dir));
	const missing = [...expected].filter((n) => !actual.has(n)).sort();
	const extra = [...actual].filter((n) => !expected.has(n)).sort();
	if (missing.length > 0)
		throw new Error(`missing file: ${missing.join(", ")}`);
	if (extra.length > 0) throw new Error(`extra file: ${extra.join(", ")}`);
	for (const name of actual) {
		if (!lstatSync(join(dir, name)).isFile()) {
			throw new Error(`${name} is not a regular file`);
		}
	}
}

/** `SHA256SUMS` as name → digest; a malformed or repeated line fails. */
export function parseSums(text: string): Map<string, string> {
	const out = new Map<string, string>();
	for (const line of text.split("\n").filter((l) => l.length > 0)) {
		const m = /^([0-9a-f]{64}) {2}([A-Za-z0-9._+-]+)$/.exec(line);
		if (!m) throw new Error(`SHA256SUMS: malformed line: ${line}`);
		if (out.has(m[2] as string)) {
			throw new Error(`SHA256SUMS lists ${m[2]} twice`);
		}
		out.set(m[2] as string, m[1] as string);
	}
	return out;
}

function checkSumsAgainstPin(sums: Map<string, string>, pin: ReleasePin): void {
	const pinned = new Map(pin.artifacts.map((a) => [a.name, a.sha256]));
	for (const name of sums.keys()) {
		if (!pinned.has(name)) throw new Error(`extra file in SHA256SUMS: ${name}`);
	}
	for (const [name, digest] of pinned) {
		if (!sums.has(name)) throw new Error(`missing file in SHA256SUMS: ${name}`);
		if (sums.get(name) !== digest) {
			throw new Error(`SHA256SUMS line for ${name} differs from the pin`);
		}
	}
}

/** Archive member names must stay inside the archive. */
function checkMemberNames(archive: string, names: string[]): void {
	if (names.length === 0) throw new Error(`${archive}: empty archive`);
	for (const name of names) {
		if (name.startsWith("/") || name.split("/").includes("..")) {
			throw new Error(`${archive}: unsafe member ${name}`);
		}
	}
}

export function tarMembers(path: string): string[] {
	const names = mustRun("tar", ["-tzf", path])
		.split("\n")
		.filter((l) => l.length > 0);
	checkMemberNames(path.split("/").pop() ?? path, names);
	return names;
}

function tarRead(path: string, member: string): string {
	return mustRun("tar", ["-xzOf", path, member]);
}

export function zipMembers(path: string): string[] {
	const names = mustRun("zipinfo", ["-1", path])
		.split("\n")
		.filter((l) => l.length > 0);
	checkMemberNames(path.split("/").pop() ?? path, names);
	return names;
}

function zipRead(path: string, member: string): string {
	return mustRun("unzip", ["-p", path, member]);
}

function requireVersion(where: string, found: string, pin: string): void {
	if (found !== pin) {
		throw new Error(`${where} ${found} differs from the pinned version ${pin}`);
	}
}

/** The release tarball: one top folder `libghostty-vt-<v>` holding `LIB_VERSION`. */
export function sourceTarballFacts(path: string, version: string): Row {
	const name = path.split("/").pop() as string;
	const top = `libghostty-vt-${version}`;
	const members = tarMembers(path);
	const outside = members.filter(
		(m) => m !== `${top}/` && !m.startsWith(`${top}/`),
	);
	if (outside.length > 0 || !members.includes(`${top}/LIB_VERSION`)) {
		throw new Error(
			`${name} is the GitHub-generated tag archive or a checkout, not the release tarball: it lacks ${top}/LIB_VERSION or holds files outside ${top}/`,
		);
	}
	requireVersion(
		`${name} LIB_VERSION`,
		tarRead(path, `${top}/LIB_VERSION`).trim(),
		version,
	);
	return {
		lib_version: version,
		members: members.length,
		top_dir: top,
	};
}

const ZON_DEP = /\.url\s*=\s*"([^"]+)"\s*,\s*\.hash\s*=\s*"([^"]+)"/g;

/** URL → Zig package hash from every `build.zig.zon` of the source tarball. */
function zonHashes(path: string, members: string[]): Map<string, Set<string>> {
	const out = new Map<string, Set<string>>();
	for (const zon of members.filter((m) => m.endsWith("/build.zig.zon"))) {
		for (const m of tarRead(path, zon).matchAll(ZON_DEP)) {
			const set = out.get(m[1] as string) ?? new Set<string>();
			set.add(m[2] as string);
			out.set(m[1] as string, set);
		}
	}
	return out;
}

/**
 * The dependency tarball must hold exactly the packages the source tarball's
 * `deps/libghostty-vt.txt` lists, each under the hash its `build.zig.zon`
 * pins, so the library rebuilds with no network.
 */
export function dependencyFacts(
	sourcePath: string,
	depsPath: string,
	version: string,
): Row {
	const top = `libghostty-vt-${version}`;
	const listFile = `${top}/deps/libghostty-vt.txt`;
	const sourceMembers = tarMembers(sourcePath);
	if (!sourceMembers.includes(listFile)) {
		throw new Error(`source tarball lacks ${listFile}`);
	}
	const urls = tarRead(sourcePath, listFile)
		.split("\n")
		.map((l) => l.trim())
		.filter((l) => l.length > 0 && !l.startsWith("#"));
	if (urls.length === 0) throw new Error(`${listFile} lists no package`);
	const hashes = zonHashes(sourcePath, sourceMembers);
	const packages = urls.map((url) => {
		const found = [...(hashes.get(url) ?? [])];
		if (found.length !== 1) {
			throw new Error(`${url}: ${found.length} build.zig.zon hashes, need 1`);
		}
		return { hash: found[0] as string, url };
	});
	const depsTop = `${top}-deps`;
	const depsMembers = tarMembers(depsPath);
	const dirs = new Set<string>();
	for (const member of depsMembers) {
		const parts = member.split("/");
		if (parts[0] !== depsTop) {
			throw new Error(`dependency tarball holds ${member} outside ${depsTop}/`);
		}
		if (parts[1]) dirs.add(parts[1]);
	}
	const want = new Set(packages.map((p) => p.hash));
	const missing = [...want].filter((h) => !dirs.has(h)).sort();
	const extra = [...dirs].filter((h) => !want.has(h)).sort();
	if (missing.length > 0 || extra.length > 0) {
		throw new Error(
			`dependency tarball packages differ from ${listFile}: missing ${missing.join(", ") || "none"}, extra ${extra.join(", ") || "none"}`,
		);
	}
	return {
		list_file: `deps/libghostty-vt.txt`,
		members: depsMembers.length,
		packages: packages.sort((a, b) => a.hash.localeCompare(b.hash)),
		top_dir: depsTop,
	};
}

const LICENSE_FILE = /(^|\/)(LICEN[CS]E|COPYING|NOTICE)[^/]*$/i;
const LICENSE_KINDS: [string, RegExp][] = [
	["Apache-2.0", /Apache License[\s\S]{0,40}Version 2\.0/],
	[
		"BSD-3-Clause",
		/Redistribution and use in source and binary forms[\s\S]*Neither the name/,
	],
	["MIT", /Permission is hereby granted, free of charge|\bMIT licen[cs]e\b/i],
];

export function licenseKinds(text: string): string[] {
	// The Unicode license reuses the MIT grant sentence, so it is matched alone.
	if (/UNICODE LICENSE V3/.test(text)) return ["Unicode-3.0"];
	const kinds = LICENSE_KINDS.filter(([, re]) => re.test(text)).map(([k]) => k);
	return kinds.length > 0 ? kinds : ["unclassified"];
}

/** Every license file inside each archive of the release, with its digest and kinds. */
export function licenseFacts(dir: string, names: string[]): Row[] {
	const out: Row[] = [];
	for (const archive of names) {
		const path = join(dir, archive);
		const isTar = archive.endsWith(".tar.gz");
		if (!isTar && !archive.endsWith(".zip")) continue;
		const members = isTar ? tarMembers(path) : zipMembers(path);
		for (const member of members.filter((m) => LICENSE_FILE.test(m))) {
			const text = isTar ? tarRead(path, member) : zipRead(path, member);
			out.push({
				archive,
				first_line:
					text
						.split("\n")
						.find((l) => l.trim().length > 0)
						?.trim() ?? "",
				kinds: licenseKinds(text),
				path: member,
				sha256: sha256(text),
			});
		}
	}
	return out;
}

interface XcLibrary {
	LibraryIdentifier: string;
	BinaryPath?: string;
	LibraryPath: string;
	HeadersPath?: string;
	SupportedPlatform: string;
	SupportedPlatformVariant?: string;
	SupportedArchitectures: string[];
}

function sorted(list: string[]): string[] {
	return [...list].sort();
}

/** Unzip the XCFramework into a fresh folder; no member may be a link. */
export function unzipXcframework(zip: string, scratch: string): string {
	zipMembers(zip);
	const dir = freshDir(scratch, "ofd-xcframework");
	mustRun("unzip", ["-q", zip, "-d", dir]);
	const walk = (rel: string): void => {
		for (const name of readdirSync(join(dir, rel))) {
			const child = rel ? `${rel}/${name}` : name;
			const stat = lstatSync(join(dir, child));
			if (stat.isSymbolicLink())
				throw new Error(`XCFramework holds a link: ${child}`);
			if (stat.isDirectory()) walk(child);
		}
	};
	walk("");
	return join(dir, "ghostty-vt.xcframework");
}

/** The `GHOSTTY_VT_VERSION` string a header folder defines. */
export function headerVersion(headers: string): string {
	const text = readFileSync(join(headers, "ghostty/vt/version.h"), "utf8");
	const m = /#define\s+GHOSTTY_VT_VERSION\s+"([^"]*)"/.exec(text);
	if (!m) throw new Error("ghostty/vt/version.h defines no GHOSTTY_VT_VERSION");
	return m[1] as string;
}

/** Each library slice: its platform and the architectures `lipo` reads, which must equal Info.plist's. */
export function xcframeworkFacts(xc: string, version: string): Row {
	const plist = JSON.parse(
		mustRun("plutil", ["-convert", "json", "-o", "-", join(xc, "Info.plist")]),
	) as { AvailableLibraries: XcLibrary[]; XCFrameworkFormatVersion: string };
	if (plist.AvailableLibraries.length === 0) {
		throw new Error("XCFramework Info.plist lists no library");
	}
	const libraries = plist.AvailableLibraries.map((lib) => {
		const binary = `${lib.LibraryIdentifier}/${lib.BinaryPath ?? lib.LibraryPath}`;
		const path = join(xc, binary);
		const lipo = sorted(mustRun("lipo", ["-archs", path]).trim().split(/\s+/));
		const declared = sorted(lib.SupportedArchitectures);
		if (lipo.join(" ") !== declared.join(" ")) {
			throw new Error(
				`${binary}: lipo reads ${lipo.join(" ")}, Info.plist declares ${declared.join(" ")}`,
			);
		}
		const headers = join(
			xc,
			lib.LibraryIdentifier,
			lib.HeadersPath ?? "Headers",
		);
		requireVersion(
			`${lib.LibraryIdentifier} header GHOSTTY_VT_VERSION`,
			headerVersion(headers),
			version,
		);
		return {
			archs: lipo,
			binary,
			bytes: statSync(path).size,
			identifier: lib.LibraryIdentifier,
			platform: lib.SupportedPlatform,
			sha256: sha256(readFileSync(path)),
			variant: lib.SupportedPlatformVariant ?? null,
		};
	});
	return {
		format_version: plist.XCFrameworkFormatVersion,
		libraries: libraries.sort((a, b) =>
			a.identifier.localeCompare(b.identifier),
		),
	};
}

export interface VerifyOptions {
	minisign: string;
	scratch: string;
}

/** The file facts of one verified release folder. */
function fileFacts(
	dir: string,
	pin: ReleasePin,
	sums: Map<string, string>,
	tool: string,
): Row[] {
	return pin.artifacts.map(({ name }) => {
		const spec = roleOf(name, pin.version);
		const data = readFileSync(join(dir, name));
		const digest = sha256(data);
		if (digest !== sums.get(name)) {
			throw new Error(`${name}: sha256 ${digest} does not match SHA256SUMS`);
		}
		return {
			bytes: data.length,
			name,
			role: spec.role,
			sha256: digest,
			signature: "verified",
			trusted_comment: minisignVerify(tool, pin.public_key, join(dir, name)),
			used_by_yen: spec.used_by_yen,
		};
	});
}

function nameOfRole(pin: ReleasePin, role: string): string {
	const spec = ROLES.find((r) => r.role === role);
	if (!spec) throw new Error(`no role ${role}`);
	return spec.name(pin.version);
}

/**
 * Verify one release folder against the pin and return its facts. Throws
 * with the reason on the first failure.
 */
export function verifyRelease(
	dir: string,
	pin: ReleasePin,
	options: VerifyOptions,
): { facts: Row; xcframework: string } {
	requireMinisign(options.minisign);
	const names = pin.artifacts.map((a) => a.name);
	for (const name of names) roleOf(name, pin.version);
	checkFolder(dir, names);
	const sumsBytes = readFileSync(join(dir, "SHA256SUMS"));
	if (sha256(sumsBytes) !== pin.sha256sums_sha256) {
		throw new Error("SHA256SUMS does not match the pinned digest");
	}
	const sumsComment = minisignVerify(
		options.minisign,
		pin.public_key,
		join(dir, "SHA256SUMS"),
	);
	const sums = parseSums(sumsBytes.toString("utf8"));
	checkSumsAgainstPin(sums, pin);
	const files = fileFacts(dir, pin, sums, options.minisign);
	const source = join(dir, nameOfRole(pin, "source-tarball"));
	const xc = unzipXcframework(
		join(dir, nameOfRole(pin, "xcframework")),
		options.scratch,
	);
	const sourceTarball = sourceTarballFacts(source, pin.version);
	const facts: Row = {
		dependency_tarball: dependencyFacts(
			source,
			join(dir, nameOfRole(pin, "dependency-tarball")),
			pin.version,
		),
		files: files.sort((a, b) => String(a.name).localeCompare(String(b.name))),
		licenses: licenseFacts(dir, names),
		sha256sums: {
			sha256: sha256(sumsBytes),
			signature: "verified",
			trusted_comment: sumsComment,
		},
		source_tarball: sourceTarball,
		version: pin.version,
		xcframework: xcframeworkFacts(xc, pin.version),
	};
	return { facts, xcframework: xc };
}
