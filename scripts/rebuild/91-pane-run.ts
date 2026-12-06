// Build the throwaway pane (rebuild/pane) on the pinned libghostty-vt
// XCFramework, run its headless script once, and copy the report, three
// frames and provisional measurements into rebuild/pane/evidence
// (`_docs/16-rebuild.md` → Throwaway pane). The build and the run happen in
// the scratch folder; a failed build or a failed expectation exits non-zero.
//
// Usage: bun scripts/rebuild/91-pane-run.ts --work <scratch dir>

import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	cpSync,
	mkdirSync,
	readFileSync,
	statSync,
	symlinkSync,
} from "node:fs";
import { cpus, loadavg } from "node:os";
import { dirname, join, relative } from "node:path";
import { canonicalJson } from "../lib/rebuild-data";
import { writeChecked } from "./lib/checked-write";
import {
	argValue,
	checkWorkDir,
	freshDir,
	mustRun,
	REPO_ROOT,
} from "./lib/host";
import {
	EVIDENCE_DIR,
	FRAMES,
	PANE_DIR,
	PANE_LOCAL_ONLY,
	REPORT_FILE,
	RUN_FILE,
} from "./lib/pane";
import { fetchRelease } from "./lib/vt-release";

// The pane binary itself runs from an empty environment; the shell it starts
// gets only the variables the pane sets.
const BASE_ENV: NodeJS.ProcessEnv = {
	NODE_ENV: "production",
	PATH: "/usr/bin:/bin:/usr/sbin",
};
const BUILD_ENV: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "production" };

/** Copy the package sources into a fresh folder and link the framework. */
function stagePackage(work: string, xcframework: string): string {
	const pkg = join(freshDir(work, "pane-build"), "pkg");
	// Leave out the evidence and anything a local build left in the package
	// folder, so the build starts clean.
	cpSync(join(REPO_ROOT, PANE_DIR), pkg, {
		recursive: true,
		filter: (src) => {
			const rel = relative(join(REPO_ROOT, PANE_DIR), src);
			return !PANE_LOCAL_ONLY.some(
				(name) => rel === name || rel.startsWith(`${name}/`),
			);
		},
	});
	symlinkSync(xcframework, join(pkg, "GhosttyVt.xcframework"));
	return pkg;
}

function cleanBuild(pkg: string): { seconds: number; binary: string } {
	const args = ["build", "-c", "release", "--arch", "arm64"];
	const env = BUILD_ENV;
	const start = performance.now();
	const result = spawnSync("swift", args, { cwd: pkg, env, encoding: "utf8" });
	const seconds = (performance.now() - start) / 1000;
	if (result.status !== 0) {
		throw new Error(`swift build exited ${result.status}: ${result.stderr}`);
	}
	const binDir = mustRun("swift", [...args, "--show-bin-path"], {
		cwd: pkg,
		env,
	}).trim();
	return { seconds, binary: join(binDir, "pane") };
}

/** Run the script under /usr/bin/time -l for wall time and peak memory. */
function runHeadless(
	binary: string,
	work: string,
): { out: string; peakRssBytes: number; wallSeconds: number } {
	const root = freshDir(work, "pane-run");
	const home = join(root, "home");
	const out = join(root, "out");
	mkdirSync(home);
	mkdirSync(out);
	const result = spawnSync(
		"/usr/bin/time",
		["-l", binary, "--headless", "--home", home, "--out", out],
		{ cwd: home, env: BASE_ENV, encoding: "utf8" },
	);
	const rss = result.stderr.match(/(\d+)\s+maximum resident set size/);
	const real = result.stderr.match(/([\d.]+)\s+real/);
	if (result.status !== 0 || !rss || !real) {
		throw new Error(
			`pane exited ${result.status}: ${result.stdout}${result.stderr}`,
		);
	}
	return {
		out,
		peakRssBytes: Number(rss[1]),
		wallSeconds: Number(real[1]),
	};
}

function main(): void {
	const work = checkWorkDir(argValue("--work"));
	const release = fetchRelease(work);
	const xcframework = dirname(dirname(release.headers));
	const pkg = stagePackage(work, xcframework);
	const build = cleanBuild(pkg);
	const run = runHeadless(build.binary, work);
	const report = JSON.parse(
		readFileSync(join(run.out, "report.json"), "utf8"),
	) as {
		checks_failed: number;
		measurements: Record<string, unknown>;
	};
	if (report.checks_failed !== 0) throw new Error("the report has failures");
	mkdirSync(join(REPO_ROOT, EVIDENCE_DIR), { recursive: true });
	writeChecked(REPORT_FILE, canonicalJson(report));
	for (const frame of FRAMES) {
		copyFileSync(join(run.out, frame), join(REPO_ROOT, EVIDENCE_DIR, frame));
	}
	const swiftVersion = mustRun("swift", ["--version"], {
		env: BUILD_ENV,
	})
		.split("\n")
		.find((line) => line.includes("Swift version"));
	writeChecked(
		RUN_FILE,
		canonicalJson({
			clean_build_seconds: Number(build.seconds.toFixed(2)),
			cpu_count: cpus().length,
			executable_bytes: statSync(build.binary).size,
			headless_peak_rss_bytes: run.peakRssBytes,
			headless_wall_seconds: run.wallSeconds,
			load_average_1m: Number((loadavg()[0] ?? 0).toFixed(2)),
			provisional: true,
			provisional_reason:
				"Taken on a machine loaded by other agents; final numbers come later from a quiet machine.",
			swift_version: swiftVersion?.trim() ?? null,
			xcframework_sha256: release.xcframeworkZip.sha256,
		}),
	);
	console.log(
		`RAN|pane-run|checks_failed=0 build_s=${build.seconds.toFixed(1)} rss=${run.peakRssBytes}`,
	);
}

if (import.meta.main) main();
