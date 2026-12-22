// Read an upstream Ghostty clone at a revision without checking out a tree
// (`_docs/16-rebuild.md` → Upstream tracking for the tracked host).
//
// The clone may be blobless (`git clone --filter=blob:none`): tree listings
// need no blobs, and `readBlobs` fetches the blobs it needs in one request
// before it reads them. Every helper fails closed: a missing revision, a path
// with no blob or a blob git cannot produce throws.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "../../lib/rebuild-data";
import { git, mustRun } from "./host";

export interface TreeEntry {
	path: string;
	blob: string;
	mode: string;
}

/** Fail unless `repo` is a git clone that holds `rev` as a commit; return its full hash. */
export function resolveCommit(repo: string, rev: string): string {
	if (!existsSync(join(repo, ".git")) && !existsSync(join(repo, "HEAD"))) {
		throw new Error(`${repo}: not a git clone`);
	}
	return git(["rev-parse", "--verify", `${rev}^{commit}`], repo);
}

/** Every file under `prefixes` (all files when empty) at `commit`, by path. */
export function listTree(
	repo: string,
	commit: string,
	prefixes: string[] = [],
): Map<string, TreeEntry> {
	const out = git(["ls-tree", "-r", "-z", "--full-tree", commit], repo);
	const entries = new Map<string, TreeEntry>();
	for (const record of out.split("\0")) {
		if (!record) continue;
		const tab = record.indexOf("\t");
		const [mode, type, blob] = record.slice(0, tab).split(" ");
		const path = record.slice(tab + 1);
		if (type !== "blob" || !mode || !blob) continue;
		if (prefixes.length > 0 && !prefixes.some((p) => underPrefix(path, p))) {
			continue;
		}
		entries.set(path, { path, blob, mode });
	}
	if (entries.size === 0) {
		throw new Error(`${commit}: no files under ${prefixes.join(", ")}`);
	}
	return entries;
}

/** A prefix ending in `/` names a directory; any other prefix names one file. */
export function underPrefix(path: string, prefix: string): boolean {
	return prefix.endsWith("/") ? path.startsWith(prefix) : path === prefix;
}

/** The blobs a blobless clone does not hold yet. */
function missingBlobs(repo: string, blobs: string[]): string[] {
	return mustRun("git", ["cat-file", "--batch-check"], {
		cwd: repo,
		env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
		input: blobs.map((b) => `${b}\n`).join(""),
	})
		.split("\n")
		.filter((line) => line.endsWith(" missing"))
		.map((line) => line.slice(0, -" missing".length));
}

/** Fetch every blob a blobless clone lacks, in batches, then read them all. */
export function readBlobs(repo: string, blobs: string[]): Map<string, Buffer> {
	const unique = [...new Set(blobs)].sort();
	const missing = missingBlobs(repo, unique);
	for (let i = 0; i < missing.length; i += 400)
		git(
			[
				"-c",
				"fetch.negotiationAlgorithm=noop",
				"fetch",
				"-q",
				"--no-tags",
				"--no-write-fetch-head",
				"--filter=blob:none",
				"origin",
				...missing.slice(i, i + 400),
			],
			repo,
		);
	const result = spawnSync("git", ["cat-file", "--batch"], {
		cwd: repo,
		input: `${unique.join("\n")}\n`,
		maxBuffer: 1024 * 1024 * 1024,
	});
	if (result.status !== 0) {
		throw new Error(`git cat-file --batch exited ${result.status}`);
	}
	return parseBatch(result.stdout, unique);
}

function parseBatch(out: Buffer, blobs: string[]): Map<string, Buffer> {
	const map = new Map<string, Buffer>();
	let at = 0;
	for (const blob of blobs) {
		const newline = out.indexOf(10, at);
		const header = out.subarray(at, newline).toString("utf8");
		const [oid, type, size] = header.split(" ");
		if (oid !== blob || type !== "blob" || size === undefined) {
			throw new Error(`git cat-file: ${blob}: ${header}`);
		}
		const start = newline + 1;
		const end = start + Number(size);
		map.set(blob, out.subarray(start, end));
		at = end + 1;
	}
	return map;
}

/** The SHA-256 of each blob's content. */
export function blobSha256(blobs: Map<string, Buffer>): Map<string, string> {
	const out = new Map<string, string>();
	for (const [oid, data] of blobs) out.set(oid, sha256(data));
	return out;
}

export interface RenamePair {
	from: string;
	to: string;
}

/**
 * Renames git detects between two commits among the given paths (`-M50%`,
 * the default similarity), so a moved inherited file is reported as moved and
 * not as one removal plus one unrelated addition.
 */
export function detectRenames(
	repo: string,
	from: string,
	to: string,
	paths: string[],
): RenamePair[] {
	if (paths.length === 0) return [];
	const out = git(
		["diff", "-z", "--name-status", "-M", "--diff-filter=R", from, to],
		repo,
	);
	const parts = out.split("\0").filter(Boolean);
	const wanted = new Set(paths);
	const pairs: RenamePair[] = [];
	for (let i = 0; i + 2 < parts.length + 1; i += 3) {
		const status = parts[i];
		const a = parts[i + 1];
		const b = parts[i + 2];
		if (!status?.startsWith("R") || !a || !b) continue;
		if (wanted.has(a)) pairs.push({ from: a, to: b });
	}
	return pairs;
}

/** The upstream commit the engine is pinned to (`rebuild/reference.json`). */
export function upstreamPin(root: string): string {
	const text = readFileSync(join(root, "rebuild/reference.json"), "utf8");
	return (JSON.parse(text) as { engine: { commit: string } }).engine.commit;
}
