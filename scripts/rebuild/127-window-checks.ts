// Record the scripts that ran on a screen, and judge that record
// (`_docs/16-rebuild.md` → Window check record).
//
// --record reads the logs of scripts 33, 27 and 14 in `--logs` (33.log, 27.log
//   and 14.log), compares the verify copy with the app that it was made from,
//   and writes `rebuild/window-checks.json`. It launches nothing. The log of 33
//   names no app and no log holds an exit code: `--copy` is the word of
//   whoever ran it, and each script's closing line stands for its exit.
// --check judges the committed record offline.
//
// Usage:
//   bun scripts/rebuild/127-window-checks.ts --record --logs <dir> --copy <YENVerify.app>
//     --source <YEN.app> --debug-work <54's work folder> --image <dmg> --work <scratch>
//   bun scripts/rebuild/127-window-checks.ts [--check]
// Prints RAN|window-checks|... or FAIL and exits 1.

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { canonicalJson, sha256 } from "../lib/rebuild-data";
import { type BundleEntry, bundleManifest } from "./lib/candidate-root-build";
import { plistValue } from "./lib/capture-input";
import { writeChecked } from "./lib/checked-write";
import { argValue, checkWorkDir, REPO_ROOT, run } from "./lib/host";
import { stampFile, type WorkStamp } from "./lib/host-inputs";
import { privateFindings } from "./lib/signed-candidate-check";
import { unsignedDigests } from "./lib/signed-candidate-run";
import {
	type CopyFacts,
	copyMachos,
	readWindowFacts,
	readWindowRecord,
	WINDOW_RECORD,
	type WindowRecord,
	windowFindings,
} from "./lib/window-checks";

const VERIFY_COPY = "scripts/lib/verify-check-only-copy.sh";

/** An argument that names an existing path. */
function pathArg(flag: string): string {
	const value = argValue(flag);
	if (!value || !existsSync(value))
		throw new Error(`${flag} must name an existing path`);
	return resolve(value);
}

const linesOf = (text: string): string[] =>
	text
		.split("\n")
		.map((l) => l.trim())
		.filter((l) => /\w/.test(l));

function plist(app: string): Record<string, unknown> {
	const r = spawnSync(
		"plutil",
		["-convert", "json", "-o", "-", join(app, "Contents/Info.plist")],
		{ encoding: "utf8" },
	);
	if (r.status !== 0) throw new Error(`plutil failed for ${basename(app)}`);
	return JSON.parse(r.stdout);
}

function compare(source: string, copy: string, work: string): CopyFacts {
	const from = bundleManifest(source);
	const to = new Map(bundleManifest(copy).map((e) => [e.path, e]));
	const inSource = new Set(from.map((e) => e.path));
	const other = (e: BundleEntry) =>
		canonicalJson(to.get(e.path) ?? null) !== canonicalJson(e);
	const [a, b] = [plist(source), plist(copy)];
	return {
		source_manifest_sha256: sha256(canonicalJson(from)),
		differ: from.filter((e) => to.has(e.path) && other(e)).map((e) => e.path),
		missing: from.filter((e) => !to.has(e.path)).map((e) => e.path),
		added: [...to.keys()].filter((path) => !inSource.has(path)),
		plist_keys: [...new Set([...Object.keys(a), ...Object.keys(b)])]
			.filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]))
			.sort(),
		unsigned: unsignedDigests(
			copy,
			Object.keys(copyMachos(readWindowFacts(REPO_ROOT).unsigned)),
			work,
		),
	};
}

function verified(copy: string): string[] {
	const r = run("/bin/bash", [join(REPO_ROOT, VERIFY_COPY), copy]);
	if (r.status !== 0) throw new Error(`${VERIFY_COPY} refused the copy`);
	return linesOf(r.stdout);
}

/** The log of 27, with each mode's full result line before the closing line. */
function memoryRun(
	logs: string,
	debugWork: string,
): WindowRecord["settings_memory"] {
	const app = join(debugWork, "dd/Build/Products/Debug/YEN.app");
	const log = linesOf(readFileSync(join(logs, "27.log"), "utf8"));
	const ran = log.find((l) => l.startsWith("Executable: "));
	if (ran !== `Executable: ${app}/Contents/MacOS/yen`)
		throw new Error("27.log is of another app than --debug-work holds");
	const stamp = JSON.parse(
		readFileSync(join(debugWork, stampFile("Debug")), "utf8"),
	) as WorkStamp;
	if (stamp.scratch)
		throw new Error(
			"--debug-work holds a scratch build, not the tracked sources",
		);
	const results = log
		.filter((l) => l.startsWith("stdout: "))
		.flatMap((l) => linesOf(readFileSync(l.slice("stdout: ".length), "utf8")))
		.filter((l) => l.startsWith("SETTINGS_MEMORY_BENCHMARK_RESULT "));
	return {
		host_inputs: stamp.sha256,
		build_commit: plistValue(app, "YENCommit") ?? "",
		purpose:
			"Whether closing Settings releases its window: not a performance measurement, because each mode ran once and under a trace.",
		lines: [
			...log.filter((l) => /^(Modes|Iterations): /.test(l)),
			...results,
			...log.slice(-1),
		],
	};
}

function layoutRun(logs: string, image: string): WindowRecord["dmg_layout"] {
	const lines = linesOf(readFileSync(join(logs, "14.log"), "utf8"));
	if (!lines.includes(`DMG: ${image}`))
		throw new Error("14.log is of another image than --image");
	return {
		image_sha256: sha256(readFileSync(image)),
		lines: lines.map((l) => l.replace(image, basename(image))),
	};
}

function record(): void {
	const logs = pathArg("--logs");
	const copy = pathArg("--copy");
	const work = mkdtempSync(join(checkWorkDir(argValue("--work")), "window-"));
	try {
		const made: WindowRecord = {
			commit: readWindowFacts(REPO_ROOT).commit,
			verify_copy: {
				...compare(pathArg("--source"), copy, work),
				lines: verified(copy),
			},
			launch_defaults: {
				app: basename(copy),
				lines: linesOf(readFileSync(join(logs, "33.log"), "utf8")),
			},
			settings_memory: memoryRun(logs, pathArg("--debug-work")),
			dmg_layout: layoutRun(logs, pathArg("--image")),
		};
		const text = canonicalJson(made);
		const found = privateFindings(REPO_ROOT, text);
		if (found.length > 0) throw new Error(found.join("; "));
		writeChecked(WINDOW_RECORD, text);
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}

function main(): void {
	if (process.argv.includes("--record")) record();
	const findings = windowFindings(
		readWindowRecord(REPO_ROOT),
		readWindowFacts(REPO_ROOT),
	);
	for (const f of findings) console.error(`FINDING|window-checks|${f}`);
	const receipt = `scripts=4 findings=${findings.length}`;
	if (findings.length > 0) throw new Error(receipt);
	console.log(`RAN|window-checks|${receipt}`);
}

if (import.meta.main) {
	try {
		main();
	} catch (error) {
		console.error(`FAIL|window-checks|${(error as Error).message}`);
		process.exit(1);
	}
}
