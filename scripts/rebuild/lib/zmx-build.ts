// Helpers of the zmx build experiment (`67-zmx-experiment.ts`): fetch and
// verify the release source and dependency tarballs, fetch zmx's own pinned
// packages into a `--system` folder, and prove from Zig's cache manifests that
// the build read nothing from the checkout or the generated tree.

import { existsSync, readdirSync, readFileSync, renameSync } from "node:fs";
import { join, relative } from "node:path";
import { sha256 } from "../../lib/rebuild-data";
import { freshDir, mustRun, run } from "./host";
import {
	minisignVerify,
	parseSums,
	type ReleasePin,
	requireMinisign,
} from "./official-release";
import { readZigManifests } from "./zig-cache";

export interface VerifiedRelease {
	/** Path of each fetched file by name. */
	paths: Record<string, string>;
	sums_comment: string;
	files: { name: string; sha256: string; trusted_comment: string }[];
}

export const sourceName = (v: string) => `libghostty-vt-${v}.tar.gz`;
export const depsName = (v: string) => `libghostty-vt-${v}-deps.tar.gz`;
export const docsName = (v: string) => `libghostty-vt-${v}-docs.zip`;

/**
 * Download SHA256SUMS and the named release files with their signatures, and
 * verify each against SHA256SUMS, the pin and the pinned key.
 */
export function fetchRelease(
	work: string,
	pin: ReleasePin,
	minisign: string,
	names: string[],
): VerifiedRelease {
	requireMinisign(minisign);
	const dir = freshDir(work, "vt-release");
	for (const name of ["SHA256SUMS", ...names].flatMap((n) => [
		n,
		`${n}.minisig`,
	]))
		mustRun("curl", [
			"-fsSL",
			"--proto",
			"=https",
			"-o",
			join(dir, name),
			`${pin.release_dir}${name}`,
		]);
	const sumsBytes = readFileSync(join(dir, "SHA256SUMS"));
	if (sha256(sumsBytes) !== pin.sha256sums_sha256)
		throw new Error("SHA256SUMS does not match the pinned digest");
	const sumsComment = minisignVerify(
		minisign,
		pin.public_key,
		join(dir, "SHA256SUMS"),
	);
	const sums = parseSums(sumsBytes.toString("utf8"));
	const files = names.map((name) => {
		const digest = sha256(readFileSync(join(dir, name)));
		const pinned = pin.artifacts.find((a) => a.name === name)?.sha256;
		if (digest !== sums.get(name) || digest !== pinned)
			throw new Error(
				`${name}: ${digest} does not match SHA256SUMS and the pin`,
			);
		return {
			name,
			sha256: digest,
			trusted_comment: minisignVerify(
				minisign,
				pin.public_key,
				join(dir, name),
			),
		};
	});
	return {
		paths: Object.fromEntries(names.map((n) => [n, join(dir, n)])),
		sums_comment: sumsComment,
		files,
	};
}

/** Unpack the dependency tarball as the `--system` folder: one folder per package hash. */
export function systemFolder(
	work: string,
	deps: string,
	version: string,
): string {
	const dir = freshDir(work, "vt-system");
	mustRun("tar", ["-xzf", deps, "-C", dir]);
	const top = join(dir, `libghostty-vt-${version}-deps`);
	for (const name of readdirSync(top))
		renameSync(join(top, name), join(dir, name));
	mustRun("rmdir", [top]);
	return dir;
}

interface ZonDep {
	name: string;
	url: string;
	hash: string;
}

/** The fetched (url and hash) dependencies a build.zig.zon declares. */
export function zonDeps(text: string): ZonDep[] {
	const out: ZonDep[] = [];
	const re =
		/\.([A-Za-z_][\w]*|@"[^"]+")\s*=\s*\.\{\s*\.url\s*=\s*"([^"]+)",\s*\.hash\s*=\s*"([^"]+)"/g;
	for (const m of text.matchAll(re))
		out.push({
			name: m[1] as string,
			url: m[2] as string,
			hash: m[3] as string,
		});
	return out;
}

/**
 * Fetch each package zmx pins (other than the engine) and each package those
 * pin, into the `--system` folder, unless the dependency tarball holds it.
 * `zig fetch` must report the hash the manifest pins.
 */
export function fetchZmxPackages(
	zonText: string,
	system: string,
	env: NodeJS.ProcessEnv,
	work: string,
): { name: string; hash: string; source: "release-deps" | "fetched" }[] {
	const cache = freshDir(work, "zmx-fetch-cache");
	const queue = zonDeps(zonText).filter((d) => d.name !== "ghostty");
	const out: {
		name: string;
		hash: string;
		source: "release-deps" | "fetched";
	}[] = [];
	while (queue.length > 0) {
		const dep = queue.shift() as ZonDep;
		if (out.some((o) => o.hash === dep.hash)) continue;
		if (existsSync(join(system, dep.hash))) {
			out.push({ name: dep.name, hash: dep.hash, source: "release-deps" });
			continue;
		}
		const got = mustRun("zig", ["fetch", dep.url], {
			cwd: cache,
			env: { ...env, ZIG_GLOBAL_CACHE_DIR: cache },
		}).trim();
		if (got !== dep.hash)
			throw new Error(
				`${dep.name}: zig fetch gave ${got}, the pin is ${dep.hash}`,
			);
		const archive = join(cache, "p", `${dep.hash}.tar.gz`);
		mustRun("tar", ["-xzf", archive, "-C", system]);
		if (!existsSync(join(system, dep.hash)))
			throw new Error(`${dep.name}: the archive did not unpack to ${dep.hash}`);
		out.push({ name: dep.name, hash: dep.hash, source: "fetched" });
		const zon = join(system, dep.hash, "build.zig.zon");
		if (existsSync(zon)) queue.push(...zonDeps(readFileSync(zon, "utf8")));
	}
	return out;
}

export interface AccessProof {
	manifests: number;
	inputs: number;
	by_root: Record<string, number>;
	outside: string[];
}

/**
 * Every input path Zig recorded for the build, grouped by the root it lies
 * under. A path in the checkout, the generated tree or any unnamed root is
 * listed under `outside`.
 */
export function accessProof(
	caches: string[],
	roots: Record<string, string>,
	forbidden: string[],
): AccessProof {
	const byRoot: Record<string, number> = {};
	const outside = new Set<string>();
	let manifests = 0;
	let inputs = 0;
	for (const cache of caches) {
		if (!existsSync(join(cache, "h"))) continue;
		for (const m of readZigManifests(cache)) {
			manifests++;
			for (const input of m.inputs) {
				inputs++;
				const label = rootOf(input.prefix, input.path, roots);
				if (forbidden.some((f) => input.path.includes(f)) || label === null)
					outside.add(input.path);
				else byRoot[label] = (byRoot[label] ?? 0) + 1;
			}
		}
	}
	return { manifests, inputs, by_root: byRoot, outside: [...outside].sort() };
}

/** Zig's prefix 1 is its lib folder, 2 and 3 the caches, 4 the build root; 0 is absolute. */
function rootOf(
	prefix: number,
	path: string,
	roots: Record<string, string>,
): string | null {
	const named: Record<number, string> = {
		1: "zig-lib",
		2: "local-cache",
		3: "global-cache",
		4: "build-root",
	};
	if (prefix !== 0) return named[prefix] ?? null;
	for (const [label, root] of Object.entries(roots))
		if (!relative(root, path).startsWith("..")) return label;
	return null;
}

/** `strings` of a file, one per line, as the recipe's name check reads them. */
export function stringsOf(path: string): string[] {
	const r = run("strings", ["-", path]);
	if (r.status !== 0) throw new Error(`strings failed on ${path}`);
	return r.stdout.split("\n");
}
