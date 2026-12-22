// The run guards every harness run goes through (`_docs/16-rebuild.md` → Run
// guards): `checkPlan` refuses a plan that shares a writer or reaches the
// operator's state, `beforeRun` checks the plan and takes the write guard's
// snapshots, and `afterRun` compares them and looks for leftovers. A run
// cannot start without the session `beforeRun` returns, and a capture cannot
// report without a passing `afterRun`.

import { randomBytes } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { fixtureEnvironment, SHARED_MAC_ENV } from "./isolated-launch";
import { OPERATOR_ROOTS } from "./operator-state";
import {
	type LeftoverReport,
	leftovers,
	type StartedPid,
} from "./run-guard-leftover";
import {
	configWithRequiredKeys,
	type PlanRequirements,
	planProblems,
	planRequirements,
	type RunPlan,
} from "./run-guard-plan";
import { procInfo } from "./run-guard-proc";
import {
	afterWrites,
	beforeWrites,
	type CanaryClass,
	defaultCanaryDirs,
	quietWindow,
	removeWatched,
	shapeSnapshot,
	sharedPaths,
	userTemporaryDir,
	type WriteReport,
	type WriteState,
} from "./run-guard-writes";

export class RunGuardRefused extends Error {
	constructor(readonly problems: string[]) {
		super(`run guard refused: ${problems.join("; ")}`);
	}
}

export interface PlanReport {
	problems: string[];
	backends: number;
	ptys: number;
	sockets: number;
	provider_logs: number;
}

export function checkPlan(plan: RunPlan): PlanReport {
	const needs: PlanRequirements = planRequirements(plan.host);
	return {
		problems: planProblems(plan, needs),
		backends: plan.backends.length,
		ptys: plan.backends.reduce((n, b) => n + b.ptys.length, 0),
		sockets: plan.backends.reduce((n, b) => n + b.session_sockets.length, 0),
		provider_logs: plan.backends.reduce(
			(n, b) => n + b.provider_logs.length,
			0,
		),
	};
}

export interface GuardSession {
	token: string;
	plan: RunPlan;
	writes: WriteState;
	harness_pid: number;
	started: StartedPid[];
}

export interface BeforeOptions {
	harnessPid: number;
	/** Override the canary folders; tests aim them at temporary folders. */
	canaryDirs?: Record<CanaryClass, string> | undefined;
	/** Override Foundation's temporary folder; tests use a stand-in. */
	temporaryDir?: string | undefined;
	/** Seconds the operator roots must stay unchanged before the run starts. */
	quietSeconds?: number | undefined;
}

/**
 * The plan of a shared-Mac run of one app copy on one fixture home, with every
 * shared-Mac redirect. It adds each required config key, such as
 * `auto-update = off`, to the fixture config, which it creates when absent.
 */
export function singleBackendPlan(
	name: string,
	bundle: string,
	fixtureHome: string,
	operatorHome: string,
): RunPlan {
	const env = fixtureEnvironment(SHARED_MAC_ENV, fixtureHome);
	const config = env.YEN_CONFIG_PATH;
	const sessions = env.YEN_SESSIONS_DIR;
	if (!config || !sessions)
		throw new Error("the shared-Mac list names no config or session folder");
	mkdirSync(dirname(config), { recursive: true });
	const text = existsSync(config) ? readFileSync(config, "utf8") : "";
	const keys = planRequirements("shared_mac").configKeys;
	writeFileSync(config, configWithRequiredKeys(text, keys));
	return {
		host: "shared_mac",
		operator_home: operatorHome,
		backends: [
			{
				name,
				bundle,
				fixture_home: fixtureHome,
				config,
				session_dir: sessions,
				ptys: [],
				session_sockets: [],
				provider_logs: [],
				env,
			},
		],
	};
}

/** The control copy's path: a sibling of the fixture home, never inside it. */
export function controlPath(fixtureHome: string, token: string): string {
	return `${realpathSync(fixtureHome)}-control-${token}`;
}

/**
 * Refuse to start while the operator's roots or the shared paths
 * change by themselves: a later difference is then less likely to be the
 * operator's own YEN.
 */
function requireQuiet(
	home: string,
	roots: string[],
	paths: string[],
	seconds: number,
): void {
	const shapes = paths.map((path) => [path, shapeSnapshot(path)] as const);
	const busy = quietWindow(home, roots, seconds).map(
		(r) => `operator root $HOME/${r} changed during the quiet window`,
	);
	for (const [path, before] of shapes) {
		const now = shapeSnapshot(path);
		const same =
			now.size === before.size &&
			[...now].every(([entry, shape]) => before.get(entry) === shape);
		if (!same) busy.push(`shared path ${path} changed during the quiet window`);
	}
	if (busy.length > 0) throw new RunGuardRefused(busy);
}

/** Check the plan, then take the write guard's snapshots; refuses with every problem. */
export function beforeRun(plan: RunPlan, options: BeforeOptions): GuardSession {
	const report = checkPlan(plan);
	if (report.problems.length > 0) throw new RunGuardRefused(report.problems);
	const sharedMac = plan.host === "shared_mac";
	const paths = sharedPaths(options.temporaryDir ?? userTemporaryDir());
	if (sharedMac && options.quietSeconds && options.quietSeconds > 0)
		requireQuiet(
			plan.operator_home,
			OPERATOR_ROOTS,
			paths,
			options.quietSeconds,
		);
	const token = randomBytes(8).toString("hex");
	const first = plan.backends[0]?.fixture_home as string;
	const writes = beforeWrites({
		fixtures: plan.backends.map((b) => ({
			home: b.fixture_home,
			control: controlPath(b.fixture_home, token),
		})),
		token,
		canaryDirs: options.canaryDirs ?? defaultCanaryDirs(first),
		sharedPaths: paths,
		operatorHome: sharedMac ? plan.operator_home : null,
		operatorRoots: OPERATOR_ROOTS,
	});
	return { token, plan, writes, harness_pid: options.harnessPid, started: [] };
}

/** Record a pid the run started, with its start time, for the leftover guard. */
export function recordStarted(session: GuardSession, pid: number): void {
	const info = procInfo(pid);
	if (!info) throw new Error(`pid ${pid} is not running; nothing to record`);
	session.started.push({ pid, start: info.start });
}

export interface AfterReport {
	passed: boolean;
	problems: string[];
	writes: WriteReport;
	leftovers: LeftoverReport;
}

/** Compare every snapshot, look for leftovers, then remove the control copies and canaries. */
export function afterRun(session: GuardSession): AfterReport {
	const writes = afterWrites(session.writes);
	const left = leftovers({
		bundles: session.plan.backends.map((b) => b.bundle),
		fixtures: session.plan.backends.map((b) => b.fixture_home),
		socketDirs: session.plan.backends.map((b) => b.fixture_home),
		harnessPid: session.harness_pid,
		started: session.started,
		token: session.token,
	});
	const problems = [...writes.problems, ...left.problems];
	try {
		removeWatched(session.writes);
	} catch (error) {
		problems.push(`cleanup refused: ${(error as Error).message}`);
	}
	return { passed: problems.length === 0, problems, writes, leftovers: left };
}

export function beforeReceipt(session: GuardSession): string {
	const w = session.writes;
	const controls = w.controls.reduce((n, c) => n + c.entries.length, 0);
	return `RAN|run-guard|before backends=${session.plan.backends.length} control_entries=${controls} canaries=${w.canaries.length} shared_paths=${w.shared.length} operator_entries=${w.operator?.entries.length ?? 0} host=${session.plan.host}`;
}

export function afterReceipt(report: AfterReport): string {
	return `RAN|run-guard|after control_entries=${report.writes.control_entries} canary_entries=${report.writes.canary_entries} shared_entries=${report.writes.shared_entries} operator_entries=${report.writes.operator_entries} processes=${report.leftovers.processes} problems=${report.problems.length}`;
}

export function planReceipt(report: PlanReport): string {
	return `RAN|run-guard|check-plan backends=${report.backends} ptys=${report.ptys} sockets=${report.sockets} provider_logs=${report.provider_logs} problems=0`;
}
