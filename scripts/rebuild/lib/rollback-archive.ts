// The rollback archive's data (`_docs/16-rebuild.md` → Rollback archive): what
// the archive of the reference release must hold, by the pin each item is
// accepted by, what it only names and why, and the two checks: the committed
// manifest against the repository's pins, and an archive folder against the
// manifest.

import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, sha256 } from "../../lib/rebuild-data";
import {
	ARCHIVE_NAMES,
	BUILD_DIR,
	type DeclaredInputs,
	type HostTool,
} from "./build-root";

export const ROLLBACK_DIR = `${BUILD_DIR}/rollback`;
export const ARCHIVE_RECORD = `${ROLLBACK_DIR}/archive.json`;

/** The copy of the manifest an archive carries, so a detached archive describes itself. */
export const ARCHIVE_MANIFEST = "MANIFEST.json";

export type HeldRole =
	| DeclaredInputs["files"][number]["role"]
	| "app-source"
	| "zig-package"
	| "swift-repository"
	| "swift-artifact"
	| "zig-toolchain"
	| "release-dmg";

/**
 * How an item is accepted: by a SHA-256 the repository pins, by the git commit
 * the packed repository must hold, by the hash Zig computes from the package's
 * content, by the checksum the pinned Swift package declares, or, for the Zig
 * toolchain, by the version it reports, because the repository pins no digest.
 */
export interface Pin {
	kind: "sha256" | "git-commit" | "zig-hash" | "swift-checksum" | "version";
	value: string;
}

/** An item the archive must hold, before its bytes are known. */
export interface ExpectedItem {
	path: string;
	role: HeldRole;
	pin: Pin;
}

export interface HeldFile extends ExpectedItem {
	bytes: number;
	sha256: string;
	executable: boolean;
}

/** An input the archive names and does not hold. */
export interface NamedInput {
	name: string;
	version: string;
	/** The digest the build checks before it runs the tool, when there is one. */
	sha256: string | null;
	why: string;
}

export interface ArchiveManifest {
	schema: 1;
	release: string;
	app_commit: string;
	files: HeldFile[];
	named: NamedInput[];
}

/** The repository's pins an archive is derived from. */
export interface ArchivePins {
	declared: DeclaredInputs;
	release: { version: string; sha256: string; url: string };
	sparkle: { revision: string; version: string; checksum: string };
	/** Every Zig package of the engine and zmx, by hash. */
	zigPackages: string[];
	toolchain: {
		macos: string;
		xcode: string;
		sdk: string;
		bun: string;
	};
}

export const PATHS = {
	source: "app/source.tar",
	record: "app/version.json",
	key: "app/SUPublicEDKey",
	engine: `sources/${ARCHIVE_NAMES.engine}`,
	zmx: `sources/${ARCHIVE_NAMES.zmx}`,
	vendor: "vendor",
	zigPackages: "zig-packages",
	swiftRepository: "swift/Sparkle.git.tar",
	swiftArtifact: "swift/Sparkle-for-Swift-Package-Manager.zip",
	toolchain: "toolchain",
	release: "release",
} as const;

/** The archive's name of the packed Zig toolchain. */
export function toolchainPath(version: string): string {
	return `${PATHS.toolchain}/zig-${version}.tar.xz`;
}

function declaredPath(name: string, role: HeldRole): string {
	if (role === "release-record") return PATHS.record;
	if (role === "sparkle-key") return PATHS.key;
	if (role === "engine-archive") return PATHS.engine;
	if (role === "zmx-archive") return PATHS.zmx;
	return name;
}

/** Every item the archive must hold, from the pins alone. */
export function expectedItems(pins: ArchivePins): ExpectedItem[] {
	const { declared } = pins;
	if (pins.zigPackages.length === 0)
		throw new Error("the pins name no Zig package");
	const items: ExpectedItem[] = [
		{
			path: PATHS.source,
			role: "app-source",
			pin: { kind: "git-commit", value: declared.app_commit },
		},
		...declared.files.map((f) => ({
			path: declaredPath(f.name, f.role),
			role: f.role,
			pin: { kind: "sha256" as const, value: f.sha256 },
		})),
		...pins.zigPackages.map((hash) => ({
			path: `${PATHS.zigPackages}/${hash}.tar.gz`,
			role: "zig-package" as const,
			pin: { kind: "zig-hash" as const, value: hash },
		})),
		{
			path: PATHS.swiftRepository,
			role: "swift-repository",
			pin: { kind: "git-commit", value: pins.sparkle.revision },
		},
		{
			path: PATHS.swiftArtifact,
			role: "swift-artifact",
			pin: { kind: "swift-checksum", value: pins.sparkle.checksum },
		},
		{
			path: toolchainPath(declared.toolchain.zig),
			role: "zig-toolchain",
			pin: { kind: "version", value: declared.toolchain.zig },
		},
		{
			path: `${PATHS.release}/${pins.release.url.split("/").pop()}`,
			role: "release-dmg",
			pin: { kind: "sha256", value: pins.release.sha256 },
		},
	];
	return items.sort((a, b) => (a.path < b.path ? -1 : 1));
}

function hostToolName(t: HostTool): NamedInput {
	return {
		name: t.name,
		version: t.version,
		sha256: t.sha256,
		why: t.path.startsWith("/usr/")
			? "Part of macOS; the build checks its digest before and after."
			: "A Homebrew tool that loads libraries from its own installation; the build checks its digest before and after.",
	};
}

/** Every input the archive names without holding it, each with the reason. */
export function namedInputs(pins: ArchivePins): NamedInput[] {
	const apple =
		"Apple's license does not allow a copy to be passed on, and Apple serves it only to a signed-in developer; the build requires this exact build number.";
	return [
		{ name: "Xcode", version: pins.toolchain.xcode, sha256: null, why: apple },
		{
			name: "macOS SDK",
			version: pins.toolchain.sdk,
			sha256: null,
			why: "It is part of the Xcode installation; the build requires this exact build number.",
		},
		{
			name: "macOS",
			version: pins.toolchain.macos,
			sha256: null,
			why: "The build runs on it; the build reads the linker, shell and system tools of the running system.",
		},
		{
			name: "bun",
			version: pins.toolchain.bun,
			sha256: null,
			why: "It runs the builder in this repository and compiles nothing into the app.",
		},
		...pins.declared.host_tools.map(hostToolName),
	].sort((a, b) => (a.name < b.name ? -1 : 1));
}

function pinnedDigest(pin: Pin): string | null {
	return pin.kind === "sha256" || pin.kind === "swift-checksum"
		? pin.value
		: null;
}

function heldFindings(file: HeldFile, item: ExpectedItem): string[] {
	const out: string[] = [];
	if (file.role !== item.role)
		out.push(`${file.path} has role ${file.role}, the pins give ${item.role}`);
	if (file.pin.kind !== item.pin.kind || file.pin.value !== item.pin.value)
		out.push(`${file.path} is accepted by another pin than the repository's`);
	const digest = pinnedDigest(item.pin);
	if (digest !== null && file.sha256 !== digest)
		out.push(`${file.path} does not carry its pinned digest`);
	if (!/^[0-9a-f]{64}$/.test(file.sha256) || !(file.bytes > 0))
		out.push(`${file.path} has no digest or no bytes`);
	return out;
}

/** The manifest against the pins: every expected item once, nothing else, and the same named inputs. */
export function manifestFindings(
	manifest: ArchiveManifest,
	pins: ArchivePins,
): string[] {
	const out: string[] = [];
	const items = new Map(expectedItems(pins).map((i) => [i.path, i]));
	const seen = new Set<string>();
	for (const file of manifest.files) {
		const item = items.get(file.path);
		if (seen.has(file.path)) out.push(`${file.path} is listed twice`);
		seen.add(file.path);
		if (item) out.push(...heldFindings(file, item));
		else out.push(`${file.path} is no input the repository pins`);
	}
	for (const path of items.keys())
		if (!seen.has(path)) out.push(`the manifest lacks ${path}`);
	if (canonicalJson(manifest.named) !== canonicalJson(namedInputs(pins)))
		out.push("the named inputs are not the ones the repository pins");
	if (manifest.app_commit !== pins.declared.app_commit)
		out.push("the manifest is for another app commit");
	if (manifest.release !== pins.release.version)
		out.push("the manifest is for another release");
	return out;
}

/** One entry of an archive folder as it is on disk. */
export interface FoundFile {
	path: string;
	regular: boolean;
	bytes: number;
	sha256: string;
	executable: boolean;
}

/** Every entry under an archive folder that is not a folder; a symlink is listed, never followed. */
export function scanArchive(dir: string): FoundFile[] {
	const out: FoundFile[] = [];
	const walk = (rel: string) => {
		for (const name of readdirSync(join(dir, rel)).sort()) {
			const path = rel ? `${rel}/${name}` : name;
			const st = lstatSync(join(dir, path));
			if (st.isDirectory()) walk(path);
			else
				out.push({
					path,
					regular: st.isFile(),
					bytes: st.size,
					sha256: st.isFile() ? sha256(readFileSync(join(dir, path))) : "",
					executable: (st.mode & 0o111) !== 0,
				});
		}
	};
	walk("");
	return out;
}

function foundFindings(want: HeldFile, got: FoundFile): string[] {
	if (!got.regular) return [`${got.path} is not a regular file`];
	if (got.bytes !== want.bytes)
		return [
			`${got.path} has ${got.bytes} bytes, the manifest says ${want.bytes}`,
		];
	if (got.sha256 !== want.sha256)
		return [`${got.path} does not have the manifest's digest`];
	return got.executable === want.executable
		? []
		: [`${got.path} has another executable bit than the manifest's`];
}

/**
 * An archive folder against the manifest. `manifestText` is the committed
 * record; the archive's own copy must be the same text.
 */
export function archiveFindings(
	manifest: ArchiveManifest,
	manifestText: string,
	found: FoundFile[],
): string[] {
	const out: string[] = [];
	const held = new Map(manifest.files.map((f) => [f.path, f]));
	const byPath = new Map(found.map((f) => [f.path, f]));
	if (held.size === 0) out.push("the manifest lists no file");
	const copy = byPath.get(ARCHIVE_MANIFEST);
	if (!copy) out.push(`the archive lacks ${ARCHIVE_MANIFEST}`);
	else if (!copy.regular || copy.sha256 !== sha256(manifestText))
		out.push(`the archive's ${ARCHIVE_MANIFEST} is not the committed manifest`);
	for (const want of held.values()) {
		const got = byPath.get(want.path);
		if (got) out.push(...foundFindings(want, got));
		else out.push(`the archive lacks ${want.path}`);
	}
	for (const path of byPath.keys())
		if (path !== ARCHIVE_MANIFEST && !held.has(path))
			out.push(`${path} is in the archive but not in the manifest`);
	return out;
}
