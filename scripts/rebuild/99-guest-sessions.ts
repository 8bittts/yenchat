// Session contracts, faults and recovery of 1.313 and the candidate, in
// disposable clones of the guest baseline (`_docs/16-rebuild.md` → Session
// contracts and faults in the guest).
//
// One run is one clone and one plan of `lib/guest-sessions-plan.ts`: it
// installs the pinned release, stages it and, when the plan needs it, the
// candidate's signed copy, opens the plan's panes, puts each fault into
// the clone's own session state, relaunches the app as planned and records
// what it saw in `rebuild/guest/sessions/<run>.json`. The facts are judged
// from the record alone (`lib/guest-sessions-judge.ts`).
//
// Usage:
//   bun scripts/rebuild/99-guest-sessions.ts --run <name> --ssh <target> --work <scratch dir>
//     --forbid <user>,<host> [--tar <candidate tar>] [--baseline yen-ref-base]
//   bun scripts/rebuild/99-guest-sessions.ts           # write the rows and the judged ESS, ECA and EPV rows
//   bun scripts/rebuild/99-guest-sessions.ts --check   # judge the committed records offline
//
// The SCF rows come from the records, and the ESS rows that the judge table of
// `lib/guest-sessions-ess.ts` names, the ECA rows that the table of
// `lib/guest-sessions-eca.ts` names, and the EPV rows that the table of
// `lib/guest-sessions-epv.ts` names, take their outcome from those rows.

import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
	actionFileScript,
	actionStep,
	appleEventsScript,
	askScript,
	backupRecordsScript,
	buildUseScript,
	CONFIG_STEPS,
	closeFileScript,
	collectSessionsScript,
	configLineScript,
	copiesScript,
	ephemeralScript,
	type Fault,
	fakeHomeScript,
	faultScript,
	findShellScript,
	historyScript,
	killSessionScript,
	killStep,
	launchSessionsScript,
	loopbackScript,
	NAMES_FILES_STEP,
	namesFilesScript,
	type OpsAction,
	openPaneScript,
	orphanSessionScript,
	type PaneCommand,
	reaperPrefsScript,
	repairScript,
	sampleSessionsScript,
	scriptFilesScript,
	sessionHomeScript,
	sessionToolsScript,
	splitFileScript,
	staleListScript,
	sweepStampScript,
	type WatchMode,
	waitScript,
	waitStep,
	watchScript,
} from "./lib/guest-sessions";
import { caseRows, checkCases, readCases } from "./lib/guest-sessions-check";
import {
	baselineBuiltins,
	cliContractsScript,
	terminalCommands,
} from "./lib/guest-sessions-cli";
import { ECA_FILE, ecaFindings, ecaFor } from "./lib/guest-sessions-eca";
import { EPV_FILE, epvFindings, epvFor } from "./lib/guest-sessions-epv";
import { ESS_FILE, essFindings, essFor } from "./lib/guest-sessions-ess";
import { FLOWS, type Steps } from "./lib/guest-sessions-flow";
import {
	type Answer,
	judge,
	killedOf,
	type SessionCaseRecord,
	type WindowReading,
} from "./lib/guest-sessions-judge";
import {
	answerInfo,
	answerScreen,
	buildUseOf,
	cliOf,
	commandResult,
	configEditOf,
	copiesOf,
	counterLine,
	environmentOf,
	ephemeralOf,
	eventsOf,
	foundOf,
	inPlace,
	layoutOf,
	lookOf,
	loopbackOf,
	paneRecord,
	staleOf,
	stampOf,
	windowsOf,
} from "./lib/guest-sessions-parse";
import {
	FIXTURE_TEXT,
	historyFacts,
	OPS_FOLDERS,
	type Pane,
	planDigest,
	SESSION_RUNS,
	SESSIONS_DIR,
	SESSIONS_KIND,
	SESSIONS_ROWS,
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
/** What a run saw, as its record keeps it. */
export type Observed = Pick<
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
	| "found"
	| "stamps"
	| "loopback"
	| "cli"
	| "builds"
	| "copies"
	| "windows"
	| "config_edits"
>;

/** Read one file of a collected `se` tar; null when the run wrote none. */
function fromTar(tgz: string, name: string): string | null {
	const r = spawnSync("/usr/bin/tar", ["-xzOf", tgz, `se/${name}`], {
		maxBuffer: 64 * 1024 * 1024,
	});
	return r.status === 0 ? r.stdout.toString("utf8") : null;
}

/** One clone's run: every method is one guest step, and `seen` is what the record keeps. */
class CaseRun implements Steps {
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
		found: {},
		stamps: {},
		loopback: null,
		cli: null,
		builds: {},
		copies: {},
		windows: {},
		config_edits: [],
	};
	private current: AppKind = "release";
	private namesWritten = false;
	private readonly histories: [string, string][] = [];
	private live = new Map<string, string>();

	constructor(
		private readonly ctx: Context,
		private readonly plan: SessionPlan,
		private readonly pins: Pins,
	) {}

	g(name: string, script: string, timeout = 300): Map<string, string> {
		const { steps, target, clone } = this.ctx;
		return step(steps, target, clone, name, script, timeout);
	}

	sessions(on: boolean): void {
		this.g("sessions", sessionsScript(on));
	}

	pause(): void {
		this.g("se-pause", `sleep 4\necho "marker=se-pause"\n`);
	}

	backup(): void {
		this.g("se-backup", backupRecordsScript());
	}

	repair(label: string): void {
		this.g(`se-repair-${label}`, repairScript(label));
	}

	ephemeral(stage: "open" | "live" | "gone", control = false): void {
		const kv = this.g(`se-ephemeral-${stage}`, ephemeralScript(stage, control));
		if (stage === "live") this.live = kv;
		if (stage === "gone") this.seen.ephemeral = ephemeralOf(this.live, kv);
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
		if (p.by === "orphan")
			throw new Error(`${p.label} is an orphan, not a pane to open`);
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
	layoutFromProbe(stage: string, names = false): void {
		const label = `probe-${stage}`;
		const kv = this.g(`se-open-${label}`, openPaneScript(label, true));
		const probe = paneRecord(label, kv);
		const known = this.seen.panes.flatMap((p) => p.session ?? []);
		this.layout(stage, label, [probe.session ?? "none"]);
		this.seen.layouts[stage] = (this.seen.layouts[stage] ?? []).filter((w) =>
			w.flat().some((id) => known.includes(id)),
		);
		if (names) this.readNames(stage, label, probe.session);
		this.ask(label, "exit", stage);
		this.g("se-forget", forgetProbe(label));
	}

	names(stage: string, label: string): void {
		this.readNames(stage, label, null);
	}

	/**
	 * Read the window names from a pane this app opened: the dictionary by an
	 * Apple event, then the window server's list with none. Neither ask is a
	 * command of the plan, so a refused or timed-out event stays a value of
	 * the reading and never stops the run.
	 */
	private readNames(stage: string, label: string, probe: string | null) {
		if (!this.namesWritten) {
			this.g(NAMES_FILES_STEP, namesFilesScript());
			this.namesWritten = true;
		}
		const ask = (which: "ae" | "wl") => {
			const tag = `${stage}-${label}-${which}`;
			return this.g(
				`se-ask-${tag}`,
				askScript(label, "script", tag, `names-${which}`),
			);
		};
		const dictionary = ask("ae");
		const server = ask("wl");
		this.seen.windows = {
			...this.seen.windows,
			[stage]: windowsOf(dictionary, server, probe),
		};
	}

	config(line: string, on: boolean): void {
		const kv = this.g(
			on ? CONFIG_STEPS.add : CONFIG_STEPS.remove,
			configLineScript(line, on),
		);
		this.seen.config_edits = [
			...(this.seen.config_edits ?? []),
			configEditOf(kv, line, on),
		];
	}

	watch(stage: string, seconds: number, mode: WatchMode): boolean {
		const kv = this.g(
			`se-watch-${stage}`,
			watchScript(stage, seconds, mode),
			seconds + 120,
		);
		this.seen.watches[stage] = {
			...inPlace(kv),
			mode,
			seconds,
			events: eventsOf(kv),
		};
		return killedOf(this.seen.watches[stage].events) !== null;
	}

	fault(label: string, fault: Fault): void {
		const kv = this.g(`se-fault-${label}`, faultScript(label, fault));
		this.seen.faults.push({
			label,
			fault,
			state: kv.get("fault_state") ?? "none",
		});
	}

	/** The pane id a pane's AppleScript names: its last told surface, else its session. */
	private surfaceOf(label: string): string {
		const told = Object.values(this.seen.answers)
			.map((a) => a[label]?.info?.surface ?? null)
			.filter((x): x is string => x !== null)
			.at(-1);
		const id = told ?? this.seen.panes.find((p) => p.label === label)?.session;
		if (!id) throw new Error(`no pane id for ${label}`);
		return id;
	}

	act(from: string, action: OpsAction, stage: string, label: string): void {
		this.g(
			actionStep(`act-${label}`),
			actionFileScript(`act-${label}`, this.surfaceOf(from), action),
		);
		// A refused action is an observation: the find then sees no shell.
		this.ask(from, "script", stage, `act-${label}`);
		this.find(stage, label, null);
	}

	close(label: string, from: string, stage: string): void {
		this.g(`se-close-${label}`, closeFileScript(label, this.surfaceOf(label)));
		const kv = this.ask(from, "script", stage, `close-${label}`);
		this.seen.layouts[stage] = layoutOf(kv);
	}

	undo(from: string, stage: string): void {
		this.g(
			actionStep("undo"),
			actionFileScript("undo", this.surfaceOf(from), "undo"),
		);
		const kv = this.ask(from, "script", stage, "undo");
		this.seen.layouts[stage] = layoutOf(kv);
	}

	kill(label: string, stage: string): void {
		const kv = this.g(killStep(stage, label), killSessionScript(label, stage));
		this.seen.commands.push(commandResult(kv, stage, label, "kill"));
	}

	find(stage: string, label: string, folder: string | null, home?: string) {
		const kv = this.g(
			`se-find-${stage}-${label}`,
			findShellScript(stage, label, folder, 45, home ?? null),
			200,
		);
		this.seen.found = {
			...this.seen.found,
			[`${stage}.${label}`]: foundOf(kv),
		};
	}

	orphan(label: string): void {
		this.g(`se-orphan-${label}`, orphanSessionScript(label));
		const kv = this.g(`se-open-${label}`, openPaneScript(label, false));
		this.seen.panes.push(paneRecord(label, kv));
	}

	stamp(stage: string): void {
		const kv = this.g(`se-stamp-${stage}`, sweepStampScript(stage));
		this.seen.stamps = { ...this.seen.stamps, [stage]: stampOf(kv) };
	}

	reaper(interval: number, grace: number): void {
		this.g("se-reaper", reaperPrefsScript(interval, grace));
	}

	home(path: string, config: string[]): void {
		this.g("se-fake-home", fakeHomeScript(path, config));
	}

	wait(seconds: number): void {
		this.g(waitStep(seconds), waitScript(seconds));
	}

	build(label: string, stage: string): void {
		const kv = this.g(`se-build-${label}`, buildUseScript(label, stage));
		this.seen.builds = {
			...this.seen.builds,
			[`${stage}.${label}`]: buildUseOf(kv),
		};
	}

	copies(stage: string): void {
		const kv = this.g(`se-copies-${stage}`, copiesScript(stage));
		this.seen.copies = { ...this.seen.copies, [stage]: copiesOf(kv) };
	}

	loopback(control: boolean): void {
		const text = (name: string) =>
			readFileSync(join(REPO_ROOT, "scripts/manual", name), "utf8");
		const kv = this.g(
			"se-loopback",
			loopbackScript(
				control,
				text("35-verify-remote-attach-loopback.sh"),
				text("35-remote-attach-probe.pl"),
			),
			900,
		);
		const stale = this.g("se-stale", staleListScript(control), 300);
		this.seen.loopback = { ...loopbackOf(kv), stale: staleOf(stale) };
	}

	cliContracts(control: boolean): void {
		const baseline = readFileSync(
			join(REPO_ROOT, "scripts/lib/privileged-action-surface-baseline.txt"),
			"utf8",
		);
		const kv = this.g(
			"se-cli-contracts",
			cliContractsScript(
				control,
				baselineBuiltins(baseline),
				terminalCommands(
					readFileSync(join(REPO_ROOT, "_docs/12-commands.md"), "utf8"),
				),
			),
			600,
		);
		this.seen.cli = cliOf(kv);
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
			...(plan.family === "ops" ? OPS_FOLDERS : []),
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
		run.sessions(true);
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

/** What the tar says of the candidate it holds; an absent value stays empty and fails the check. */
const builtPins = (built: Built | null) =>
	built && {
		commit: built.record.candidate?.commit ?? "",
		manifest_sha256: built.record.candidate?.manifest_sha256 ?? "",
		tar_sha256: built.record.candidate?.tar_sha256 ?? "",
		version: built.record.version,
	};

/** One run's record, with its facts judged from what it saw. */
export function buildRecord(
	name: string,
	plan: SessionPlan,
	seen: Observed,
	candidate:
		| (Omit<Pins["candidate"], "executable_sha256"> & { version?: string })
		| null,
	pins: Pins,
	meta: Record<string, unknown> & { steps: Step[] },
): string {
	const record = {
		...seen,
		...meta,
		steps: trimSteps(meta.steps),
		apps: {
			release: { ...pins.release },
			candidate: candidate && {
				commit: candidate.commit,
				executable_sha256: pins.candidate.executable_sha256,
				manifest_sha256: candidate.manifest_sha256,
				tar_sha256: candidate.tar_sha256,
				...(candidate.version ? { version: candidate.version } : {}),
			},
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
	const needs = [plan.start, ...plan.relaunches.map((r) => r.to)].includes(
		"candidate",
	);
	const tar = argValue("--tar");
	if (needs && !tar) throw new Error(`${name} needs --tar <candidate tar>`);
	const built =
		needs && tar ? builtFromTar(REPO_ROOT, tar, join(scratch, "built")) : null;
	const pins = readPins(REPO_ROOT);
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
	const text = buildRecord(name, plan, result.seen, builtPins(built), pins, {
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
	const { facts, windows } = JSON.parse(text) as SessionCaseRecord;
	for (const line of readingLines(windows ?? {})) console.log(line);
	for (const f of facts.filter((x) => !x.holds))
		console.log(`FAILS ${f.session}.${f.stage}.${f.fact}: ${f.observed}`);
	console.log(
		`RAN|guest-sessions|run=${name} control=${plan.control} facts=${facts.length} holds=${facts.filter((f) => f.holds).length} deleted=${after.deleted}`,
	);
}

/** One line per window reading, so a run's output says what each way of reading showed. */
export function readingLines(windows: Record<string, WindowReading>): string[] {
	return Object.entries(windows).map(([stage, w]) => {
		const d = w.dictionary;
		const s = w.server;
		const listed = (names: string[]) =>
			names.length > 0 ? ` [${names.join("; ")}]` : "";
		return `NAMES ${stage}: dictionary ${d.status} ${d.windows.length}${listed(d.windows.map((x) => `${x.name}${x.probe ? " (probe)" : ""}`))}; window list ${s.status} ${s.windows.length}${listed(s.windows.map((x) => `level ${x.layer ?? "none"} ${x.onscreen ? "on" : "off"} ${x.size} ${x.name ?? "no title"}`))}; screen capture ${s.screen_capture}, accessibility ${s.accessibility}`;
	});
}

/** Judge the committed records offline; without `--check`, write their rows and the judged ESS rows first. */
function check(forbid: string[], write: boolean): void {
	if (write) {
		writeChecked(SESSIONS_ROWS, caseRows(readCases(REPO_ROOT)));
		writeChecked(ESS_FILE, essFor(REPO_ROOT));
		writeChecked(ECA_FILE, ecaFor(REPO_ROOT));
		writeChecked(EPV_FILE, epvFor(REPO_ROOT));
	}
	const report = checkCases(REPO_ROOT, forbid);
	const ess = essFindings(REPO_ROOT);
	const eca = ecaFindings(REPO_ROOT);
	const epv = epvFindings(REPO_ROOT);
	const errors = [
		...report.errors,
		...[...ess, ...eca, ...epv].map((f) => `FAIL ${f}`),
	];
	const status = errors.length > 0 ? 1 : 0;
	const receipt = `${report.receipt} ess=${ess.length === 0 ? "current" : "stale"} eca=${eca.length === 0 ? "current" : "stale"} epv=${epv.length === 0 ? "current" : "stale"}`;
	for (const line of errors) console.error(line);
	if (status === 0) console.log(receipt);
	else console.error(receipt.replace(/^RAN\|/, "FAIL|"));
	process.exitCode = status;
}

function main(): void {
	const forbid = forbidFromArgs();
	if (argValue("--run") === undefined) {
		check(forbid, !process.argv.includes("--check"));
		return;
	}
	if (forbid.length === 0)
		throw new Error("--run needs --forbid <guest-host user>,<guest-host name>");
	runCase(forbid);
}

if (import.meta.main) main();
