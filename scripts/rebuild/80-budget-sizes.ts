// Budget sizes of the reference release (`_docs/16-rebuild.md` → Acceptance
// budgets): the DMG, the app, its parts, each bundled tool apart from the
// engine and app, zmx with its own lines, the pinned zmx source archive and the
// Zig toolchain. Each run mounts the verified DMG read-only, sums the files and
// detaches; the values are deterministic, so every run must agree.
//
// Usage: bun scripts/rebuild/80-budget-sizes.ts --work <scratch> --dmg <yen-1313.dmg> [--runs 5] [--smoke]
// Prints RAN|budget-sizes|runs=<n> rows=<n> tools=<n> errors=0, or FAIL and exit 1.

import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { sha256 } from "../lib/rebuild-data";
import {
	finishRun,
	newRun,
	parseOptions,
	writeRunFile,
} from "./lib/budget-host";
import {
	BUDGETS,
	type BudgetRun,
	type Limiter,
	VENDORED_TOOLS,
	YEN_HELPERS,
} from "./lib/budget-model";
import {
	argValue,
	checkWorkDir,
	download,
	freshDir,
	mustRun,
	REPO_ROOT,
} from "./lib/host";

const SCRIPT = "scripts/rebuild/80-budget-sizes.ts";

interface Reference {
	release: { sha256: string };
	toolchain: { zig: { version: string } };
	vendors: {
		zmx: { source_archive_url: string; source_tarball_sha256: string };
	};
}

/** Logical bytes of every regular file under a path; symlinks are not followed. */
export function treeBytes(path: string): number {
	const stat = lstatSync(path);
	if (stat.isFile()) return stat.size;
	if (!stat.isDirectory()) return 0;
	let total = 0;
	for (const name of readdirSync(path)) total += treeBytes(join(path, name));
	return total;
}

function sumOf(bin: string, names: readonly string[]): number {
	return names.reduce((s, n) => s + treeBytes(join(bin, n)), 0);
}

/** Fail when the bundle holds a tool the budget list lacks, or lacks a listed one. */
function checkToolList(bin: string): void {
	const listed = new Set<string>([...VENDORED_TOOLS, ...YEN_HELPERS, "zmx"]);
	const found = readdirSync(bin).sort();
	const extra = found.filter((n) => !listed.has(n));
	const missing = [...listed].filter((n) => !found.includes(n));
	if (extra.length > 0 || missing.length > 0)
		throw new Error(
			`Contents/Resources/bin differs from the budget tool list: extra ${extra.join(",") || "none"}, missing ${missing.join(",") || "none"}`,
		);
}

/** Every bundle size of one mounted app, keyed by budget key. */
export function appSizes(app: string): Record<string, number> {
	const contents = join(app, "Contents");
	const bin = join(contents, "Resources/bin");
	checkToolList(bin);
	const values: Record<string, number> = {
		"size-app": treeBytes(app),
		"size-app-executable": treeBytes(join(contents, "MacOS/yen")),
		"size-frameworks": treeBytes(join(contents, "Frameworks")),
		"size-plugins": treeBytes(join(contents, "PlugIns")),
		"size-resources-other":
			treeBytes(join(contents, "Resources")) - treeBytes(bin),
		"size-tools-vendored": sumOf(bin, VENDORED_TOOLS),
		"size-tools-yen-helpers": sumOf(bin, YEN_HELPERS),
		"size-zmx": treeBytes(join(bin, "zmx")),
	};
	values["size-app-without-tools"] =
		(values["size-app"] as number) - treeBytes(bin);
	for (const name of [...VENDORED_TOOLS, ...YEN_HELPERS])
		values[`size-tool-${name}`] = treeBytes(join(bin, name));
	return values;
}

/** The directory of the zig on PATH, after its version equals the reference pin. */
function zigToolchainBytes(expected: string): number {
	const exe = mustRun("/bin/sh", ["-c", "command -v zig"]).trim();
	const version = mustRun(exe, ["version"]).trim();
	if (version !== expected)
		throw new Error(
			`zig on PATH is ${version}; the reference pins ${expected}`,
		);
	return treeBytes(dirname(realpathSync(exe)));
}

function measureOnce(
	dmg: string,
	work: string,
	extra: Record<string, number>,
): Record<string, number> {
	const mount = freshDir(work, "sizes-mnt");
	mustRun("hdiutil", [
		"attach",
		"-readonly",
		"-nobrowse",
		"-noautoopen",
		"-mountpoint",
		mount,
		dmg,
	]);
	try {
		return {
			...appSizes(join(mount, "YEN.app")),
			"size-dmg": lstatSync(dmg).size,
			...extra,
		};
	} finally {
		mustRun("hdiutil", ["detach", mount]);
	}
}

function main(): void {
	const work = checkWorkDir(argValue("--work"));
	const opts = parseOptions(process.argv, work);
	const dmg = argValue("--dmg");
	if (!dmg) throw new Error("--dmg <release DMG> is required");
	const reference = JSON.parse(
		readFileSync(join(REPO_ROOT, "rebuild/reference.json"), "utf8"),
	) as Reference;
	if (sha256(readFileSync(dmg)) !== reference.release.sha256)
		throw new Error(
			"--dmg digest does not match release.sha256 in rebuild/reference.json",
		);
	const zmx = reference.vendors.zmx;
	const archive = download(
		zmx.source_archive_url,
		work,
		"zmx-src",
		zmx.source_tarball_sha256,
	);
	const extra = {
		"size-zmx-source-archive": archive.bytes,
		"size-zig-toolchain": zigToolchainBytes(reference.toolchain.zig.version),
	};
	const keys = BUDGETS.filter((d) => d.family === "sizes").map((d) => d.key);
	const runs: BudgetRun[] = [];
	for (let i = 0; i < opts.runs; i++) {
		const r = newRun(i, true);
		r.values = measureOnce(dmg, work, extra);
		const missing = keys.filter((k) => !(k in r.values));
		r.errors = missing.length;
		runs.push(
			finishRun(
				r,
				`RAN|budget-sizes-run|index=${i} values=${Object.keys(r.values).length} missing=${missing.length}`,
			),
		);
	}
	const first = JSON.stringify(runs[0]?.values);
	const drift = runs.filter((r) => JSON.stringify(r.values) !== first).length;
	if (drift > 0 || runs.some((r) => r.errors > 0))
		throw new Error(`sizes differ between runs (${drift}) or miss a budget`);
	const limiter: Limiter = {
		limiter: "none: a byte count of fixed release files, not a timing",
		evidence: `${runs.length} runs of mount, sum and detach gave identical values for all ${keys.length} sizes`,
	};
	const limiters = Object.fromEntries(keys.map((k) => [k, limiter]));
	const path = writeRunFile("sizes", SCRIPT, opts, runs, limiters, {}, [
		"Logical bytes of regular files; symlinks inside Sparkle.framework count zero.",
		"The engine is statically linked into Contents/MacOS/yen, so the engine and the app share one binary.",
	]);
	console.log(
		`RAN|budget-sizes|runs=${runs.length} rows=${keys.length} tools=${VENDORED_TOOLS.length + YEN_HELPERS.length + 1} errors=0 out=${path.startsWith("rebuild/") ? path : "<work>"}`,
	);
}

if (import.meta.main) {
	try {
		main();
	} catch (error) {
		console.error(`FAIL|budget-sizes|${(error as Error).message}`);
		process.exit(1);
	}
}
