// Fill a new rollback archive (`07-rollback-archive.ts --collect`). Each item
// comes from this repository, from a Zig cache, from the installed Zig, or from
// the URL the repository pins, and is accepted only by its pin. A Zig package
// may come from any cache, because Zig computes its hash from the content. The
// manifest is written last, from the bytes on disk.

import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { sha256 } from "../../lib/rebuild-data";
import { fileSha } from "./build-steps";
import { gitShow, mustRun, REPO_ROOT } from "./host";
import {
	type ArchiveManifest,
	type ArchivePins,
	expectedItems,
	type HeldFile,
	namedInputs,
	PATHS,
	toolchainPath,
} from "./rollback-archive";

const VENDOR_DIR = "yen-terminal/customizations/vendor";

export interface CollectFrom {
	/** A folder that may hold engine.tar.gz and zmx.tar.gz; a missing one is downloaded. */
	inputs: string | null;
	/** A Zig global cache that holds exactly the packages of the engine and zmx. */
	zigCache: string;
	/** The URL the engine's manifests pin for each package hash. */
	packageUrls: Record<string, string>;
	/** The folder of the Zig installation that reports the pinned version. */
	zig: string;
	/** An empty scratch folder. */
	scratch: string;
	urls: { engine: string; zmx: string; release: string };
	sparkle: { repository: string; artifact: string };
	sparkleKey: string;
}

/** Copy or download one file and require its pinned digest. */
function accept(
	dir: string,
	path: string,
	digest: string,
	local: string | null,
	url: string,
): void {
	const to = join(dir, path);
	if (local !== null && existsSync(local)) copyFileSync(local, to);
	else mustRun("curl", ["-fsSL", "--proto", "=https", "-o", to, url]);
	if (fileSha(to) !== digest)
		throw new Error(`${path} does not carry its pinned digest`);
	chmodSync(to, 0o644);
}

/** A bare repository with one commit and a ref to it, as a tar without owner or extended attributes. */
function packRepository(
	dir: string,
	path: string,
	from: CollectFrom,
	spec: { name: string; url: string; commit: string; ref: string },
): void {
	const repo = join(from.scratch, spec.name);
	mustRun("git", ["init", "-q", "--bare", "--template=", repo]);
	mustRun("git", [
		"-C",
		repo,
		"fetch",
		"-q",
		"--depth",
		"1",
		spec.url,
		spec.commit,
	]);
	mustRun("git", ["-C", repo, "update-ref", spec.ref, spec.commit]);
	mustRun("/bin/rm", [join(repo, "FETCH_HEAD")]);
	mustRun("git", ["-C", repo, "fsck", "--full", "--no-dangling"]);
	packTree(join(dir, path), from.scratch, spec.name, "-cf");
}

function packTree(
	to: string,
	parent: string,
	name: string,
	mode: "-cf" | "-cJf",
): void {
	mustRun(
		"/usr/bin/tar",
		[
			"--no-xattrs",
			"--no-mac-metadata",
			"--uid",
			"0",
			"--gid",
			"0",
			"--uname",
			"",
			"--gname",
			"",
			mode,
			to,
			"-C",
			parent,
			name,
		],
		{ env: { ...process.env, COPYFILE_DISABLE: "1", NODE_ENV: "production" } },
	);
}

/** The checksum the Swift package's manifest declares for its binary artifact. */
export function declaredChecksum(packageSwift: string): string {
	const found = /\bchecksum\s*=\s*"([0-9a-f]{64})"/.exec(packageSwift)?.[1];
	if (!found) throw new Error("Package.swift declares no checksum");
	return found;
}

function collectSwift(dir: string, pins: ArchivePins, from: CollectFrom): void {
	const { revision, version, checksum } = pins.sparkle;
	packRepository(dir, PATHS.swiftRepository, from, {
		name: "Sparkle.git",
		url: from.sparkle.repository,
		commit: revision,
		ref: `refs/tags/${version}`,
	});
	const declared = declaredChecksum(
		mustRun("git", [
			"-C",
			join(from.scratch, "Sparkle.git"),
			"show",
			`${revision}:Package.swift`,
		]),
	);
	if (declared !== checksum)
		throw new Error(
			"Sparkle's Package.swift at the pinned revision declares another checksum",
		);
	accept(dir, PATHS.swiftArtifact, checksum, null, from.sparkle.artifact);
}

/** How one package reaches the archive; each action writes the same file. */
interface PackageActions {
	cached: () => unknown;
	download: (url: string) => unknown;
	/** The hash Zig computes from the file. */
	hash: () => string;
}

/**
 * Take a package from the cache, or from its pinned URL when the cached copy
 * does not give the pinned hash: Zig caches a package that has no manifest
 * with its top folder under the hash, and reading that copy again strips
 * another folder level than reading the original.
 */
export function acceptPackage(
	hash: string,
	url: string | null,
	act: PackageActions,
): "cached" | "downloaded" {
	act.cached();
	let computed = act.hash();
	if (computed === hash) return "cached";
	if (url?.startsWith("https://") && url.endsWith(".tar.gz")) {
		act.download(url);
		computed = act.hash();
		if (computed === hash) return "downloaded";
	}
	throw new Error(`Zig computes ${computed} for the package ${hash}`);
}

/** The packages of the cache, which must be exactly the pinned ones, each with the hash Zig computes. */
function collectZigPackages(
	dir: string,
	pins: ArchivePins,
	from: CollectFrom,
): void {
	const cache = join(from.zigCache, "p");
	const found = readdirSync(cache)
		.filter((n) => n.endsWith(".tar.gz"))
		.map((n) => n.slice(0, -".tar.gz".length))
		.sort();
	const want = [...pins.zigPackages].sort();
	if (found.join() !== want.join())
		throw new Error(
			`the Zig cache holds ${found.length} packages that are not the ${want.length} pinned ones`,
		);
	const zig = join(from.zig, "zig");
	const env = {
		NODE_ENV: "production" as const,
		HOME: from.scratch,
		PATH: "/usr/bin:/bin",
		ZIG_GLOBAL_CACHE_DIR: join(from.scratch, "zig-cache"),
	};
	for (const hash of want) {
		const to = join(dir, PATHS.zigPackages, `${hash}.tar.gz`);
		acceptPackage(hash, from.packageUrls[hash] ?? null, {
			cached: () => copyFileSync(join(cache, `${hash}.tar.gz`), to),
			download: (url) =>
				mustRun("curl", ["-fsSL", "--proto", "=https", "-o", to, url]),
			hash: () =>
				mustRun(
					zig,
					["fetch", "--cache-dir", join(from.scratch, "zig-local"), to],
					{ cwd: from.scratch, env },
				).trim(),
		});
		chmodSync(to, 0o644);
	}
}

function collectZig(dir: string, pins: ArchivePins, from: CollectFrom): void {
	const want = pins.declared.toolchain.zig;
	const found = mustRun(join(from.zig, "zig"), ["version"]).trim();
	if (found !== want)
		throw new Error(`zig is ${found}; the declared inputs name ${want}`);
	const name = `zig-${want}`;
	mustRun("/bin/cp", ["-cRp", from.zig, join(from.scratch, name)]);
	packTree(join(dir, toolchainPath(want)), from.scratch, name, "-cJf");
}

function collectRepository(
	dir: string,
	pins: ArchivePins,
	from: CollectFrom,
): void {
	const { declared } = pins;
	packRepository(dir, PATHS.source, from, {
		name: "source.git",
		url: `file://${REPO_ROOT}`,
		commit: declared.app_commit,
		ref: "refs/heads/release",
	});
	const record = declared.release_record;
	writeFileSync(join(dir, PATHS.record), gitShow(record.commit, record.path));
	writeFileSync(join(dir, PATHS.key), from.sparkleKey);
	mustRun("/bin/cp", [
		"-Rp",
		join(REPO_ROOT, VENDOR_DIR),
		join(dir, PATHS.vendor),
	]);
}

/** The manifest of the bytes on disk, each item under the pin it was accepted by. */
export function manifestOf(dir: string, pins: ArchivePins): ArchiveManifest {
	return {
		schema: 1,
		release: pins.release.version,
		app_commit: pins.declared.app_commit,
		files: expectedItems(pins).map((item): HeldFile => {
			const full = join(dir, item.path);
			const data = readFileSync(full);
			return {
				...item,
				bytes: data.length,
				sha256: sha256(data),
				executable: (statSync(full).mode & 0o111) !== 0,
			};
		}),
		named: namedInputs(pins),
	};
}

/** Collect every item into an empty archive folder. */
export function collect(
	dir: string,
	pins: ArchivePins,
	from: CollectFrom,
): void {
	if (readdirSync(dir).length > 0)
		throw new Error("the archive folder is not empty");
	for (const item of expectedItems(pins))
		if (item.role !== "vendored")
			mkdirSync(join(dir, dirname(item.path)), { recursive: true });
	const { declared } = pins;
	const local = (name: string) =>
		from.inputs === null ? null : join(from.inputs, basename(name));
	accept(
		dir,
		PATHS.engine,
		declared.engine.archive_sha256,
		local(PATHS.engine),
		from.urls.engine,
	);
	accept(
		dir,
		PATHS.zmx,
		declared.zmx.archive_sha256,
		local(PATHS.zmx),
		from.urls.zmx,
	);
	const dmg = `${PATHS.release}/${basename(from.urls.release)}`;
	accept(dir, dmg, pins.release.sha256, null, from.urls.release);
	collectRepository(dir, pins, from);
	collectSwift(dir, pins, from);
	collectZigPackages(dir, pins, from);
	collectZig(dir, pins, from);
}
