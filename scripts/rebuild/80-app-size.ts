// The size of one app bundle: the app, its executable, frameworks, plug-ins and
// other resources, and each tool under Contents/Resources/bin. Every run sums
// the files again, and all runs must agree. A stock Ghostty bundles no tools,
// so its tool rows are absent.
//
// Usage: bun scripts/rebuild/80-app-size.ts --app <app> --work <scratch> [--dmg <its DMG>] [--runs 5] [--smoke]
// Writes <scratch>/size.json. Prints RAN|app-size|runs=<n> values=<n> app=<bytes>, or FAIL and exit 1.

import { existsSync, lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { argValue, checkWorkDir } from "./lib/host";
import {
	finishRun,
	type Limiter,
	type MeasuredRun,
	newRun,
	parseOptions,
	writeRunFile,
} from "./lib/measure";

const SCRIPT = "scripts/rebuild/80-app-size.ts";

/** Logical bytes of every regular file under a path; symlinks are not followed. */
function treeBytes(path: string): number {
	if (!existsSync(path)) return 0;
	const stat = lstatSync(path);
	if (stat.isFile()) return stat.size;
	if (!stat.isDirectory()) return 0;
	let total = 0;
	for (const name of readdirSync(path)) total += treeBytes(join(path, name));
	return total;
}

/** Every size of one app bundle. */
export function appSizes(app: string): Record<string, number> {
	const contents = join(app, "Contents");
	if (!existsSync(join(contents, "Info.plist")))
		throw new Error(`${app} has no Contents/Info.plist`);
	const bin = join(contents, "Resources/bin");
	const tools = existsSync(bin) ? readdirSync(bin).sort() : [];
	const size = treeBytes(app);
	const toolBytes = treeBytes(bin);
	return {
		"size-app": size,
		"size-app-executable": treeBytes(join(contents, "MacOS")),
		"size-app-without-tools": size - toolBytes,
		"size-frameworks": treeBytes(join(contents, "Frameworks")),
		"size-plugins": treeBytes(join(contents, "PlugIns")),
		"size-resources-other": treeBytes(join(contents, "Resources")) - toolBytes,
		...Object.fromEntries(
			tools.map((name) => [`size-tool-${name}`, treeBytes(join(bin, name))]),
		),
	};
}

function main(): void {
	const work = checkWorkDir(argValue("--work"));
	const opts = parseOptions(process.argv, work);
	const app = argValue("--app");
	if (!app) throw new Error("--app <app bundle> is required");
	const dmg = argValue("--dmg");
	const runs: MeasuredRun[] = [];
	for (let i = 0; i < opts.runs; i++) {
		const r = newRun(i, true);
		r.values = appSizes(app);
		if (dmg) r.values["size-dmg"] = lstatSync(dmg).size;
		runs.push(finishRun(r, `values=${Object.keys(r.values).length}`));
	}
	const first = runs[0]?.values ?? {};
	const drift = runs.filter(
		(r) => JSON.stringify(r.values) !== JSON.stringify(first),
	);
	if (drift.length > 0)
		throw new Error(`${drift.length} runs differ from the first`);
	const limiter: Limiter = {
		limiter: "none: a byte count of fixed files, not a timing",
		evidence: `${runs.length} runs gave identical values`,
	};
	writeRunFile(work, {
		kind: "size",
		script: SCRIPT,
		app,
		smoke: opts.smoke,
		runs,
		limiters: Object.fromEntries(
			Object.keys(first).map((key) => [key, limiter]),
		),
		notes: ["Logical bytes of regular files; a symlink counts zero."],
	});
	console.log(
		`RAN|app-size|runs=${runs.length} values=${Object.keys(first).length} app=${first["size-app"]} out=<work>/size.json`,
	);
}

if (import.meta.main) {
	try {
		main();
	} catch (error) {
		console.error(`FAIL|app-size|${(error as Error).message}`);
		process.exit(1);
	}
}
