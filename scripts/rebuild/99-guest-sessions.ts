// Session contracts, faults and recovery of 1.313 and the candidate, in
// disposable clones of the guest baseline (`_docs/16-rebuild.md` → Session
// contracts and faults in the guest).
//
// One run is one clone and one plan of `lib/guest-sessions-plan.ts`: it
// installs the pinned release, stages it and, when the plan needs it, the
// candidate clean root's bundle, opens the plan's panes, puts each fault into
// the clone's own session state, relaunches the app as planned and records
// what it saw in `rebuild/guest/sessions/<run>.json`. The facts are judged
// from the record alone (`lib/guest-sessions-judge.ts`).
//
// Usage:
//   bun scripts/rebuild/99-guest-sessions.ts --run <name> --ssh <target> --work <scratch dir>
//     --forbid <user>,<host> [--tar <candidate tar>] [--baseline yen-ref-base]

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
import { restoredOf, waitIdle } from "./39-guest-survival";
import { writeChecked } from "./lib/checked-write";
import { builtFromTar, checkBuiltInstall } from "./lib/guest-built";
import { LIMACTL, requireSafe, sshBytes } from "./lib/guest-remote";
import {
	cliExtractScript,
	identifyScript,
	sessionsScript,
} from "./lib/guest-run";
import {
	appleEventsScript,
	askScript,
	backupRecordsScript,
	collectSessionsScript,
	ephemeralScript,
	faultScript,
	historyScript,
	launchSessionsScript,
	openPaneScript,
	type PaneCommand,
	repairScript,
	sampleSessionsScript,
	scriptFilesScript,
	sessionHomeScript,
	sessionToolsScript,
	splitFileScript,
	type WatchMode,
	watchScript,
} from "./lib/guest-sessions";
import {
	type Answer,
	judge,
	type SessionCaseRecord,
} from "./lib/guest-sessions-judge";
import {
	answerInfo,
	answerScreen,
	commandResult,
	counterLine,
	environmentOf,
	ephemeralOf,
	eventsOf,
	inPlace,
	layoutOf,
	lookOf,
	paneRecord,
} from "./lib/guest-sessions-parse";
import {
	FIXTURE_TEXT,
	historyFacts,
	INHERITED,
	type Pane,
	PLANTED_SESSION,
	planDigest,
	SESSION_RUNS,
	SESSIONS_DIR,
	SESSIONS_KIND,
	type SessionPlan,
} from "./lib/guest-sessions-plan";
import {
	type AppKind,
	type EndMethod,
	endAppScript,
	replaceScript,
	stageCandidateScript,
	stageReleaseScript,
	survivalToolsScript,
} from "./lib/guest-survival";
import { expectedExe, type Pins, readPins } from "./lib/guest-survival-check";
import { argValue, checkWorkDir, REPO_ROOT } from "./lib/host";

type Built = ReturnType<typeof builtFromTar>;
type Observed = Pick<
	SessionCaseRecord,
	| "panes"
	| "launches"
	| "ends"
	| "looks"
	| "answers"
	| "layouts"
	| "watches"
	| "commands"
	| "counters"
	| "environment"
	| "ephemeral"
	| "faults"
	| "apple_events"
>;

/** How long a relaunched app runs before it is judged: past the reaper's first sweep at 30 s. */
const SETTLE_SECONDS = 50;

/** Read one file of a collected `se` tar; null when the run wrote none. */
function fromTar(tgz: string, name: string): string | null {
	const r = spawnSync("/usr/bin/tar", ["-xzOf", tgz, `se/${name}`], {
		maxBuffer: 64 * 1024 * 1024,
	});
	return r.status === 0 ? r.stdout.toString("utf8") : null;
}

/** One clone's run: every method is one guest step, and `seen` is what the record keeps. */
class CaseRun {
	readonly seen: Observed = {
		panes: [],
		launches: [],
		ends: [],
		looks: {},
		answers: {},
		layouts: {},
		watches: {},
		commands: [],
		counters: {},
		environment: {},
		ephemeral: null,
		faults: [],
		apple_events: { requests: 0, prompts: 0 },
	};
	private current: AppKind = "release";
	private readonly histories: [string, string][] = [];

	constructor(
		private readonly ctx: Context,
		private readonly plan: SessionPlan,
		private readonly pins: Pins,
	) {}

	g(name: string, script: string, timeout = 300): Map<string, string> {
		const { steps, target, clone } = this.ctx;
		return step(steps, target, clone, name, script, timeout);
	}

	replace(kind: AppKind): void {
		if (kind === this.current) return;
		const r = this.g(`sv-replace-${kind}`, replaceScript(kind));
		if (
			r.get("installed_exe_sha256") !== expectedExe(this.pins, kind) ||
			r.get("codesign") !== "verified"
		)
			throw new Error(`the replaced bundle is not the ${kind}`);
		this.current = kind;
	}

	launch(folder: string | null, env: Record<string, string> = {}): void {
		const n = this.seen.launches.length + 1;
		const kv = this.g(`se-launch-${n}`, launchSessionsScript(n, folder, env));
		this.seen.launches.push({
			app: this.current,
			pid: Number(kv.get("app_pid")),
			t: Number(kv.get("launched_t")),
			restored_state: null,
		});
	}

	ask(label: string, command: PaneCommand, stage: string, arg = "") {
		const tag = `${stage}-${label}`.slice(0, 21);
		const kv = this.g(`se-ask-${tag}`, askScript(label, command, tag, arg));
		this.seen.commands.push(commandResult(kv, stage, label, command));
		return kv;
	}

	open(p: Pane): void {
		if (p.by === "split") {
			const from = this.seen.panes.find((x) => x.label === p.from);
			if (!from?.session || !p.from)
				throw new Error(`no pane to split for ${p.label}`);
			this.g(
				`se-split-${p.label}`,
				splitFileScript(p.label, from.session, p.direction ?? "right"),
			);
			const kv = this.ask(p.from, "script", "split", `split-${p.label}`);
			if (kv.get("exit") !== "0")
				throw new Error(`the split for ${p.label} was refused`);
		}
		const kv = this.g(
			`se-open-${p.label}`,
			openPaneScript(p.label, p.by === "open"),
		);
		this.seen.panes.push(paneRecord(p.label, kv));
	}

	look(stage: string): void {
		const kv = this.g(`se-sample-${stage}`, sampleSessionsScript(stage), 600);
		this.seen.looks[stage] = lookOf(kv, this.seen.panes);
	}

	private answer(stage: string, label: string): Answer {
		this.seen.answers[stage] ??= {};
		const at = this.seen.answers[stage] as Record<string, Answer>;
		at[label] ??= { info: null, screen: null, history: null };
		return at[label] as Answer;
	}

	info(stage: string, label: string): void {
		this.answer(stage, label).info = answerInfo(this.ask(label, "info", stage));
	}

	screen(stage: string, label: string): void {
		this.answer(stage, label).screen = answerScreen(
			this.ask(label, "screen", stage),
		);
	}

	history(stage: string, label: string): void {
		this.answer(stage, label);
		const kv = this.g(
			`se-history-${stage}-${label}`,
			historyScript(label, stage),
		);
		this.seen.commands.push(commandResult(kv, stage, label, "history"));
		this.histories.push([stage, label]);
	}

	layout(stage: string, label: string, ignore: string[] = []): void {
		const kv = this.ask(label, "script", stage, "layout");
		if (kv.get("exit") !== "0")
			throw new Error(`the layout request of ${stage} was refused`);
		this.seen.layouts[stage] = layoutOf(kv, ignore);
	}

	/**
	 * Read the layout from a pane this app opened: a shell that outlived its
	 * app would ask as another program, and macOS would ask a person.
	 */
	layoutFromProbe(stage: string): void {
		const label = `probe-${stage}`;
		const kv = this.g(`se-open-${label}`, openPaneScript(label, true));
		const probe = paneRecord(label, kv);
		const known = this.seen.panes.flatMap((p) => p.session ?? []);
		this.layout(stage, label, [probe.session ?? "none"]);
		this.seen.layouts[stage] = (this.seen.layouts[stage] ?? []).filter((w) =>
			w.flat().some((id) => known.includes(id)),
		);
		this.ask(label, "exit", stage);
		this.g("se-forget", forgetProbe(label));
	}

	watch(stage: string, seconds: number, mode: WatchMode, at = 1): void {
		const kv = this.g(
			`se-watch-${stage}`,
			watchScript(stage, seconds, mode, at),
			seconds + 120,
		);
		this.seen.watches[stage] = {
			...inPlace(kv),
			mode,
			seconds,
			events: eventsOf(kv),
		};
	}

	fault(label: string, fault: SessionPlan["faults"][number]["fault"]): void {
		const kv = this.g(`se-fault-${label}`, faultScript(label, fault));
		this.seen.faults.push({
			label,
			fault,
			state: kv.get("fault_state") ?? "none",
		});
	}

	end(method: EndMethod, lookStage: string): void {
		const start = this.seen.looks[lookStage]?.app.start;
		if (start === null || start === undefined)
			throw new Error(`no app start in look ${lookStage}`);
		const tag = `n${this.seen.ends.length + 1}`;
		const kv = this.g(`sv-end-${tag}`, endAppScript(method, start, tag), 200);
		this.seen.ends.push({ method, ended_by: kv.get("ended_by") ?? "none" });
	}

	/** Take what only the collected folder holds: histories, counters, environments and the restore decisions. */
	finish(tgz: string): void {
		const t0 = Number(fromTar(tgz, "t0.txt")?.trim());
		for (const [stage, label] of this.histories)
			this.answer(stage, label).history = historyFacts(
				fromTar(tgz, `history-${stage}-${label}.txt`) ?? "",
			);
		for (const p of this.seen.panes) {
			this.seen.counters[p.label] = counterLine(
				fromTar(tgz, `p/${p.pid}/counter.txt`) ?? "",
				t0,
			);
			if (this.plan.family === "contracts")
				this.seen.environment[p.label] = environmentOf(
					fromTar(tgz, `p/${p.pid}/env.txt`) ?? "",
				);
		}
		const restored = restoredOf(fromTar(tgz, "app-log.txt") ?? "");
		for (const l of this.seen.launches)
			l.restored_state = restored.get(l.pid) ?? null;
	}
}

/** Drop a probe pane from the recorded sessions, so no later sample or watch reads it. */
const forgetProbe = (label: string): string => {
	if (!/^probe-[a-z0-9]+$/.test(label)) throw new Error("unsafe probe");
	return `set -e
F=/Users/Shared/yen-run/se/sessions.txt
grep -v "^${label} " "$F" > "$F.new"
mv "$F.new" "$F"
echo "marker=se-forget"
`;
};

// ---- the families ----

type Flow = (run: CaseRun, plan: SessionPlan) => void;

const openAll = (run: CaseRun, plan: SessionPlan) => {
	for (const p of plan.panes) run.open(p);
};

const contractsFlow: Flow = (run, plan) => {
	const env = plan.control
		? {}
		: {
				YEN_SE_MARK: INHERITED,
				YEN_PERSISTENT_SESSION: PLANTED_SESSION,
				ZMX_SESSION: PLANTED_SESSION,
			};
	const [a, b, c] = plan.panes as [Pane, Pane, Pane];
	// The control's first pane opens with the preference off, so it has no session.
	if (plan.control) run.g("sessions", sessionsScript(false));
	run.launch("a", env);
	run.open(a);
	if (plan.control) run.g("sessions", sessionsScript(true));
	run.open(b);
	// The control reads the app's list before the last pane exists.
	if (plan.control) run.layout("open", "b");
	run.open(plan.control ? { ...c, from: "b" } : c);
	if (plan.control) run.ask("b", "cd", "open", "a");
	run.g("se-ephemeral-open", ephemeralScript("open", plan.control));
	run.ask("c", "script", "eph", "ephemeral");
	for (const p of plan.panes) run.info("open", p.label);
	if (!plan.control) run.layout("open", "a");
	run.look("open");
	const before = run.g("se-ephemeral-live", ephemeralScript("live", false));
	if (!plan.control) run.ask("b", "exit", "end");
	run.g("se-pause", `sleep 4\necho "marker=se-pause"\n`);
	run.look("ended");
	run.fault("a", "aged-records");
	run.fault("b", "aged-records");
	run.watch("swept", 30, "watch");
	run.look("swept");
	run.end("kill", "swept");
	const after = run.g("se-ephemeral-gone", ephemeralScript("gone", false));
	run.seen.ephemeral = ephemeralOf(before, after);
};

/** Ask every pane for its folder, its full-screen program's replies and the text its daemon holds. */
const askAll = (run: CaseRun, plan: SessionPlan, stage: string) => {
	for (const p of plan.panes) {
		run.info(stage, p.label);
		run.history(stage, p.label);
		// The control asked `c` while no app ran; that answer stands.
		if (!(plan.control && p.label === "c" && stage !== "t0"))
			run.screen(stage, p.label);
	}
};

const relaunchFlow: Flow = (run, plan) => {
	run.launch("a");
	openAll(run, plan);
	for (const p of plan.panes) run.ask(p.label, "write", "t0");
	askAll(run, plan, "t0");
	run.layout("t0", "a");
	run.watch("t0", SETTLE_SECONDS, "watch");
	run.look("t0");
	plan.relaunches.forEach((to, i) => {
		const k = i + 1;
		run.end(to.end, `t${i}`);
		run.look(`g${k}`);
		for (const f of plan.faults) run.fault(f.label, f.fault);
		if (plan.control) {
			run.ask("c", "wipe", "g1");
			run.ask("c", "cd", "g1", "b");
			run.screen("t1", "c");
		}
		run.replace(to.to);
		run.launch(null);
		run.watch(`t${k}`, SETTLE_SECONDS, "watch");
		askAll(run, plan, `t${k}`);
		run.look(`t${k}`);
		run.layoutFromProbe(`t${k}`);
	});
	run.end("kill", `t${plan.relaunches.length}`);
};

const faultsFlow: Flow = (run, plan) => {
	const to = plan.relaunches[0]?.to ?? plan.start;
	run.launch("intact");
	openAll(run, plan);
	run.look("t0");
	run.end("kill", "t0");
	run.g("se-backup", backupRecordsScript());
	for (const f of plan.faults) run.fault(f.label, f.fault);
	run.look("g1");
	run.replace(to);
	run.launch(null);
	// Past the first sweep, the grace and three more sweeps: an unreachable session must outlive them.
	run.watch("t1", 80, "watch");
	run.look("t1");
	run.end("kill", "t1");
	for (const label of plan.repairs)
		run.g(`se-repair-${label}`, repairScript(label));
	run.look("g2");
	run.launch(null);
	run.watch("t2", 30, "watch");
	run.look("t2");
	run.end("kill", "t2");
};

const interruptFlow: Flow = (run, plan) => {
	const to = plan.relaunches[0]?.to ?? plan.start;
	run.launch("r1");
	openAll(run, plan);
	run.look("t0");
	run.end("kill", "t0");
	for (const f of plan.faults) run.fault(f.label, f.fault);
	run.look("g1");
	run.replace(to);
	run.launch(null);
	if (plan.control) {
		// The control lets the recovery finish, so the kill interrupts nothing.
		run.watch("interrupt", 40, "all");
		run.look("recovered");
		run.end("kill", "recovered");
	} else run.watch("interrupt", 60, "kill", 1);
	run.look("g2");
	run.launch(null);
	run.watch("t1", 30, "watch");
	run.look("t1");
	run.end("kill", "t1");
};

const limitFlow: Flow = (run, plan) => {
	const to = plan.relaunches[0]?.to ?? plan.start;
	run.launch("s01");
	openAll(run, plan);
	run.layout("t0", "s01");
	run.look("t0");
	run.end("kill", "t0");
	for (const f of plan.faults) run.fault(f.label, f.fault);
	run.look("g1");
	run.replace(to);
	run.launch(null);
	run.watch("t1", 110, "watch");
	run.look("t1");
	run.end("kill", "t1");
};

const FLOWS: Record<SessionPlan["family"], Flow> = {
	contracts: contractsFlow,
	relaunch: relaunchFlow,
	faults: faultsFlow,
	interrupt: interruptFlow,
	limit: limitFlow,
};

// ---- one run ----

function stageApps(
	run: CaseRun,
	ctx: Context,
	built: Built | null,
	pins: Pins,
) {
	install(ctx);
	const release = run.g("sv-stage-release", stageReleaseScript());
	if (release.get("executable_sha256") !== pins.release.executable_sha256)
		throw new Error("the installed release is not the pinned executable");
	if (!built) return;
	push(ctx.target, ctx.clone, built.archive, "app.tgz");
	const candidate = run.g(
		"sv-stage-candidate",
		stageCandidateScript(built.record.archive_sha256),
	);
	checkBuiltInstall(candidate, built.record);
	if (candidate.get("executable_sha256") !== pins.candidate.executable_sha256)
		throw new Error("the staged candidate is not the pinned executable");
}

/** Stream the session-case folder to local scratch; best effort on a failed run. */
function collectTo(ctx: Context, dest: string): boolean {
	const tar = sshBytes(
		ctx.target,
		`${LIMACTL} shell --workdir / ${ctx.clone} /bin/sh -s`,
		collectSessionsScript(),
		600,
	);
	if (tar.status !== 0 || tar.stdout.length === 0) return false;
	writeFileSync(dest, tar.stdout);
	return true;
}

function guestPart(
	ctx: Context,
	plan: SessionPlan,
	built: Built | null,
	cli: ReturnType<typeof checkoutCli>,
	pins: Pins,
	scratch: string,
): { user: string; host: string; seen: Observed } {
	const run = new CaseRun(ctx, plan, pins);
	try {
		const id = run.g("identify", identifyScript());
		run.g("sv-tools", survivalToolsScript());
		stageApps(run, ctx, built, pins);
		push(ctx.target, ctx.clone, cli.archive, "cli.tgz");
		run.g("cli", cliExtractScript(cli.record.archive_sha256, cli.record.files));
		const labels = [
			...plan.panes.map((p) => p.label),
			"e",
			...plan.relaunches.map((_, i) => `probe-t${i + 1}`),
		];
		run.g("se-tools", sessionToolsScript(labels, FIXTURE_TEXT));
		run.g("se-scripts", scriptFilesScript());
		run.g(
			"se-home",
			sessionHomeScript(plan.config, {
				interval: plan.interval,
				grace: plan.grace,
			}),
		);
		run.g("sessions", sessionsScript(true));
		run.replace(plan.start);
		FLOWS[plan.family](run, plan);
		const ae = run.g("se-apple-events", appleEventsScript());
		run.seen.apple_events = {
			requests: Number(ae.get("ae_requests")),
			prompts: Number(ae.get("ae_prompts")),
		};
		const tgz = join(scratch, "se.tgz");
		if (!collectTo(ctx, tgz)) throw new Error("the folder was not collected");
		run.finish(tgz);
		return {
			user: id.get("user") ?? "",
			host: id.get("host") ?? "",
			seen: run.seen,
		};
	} catch (error) {
		collectTo(ctx, join(scratch, "failed-se.tgz"));
		writeFileSync(
			join(scratch, "failed-seen.json"),
			JSON.stringify(run.seen, null, 1),
		);
		throw error;
	}
}

/** The record's steps: names and seconds; every observation is in its own field. */
const trimSteps = (steps: Step[]) => steps.map((s) => `${s.name} ${s.seconds}`);

function buildRecord(
	name: string,
	plan: SessionPlan,
	seen: Observed,
	built: Built | null,
	pins: Pins,
	meta: Record<string, unknown> & { steps: Step[] },
): string {
	const record = {
		...seen,
		...meta,
		steps: trimSteps(meta.steps),
		apps: {
			release: { ...pins.release },
			candidate: built
				? {
						commit: built.record.candidate?.commit ?? "",
						executable_sha256: pins.candidate.executable_sha256,
						manifest_sha256: built.record.candidate?.manifest_sha256 ?? "",
						tar_sha256: built.record.candidate?.tar_sha256 ?? "",
					}
				: null,
		},
		evidence: "executed",
		facts: [],
		finished: true,
		generator: "scripts/rebuild/99-guest-sessions.ts --run",
		id: name,
		kind: SESSIONS_KIND,
		plan_sha256: planDigest(plan),
	} as unknown as SessionCaseRecord;
	record.facts = judge(record, plan);
	return canonicalJson(record);
}

function runCase(forbid: string[]): void {
	const name = argValue("--run") ?? "";
	const plan = SESSION_RUNS[name];
	if (!plan)
		throw new Error(
			`--run must be one of ${Object.keys(SESSION_RUNS).join(", ")}`,
		);
	const target = argValue("--ssh") ?? "";
	const baseline = argValue("--baseline") ?? DEFAULT_BASELINE;
	const clone = cloneName(name);
	requireSafe(target, baseline);
	requireSafe(target, clone);
	const scratch = join(checkWorkDir(argValue("--work")), name);
	mkdirSync(scratch, { recursive: true });
	const pins = readPins(REPO_ROOT);
	const needs = [plan.start, ...plan.relaunches.map((r) => r.to)].includes(
		"candidate",
	);
	const tar = argValue("--tar");
	if (needs && !tar) throw new Error(`${name} needs --tar <candidate tar>`);
	const built =
		needs && tar ? builtFromTar(REPO_ROOT, tar, join(scratch, "built")) : null;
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
				{ target, clone, params, work: scratch, steps: s },
				plan,
				built,
				cli,
				pins,
				scratch,
			),
	);
	// Kept in scratch first, so a judgment that throws loses no observation.
	writeFileSync(join(scratch, "seen.json"), canonicalJson(result.seen));
	const text = buildRecord(name, plan, result.seen, built, pins, {
		boot,
		cleanup: after,
		host_before: hostBefore,
		idle_wait_seconds: waited,
		steps,
	});
	const findings = privateTokenFindings(text, {
		privacy: machinePrivacyContext(),
		forbid: [...forbid, result.user, result.host].filter(Boolean),
	});
	if (findings.length > 0) {
		writeFileSync(join(scratch, "rejected.json"), text);
		throw new Error(
			`record privacy findings: ${findings.map((f) => f.problem).join(", ")}`,
		);
	}
	writeChecked(`${SESSIONS_DIR}/${name}.json`, text);
	const { facts } = JSON.parse(text) as SessionCaseRecord;
	for (const f of facts.filter((x) => !x.holds))
		console.log(`FAILS ${f.session}.${f.stage}.${f.fact}: ${f.observed}`);
	console.log(
		`RAN|guest-sessions|run=${name} control=${plan.control} facts=${facts.length} holds=${facts.filter((f) => f.holds).length} deleted=${after.deleted}`,
	);
}

function main(): void {
	const forbid = forbidFromArgs();
	if (argValue("--run") === undefined)
		throw new Error("--run <name> is required");
	if (forbid.length === 0)
		throw new Error("--run needs --forbid <guest-host user>,<guest-host name>");
	runCase(forbid);
}

if (import.meta.main) main();
