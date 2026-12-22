// Bash and zsh panes, the pane report, a loopback remote attach, window
// resize, repeated cycles, AppleScript, undo-close and saved windows of 1.313
// and the candidate, in disposable clones of the guest baseline
// (`_docs/16-rebuild.md` → Shells, AppleScript and cycles in the guest).
//
// One run is one clone, one app and one fixed list of steps
// (`lib/guest-auto.ts`). The `shell` runs send no Apple event. The `script`
// runs send theirs from a pane of the app, which macOS allows with no grant
// only when both sides have the same team identifier; a run that macOS blocks
// writes no record. The candidate of both families is the signed copy that the
// receipt names (`lib/signed-candidate.ts`).
//
// Usage:
//   bun scripts/rebuild/13-guest-automation.ts --run <name> --ssh <target> --work <scratch dir>
//     --forbid <user>,<host> [--tar <signed copy>] [--baseline yen-ref-base] [--repeat <n>]
//     A shell run writes `<name>-<n>.json` for its repeat n (1 to 3, default 1).
//   bun scripts/rebuild/13-guest-automation.ts           # write the values and rows
//   bun scripts/rebuild/13-guest-automation.ts --check   # judge the committed records offline

import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, machinePrivacyContext } from "../lib/rebuild-data";
import { readDecisions } from "../lib/rebuild-decisions";
import { forbidFromArgs, privateTokenFindings } from "./17-guest-evaluation";
import { DEFAULT_BASELINE } from "./19-guest-baseline";
import {
	type Context,
	cloneName,
	executeIn,
	install,
	parseParams,
	preflight,
	push,
	step,
} from "./28-guest-run";
import { waitIdle } from "./39-guest-survival";
import { writeChecked } from "./lib/checked-write";
import {
	AUTO_RUNS,
	type GuestStep,
	recordName,
	STEPS,
	stepsDigest,
} from "./lib/guest-auto";
import {
	AUTO_DIR,
	AUTO_KIND,
	AUTO_ROWS,
	type AutoRecord,
	autoRows,
	CAUSES,
	checkAuto,
	factsOf,
	readAuto,
	readAutoRows,
	recorded,
	refreshed,
	type Seen,
	stopReason,
	valuesOf,
} from "./lib/guest-auto-check";
import { builtFromTar, checkBuiltInstall } from "./lib/guest-built";
import { requireSafe } from "./lib/guest-remote";
import { identifyScript } from "./lib/guest-run";
import {
	type AppKind,
	replaceScript,
	stageCandidateScript,
	stageReleaseScript,
	survivalToolsScript,
} from "./lib/guest-survival";
import { expectedExe, type Pins, readPins } from "./lib/guest-survival-check";
import { argValue, checkWorkDir, REPO_ROOT } from "./lib/host";

type Built = ReturnType<typeof builtFromTar>;

/** Run one step; its markers also go to a log in the work folder, so a failed run can be read. */
function guestStep(
	ctx: Context,
	name: string,
	script: string,
	seconds = 300,
): Map<string, string> {
	const log = (text: string) =>
		appendFileSync(join(ctx.work, "markers.log"), `${text}\n`);
	try {
		const kv = step(ctx.steps, ctx.target, ctx.clone, name, script, seconds);
		log(`== ${name}\n${[...kv].map(([k, v]) => `${k}=${v}`).join("\n")}`);
		return kv;
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		log(`== ${name} FAILED ${why}`);
		// The shared runner names the last finished step, so the error names this one.
		throw new Error(`in ${name}: ${why}`);
	}
}

/** Install the pinned release and, for a candidate run, put the candidate in its place. */
function putInPlace(
	ctx: Context,
	app: AppKind,
	built: Built | null,
	pins: Pins,
): void {
	install(ctx);
	const g = (name: string, script: string) => guestStep(ctx, name, script);
	const release = g("sv-stage-release", stageReleaseScript());
	if (release.get("executable_sha256") !== pins.release.executable_sha256)
		throw new Error("the installed release is not the pinned executable");
	if (built) {
		push(ctx.target, ctx.clone, built.archive, "app.tgz");
		checkBuiltInstall(
			g(
				"sv-stage-candidate",
				stageCandidateScript(built.record.archive_sha256),
			),
			built.record,
		);
	}
	const r = g(`sv-replace-${app}`, replaceScript(app));
	if (
		r.get("installed_exe_sha256") !== expectedExe(pins, app) ||
		r.get("codesign") !== "verified"
	)
		throw new Error(`the installed bundle is not the ${app}`);
}

function guestPart(
	ctx: Context,
	app: AppKind,
	list: GuestStep[],
	built: Built | null,
	pins: Pins,
): { names: string[]; seen: Seen } {
	const id = guestStep(ctx, "identify", identifyScript());
	const names = [id.get("user") ?? "", id.get("host") ?? ""].filter(Boolean);
	if (names.length !== 2) throw new Error("guest names missing");
	guestStep(ctx, "sv-tools", survivalToolsScript());
	putInPlace(ctx, app, built, pins);
	const seen: Seen = {};
	for (const s of list) {
		const kv = guestStep(ctx, s.name, s.script, s.seconds);
		const stop = stopReason(s.name, kv);
		if (stop) throw new Error(stop);
		seen[s.name] = Object.fromEntries(
			[...kv].filter(([k]) => k !== "marker").map(([k, v]) => [k, recorded(v)]),
		);
	}
	return { names, seen };
}

/** The clone, the archive and the host's state for one run, and the run itself. */
function inClone<T>(
	name: string,
	app: AppKind,
	part: (ctx: Context, built: Built | null, pins: Pins) => T,
) {
	const target = argValue("--ssh") ?? "";
	const baseline = argValue("--baseline") ?? DEFAULT_BASELINE;
	const clone = cloneName(name);
	requireSafe(target, baseline);
	requireSafe(target, clone);
	const scratch = join(checkWorkDir(argValue("--work")), name);
	mkdirSync(scratch, { recursive: true });
	const pins = readPins(REPO_ROOT);
	const tar = argValue("--tar");
	if (app === "candidate" && !tar)
		throw new Error(`${name} needs --tar <signed copy>`);
	const built =
		app === "candidate" && tar
			? builtFromTar(REPO_ROOT, tar, join(scratch, "built"))
			: null;
	const params = parseParams(
		(flag) =>
			({ "--run-id": name, "--fixture": "fresh", "--sessions": "on" })[flag],
		[],
	);
	const waited = waitIdle(target);
	const hostBefore = preflight(target, baseline, clone);
	const ran = executeIn(target, baseline, clone, name, (s) =>
		part({ target, clone, params, work: scratch, steps: s }, built, pins),
	);
	return {
		...ran,
		scratch,
		waited,
		hostBefore,
		apps: {
			release: { ...pins.release },
			candidate: built && { ...pins.candidate },
		},
	};
}

/** Write a record's text, or keep it in scratch when it holds a private token. */
function writePrivate(
	text: string,
	scratch: string,
	forbid: string[],
	write: () => void,
): void {
	const findings = privateTokenFindings(text, {
		privacy: machinePrivacyContext(),
		forbid,
	});
	if (findings.length > 0) {
		writeFileSync(join(scratch, "rejected.json"), text);
		throw new Error(
			`record privacy findings: ${findings.map((x) => x.problem).join(", ")}`,
		);
	}
	write();
}

function runAuto(name: string, forbid: string[]): void {
	const run = AUTO_RUNS[name] as (typeof AUTO_RUNS)[string];
	const file = recordName(name, Number(argValue("--repeat") ?? "1"));
	const { result, boot, after, steps, scratch, waited, hostBefore, apps } =
		inClone(name, run.app, (ctx, built, pins) =>
			guestPart(ctx, run.app, STEPS[run.family], built, pins),
		);
	// Kept in scratch first, so a value that cannot be read loses no observation.
	writeFileSync(join(scratch, "seen.json"), canonicalJson(result.seen));
	const values = valuesOf(run.family, result.seen);
	const record: AutoRecord = {
		id: name,
		kind: AUTO_KIND,
		evidence: "executed",
		finished: true,
		generator: "scripts/rebuild/13-guest-automation.ts --run",
		steps_sha256: stepsDigest(run.family),
		apps,
		boot,
		cleanup: after,
		host_before: hostBefore,
		idle_wait_seconds: waited,
		steps: steps.map((s) => `${s.name} ${s.seconds}`),
		seen: result.seen,
		values,
	};
	const text = canonicalJson(record);
	writePrivate(text, scratch, [...forbid, ...result.names], () =>
		writeChecked(`${AUTO_DIR}/${file}.json`, text),
	);
	const facts = factsOf(run.family, values);
	for (const x of facts.filter((y) => !y.holds || !y.control_fails))
		console.log(
			`FAILS ${x.value}: ${x.got}, not ${x.want}; control ${x.control_got}`,
		);
	console.log(
		`RAN|guest-automation|run=${name} record=${file} facts=${facts.length} holds=${facts.filter((x) => x.holds).length} controls_failed=${facts.filter((x) => x.control_fails).length} deleted=${after.deleted}`,
	);
}

/** Judge the committed records offline; without `--check`, read their values again and write the rows first. */
function check(forbid: string[], write: boolean): void {
	if (write) {
		const files = readAuto(REPO_ROOT).map(refreshed);
		for (const f of files) writeChecked(f.path, f.text);
		writeChecked(
			AUTO_ROWS,
			autoRows(
				files,
				CAUSES,
				readAutoRows(REPO_ROOT),
				readDecisions(REPO_ROOT),
			),
		);
	}
	const report = checkAuto(REPO_ROOT, forbid);
	for (const line of report.kept) console.log(line);
	for (const line of report.errors) console.error(line);
	if (report.status === 0) console.log(report.receipt);
	else console.error(report.receipt);
	process.exitCode = report.status;
}

function main(): void {
	const forbid = forbidFromArgs();
	const name = argValue("--run");
	if (name === undefined) {
		check(forbid, !process.argv.includes("--check"));
		return;
	}
	if (forbid.length === 0)
		throw new Error("--run needs --forbid <guest-host user>,<guest-host name>");
	if (!(name in AUTO_RUNS))
		throw new Error(
			`--run must be one of ${Object.keys(AUTO_RUNS).join(", ")}`,
		);
	runAuto(name, forbid);
}

if (import.meta.main) main();
