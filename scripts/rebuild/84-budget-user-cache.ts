// Shared per-user tool caches during a build family (`_docs/16-rebuild.md` →
// Acceptance budgets). A cold build run starts with a fresh engine tree, Zig
// local and global caches, DerivedData with its module cache and zmx caches,
// but Xcode still keeps some state in the per-user cache folder
// (`getconf DARWIN_USER_CACHE_DIR`), which follows neither HOME nor TMPDIR.
// This scan lists the files there whose modification time falls inside the
// family's window and records, per top-level folder of a known developer tool,
// the file count and bytes; every other folder is only counted. It records a
// compiled-module or object file (.pcm, .pch, .o, .swiftmodule) found there,
// and such a file makes the cold build rows inconclusive.
//
// Usage: bun scripts/rebuild/84-budget-user-cache.ts --since <epoch s> --until <epoch s> [--smoke --work <scratch>]
// Prints RAN|budget-user-cache|tool_folders=<n> files=<n> bytes=<n> compiled=<n> errors=0, or FAIL and exit 1.

import { lstatSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson } from "../lib/rebuild-data";
import { scriptDigest } from "./lib/budget-host";
import {
	USER_CACHE_PATH,
	type UserCacheRecord,
	userCacheSummary,
} from "./lib/budget-user-cache";
import { writeChecked } from "./lib/checked-write";
import { argValue, mustRun } from "./lib/host";

const SCRIPT = "scripts/rebuild/84-budget-user-cache.ts";

interface Changed {
	top: string;
	name: string;
	bytes: number;
}

/** Files under `dir` modified inside [since, until] seconds; unreadable folders are counted, not fatal. */
function changedFiles(
	dir: string,
	since: number,
	until: number,
): { files: Changed[]; unreadable: number } {
	const scan = { files: [] as Changed[], unreadable: 0, since, until };
	// Each entry: [path, top-level folder name ("" at the root)].
	const queue: [string, string][] = [[dir, ""]];
	for (let item = queue.pop(); item; item = queue.pop())
		scanFolder(scan, item[0], item[1], queue);
	return { files: scan.files, unreadable: scan.unreadable };
}

/** Record one folder's changed files and queue its subfolders. */
function scanFolder(
	scan: { files: Changed[]; unreadable: number; since: number; until: number },
	path: string,
	top: string,
	queue: [string, string][],
): void {
	const entries = tryRead(() => readdirSync(path));
	if (!entries) {
		scan.unreadable++;
		return;
	}
	for (const entry of entries) {
		const full = join(path, entry);
		const st = tryRead(() => lstatSync(full));
		if (!st) scan.unreadable++;
		else if (st.isDirectory()) queue.push([full, top || entry]);
		else if (st.isFile() && inWindow(st.mtimeMs / 1000, scan.since, scan.until))
			scan.files.push({ top: top || entry, name: entry, bytes: st.size });
	}
}

function tryRead<T>(read: () => T): T | null {
	try {
		return read();
	} catch {
		return null;
	}
}

function inWindow(t: number, since: number, until: number): boolean {
	return t >= since && t <= until;
}

function epochArg(name: string): number {
	const v = Number(argValue(name));
	if (!Number.isFinite(v) || v <= 0)
		throw new Error(`${name} <epoch seconds> is required`);
	return v;
}

function main(): void {
	const since = epochArg("--since");
	const until = epochArg("--until");
	if (until <= since) throw new Error("--until must be after --since");
	const dir = mustRun("/usr/bin/getconf", ["DARWIN_USER_CACHE_DIR"]).trim();
	if (!dir) throw new Error("getconf gave no per-user cache folder");
	const { files, unreadable } = changedFiles(dir, since, until);
	const record: UserCacheRecord = {
		family: "build",
		evidence: "executed",
		harness: { script: SCRIPT, sha256: scriptDigest(SCRIPT) },
		folder: "getconf DARWIN_USER_CACHE_DIR",
		window: {
			since: new Date(since * 1000).toISOString(),
			until: new Date(until * 1000).toISOString(),
		},
		unreadable_entries: unreadable,
		...userCacheSummary(files),
	};
	const text = canonicalJson(record);
	const smoke = process.argv.includes("--smoke");
	let out = USER_CACHE_PATH;
	if (smoke) {
		const work = argValue("--work");
		if (!work) throw new Error("--smoke needs --work");
		out = join(work, "budget-user-cache.json");
		writeFileSync(out, text);
	} else writeChecked(USER_CACHE_PATH, text);
	const total = record.tool_folders.reduce((s, f) => s + f.files, 0);
	const bytes = record.tool_folders.reduce((s, f) => s + f.bytes, 0);
	console.log(
		`RAN|budget-user-cache|tool_folders=${record.tool_folders.length} files=${total} bytes=${bytes} other_folders=${record.other.folders} compiled=${record.compiled.files} errors=0 out=${smoke ? "<work>" : out}`,
	);
}

if (import.meta.main) {
	try {
		main();
	} catch (error) {
		console.error(`FAIL|budget-user-cache|${(error as Error).message}`);
		process.exit(1);
	}
}
