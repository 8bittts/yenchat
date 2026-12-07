// The steps of each session-case family, in order (`_docs/16-rebuild.md` →
// Session contracts and faults in the guest). The runner carries them out in
// a clone, and the check replays them to learn what a record must hold and
// which bundle each result must come from.

import type { Fault, PaneCommand, WatchMode } from "./guest-sessions";
import {
	INHERITED,
	type Pane,
	PLANTED_SESSION,
	type SessionPlan,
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
	/** Read the layout from a pane this app opened, and close that pane. */
	layoutFromProbe(stage: string): void;
	look(stage: string): void;
	/** Returns whether the watch ended the app. */
	watch(stage: string, seconds: number, mode: WatchMode): boolean;
	fault(label: string, fault: Fault): void;
	ephemeral(stage: "open" | "live" | "gone", control?: boolean): void;
	pause(): void;
	backup(): void;
	repair(label: string): void;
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

/** Ask every pane for its folder, its full-screen program's replies and the text its daemon holds. */
const askAll = (run: Steps, plan: SessionPlan, stage: string) => {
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

export const FLOWS: Record<SessionPlan["family"], Flow> = {
	contracts: contractsFlow,
	relaunch: relaunchFlow,
	faults: faultsFlow,
	interrupt: interruptFlow,
	limit: limitFlow,
};
