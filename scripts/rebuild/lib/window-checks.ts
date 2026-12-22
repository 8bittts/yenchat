// The committed record of the scripts that ran on a screen, and which
// waits of the acceptance rows it ends (`_docs/16-rebuild.md` → Window check
// record). The logs are not committed, so the record keeps the lines each
// script printed and what identifies the build it judged. It holds no exit
// code, because no log holds one: each script's closing line stands for it.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readBuild } from "./candidate-builds";
import { type Ends, readGatesRecord } from "./release-gates";
import { readReceipt } from "./signed-candidate";

export const WINDOW_RECORD = "rebuild/window-checks.json";
export const COPY_SCRIPT = "scripts/manual/18-make-verify-copy.sh";
export const LAUNCH_SCRIPT =
	"scripts/manual/33-check-native-launch-defaults.py";
export const MEMORY_SCRIPT =
	"scripts/manual/27-run-settings-memory-benchmark.sh";
export const LAYOUT_SCRIPT = "scripts/manual/14-verify-dmg-layout.sh";

export const APP_EXECUTABLE = "Contents/MacOS/yen";
export const COPY_EXECUTABLE = "Contents/MacOS/yenverify";
const SPARKLE = "Contents/Frameworks/Sparkle.framework";
/** Sparkle's installer, which the verify copy must not hold. */
const INSTALLER = `${SPARKLE}/Versions/B/Autoupdate`;

/** How the verify copy differs from the app it was made from. */
export interface CopyFacts {
	source_manifest_sha256: string;
	differ: string[];
	missing: string[];
	added: string[];
	/** The keys of Info.plist that differ. */
	plist_keys: string[];
	/** Each Mach-O file's digest without its signature. */
	unsigned: Record<string, string>;
}

export interface WindowRecord {
	/** The commit of the candidate. */
	commit: string;
	verify_copy: CopyFacts & { lines: string[] };
	launch_defaults: { app: string; lines: string[] };
	settings_memory: {
		host_inputs: string;
		/** `YENCommit` of the Debug build. */
		build_commit: string;
		purpose: string;
		lines: string[];
	};
	dmg_layout: { image_sha256: string; lines: string[] };
}

export interface WindowFacts {
	commit: string;
	manifest_sha256: string;
	host_inputs: string;
	/** The image that the release gates judged. */
	image_sha256: string;
	/** Each Mach-O file of the build, without its signature. */
	unsigned: Record<string, string>;
	/** The code signature records of the signed bundle. */
	signatures: string[];
}

const same = (a: string[], b: string[]): boolean =>
	[...a].sort().join("\n") === [...b].sort().join("\n");

const failed = (facts: [boolean, string][]): string[] =>
	facts.filter(([ok]) => !ok).map(([, why]) => why);

/** The Mach-O files that the copy must hold, by their path in it. */
export function copyMachos(
	unsigned: Record<string, string>,
): Record<string, string> {
	return Object.fromEntries(
		Object.entries(unsigned)
			.filter(([path]) => path !== INSTALLER)
			.map(([path, digest]) => [
				path === APP_EXECUTABLE ? COPY_EXECUTABLE : path,
				digest,
			]),
	);
}

function copyFindings(r: WindowRecord, f: WindowFacts): string[] {
	const c = r.verify_copy;
	const want = copyMachos(f.unsigned);
	const signed = Object.keys(want).filter((p) => p !== COPY_EXECUTABLE);
	const code = Object.entries(want).filter(([p, d]) => c.unsigned[p] !== d);
	return failed([
		[
			c.source_manifest_sha256 === f.manifest_sha256,
			"it was not made from the candidate",
		],
		[
			same(c.differ, [...f.signatures, ...signed, "Contents/Info.plist"]),
			"other files differ than the signed ones and Info.plist",
		],
		[
			same(c.missing, [APP_EXECUTABLE, INSTALLER, `${SPARKLE}/Autoupdate`]),
			"it lacks more or less than Sparkle's installer",
		],
		[same(c.added, [COPY_EXECUTABLE]), "it holds a file of its own"],
		[
			same(c.plist_keys, [
				"CFBundleExecutable",
				"CFBundleIdentifier",
				"CFBundleName",
			]),
			"Info.plist differs in more than its name",
		],
		[code.length === 0, `other code: ${code.map(([p]) => p).join(", ")}`],
		[
			c.lines.some((l) => l.startsWith("Verified signed YENVerify ")),
			"its signature was not verified",
		],
	]);
}

const LAUNCHED =
	/^PASS launch, valid CLI setting, child arguments, and error recovery: (\[.+\])$/;

function launchFindings(r: WindowRecord): string[] {
	const orders = r.launch_defaults.lines.map((l) => LAUNCHED.exec(l)?.[1]);
	return failed([
		[
			orders.length === 2 &&
				new Set(orders).size === 2 &&
				!orders.includes(undefined),
			"not both launch orders passed",
		],
	]);
}

/** The fields of one mode's result line. */
function memoryResult(lines: string[], mode: string): Record<string, string> {
	const line = lines.find((l) =>
		l.startsWith(`SETTINGS_MEMORY_BENCHMARK_RESULT mode=${mode} `),
	);
	return Object.fromEntries(
		(line ?? "").split(" ").map((part) => part.split("=")),
	);
}

/** Settings that the run changes from their defaults before it first opens the window. */
const CHANGED = { copy_on_select: "false", tab_sidebar_mode: "persistent" };

function memoryFindings(r: WindowRecord, f: WindowFacts): string[] {
	const { host_inputs, lines } = r.settings_memory;
	const release = memoryResult(lines, "release");
	const retain = memoryResult(lines, "retain");
	const end = (result: Record<string, string>) =>
		Number(result.footprint_end ?? Number.NaN);
	return failed([
		[host_inputs === f.host_inputs, "the build has other sources"],
		[
			Number(release.iterations) >= 20 &&
				release.iterations === retain.iterations,
			"not 20 openings or more in each mode",
		],
		[release.window_retained_after_hide === "false", "the closed window stays"],
		[
			retain.window_retained_after_hide === "true",
			"the retain mode does not keep the window, so it compares nothing",
		],
		[end(release) <= end(retain), "it ends above the retain mode's footprint"],
		[
			[release, retain].every((mode) =>
				Object.entries(CHANGED).every(([key, value]) => mode[key] === value),
			),
			"a changed setting did not persist",
		],
		[
			lines.at(-1) === "Settings memory benchmark completed.",
			"the run did not finish",
		],
	]);
}

const GEOMETRY = [
	"window size",
	"icon size",
	"text size",
	"arrangement",
	"YEN.app position",
	"Applications position",
];

function layoutFindings(r: WindowRecord, f: WindowFacts): string[] {
	const { image_sha256, lines } = r.dmg_layout;
	const unread = GEOMETRY.filter(
		(part) => !lines.some((l) => l.startsWith(`OK: ${part} matches `)),
	);
	return failed([
		[
			image_sha256 !== "" && image_sha256 === f.image_sha256,
			"not the image that the release gates judged",
		],
		[unread.length === 0, `Finder did not show: ${unread.join(", ")}`],
		[!lines.some((l) => l.startsWith("X: ")), "a part is out of place"],
		[
			lines.at(-1) === "DMG layout verification passed.",
			"the script did not pass",
		],
	]);
}

/** Why each script's run proves nothing, by script; no reasons when it stands. */
function reasons(r: WindowRecord, f: WindowFacts): Record<string, string[]> {
	const commit =
		r.commit === f.commit ? [] : ["the record is of another candidate"];
	const copy = [...commit, ...copyFindings(r, f)];
	return {
		[COPY_SCRIPT]: copy,
		[LAUNCH_SCRIPT]: [...copy, ...launchFindings(r)],
		[MEMORY_SCRIPT]: [...commit, ...memoryFindings(r, f)],
		[LAYOUT_SCRIPT]: [...commit, ...layoutFindings(r, f)],
	};
}

export function windowFindings(
	r: WindowRecord | null,
	f: WindowFacts,
): string[] {
	if (!r) return [`${WINDOW_RECORD} is missing`];
	return Object.entries(reasons(r, f)).flatMap(([script, why]) =>
		why.map((w) => `${script}: ${w}`),
	);
}

const JUDGED: Record<string, string> = {
	[COPY_SCRIPT]: "with the candidate's code in its copy",
	[LAUNCH_SCRIPT]: "on that copy",
	[MEMORY_SCRIPT]: "on a Debug build of the candidate's sources",
	[LAYOUT_SCRIPT]: "on the finished image, with Finder",
};

/** The waits that the record ends. */
export function windowEnds(r: WindowRecord | null, f: WindowFacts): Ends {
	if (!r) return {};
	return Object.fromEntries(
		Object.entries(reasons(r, f))
			.filter(([, why]) => why.length === 0)
			.map(([script]) => [
				`run ${script}`,
				{
					file: WINDOW_RECORD,
					by: `${script.split("/").pop()} ${JUDGED[script]}`,
				},
			]),
	);
}

export function readWindowRecord(root: string): WindowRecord | null {
	const path = join(root, WINDOW_RECORD);
	return existsSync(path)
		? (JSON.parse(readFileSync(path, "utf8")) as WindowRecord)
		: null;
}

export function readWindowFacts(root: string): WindowFacts {
	const { receipt } = readBuild(root);
	const { changed } = readReceipt(root);
	return {
		commit: receipt.commit,
		manifest_sha256: receipt.bundle.manifest_sha256,
		host_inputs: receipt.host_inputs.sha256,
		image_sha256: readGatesRecord(root)?.image_sha256 ?? "",
		unsigned: Object.fromEntries(
			changed
				.filter((c) => c.kind === "macho")
				.map((c) => [c.path, c.built_unsigned_masked_sha256 ?? ""]),
		),
		signatures: changed
			.filter((c) => c.kind === "signature")
			.map((c) => c.path),
	};
}
