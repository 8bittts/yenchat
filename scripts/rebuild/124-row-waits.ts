// Give each pending acceptance row what it waits for, and pass the rows that a
// test of this checkout proves (`_docs/16-rebuild.md` → What a row waits for).
// `lib/row-waits.ts` holds the table.
//
// Usage:
//   bun scripts/rebuild/124-row-waits.ts [--check | --release]
//   bun scripts/rebuild/124-row-waits.ts --native <capture.json>[,<capture.json>] --commit <sha>
//   bun scripts/rebuild/124-row-waits.ts --seen "step <n>" | "check <n>" [--but <row>[,<row>]] --image <dmg>
//   bun scripts/rebuild/124-row-waits.ts --reopen <row> | <script> --image <dmg>
//   bun scripts/rebuild/124-row-waits.ts --ran <script> --log <file> --image <dmg>
//
// `--release` is `--check` that also fails while a row waits for a run, a suite or
// a person that can come before the release; publish mode of /update-yen runs it.
// `--native` reads the captures of `50-native-lanes.ts`, writes the suites that
// passed and the outcome of each lane to `rebuild/native-lanes.json`, and ends
// each wait for one of them. Each capture must be of a run that passed on the
// sources of this tree, and the commit must hold those sources.
// `--seen` records what a person saw at a step of the sitting or a check on this
// Mac, and `--ran` a run that writes no record of its own (`lib/hand-record.ts`).
// Record only what the person said; `--but` names each row that was not so.
// `--reopen` takes back what a person saw for a row, or a run that failed later.
// Run it after every other generator that writes an entry set.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, sha256 } from "../lib/rebuild-data";
import { SESSION_DIR_FAMILY } from "./106-guest-session-dir";
import { writeChecked } from "./lib/checked-write";
import { readRecords } from "./lib/guest-run-family";
import {
	ESS_FILE,
	ESS_JUDGES,
	sessionRowsText,
} from "./lib/guest-sessions-ess";
import {
	HAND_RECORD,
	type HandRecord,
	readHandRecord,
	reopened,
	waitsAt,
	withRun,
	withSeen,
} from "./lib/hand-record";
import { argValue, git, REPO_ROOT, run } from "./lib/host";
import { hostInputPaths, hostInputs } from "./lib/host-inputs";
import { captureProblems, type LaneCapture } from "./lib/native-lanes";
import { readGatesRecord } from "./lib/release-gates";
import {
	NATIVE_RECORD,
	nativeRecord,
	openBeforeRelease,
	rowWaitFindings,
	waitWrites,
} from "./lib/row-waits";

/** The captures, when each is of a run that passed on the sources with the digest `inputs`. */
export function passedCaptures(paths: string, inputs: string): LaneCapture[] {
	const captures = paths
		.split(",")
		.map((p) => JSON.parse(readFileSync(p, "utf8")) as LaneCapture);
	const read = (path: string) => readFileSync(join(REPO_ROOT, path), "utf8");
	const problems = captures.flatMap((c) =>
		[
			...(c.host_inputs === inputs ? [] : ["ran on other sources"]),
			...captureProblems(c, read),
		].map((p) => `${c.lane}: ${p}`),
	);
	if (problems.length > 0) throw new Error(problems.join("; "));
	return captures;
}

function writeNative(paths: string): void {
	const inputs = hostInputs(REPO_ROOT).sha256;
	const captures = passedCaptures(paths, inputs);
	const commit = git(["rev-parse", "--verify", argValue("--commit") ?? ""]);
	const sources = hostInputPaths(REPO_ROOT);
	if (run("git", ["diff", "--quiet", commit, "--", ...sources]).status !== 0)
		throw new Error(
			`the app's sources at ${commit} are not those of this tree`,
		);
	writeChecked(
		NATIVE_RECORD,
		canonicalJson(nativeRecord(commit, inputs, captures)),
	);
}

function writeHand(): void {
	const place = argValue("--seen");
	const command = argValue("--ran");
	const reopen = argValue("--reopen");
	if (!place && !command && !reopen) return;
	const image = sha256(readFileSync(argValue("--image") ?? ""));
	if (image !== readGatesRecord(REPO_ROOT)?.image_sha256)
		throw new Error("the image is not the one of the release gates");
	const day = new Date().toISOString().slice(0, 10);
	let record: HandRecord = readHandRecord(REPO_ROOT) ?? {
		image_sha256: image,
		seen: {},
		ran: {},
	};
	if (reopen) record = reopened(record, reopen);
	if (place) {
		const rows = waitWrites(REPO_ROOT).flatMap((w) => w.rows);
		const but = (argValue("--but") ?? "").split(",").filter(Boolean);
		record = withSeen(record, rows, place, but, day);
		for (const { id, wait } of waitsAt(rows, place))
			console.log(`${but.includes(id) ? "OPEN" : "SEEN"} ${id}: ${wait}`);
	}
	if (command) {
		const log = readFileSync(argValue("--log") ?? "", "utf8");
		record = withRun(record, command, log, day);
	}
	writeChecked(HAND_RECORD, canonicalJson(record));
}

function checkModes(): boolean {
	const has = (flag: string) => process.argv.includes(flag);
	const checking = has("--check") || has("--release");
	const writers = ["--native", "--seen", "--ran", "--but"];
	if (checking && [...writers, "--reopen"].some(has))
		throw new Error("--check and --release are read-only");
	if (
		has("--reopen") &&
		(!argValue("--reopen") ||
			writers.some(has) ||
			process.argv.filter((a) => a === "--reopen").length !== 1)
	)
		throw new Error("use --reopen <row or script> --image <dmg> alone");
	return checking;
}

function guestJudgments(checking: boolean): string[] {
	const findings: string[] = [];
	const update = (path: string, text: string) => {
		if (readFileSync(join(REPO_ROOT, path), "utf8") === text) return;
		if (checking) findings.push(`${path} has stale guest judgments`);
		else writeChecked(path, text);
	};
	const judges = Object.fromEntries(
		Object.entries(ESS_JUDGES).filter(([, judge]) => judge.waits),
	);
	update(ESS_FILE, sessionRowsText(REPO_ROOT, { file: ESS_FILE, judges }));
	const records = readRecords(SESSION_DIR_FAMILY);
	for (const [path, judge] of Object.entries(SESSION_DIR_FAMILY.rows)) {
		const text = readFileSync(join(REPO_ROOT, path), "utf8");
		update(path, judge(text, records, REPO_ROOT));
	}
	return findings;
}

function main(): void {
	const checking = checkModes();
	const native = argValue("--native");
	if (native) writeNative(native);
	writeHand();
	const findings = guestJudgments(checking);
	const writes = waitWrites(REPO_ROOT);
	const rows = writes.flatMap((w) => w.rows);
	const release = process.argv.includes("--release");
	findings.push(...rowWaitFindings(rows, REPO_ROOT));
	if (release) findings.push(...openBeforeRelease(rows));
	for (const { path, text } of writes) {
		if (!checking) writeChecked(path, text);
		else if (readFileSync(join(REPO_ROOT, path), "utf8") !== text)
			findings.push(
				`${path} is stale: run bun scripts/rebuild/124-row-waits.ts`,
			);
	}
	for (const f of findings) console.error(`FAIL ${f}`);
	const pending = rows.filter((r) => r.status === "pending");
	const only = (kind: string) =>
		pending.filter((r) =>
			(r.waits_for as string[]).every((w) => w.startsWith(kind)),
		).length;
	const receipt = `rows=${rows.length} pending=${pending.length} suite_only=${only("suite")} run_only=${only("run")} person=${pending.filter((r) => (r.waits_for as string[]).some((w) => w.startsWith("person"))).length} findings=${findings.length}`;
	if (findings.length > 0) {
		console.error(`FAIL|row-waits|${receipt}`);
		process.exit(1);
	}
	console.log(`RAN|row-waits|${receipt}`);
}

if (import.meta.main) main();
