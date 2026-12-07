// Run guards for a comparison harness run (`_docs/16-rebuild.md` → Run guards).
//
//   bun scripts/rebuild/15-run-guard.ts check-plan --plan <plan.json>
//   bun scripts/rebuild/15-run-guard.ts before --plan <plan.json> --state <file> [--quiet <s>]
//   bun scripts/rebuild/15-run-guard.ts after --state <file> [--harness-pid <pid>] [--started <pid,...>]
//   bun scripts/rebuild/15-run-guard.ts mutate --state <file> --what control|canary
//
// `before` writes the session (digests and paths, never content) to a state
// file outside the repository; `after` reads it, compares and looks for
// leftovers. `mutate` writes one byte to the first control copy or canary,
// the run-level negative control: the next `after` must fail and name it.
// Each command prints a `RAN|run-guard|...` receipt, or `FAIL|run-guard|...`
// with every failing path and exits 1.

import {
	appendFileSync,
	existsSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { isAbsolute, join, relative } from "node:path";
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

function before(): void {
	const state = statePath();
	if (existsSync(state)) fail("before", [`state file ${state} already exists`]);
	const quiet = argValue("--quiet");
	try {
		const session = beforeRun(REPO_ROOT, readPlan(), {
			harnessPid: process.ppid,
			quietSeconds: quiet ? Number(quiet) : undefined,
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
	const watched =
		what === "control"
			? session.writes.controls[0]
			: session.writes.canaries[0];
	if (!watched || (what !== "control" && what !== "canary"))
		fail("mutate", ["--what must be control or canary"]);
	const file = firstFile(watched.path);
	if (!file) fail("mutate", [`no file under ${watched.path}`]);
	appendFileSync(file, "!");
	console.log(`RAN|run-guard|mutate what=${what} bytes=1`);
}

function firstFile(dir: string): string | null {
	for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
		a.name.localeCompare(b.name),
	)) {
		const path = join(dir, entry.name);
		if (entry.isFile()) return path;
		if (entry.isDirectory()) {
			const found = firstFile(path);
			if (found) return found;
		}
	}
	return null;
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
