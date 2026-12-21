// The steps of each session-case family, in order (`_docs/16-rebuild.md` →
// Session contracts and faults in the guest). The runner carries them out in
// a clone, and the check replays them to learn what a record must hold and
// which bundle each result must come from.

import type {
	Fault,
	OpsAction,
	PaneCommand,
	WatchMode,
} from "./guest-sessions";
import {
	BAD_CONFIG,
	BUILD_STAGE,
	BUILD_WATCH,
	COPIES_STAGE,
	INHERITED,
	LONG_HOME,
	NAMES_SETTLE_SECONDS,
	NAMES_STATES,
	type Pane,
	PLANTED_SESSION,
	REAPER_FIRST_WATCH,
	REAPER_LAST_WATCH,
	REAPER_QUIT,
	type SessionPlan,
	SHORT_HOME,
} from "./guest-sessions-plan";
import type { AppKind, EndMethod } from "./guest-survival";

/** What a family does to a clone, its app and its panes. */
export interface Steps {
	sessions(on: boolean): void;
	replace(kind: AppKind): void;
	launch(folder: string | null, env?: Record<string, string>): void;
	end(method: EndMethod, lookStage: string): void;
	open(pane: Pane): void;
	ask(label: string, command: PaneCommand, stage: string, arg?: string): void;
	info(stage: string, label: string): void;
	screen(stage: string, label: string): void;
	history(stage: string, label: string): void;
	layout(stage: string, label: string): void;
	/** Read the layout from a pane this app opened, and the window names when asked, and close that pane. */
	layoutFromProbe(stage: string, names?: boolean): void;
	/** Read the names of the app's windows from a recorded pane this app opened. */
	names(stage: string, label: string): void;
	/** Add a config line, or remove it, while no app runs. */
	config(line: string, on: boolean): void;
	look(stage: string): void;
	/** Returns whether the watch ended the app. */
	watch(stage: string, seconds: number, mode: WatchMode): boolean;
	fault(label: string, fault: Fault): void;
	ephemeral(stage: "open" | "live" | "gone", control?: boolean): void;
	pause(): void;
	backup(): void;
	repair(label: string): void;
	/** Ask the app, from pane `from`, for a split or a tab made from it, and find the new shell as `label`. */
	act(from: string, action: OpsAction, stage: string, label: string): void;
	/** Close pane `label` from pane `from` and keep the panes the app lists after it as layout `<stage>`. */
	close(label: string, from: string, stage: string): void;
	/** Undo from pane `from` and keep the panes the app lists after it as layout `<stage>`. */
	undo(from: string, stage: string): void;
	/** End a session with the installed app's CLI while no app runs. */
	kill(label: string, stage: string): void;
	/** Find a shell no step recorded, in `work/<folder>` when given. */
	find(
		stage: string,
		label: string,
		folder: string | null,
		home?: string,
	): void;
	/** Start a session with zmx while no app runs, and record it as a pane. */
	orphan(label: string): void;
	/** Read when the reaper last swept. */
	stamp(stage: string): void;
	/** Set the reaper's interval and grace for the launches that follow. */
	reaper(interval: number, grace: number): void;
	/** Make a fake home with the app's config for a launch. */
	home(path: string, config: string[]): void;
	wait(seconds: number): void;
	/** Run the loopback script and the stale socket listings; the control breaks one input of each. */
	loopback(control: boolean): void;
	/** Run the CLI contract script against the installed candidate; the control changes one input of each check. */
	cliContracts(control: boolean): void;
	/** List, attach to and end one session with the installed app's CLI while no app runs. */
	build(label: string, stage: string): void;
	/** Read the names of the zmx copies under `bin/`. */
	copies(stage: string): void;
}

type Flow = (run: Steps, plan: SessionPlan) => void;

/** How long a relaunched app runs before it is judged: past the reaper's first sweep at 30 s. */
const SETTLE_SECONDS = 50;

const openAll = (run: Steps, plan: SessionPlan) => {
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
	if (plan.control) run.sessions(false);
	run.launch("a", env);
	run.open(a);
	if (plan.control) run.sessions(true);
	run.open(b);
	// The control reads the app's list before the last pane exists.
	if (plan.control) run.layout("open", "b");
	run.open(plan.control ? { ...c, from: "b" } : c);
	if (plan.control) run.ask("b", "cd", "open", "a");
	run.ephemeral("open", plan.control);
	run.ask("c", "script", "eph", "ephemeral");
	for (const p of plan.panes) run.info("open", p.label);
	if (!plan.control) run.layout("open", "a");
	run.look("open");
	run.ephemeral("live");
	if (!plan.control) run.ask("b", "exit", "end");
	run.pause();
	run.look("ended");
	run.fault("a", "aged-records");
	run.fault("b", "aged-records");
	run.watch("swept", 30, "watch");
	run.look("swept");
	run.end("kill", "swept");
	run.ephemeral("gone");
};

/**
 * Ask every pane for its folder, its full-screen program's replies and the
 * text its daemon holds. After a relaunch the killed session's shell is gone,
 * so its pane is found as the fresh shell in its folder instead.
 */
/** The relaunch family's own control, which breaks pane `c` while no app runs; the rollback control breaks only the config. */
const relaunchControl = (plan: SessionPlan) =>
	plan.control && plan.family === "relaunch";

const askAll = (run: Steps, plan: SessionPlan, stage: string) => {
	for (const p of plan.panes) {
		if (stage !== "t0" && p.label === plan.killed) {
			run.find(stage, p.label, p.label);
			continue;
		}
		run.info(stage, p.label);
		run.history(stage, p.label);
		// The relaunch control asked `c` while no app ran; that answer stands.
		if (!(relaunchControl(plan) && p.label === "c" && stage !== "t0"))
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
		if (relaunchControl(plan)) {
			run.ask("c", "wipe", "g1");
			run.ask("c", "cd", "g1", "b");
			run.screen("t1", "c");
		}
		run.replace(to.to);
		if (plan.lateConfig && k === plan.relaunches.length)
			run.config(plan.lateConfig, true);
		run.launch(null);
		run.watch(`t${k}`, SETTLE_SECONDS, "watch");
		askAll(run, plan, `t${k}`);
		run.look(`t${k}`);
		// The rollback runs read the window names from the same probe pane.
		run.layoutFromProbe(`t${k}`, plan.family === "rollback");
	});
	run.end("kill", `t${plan.relaunches.length}`);
};

const faultsFlow: Flow = (run, plan) => {
	const to = plan.relaunches[0]?.to ?? plan.start;
	run.launch("intact");
	openAll(run, plan);
	run.look("t0");
	run.end("kill", "t0");
	run.backup();
	for (const f of plan.faults) run.fault(f.label, f.fault);
	run.look("g1");
	run.replace(to);
	run.launch(null);
	// Past the first sweep, the grace and three more sweeps: an unreachable session must outlive them.
	run.watch("t1", 80, "watch");
	run.look("t1");
	run.end("kill", "t1");
	for (const label of plan.repairs) run.repair(label);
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
	// The control lets the recovery finish, so the kill interrupts nothing.
	const killed = plan.control
		? run.watch("interrupt", 40, "all")
		: run.watch("interrupt", 60, "kill");
	if (!killed) {
		run.look("recovered");
		run.end("kill", "recovered");
	}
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

/** What the undo waits after a close; the control waits past the 5-second undo window. */
const UNDO_AFTER = { contract: 1, control: 8 };
/** Past the undo window and the 2-second grace the app adds before it ends a closed pane's session. */
const CLOSE_SETTLE_SECONDS = 12;
/** One and a half sweeps at the 10-second interval of the operations runs. */
const SWEEP_WAIT_SECONDS = 15;
const OPS_LAST_CONFIG = [
	"macos-dock-drop-behavior = new-window",
	"confirm-close-surface = false",
	"window-save-state = never",
];

const panesOf = (plan: SessionPlan, ...labels: string[]) =>
	labels.map((l) => {
		const p = plan.panes.find((x) => x.label === l);
		if (!p) throw new Error(`no pane ${l} in the plan`);
		return p;
	});
const faultsOf = (run: Steps, plan: SessionPlan, label: string) => {
	for (const f of plan.faults.filter((x) => x.label === label))
		run.fault(f.label, f.fault);
};

/** The first launch: a pane, a split and a tab made from it, undo of a close, a close, and a close just before the quit. */
const opsFirst = (run: Steps, plan: SessionPlan) => {
	const c = plan.control;
	const [a, u, k, q, d] = panesOf(plan, "a", "u", "k", "q", "d") as Pane[];
	run.launch("a");
	run.open(a as Pane);
	// The pane id the actions name, and what the first pane says of its session.
	run.info("open", "a");
	// The control makes the split and the tab with the preference off.
	if (c) run.sessions(false);
	run.act("a", "new_split:right", "open", "s");
	run.act("a", "new_tab", "open", "t");
	if (c) run.sessions(true);
	for (const p of [u, k, q, d] as Pane[]) run.open(p);
	run.look("open");
	run.close("u", "a", "closed-u");
	run.wait(c ? UNDO_AFTER.control : UNDO_AFTER.contract);
	run.undo("a", "undo");
	// The control closes neither `k` nor `q`.
	if (!c) run.close("k", "a", "closed-k");
	run.wait(CLOSE_SETTLE_SECONDS);
	run.look("closed");
	faultsOf(run, plan, "k");
	run.wait(SWEEP_WAIT_SECONDS);
	run.look("swept");
	if (!c) run.close("q", "a", "closed-q");
	run.end("quit", "swept");
};

const opsFlow: Flow = (run, plan) => {
	const c = plan.control;
	const [p] = panesOf(plan, "p") as Pane[];
	opsFirst(run, plan);
	// The control leaves the session of `d` alive.
	if (!c) run.kill("d", "g1");
	faultsOf(run, plan, "a");
	run.look("g1");
	run.launch(null);
	run.watch("t1", 20, "watch");
	run.find("t1", "d", "d");
	run.look("t1");
	run.layoutFromProbe("t1");
	// The control opens `p` with the preference off and the tab with it on, and leaves it on.
	if (c) run.sessions(false);
	run.open(p as Pane);
	run.info("t2", "p");
	run.sessions(c);
	run.act("p", "new_tab", "t2", "n");
	run.look("t2");
	run.end("quit", "t2");
	const late = plan.lateReaper ?? { interval: 5, grace: 5 };
	run.reaper(late.interval, late.grace);
	run.orphan("o");
	faultsOf(run, plan, "o");
	run.stamp("g3");
	run.launch(null);
	run.watch("t3", 30, "watch");
	run.look("t3");
	run.stamp("t3");
	run.end("quit", "t3");
	run.sessions(true);
	const home = c ? SHORT_HOME : LONG_HOME;
	run.home(home, OPS_LAST_CONFIG);
	run.launch("l", { CFFIXED_USER_HOME: home });
	run.find("t4", "l", "l", home);
	run.look("t4");
	run.end("kill", "t4");
};

/**
 * Two orphans, a launch that watches past the first sweep, a quit of the
 * planned length, and a relaunch watched past the grace.
 */
const reaperFlow: Flow = (run, plan) => {
	run.orphan("o");
	run.orphan("x");
	faultsOf(run, plan, "x");
	run.launch(null);
	run.watch("t1", REAPER_FIRST_WATCH, "watch");
	run.look("t1");
	run.end("quit", "t1");
	run.wait(plan.control ? REAPER_QUIT.control : REAPER_QUIT.contract);
	run.launch(null);
	run.watch("t2", REAPER_LAST_WATCH, "watch");
	run.look("t2");
	run.end("kill", "t2");
};

/**
 * Two panes under 1.313, a kill, the faults, the candidate installed, one
 * session used with the candidate's CLI, and a relaunch watched past its
 * second sweep before the copies are read.
 */
const buildFlow: Flow = (run, plan) => {
	const label = plan.panes[0]?.label ?? "";
	run.launch(label);
	openAll(run, plan);
	run.look("t0");
	run.end("kill", "t0");
	for (const f of plan.faults) run.fault(f.label, f.fault);
	run.look("g1");
	run.replace(plan.relaunches[0]?.to ?? plan.start);
	run.build(label, BUILD_STAGE);
	run.launch(null);
	run.watch(COPIES_STAGE, BUILD_WATCH, "watch");
	run.copies(COPIES_STAGE);
	run.look(COPIES_STAGE);
	run.end("kill", COPIES_STAGE);
};

/** No pane and no launch: the CLI and zmx of the installed candidate against the loopback sshd. */
const loopbackFlow: Flow = (run, plan) => {
	run.loopback(plan.control);
};

/** No pane and no launch: the installed candidate's CLI and shell integration from a synthetic home. */
const cliFlow: Flow = (run, plan) => {
	run.cliContracts(plan.control);
};

/**
 * The window names probe: one launch per state, persistent sessions off and
 * no window restore, the bad config line added before the first errors state
 * and removed before the last normal one, and the names read from the
 * launch's own pane after the config load had time to open its window.
 */
const namesFlow: Flow = (run) => {
	run.sessions(false);
	let bad = false;
	NAMES_STATES.forEach((s, i) => {
		// The run installed the first state's app before the flow.
		if (i > 0) run.replace(s.app);
		if (s.bad !== bad) run.config(BAD_CONFIG, s.bad);
		bad = s.bad;
		run.launch(s.label);
		run.open({ label: s.label, by: "launch" });
		run.wait(NAMES_SETTLE_SECONDS);
		run.names(s.stage, s.label);
		// The end reads the app start from this look.
		run.look(s.stage);
		run.end("kill", s.stage);
	});
};

export const FLOWS: Record<SessionPlan["family"], Flow> = {
	contracts: contractsFlow,
	relaunch: relaunchFlow,
	faults: faultsFlow,
	interrupt: interruptFlow,
	limit: limitFlow,
	ops: opsFlow,
	loopback: loopbackFlow,
	reaper: reaperFlow,
	build: buildFlow,
	cli: cliFlow,
	names: namesFlow,
	rollback: relaunchFlow,
};
