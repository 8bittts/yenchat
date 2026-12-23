#!/usr/bin/env bun
// Drive the verify copy on this Mac's screen for the acceptance rows that no
// command and no guest can prove, and judge what was read
// (`_docs/16-rebuild.md` → Person checks).
//
//   130 --list                                 the groups, their rows and their time
//   130 --group <N> --work <dir> [--app <YENVerify.app>] [--debug-work <dir>]
//   130 --record --work <dir>                  put the group files of the folder into the record
//   130 --check                                judge the committed record, with no app
//
// A group takes the screen for its time. It starts only when nobody has touched
// the Mac for 5 minutes, stops when somebody does, answers no prompt, and
// always quits the copy and puts its preferences back. It writes
// `<dir>/group-<N>.json` also when a row fails.
//
// Exit codes: 0 = every row of the group is proved, or the record stands; 1 = a
// row is open or the run stopped; 130 and 143 = stopped by a signal.

import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { canonicalJson } from "../lib/rebuild-data";
import { writeChecked } from "./lib/checked-write";
import { argValue, checkWorkDir, REPO_ROOT, run } from "./lib/host";
import { failureExitCode, watchSignals } from "./lib/interrupt";
import {
	fixtureEnvironment,
	launchIsolationProblems,
	SHARED_MAC_ENV,
} from "./lib/isolated-launch";
import {
	GROUPS,
	keyValues,
	PERSON_RECORD,
	type PersonRecord,
	type PersonRun,
	personFindings,
	readPersonRecord,
	rowReasons,
	rowStates,
	runReasons,
	type Values,
} from "./lib/person-checks";
import { type Build, Copy, debugBuild, verifyBuild } from "./lib/person-copy";
import { driveCopy, STEPS } from "./lib/person-groups";
import { HOST_STEPS } from "./lib/person-groups-hosts";
import { OUTSIDE_STEPS } from "./lib/person-groups-outside";
import { runGroup } from "./lib/person-run";
import { privateFindings } from "./lib/signed-candidate-check";
import { readWindowFacts } from "./lib/window-checks";

const VERIFY = ".local/state/yen/verify/YENVerify.app";
const facts = readWindowFacts(REPO_ROOT);

const fileOf = (work: string, group: string): string =>
	join(work, `group-${group}.json`);

function groupFiles(work: string): Record<string, PersonRun> {
	return Object.fromEntries(
		readdirSync(work)
			.map((name) => /^group-(\w+)\.json$/.exec(name))
			.filter((m): m is RegExpExecArray => m !== null)
			.map(([name, id]) => [
				id,
				JSON.parse(readFileSync(join(work, name), "utf8")) as PersonRun,
			]),
	);
}

function verify(): Build {
	return verifyBuild(
		resolve(argValue("--app") ?? join(homedir(), VERIFY)),
		facts,
	);
}

/** The copy's own list of default settings, read by its command line in an empty home. */
function defaults(build: Build): Values {
	const home = mkdtempSync("/tmp/yp1-");
	try {
		const env: NodeJS.ProcessEnv & Record<string, string> = {
			...fixtureEnvironment(SHARED_MAC_ENV, home),
			NODE_ENV: "production",
			PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
			YEN_CLI_SUPPORT_ACTIONS: "1",
		};
		const config = env.YEN_CONFIG_PATH ?? "";
		mkdirSync(dirname(config), { recursive: true });
		writeFileSync(config, "auto-update = off\n");
		const problems = launchIsolationProblems(env, SHARED_MAC_ENV, home);
		if (problems.length > 0) throw new Error(problems.join("; "));
		const shown = run(
			join(build.path, "Contents/MacOS", build.process),
			["+show-config", "--default"],
			{ cwd: home, env },
		);
		const lines = shown.stdout.split("\n");
		const line = lines.filter((l) => l.startsWith("undo-timeout ="));
		if (shown.status !== 0 || line.length !== 1)
			throw new Error(`the list was not printed: ${shown.stderr.trim()}`);
		return { "undo.default": line[0] ?? "" };
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
}

/** A group that starts no app. */
function windowless(id: string, build: Build, work: string): PersonRun {
	const scratch = mkdtempSync(join(work, "identify-"));
	try {
		return {
			...build.identify(scratch),
			values: id === "cli" ? defaults(build) : keyValues(groupFiles(work)),
			faults: {},
			keys: [],
			end: {
				idle_at_start: 0,
				seconds: 0,
				stopped_by: "no app",
				prefs: "not touched",
				clipboard: "not read",
				problems: [],
			},
		};
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}

async function driven(
	id: string,
	build: Build,
	work: string,
): Promise<PersonRun> {
	const steps = STEPS[id] ?? HOST_STEPS[id] ?? OUTSIDE_STEPS[id];
	if (!steps) throw new Error(`group ${id} has no steps`);
	// The driver builds its helper and keeps its backups here; a failed restore leaves them.
	const scratch = mkdtempSync(join(work, `run-${id}-`));
	const copy = new Copy(build, scratch);
	driveCopy(copy);
	const made = await runGroup(id, copy, steps);
	if (made.end.prefs === "restored" && made.end.problems.length === 0)
		rmSync(scratch, { recursive: true, force: true });
	else console.error(`kept ${scratch}`);
	return made;
}

async function group(id: string): Promise<number> {
	const plan = GROUPS[id];
	if (!plan) throw new Error(`no group ${id}; --list names them`);
	if (plan.asks && !process.argv.includes("--allowed"))
		throw new Error(`group ${id} needs --allowed: ${plan.asks}`);
	const work = checkWorkDir(argValue("--work"));
	const debug = argValue("--debug-work");
	if (plan.app === "debug" && !debug)
		throw new Error("group 6a needs --debug-work <dir>");
	const build =
		plan.app === "debug" ? debugBuild(resolve(debug ?? ""), facts) : verify();
	const made =
		plan.app === "none"
			? windowless(id, build, work)
			: await driven(id, build, work);
	writeFileSync(fileOf(work, id), canonicalJson(made));
	return report(id, made);
}

function report(id: string, made: PersonRun): number {
	const plan = GROUPS[id];
	if (!plan) throw new Error(`no group ${id}`);
	for (const [key, value] of Object.entries(made.values))
		console.log(`  ${key} = ${value}`);
	const run = runReasons(id, made, facts);
	for (const why of run) console.log(`RUN ${id}: ${why}`);
	const open = Object.entries(plan.rows).map(([row, wants]) => {
		const why = [...run, ...rowReasons(row, wants, made)];
		console.log(
			why.length > 0
				? `OPEN ${row}: ${why.join("; ")}`
				: `PASS ${row}: ${wants.length} values`,
		);
		return why.length;
	});
	const passed = open.filter((n) => n === 0).length;
	console.log(
		`group ${id}: ${passed} of ${open.length} rows in ${made.end.seconds} of ${plan.seconds} s, ended by ${made.end.stopped_by}, preferences ${made.end.prefs}`,
	);
	return passed === open.length ? 0 : 1;
}

function record(): void {
	const work = checkWorkDir(argValue("--work"));
	const found = groupFiles(work);
	if (Object.keys(found).length === 0) throw new Error("no group file");
	const old = readPersonRecord(REPO_ROOT);
	const groups = {
		...(old?.commit === facts.commit ? old.groups : {}),
		...found,
	};
	// Its values follow from the other groups, so it is made again with them.
	if (groups["6b"])
		groups["6b"] = { ...groups["6b"], values: keyValues(groups) };
	const made: PersonRecord = { commit: facts.commit, groups };
	const text = canonicalJson(made);
	const problems = [
		...privateFindings(REPO_ROOT, text),
		...personFindings(made, facts),
	];
	if (problems.length > 0) throw new Error(problems.join("\n"));
	writeChecked(PERSON_RECORD, text);
}

function check(): number {
	if (!existsSync(join(REPO_ROOT, PERSON_RECORD)))
		throw new Error(`${PERSON_RECORD} is missing`);
	const kept = readPersonRecord(REPO_ROOT);
	const findings = personFindings(kept, facts);
	for (const finding of findings) console.error(`FAIL ${finding}`);
	const states = rowStates(kept, facts);
	for (const { group: id, row, open } of states)
		if (open.length > 0) console.log(`OPEN ${id} ${row}: ${open.join("; ")}`);
	const proved = states.filter(({ open }) => open.length === 0);
	console.log(
		`person checks: ${proved.length} of ${states.length} rows proved, ${Object.keys(kept?.groups ?? {}).length} groups recorded, ${findings.length} findings`,
	);
	return findings.length > 0 ? 1 : 0;
}

function list(): number {
	for (const [id, plan] of Object.entries(GROUPS).sort())
		console.log(
			`${id.padEnd(4)}${String(plan.seconds).padStart(4)} s  ${plan.title}${plan.asks ? ` [--allowed: ${plan.asks}]` : ""}\n           ${Object.keys(plan.rows).join(", ")}`,
		);
	return 0;
}

async function main(): Promise<number> {
	const id = argValue("--group");
	if (process.argv.includes("--list")) return list();
	if (id) return group(id);
	if (process.argv.includes("--record")) record();
	return check();
}

watchSignals();
try {
	process.exitCode = await main();
} catch (error) {
	console.error((error as Error).message);
	process.exitCode = failureExitCode();
}
