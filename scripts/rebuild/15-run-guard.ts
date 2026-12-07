// Run guards for a comparison harness run (`_docs/16-rebuild.md` → Run guards).
//
//   bun scripts/rebuild/15-run-guard.ts check-plan --plan <plan.json>
//   bun scripts/rebuild/15-run-guard.ts before --plan <plan.json> --state <file> [--quiet <s>] [--class-dirs <fixed>,<temp>]
//   bun scripts/rebuild/15-run-guard.ts after --state <file> [--harness-pid <pid>] [--started <pid,...>]
//   bun scripts/rebuild/15-run-guard.ts mutate --state <file> --what control|canary
//
// `before` writes the session (digests and paths, never content) to a state
// file outside the repository; `after` reads it, compares and looks for
// leftovers. `mutate` writes one byte to the first control copy or canary,
// the run-level negative control: the next `after` must fail and name it.
// Each command prints a `RAN|run-guard|...` receipt, or `FAIL|run-guard|...`
// with every failing path and exits 1.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, relative } from "node:path";
import { argValue, REPO_ROOT } from "./lib/host";
import {
	afterReceipt,
	afterRun,
	beforeReceipt,
	beforeRun,
	checkPlan,
	type GuardSession,
	planReceipt,
	RunGuardRefused,
	recordStarted,
} from "./lib/run-guard";
import type { RunPlan } from "./lib/run-guard-plan";
import { procInfo } from "./lib/run-guard-proc";
import { type CanaryClass, mutateWatched } from "./lib/run-guard-writes";

function fail(command: string, problems: string[]): never {
	for (const problem of problems)
		console.error(`FAIL|run-guard|${command}|${problem}`);
	process.exit(1);
}

function readPlan(): RunPlan {
	const path = argValue("--plan");
	if (!path || !existsSync(path))
		fail("plan", [`--plan names no file: ${path}`]);
	return JSON.parse(readFileSync(path, "utf8")) as RunPlan;
}

function statePath(): string {
	const path = argValue("--state");
	if (!path || !isAbsolute(path))
		fail("state", ["--state needs an absolute path"]);
	if (!relative(REPO_ROOT, path).startsWith(".."))
		fail("state", ["--state must be outside the repository"]);
	return path;
}

function pidList(value: string | undefined): number[] {
	if (!value) return [];
	return value.split(",").map((part) => {
		const pid = Number(part);
		if (!Number.isInteger(pid) || pid <= 0) fail("after", [`bad pid ${part}`]);
		return pid;
	});
}

/**
 * `--class-dirs <fixed>,<temp>` places the record's class paths in stand-in
 * folders instead of /tmp and the per-user temporary folder; tests use it.
 */
function classDirs(): Record<CanaryClass, string> | undefined {
	const value = argValue("--class-dirs");
	if (value === undefined) return undefined;
	const [fixed, temp, ...rest] = value.split(",");
	if (
		!fixed ||
		!temp ||
		rest.length > 0 ||
		!isAbsolute(fixed) ||
		!isAbsolute(temp)
	)
		fail("before", ["--class-dirs takes two absolute folders: <fixed>,<temp>"]);
	return { "fixed-paths": fixed, "temporary-files": temp };
}

function before(): void {
	const state = statePath();
	if (existsSync(state)) fail("before", [`state file ${state} already exists`]);
	const quiet = argValue("--quiet");
	try {
		const session = beforeRun(REPO_ROOT, readPlan(), {
			harnessPid: process.ppid,
			quietSeconds: quiet ? Number(quiet) : undefined,
			classDirs: classDirs(),
		});
		writeFileSync(state, JSON.stringify(session));
		console.log(beforeReceipt(session));
	} catch (error) {
		if (error instanceof RunGuardRefused) fail("before", error.problems);
		throw error;
	}
}

function after(): void {
	const state = statePath();
	if (!existsSync(state))
		fail("after", [`no state file ${state}; run before first`]);
	const session = JSON.parse(readFileSync(state, "utf8")) as GuardSession;
	const harness = argValue("--harness-pid");
	if (harness) session.harness_pid = pidList(harness)[0] as number;
	for (const pid of pidList(argValue("--started")))
		if (procInfo(pid)) recordStarted(session, pid);
	const report = afterRun(session);
	if (!report.passed) fail("after", report.problems);
	console.log(afterReceipt(report));
}

function mutate(): void {
	const session = JSON.parse(readFileSync(statePath(), "utf8")) as GuardSession;
	const what = argValue("--what");
	if (what !== "control" && what !== "canary")
		fail("mutate", ["--what must be control or canary"]);
	try {
		mutateWatched(session.writes, what);
	} catch (error) {
		fail("mutate", [(error as Error).message]);
	}
	console.log(`RAN|run-guard|mutate what=${what} bytes=1`);
}

function main(): void {
	const command = process.argv[2];
	if (command === "check-plan") {
		const report = checkPlan(REPO_ROOT, readPlan());
		if (report.problems.length > 0) fail("check-plan", report.problems);
		console.log(planReceipt(report));
	} else if (command === "before") before();
	else if (command === "after") after();
	else if (command === "mutate") mutate();
	else fail("usage", ["the command is check-plan, before, after or mutate"]);
}

if (import.meta.main) main();
