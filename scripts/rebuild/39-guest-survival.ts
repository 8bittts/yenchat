// Session survival across an in-place replacement of the app and a rollback,
// in a disposable clone of the guest baseline (`_docs/16-rebuild.md` →
// Session survival in the guest).
//
// One run is one clone: it installs the pinned 1.313 release, stages it and,
// when the plan needs it, the candidate clean root's bundle, prepares a pane
// shell that proves itself (`lib/guest-survival.ts`), launches the app with
// persistent sessions on, and then for each planned transition ends the app
// (a quit the app handles, or SIGKILL to the recorded pid), replaces the
// bundle in place, relaunches it and samples the facts again. The record is
// `rebuild/guest/probes/<run>.json` with `kind: session-survival`; the other
// readers of that folder skip it by that field.
//
// Usage:
//   bun scripts/rebuild/39-guest-survival.ts --run <sv-same|sv-upgrade|sv-upgrade-kill|sv-killed>
//     --ssh <target> --work <scratch dir> --forbid <user>,<host> [--tar <candidate tar>] [--baseline yen-ref-base]
//   bun scripts/rebuild/39-guest-survival.ts [--check] [--forbid <user>,<host>]
//
// The default mode writes `rebuild/rows/session-survival.jsonl` from the
// committed records; `--check` judges every record offline and compares the
// rows (`lib/guest-survival-check.ts`). A run reaches the guest host by name,
// so it needs `--forbid` with that host's user and host names; the offline
// modes take it as an option, as the other guest checks do.

import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, machinePrivacyContext } from "../lib/rebuild-data";
import { forbidFromArgs, privateTokenFindings } from "./17-guest-evaluation";
import { DEFAULT_BASELINE } from "./19-guest-baseline";
import {
	type Context,
	checkoutCli,
	cloneName,
	executeIn,
	install,
	parseParams,
	preflight,
	push,
	type Step,
	step,
} from "./28-guest-run";
import { writeChecked } from "./lib/checked-write";
import { builtFromTar, checkBuiltInstall } from "./lib/guest-built";
import { LIMACTL, requireSafe, ssh, sshBytes } from "./lib/guest-remote";
import {
	cliExtractScript,
	identifyScript,
	sessionsScript,
} from "./lib/guest-run";
import {
	type AppKind,
	CLIENT_WAIT_SECONDS,
	collectSurvivalScript,
	counterSeries,
	DWELL_SECONDS,
	dwellScript,
	endAppScript,
	endDaemonScript,
	launchAppScript,
	READY_WAIT_SECONDS,
	readyScript,
	replaceScript,
	type Sample,
	type StateSnapshot,
	sampleOf,
	sampleScript,
	stageCandidateScript,
	stageReleaseScript,
	stateOf,
	stateScript,
	survivalHomeScript,
	survivalToolsScript,
	trapOf,
	trapScript,
	waitClientScript,
} from "./lib/guest-survival";
import {
	COUNTER_GAP_SECONDS,
	checkFindings,
	expectedExe,
	failedFacts,
	type Observed,
	type Pins,
	type PlannedTransition,
	pinsOfBuild,
	readPins,
	readSurvivalRecords,
	type SetLine,
	SURVIVAL_KIND,
	SURVIVAL_ROWS,
	SURVIVAL_RUNS,
	type SurvivalPlan,
	survivalRows,
	type TransitionRecord,
} from "./lib/guest-survival-check";
import { argValue, checkWorkDir, REPO_ROOT } from "./lib/host";

const PROBES_DIR = "rebuild/guest/probes";
/** The longest the harness waits for another guest on the guest host to stop. */
const IDLE_WAIT_SECONDS = 90 * 60;

/** Wait while any Lima instance on the guest host runs; one guest at a time. */
export function waitIdle(target: string): number {
	const start = Date.now();
	for (;;) {
		const list = ssh(
			target,
			`${LIMACTL} list --format '{{.Name}} {{.Status}}'`,
		);
		if (list.status !== 0)
			throw new Error(`limactl list exited ${list.status}`);
		const running = list.stdout
			.split("\n")
			.filter((l) => / Running$/.test(l.trim()));
		const waited = Math.round((Date.now() - start) / 1000);
		if (running.length === 0) return waited;
		if (waited > IDLE_WAIT_SECONDS)
			throw new Error(`another instance kept running for ${waited} s`);
		console.log(
			`WAIT|guest-survival|running=${running.length} waited=${waited}`,
		);
		Bun.sleepSync(60_000);
	}
}

interface Raw {
	user: string;
	host: string;
	set: SetLine;
	release: Map<string, string>;
	candidate: Map<string, string> | null;
	transitions: Omit<TransitionRecord, "counter" | "result" | "failed">[];
	states: StateSnapshot[];
	ran: AppKind[];
	counterText: string;
	/** Each app pid's AppKit restore decision from the unified log (`hasPersistentStateToRestore`). */
	restored: Map<number, boolean>;
	t0: number;
}

/** Stream the survival folder to local scratch; best effort on a failed run. */
function collectTo(target: string, clone: string, dest: string): Buffer | null {
	const tar = sshBytes(
		target,
		`${LIMACTL} shell --workdir / ${clone} /bin/sh -s`,
		collectSurvivalScript(),
		600,
	);
	if (tar.status !== 0 || tar.stdout.length === 0) return null;
	writeFileSync(dest, tar.stdout);
	return tar.stdout;
}

/** Read one file of a collected `sv` tar. */
function fromTar(tgz: string, name: string): string {
	const r = spawnSync("/usr/bin/tar", ["-xzOf", tgz, `sv/${name}`], {
		maxBuffer: 64 * 1024 * 1024,
	});
	if (r.status !== 0) throw new Error(`sv/${name} is not in the collection`);
	return r.stdout.toString("utf8");
}

class GuestRun {
	readonly steps: Step[];
	constructor(
		private readonly ctx: Context,
		private readonly scratch: string,
	) {
		this.steps = ctx.steps;
	}

	g(name: string, script: string, timeout = 900): Map<string, string> {
		return step(
			this.steps,
			this.ctx.target,
			this.ctx.clone,
			name,
			script,
			timeout,
		);
	}

	sample(label: string, shellPid: number, daemonPid = 0): Sample {
		return sampleOf(
			this.g(`sv-sample-${label}`, sampleScript(label, daemonPid)),
			label,
			shellPid,
		);
	}

	trap(label: string, shellStart: number | null) {
		if (shellStart === null)
			throw new Error("no shell start to check before the trap");
		return trapOf(this.g(`sv-trap-${label}`, trapScript(label, shellStart)));
	}

	state(label: string): StateSnapshot {
		return stateOf(this.g(`sv-state-${label}`, stateScript(label)), label);
	}

	collect(): string {
		const dest = join(this.scratch, "sv.tgz");
		if (!collectTo(this.ctx.target, this.ctx.clone, dest))
			throw new Error("the survival folder was not collected");
		return dest;
	}
}

function stageApps(
	run: GuestRun,
	ctx: Context,
	built: ReturnType<typeof builtFromTar> | null,
	pins: Pins,
): { release: Map<string, string>; candidate: Map<string, string> | null } {
	install(ctx);
	const release = run.g("sv-stage-release", stageReleaseScript());
	if (release.get("executable_sha256") !== pins.release.executable_sha256)
		throw new Error("the installed release is not the pinned executable");
	if (!built) return { release, candidate: null };
	push(ctx.target, ctx.clone, built.archive, "app.tgz");
	const candidate = run.g(
		"sv-stage-candidate",
		stageCandidateScript(built.record.archive_sha256),
	);
	checkBuiltInstall(candidate, built.record);
	if (candidate.get("executable_sha256") !== pins.candidate.executable_sha256)
		throw new Error("the staged candidate is not the pinned executable");
	return { release, candidate };
}

function setOf(kv: Map<string, string>): SetLine {
	const pid = Number(kv.get("set_pid"));
	const session = kv.get("set_session");
	if (
		!Number.isInteger(pid) ||
		pid < 1 ||
		(session !== "present" && session !== "none")
	)
		throw new Error("the fragment wrote no set line");
	return {
		digest: kv.get("set_digest") ?? "",
		pid,
		session,
		nonce_type: kv.get("nonce_type") ?? "",
	};
}

/** One planned transition: end, sample, snapshot, [end the daemon], replace, relaunch, wait, sample. */
function transition(
	run: GuestRun,
	tp: PlannedTransition,
	from: AppKind,
	before: Observed,
	set: SetLine,
	launch: number,
	pins: Pins,
	states: StateSnapshot[],
): Omit<TransitionRecord, "counter" | "result" | "failed"> {
	const b = before.sample;
	if (b.app.start === null || b.daemon.pid === null)
		throw new Error(`${tp.id}: the before sample has no app start or daemon`);
	const end = run.g(
		`sv-end-${tp.id}`,
		endAppScript(tp.end, b.app.start, tp.id),
		200,
	);
	const gone = run.sample(`gone-${tp.id}`, set.pid, b.daemon.pid);
	states.push(run.state(`s${states.length}`));
	let daemonEnd: TransitionRecord["daemon_end"] = null;
	if (tp.endDaemon) {
		if (b.daemon.start === null) throw new Error("no daemon start");
		const d = run.g(
			"sv-end-daemon",
			endDaemonScript(b.daemon.pid, b.daemon.start),
		);
		daemonEnd = {
			daemon_gone: d.get("daemon_gone") === "yes",
			shell_gone: d.get("shell_gone") === "yes",
		};
	}
	if (tp.to !== from) {
		const r = run.g(`sv-replace-${tp.to}`, replaceScript(tp.to));
		if (
			r.get("installed_exe_sha256") !== expectedExe(pins, tp.to) ||
			r.get("codesign") !== "verified"
		)
			throw new Error(`${tp.id}: the replaced bundle is not the ${tp.to}`);
	}
	run.g(`sv-launch-${launch}`, launchAppScript(launch), 120);
	const wait = run.g(
		`sv-wait-${tp.id}`,
		waitClientScript(tp.id),
		CLIENT_WAIT_SECONDS + 120,
	);
	const after = run.sample(`after-${tp.id}`, set.pid, b.daemon.pid);
	const afterTrap = run.trap(`after-${tp.id}`, b.shell.start);
	return {
		id: tp.id,
		from,
		to: tp.to,
		end: {
			method: tp.end,
			ended_by: end.get("ended_by") ?? "none",
			quit_request: end.get("quit_request") ?? null,
		},
		daemon_end: daemonEnd,
		replaced: tp.to !== from,
		client_wait: {
			found: wait.get("client_found") === "yes",
			seconds: Number(wait.get("client_wait_seconds")),
		},
		before,
		gone: { sample: gone },
		after: { sample: after, trap: afterTrap },
		expect: tp.expect,
	};
}

/** The guest part of one run; on a failure the survival folder still goes to scratch. */
function guestPart(
	ctx: Context,
	plan: SurvivalPlan,
	built: ReturnType<typeof builtFromTar> | null,
	cli: ReturnType<typeof checkoutCli>,
	pins: Pins,
	scratch: string,
): Raw {
	const run = new GuestRun(ctx, scratch);
	try {
		const id = run.g("identify", identifyScript());
		run.g("sv-tools", survivalToolsScript());
		const apps = stageApps(run, ctx, built, pins);
		if (plan.start !== "release")
			throw new Error("a run starts with the release");
		push(ctx.target, ctx.clone, cli.archive, "cli.tgz");
		run.g("cli", cliExtractScript(cli.record.archive_sha256, cli.record.files));
		run.g("sv-home", survivalHomeScript());
		const sessions = run.g("sessions", sessionsScript(true));
		if (
			sessions.get("sessions_type") !== "boolean" ||
			sessions.get("sessions_value") !== "1"
		)
			throw new Error("the sessions preference is not a true Boolean");
		const states: StateSnapshot[] = [run.state("s0")];
		run.g("sv-launch-1", launchAppScript(1), 120);
		const set = setOf(
			run.g("sv-ready", readyScript(), READY_WAIT_SECONDS + 60),
		);
		let sample = run.sample("start", set.pid);
		let before: Observed = { sample };
		let current: AppKind = plan.start;
		const ran: AppKind[] = [current];
		const transitions: Raw["transitions"] = [];
		for (const [i, tp] of plan.transitions.entries()) {
			run.g(`sv-dwell-${tp.id}`, dwellScript(tp.id), DWELL_SECONDS + 60);
			const b = run.sample(
				`before-${tp.id}`,
				set.pid,
				before.sample.daemon.pid ?? 0,
			);
			before = {
				sample: b,
				trap: run.trap(`before-${tp.id}`, sample.shell.start),
			};
			const t = transition(run, tp, current, before, set, i + 2, pins, states);
			transitions.push(t);
			before = t.after;
			sample = t.after.sample;
			current = tp.to;
			ran.push(current);
		}
		if (sample.app.alive && sample.app.start !== null)
			run.g(
				"sv-end-final",
				endAppScript("kill", sample.app.start, "final"),
				200,
			);
		states.push(run.state(`s${states.length}`));
		const tgz = run.collect();
		return {
			user: id.get("user") ?? "",
			host: id.get("host") ?? "",
			set,
			release: apps.release,
			candidate: apps.candidate,
			transitions,
			states,
			ran,
			counterText: fromTar(tgz, "counter.txt"),
			restored: restoredOf(fromTar(tgz, "app-log.txt")),
			t0: Number(fromTar(tgz, "t0.txt").trim()),
		};
	} catch (error) {
		collectTo(ctx.target, ctx.clone, join(scratch, "failed-sv.tgz"));
		throw error;
	}
}

/** Each app pid's AppKit restore decision; the log lines stay in scratch. */
export function restoredOf(log: string): Map<number, boolean> {
	const out = new Map<number, boolean>();
	for (const m of log.matchAll(
		/yen\[(\d+)\]: .*hasPersistentStateToRestore=([01])/g,
	))
		out.set(Number(m[1]), m[2] === "1");
	return out;
}

/** Each launch: the app it ran, its pid and whether AppKit had saved state to restore. */
function launchesOf(raw: Raw) {
	const pids = [
		raw.transitions[0]?.before.sample.app.pid ?? null,
		...raw.transitions.map((t) => t.after.sample.app.pid),
	];
	return pids.map((pid, i) => ({
		app: raw.ran[i] ?? null,
		pid,
		restored_state: pid === null ? null : (raw.restored.get(pid) ?? null),
	}));
}

/** Each consecutive pair of snapshots, the app that ran between them, and what changed. */
function stateChanges(states: StateSnapshot[], ran: AppKind[]) {
	return states.slice(1).map((after, i) => {
		const before = states[i] as StateSnapshot;
		const files = (s: StateSnapshot) =>
			new Map(s.files.map((f) => [f.path, f.sha256]));
		const prefs = (s: StateSnapshot) =>
			new Map(s.pref_keys.map((p) => [p.key, p.value_sha256]));
		const diff = (x: Map<string, string>, y: Map<string, string>) => ({
			added: [...y.keys()].filter((k) => !x.has(k)).sort(),
			removed: [...x.keys()].filter((k) => !y.has(k)).sort(),
			changed: [...y.keys()]
				.filter((k) => x.has(k) && x.get(k) !== y.get(k))
				.sort(),
		});
		return {
			between: [before.label, after.label],
			ran: ran[i] ?? null,
			files: diff(files(before), files(after)),
			pref_keys: diff(prefs(before), prefs(after)),
		};
	});
}

/** The record's steps; a state step keeps its counts, because the snapshot is in `state`. */
function trimSteps(steps: Step[]): Step[] {
	return steps.map((s) =>
		s.name.startsWith("sv-state-")
			? {
					...s,
					markers: Object.fromEntries(
						Object.entries(s.markers).filter(
							([k]) => !/^(file|pref)_\d+$/.test(k),
						),
					),
				}
			: s,
	);
}

function buildRecord(
	name: string,
	raw: Raw,
	built: ReturnType<typeof builtFromTar> | null,
	pins: Pins,
	meta: {
		boot: unknown;
		cleanup: Record<string, unknown>;
		host_before: unknown;
		steps: Step[];
		waited: number;
	},
): string {
	const series = counterSeries(raw.counterText, raw.t0);
	const transitions: TransitionRecord[] = raw.transitions.map((t) => {
		const from = t.before.sample.counter.last_t ?? Number.POSITIVE_INFINITY;
		const to = t.after.sample.counter.last_t ?? t.after.sample.t;
		const window = series.filter(([, s]) => s >= from && s <= to);
		const partial = {
			...t,
			counter: window,
			result: "pass" as const,
			failed: [],
		};
		// The partial record carries every sample and answer, so the facts can be judged before the claim is written.
		const failed = failedFacts(partial, raw.set, pins);
		return {
			...partial,
			result: failed.length === 0 ? "pass" : "fail",
			failed,
		};
	});
	return canonicalJson({
		apps: {
			candidate: built
				? {
						archive_sha256: built.record.archive_sha256,
						codesign: raw.candidate?.get("codesign"),
						commit: built.record.candidate?.commit,
						executable_sha256: raw.candidate?.get("executable_sha256"),
						gatekeeper: raw.candidate?.get("gatekeeper"),
						manifest_sha256: built.record.candidate?.manifest_sha256,
						quarantine: Number(raw.candidate?.get("app_quarantine")),
						signature: raw.candidate?.get("signature"),
						tar_sha256: built.record.candidate?.tar_sha256,
					}
				: null,
			release: {
				dmg_sha256: pins.release.dmg_sha256,
				executable_sha256: raw.release.get("executable_sha256"),
				version: pins.release.version,
			},
		},
		boot: meta.boot,
		cleanup: meta.cleanup,
		counter_gap_seconds: COUNTER_GAP_SECONDS,
		evidence: "executed",
		finished: true,
		generator: "scripts/rebuild/39-guest-survival.ts --run",
		host_before: meta.host_before,
		id: name,
		idle_wait_seconds: meta.waited,
		kind: SURVIVAL_KIND,
		probe: name,
		launches: launchesOf(raw),
		ran: raw.ran,
		set: raw.set,
		state: raw.states,
		state_changes: stateChanges(raw.states, raw.ran),
		steps: trimSteps(meta.steps),
		transitions,
	});
}

function runSurvival(forbid: string[]): void {
	const name = argValue("--run") ?? "";
	const plan = SURVIVAL_RUNS[name];
	if (!plan)
		throw new Error(
			`--run must be one of ${Object.keys(SURVIVAL_RUNS).join(", ")}`,
		);
	const target = argValue("--ssh") ?? "";
	const baseline = argValue("--baseline") ?? DEFAULT_BASELINE;
	const clone = cloneName(name);
	requireSafe(target, baseline);
	requireSafe(target, clone);
	const work = checkWorkDir(argValue("--work"));
	const scratch = join(work, name);
	mkdirSync(scratch, { recursive: true });
	const needsCandidate = plan.transitions.some((t) => t.to === "candidate");
	const tar = argValue("--tar");
	if (needsCandidate && !tar)
		throw new Error(`${name} needs --tar <candidate tar>`);
	const built =
		needsCandidate && tar
			? builtFromTar(REPO_ROOT, tar, join(scratch, "built"))
			: null;
	const pins = pinsOfBuild(
		readPins(REPO_ROOT),
		built?.record.candidate?.tar_sha256,
	);
	const cli = checkoutCli();
	const params = parseParams(
		(flag) =>
			({ "--run-id": name, "--fixture": "fresh", "--sessions": "on" })[flag],
		[],
	);
	const waited = waitIdle(target);
	const hostBefore = preflight(target, baseline, clone);
	const { result, boot, after, steps } = executeIn(
		target,
		baseline,
		clone,
		name,
		(s) =>
			guestPart(
				{ target, clone, params, work, steps: s },
				plan,
				built,
				cli,
				pins,
				scratch,
			),
	);
	const record = buildRecord(name, result, built, pins, {
		boot,
		cleanup: after,
		host_before: hostBefore,
		steps,
		waited,
	});
	const findings = privateTokenFindings(record, {
		privacy: machinePrivacyContext(),
		forbid: [...forbid, result.user, result.host].filter(Boolean),
	});
	if (findings.length > 0) {
		writeFileSync(join(scratch, "rejected.json"), record);
		throw new Error(
			`record privacy findings: ${findings.map((f) => f.problem).join(", ")}`,
		);
	}
	writeChecked(`${PROBES_DIR}/${name}.json`, record);
	const r = JSON.parse(record) as { transitions: TransitionRecord[] };
	console.log(
		`RAN|guest-survival|run=${name} ${r.transitions.map((t) => `${t.id}=${t.result}${t.failed.length ? `(${t.failed.join(",")})` : ""}`).join(" ")} deleted=${after.deleted}`,
	);
}

/** What the check prints for the tree under `root`, and its exit status: any finding fails it. */
export function checkReport(
	root: string,
	forbid: string[],
): { status: number; errors: string[]; receipt: string } {
	const { findings, files, rows } = checkFindings(root, forbid);
	const transitions = files.reduce(
		(n, f) =>
			n +
			(Array.isArray(f.record.transitions) ? f.record.transitions.length : 0),
		0,
	);
	const counts = `records=${files.length} transitions=${transitions} rows=${rows.split("\n").filter(Boolean).length}`;
	if (findings.length > 0)
		return {
			status: 1,
			errors: findings.map((f) => `FAIL ${f}`),
			receipt: `FAIL|guest-survival|${counts} findings=${findings.length}`,
		};
	return {
		status: 0,
		errors: [],
		receipt: `RAN|guest-survival|${counts} stale=0 findings=0`,
	};
}

function check(forbid: string[], write: boolean): void {
	if (write)
		writeChecked(SURVIVAL_ROWS, survivalRows(readSurvivalRecords(REPO_ROOT)));
	const report = checkReport(REPO_ROOT, forbid);
	for (const line of report.errors) console.error(line);
	if (report.status !== 0) {
		console.error(report.receipt);
		process.exit(report.status);
	}
	console.log(report.receipt);
}

function main(): void {
	const forbid = forbidFromArgs();
	if (argValue("--run") !== undefined) {
		if (forbid.length === 0)
			throw new Error(
				"--run needs --forbid <guest-host user>,<guest-host name>",
			);
		runSurvival(forbid);
		return;
	}
	check(forbid, !process.argv.includes("--check"));
}

if (import.meta.main) main();
