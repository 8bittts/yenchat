// The size of an app bundle: the app, its executable, frameworks, plug-ins and
// other resources, and each tool under Contents/Resources/bin. Every run sums
// the files again, and all runs must agree. A stock Ghostty bundles no tools,
// so its tool rows are absent. The first `--app` is compared with each other one.
//
// Usage: bun scripts/rebuild/80-app-size.ts --app <app> [--dmg <its DMG>] [--app <app> [--dmg <its DMG>]]... --work <scratch> [--runs 5] [--smoke]
// Writes <scratch>/size.json. Prints a VALUE line per size, a VERDICT line per
// comparison and RAN|app-size|apps=<n> runs=<n> values=<n>, or FAIL and exit 1.

import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { argValue, checkWorkDir } from "./lib/host";
import {
	finishRun,
	type Limiter,
	type MeasuredRun,
	type Measurement,
	newRun,
	parseOptions,
	reportLines,
	type Subject,
	subjectNames,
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

/** Every size of one app bundle; a link to it is followed, a link inside it counts zero. */
export function appSizes(given: string): Record<string, number> {
	const app = realpathSync(given);
	const contents = join(app, "Contents");
	if (!existsSync(join(contents, "Info.plist")))
		throw new Error(`${given} has no Contents/Info.plist`);
	const executable = treeBytes(join(contents, "MacOS"));
	if (executable === 0) throw new Error(`${given} has no executable`);
	const bin = join(contents, "Resources/bin");
	const tools = existsSync(bin) ? readdirSync(bin).sort() : [];
	const size = treeBytes(app);
	const toolBytes = treeBytes(bin);
	return {
		"size-app": size,
		"size-app-executable": executable,
		"size-app-without-tools": size - toolBytes,
		"size-frameworks": treeBytes(join(contents, "Frameworks")),
		"size-plugins": treeBytes(join(contents, "PlugIns")),
		"size-resources-other": treeBytes(join(contents, "Resources")) - toolBytes,
		...Object.fromEntries(
			tools.map((name) => [`size-tool-${name}`, treeBytes(join(bin, name))]),
		),
	};
}

/** The bytes of a DMG; a link or a folder is no DMG. */
function dmgBytes(path: string): number {
	const stat = lstatSync(realpathSync(path));
	if (!stat.isFile() || stat.size === 0)
		throw new Error(`${path} is not a DMG file`);
	return stat.size;
}

/** Each `--app`, with the `--dmg` that follows it. */
export function sizedApps(argv: string[]): { app: string; dmg?: string }[] {
	const out: { app: string; dmg?: string }[] = [];
	argv.forEach((arg, i) => {
		const value = argv[i + 1];
		if ((arg !== "--app" && arg !== "--dmg") || !value) return;
		const last = out.at(-1);
		if (arg === "--app") out.push({ app: value });
		else if (last && !last.dmg) last.dmg = value;
		else throw new Error("--dmg follows the --app it belongs to");
	});
	if (out.length === 0) throw new Error("--app <app bundle> is required");
	return out;
}

function measure(app: string, dmg: string | undefined, runs: number) {
	const out: MeasuredRun[] = [];
	for (let i = 0; i < runs; i++) {
		const r = newRun(i, true);
		r.values = appSizes(app);
		if (dmg) r.values["size-dmg"] = dmgBytes(dmg);
		out.push(finishRun(r, `values=${Object.keys(r.values).length}`));
	}
	const first = JSON.stringify(out[0]?.values);
	const drift = out.filter((r) => JSON.stringify(r.values) !== first);
	if (drift.length > 0)
		throw new Error(`${drift.length} runs differ from the first`);
	return out;
}

function main(): void {
	const opts = parseOptions(process.argv, checkWorkDir(argValue("--work")));
	const apps = sizedApps(process.argv);
	const names = subjectNames(apps.map((a) => a.app));
	const limiter: Limiter = {
		limiter: "none: a byte count of fixed files, not a timing",
		evidence: `${opts.runs} runs gave identical values`,
	};
	const subjects: Subject[] = apps.map(({ app, dmg }, i) => {
		const runs = measure(app, dmg, opts.runs);
		return {
			name: names[i] as string,
			app,
			runs,
			limiters: Object.fromEntries(
				Object.keys(runs[0]?.values ?? {}).map((key) => [key, limiter]),
			),
		};
	});
	const measurement: Measurement = {
		kind: "size",
		script: SCRIPT,
		smoke: opts.smoke,
		maxBusy: opts.maxBusy,
		subjects,
		notes: ["Logical bytes of regular files; a symlink counts zero."],
	};
	writeRunFile(opts.work, measurement);
	for (const line of reportLines(measurement)) console.log(line);
	console.log(
		`RAN|app-size|apps=${subjects.length} runs=${opts.runs} values=${Object.keys(subjects[0]?.limiters ?? {}).length} out=<work>/size.json`,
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
