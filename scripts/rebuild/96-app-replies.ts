// Compare the terminal query replies of the 1.313 app with those of the
// direct VT pane (`_docs/16-rebuild.md` → VT core replay → App query
// replies).
//
// The reference side is the two committed reply probes of
// `28-guest-run.ts` (`app-replies-off`, `app-replies-on`): the release in the
// guest, sessions off and on. `--direct --work <empty scratch dir>` makes the
// direct side: it verifies the pinned libghostty-vt release, stages the
// package in scratch as `93-vt-pane-run.ts` does, adds one scratch Swift test
// that runs the same first-prompt fragment in the pane's real login zsh on a
// real PTY, offscreen, and writes `rebuild/vt-replies/direct.json`.
// The default mode compares the three records and writes
// `rebuild/vt-replies/comparison.json` and the `app-query-replies` rows;
// `--check` reads the committed records offline, compares again, and fails on
// a broken rule or a stale file.
//
// Usage:
//   bun scripts/rebuild/96-app-replies.ts --direct --work <empty scratch dir>
//   bun scripts/rebuild/96-app-replies.ts [--check] [--forbid <user>,<host>]

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	machinePrivacyContext,
	sha256,
} from "../lib/rebuild-data";
import { forbidFromArgs, privateTokenFindings } from "./17-guest-evaluation";
import {
	buildRoot,
	fetchVerified,
	removeRoot,
	requireDisk,
	stagePackage,
	swift,
	swiftVersion,
} from "./93-vt-pane-run";
import {
	fragmentDigest,
	privacyText,
	QUERIES,
	queriesDigest,
	READER_WAITS,
	readReplyLines,
	repliesRcFragment,
} from "./lib/app-replies";
import {
	COMPARISON_RECORD,
	compareReplies,
	directProblems,
	ROWS_FILE,
	readRecords,
	replyRows,
} from "./lib/app-replies-compare";
import {
	DIRECT_PANE,
	DIRECT_RECORD,
	gridOf,
	PROBE_FILE,
	PROBE_SUITE,
	probeTestSource,
} from "./lib/app-replies-direct";
import { writeChecked } from "./lib/checked-write";
import { writeOrCheck } from "./lib/exit-data";
import { argValue, REPO_ROOT } from "./lib/host";
import { checkEmptyWork } from "./lib/official-release";
import {
	INPUTS_FILE,
	inputProblems,
	PACKAGE_DIR,
	readInputs,
	readSources,
} from "./lib/vt-pane-run";

/** Refuse to start while another build runs on this Mac. */
function requireNoBuild(): void {
	const r = spawnSync(
		"/usr/bin/pgrep",
		["-lf", "xcodebuild |zig build|swift-build|swift-frontend"],
		{
			encoding: "utf8",
			env: { NODE_ENV: "production", PATH: "/usr/bin:/bin" },
		},
	);
	if (r.status === 0 && r.stdout.trim() !== "")
		throw new Error("another build runs on this Mac; wait for it");
}

function direct(): void {
	const work = checkEmptyWork(argValue("--work"));
	requireDisk(work);
	requireNoBuild();
	const inputs = readInputs();
	const pin = JSON.parse(
		readFileSync(join(REPO_ROOT, "rebuild/reference.json"), "utf8"),
	).libghostty_vt;
	const problems = inputProblems(inputs, pin);
	if (problems.length > 0)
		throw new Error(`${INPUTS_FILE}: ${problems.join("; ")}`);
	const verified = fetchVerified(work, inputs);
	const root = buildRoot(work, "replies");
	const pkg = stagePackage(
		root,
		verified.xcframework,
		inputs.xcframework.link_as,
	);
	const test = probeTestSource();
	writeFileSync(join(pkg, PROBE_FILE), test);
	const home = join(root, "home");
	const dir = join(root, "evidence");
	const fragment = repliesRcFragment(dir);
	writeFileSync(join(home, ".zshrc"), fragment);
	const out = join(work, "replies.txt");
	const built = swift(
		root,
		pkg,
		["build", "--build-tests"],
		join(work, "build.log"),
	);
	if (built.status !== 0) throw new Error(`swift build exited ${built.status}`);
	const ran = swift(
		root,
		pkg,
		["test", "--skip-build", "--filter", PROBE_SUITE],
		join(work, "test.log"),
		{ YEN_REPLIES_HOME: home, YEN_REPLIES_DIR: dir, YEN_REPLIES_OUT: out },
	);
	const passed = /Test run with 1 test(?: in 1 suite)? passed/.test(ran.log);
	if (ran.status !== 0 || !passed)
		throw new Error(`the probe test exited ${ran.status} or did not pass`);
	const grid = gridOf(ran.log);
	if (!grid) throw new Error("the probe test printed no grid");
	if (!existsSync(out)) throw new Error("the probe test copied no reply file");
	const outcomes = readReplyLines(readFileSync(out, "latin1"));
	removeRoot(work, root);
	const record = canonicalJson({
		artifact: {
			header_version: verified.headerVersion,
			xcframework: inputs.xcframework.name,
			xcframework_sha256: inputs.xcframework.sha256,
		},
		evidence: "executed",
		generator: "scripts/rebuild/96-app-replies.ts --direct",
		grid,
		package_sources_sha256: sha256(
			canonicalJson(readSources(REPO_ROOT, PACKAGE_DIR)),
		),
		pane: DIRECT_PANE,
		probe_test_sha256: sha256(test),
		replies: {
			fragment_sha256: fragmentDigest(),
			outcomes,
			queries_sha256: queriesDigest(),
			reader_waits: { ...READER_WAITS },
		},
		swift: swiftVersion(),
		test: { exit: ran.status, passed: 1, suite: PROBE_SUITE },
		timing_claims: "none",
	});
	const findings = privateTokenFindings(privacyText(record, outcomes), {
		privacy: machinePrivacyContext(),
		forbid: forbidFromArgs(),
	});
	if (findings.length > 0)
		throw new Error(
			`direct record privacy findings: ${findings.map((f) => f.problem).join(", ")}`,
		);
	writeChecked(DIRECT_RECORD, record);
	const answered = Object.values(outcomes).filter(
		(o) => "replies" in o && o.replies.length > 0,
	).length;
	console.log(
		`RAN|app-replies|direct queries=${QUERIES.length} answered=${answered} grid=${grid.cols}x${grid.rows}`,
	);
}

function compare(check: boolean): void {
	const records = readRecords(REPO_ROOT);
	const problems = directProblems(REPO_ROOT, records, forbidFromArgs());
	const result = compareReplies(records);
	const all = [...problems, ...result.problems];
	for (const p of all) console.error(`FAIL|app-replies|${p}`);
	if (all.length > 0) {
		console.error(`FAIL|app-replies|findings=${all.length}`);
		process.exit(1);
	}
	const stale = writeOrCheck(
		REPO_ROOT,
		[
			[COMPARISON_RECORD, canonicalJson(result.record)],
			[ROWS_FILE, canonicalJsonl(replyRows(result))],
		],
		check,
	);
	if (check && stale > 0) {
		console.error(`FAIL|app-replies|stale=${stale}`);
		process.exit(1);
	}
	console.log(
		`RAN|app-replies|queries=${QUERIES.length} equal=${result.equal} differences=${result.differences.length} findings=${result.findings} ${check ? "stale=0" : `written=${stale}`}`,
	);
}

function main(): void {
	if (process.argv.includes("--direct")) direct();
	else compare(process.argv.includes("--check"));
}

if (import.meta.main) main();
