// The rules of the session-case records (`_docs/16-rebuild.md` → Session
// contracts and faults in the guest). The check replays each plan's steps to
// learn which looks, watches and commands a record must hold and which bundle
// and launch each must come from, judges the facts again from the recorded
// observations, and compares 1.313 with the candidate. A failing fact or a
// difference stands only when a cause states the run, the name and the values.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJsonl,
	machinePrivacyContext,
	type Row,
	rowId,
} from "../../lib/rebuild-data";
import { privateTokenFindings } from "../17-guest-evaluation";
import type { Fault, PaneCommand, WatchMode } from "./guest-sessions";
import { FLOWS, type Steps } from "./guest-sessions-flow";
import {
	type CommandResult,
	type FactResult,
	type InPlace,
	judge,
	killedOf,
	layoutShape,
	type SessionCaseRecord,
	type SessionLook,
	versionAt,
	type Watch,
	watched,
} from "./guest-sessions-judge";
import {
	AWAITING,
	CAUSES,
	type Cause,
	CONTROL_FAILS,
	KILLED_CAUSE,
	LAUNCH_SETTLE_SECONDS,
	PAIRS,
	type Pane,
	planDigest,
	ROW_PREFIX,
	SESSION_RUNS,
	SESSIONS_DIR,
	SESSIONS_KIND,
	SESSIONS_ROWS,
	type SessionPlan,
	SURVIVE,
	xtversionHex,
} from "./guest-sessions-plan";
import type { AppKind, EndMethod } from "./guest-survival";
import {
	expectedExe,
	OWNER,
	type Pins,
	readPins,
} from "./guest-survival-check";

export interface CaseFile {
	path: string;
	text: string;
}

// ---- what a plan does ----

/** The bundle and the launch a result must come from; `launch` is null while no app runs. */
interface Beside {
	app: AppKind;
	launch: number | null;
}

const FAULT_STATE: Record<Fault, string> = {
	"missing-record": "absent",
	"unreadable-record": "unreadable",
	"malformed-record": "malformed",
	"stale-socket": "stale",
	"other-owner": "other",
	"own-owner": "own",
	"unnamed-copy": "unnamed",
	"named-copy": "named",
	"missing-copy": "missing",
	"aged-records": "aged",
	"locked-owner": "locked",
};

/** The steps of a plan with no clone: what its record must hold, in order. */
class Replay implements Steps {
	readonly launches: AppKind[] = [];
	readonly ends: EndMethod[] = [];
	readonly panes: string[] = [];
	readonly layouts: string[] = [];
	readonly faults: string[] = [];
	readonly looks: ({ stage: string } & Beside)[] = [];
	readonly watches: ({
		stage: string;
		seconds: number;
		mode: WatchMode;
	} & Beside)[] = [];
	readonly commands: ({ name: string } & Beside)[] = [];
	readonly found: ({ key: string } & Beside)[] = [];
	readonly stamps: string[] = [];
	readonly loopbacks: Beside[] = [];
	readonly cliSteps: Beside[] = [];
	readonly builds: ({ key: string } & Beside)[] = [];
	readonly copyLists: ({ stage: string } & Beside)[] = [];
	readonly readings: ({ stage: string } & Beside)[] = [];
	readonly edits: string[] = [];
	private now: Beside;

	constructor(
		plan: SessionPlan,
		private readonly record: SessionCaseRecord,
	) {
		this.now = { app: plan.start, launch: null };
		FLOWS[plan.family](this, plan);
	}

	replace(app: AppKind): void {
		this.now = { ...this.now, app };
	}
	launch(): void {
		this.launches.push(this.now.app);
		this.now = { ...this.now, launch: this.launches.length };
	}
	end(method: EndMethod): void {
		this.ends.push(method);
		this.now = { ...this.now, launch: null };
	}
	open(p: Pane): void {
		if (p.by === "split") this.ask(p.from ?? "", "script", "split");
		this.panes.push(p.label);
	}
	ask(
		label: string,
		command: PaneCommand | "history" | "kill",
		stage: string,
	): void {
		this.commands.push({ name: `${stage}.${label}.${command}`, ...this.now });
	}
	info(stage: string, label: string): void {
		this.ask(label, "info", stage);
	}
	screen(stage: string, label: string): void {
		this.ask(label, "screen", stage);
	}
	history(stage: string, label: string): void {
		this.ask(label, "history", stage);
	}
	layout(stage: string, label: string): void {
		this.ask(label, "script", stage);
		this.layouts.push(stage);
	}
	layoutFromProbe(stage: string, names = false): void {
		this.layout(stage, `probe-${stage}`);
		if (names) this.names(stage);
		this.ask(`probe-${stage}`, "exit", stage);
	}
	names(stage: string): void {
		this.readings.push({ stage, ...this.now });
	}
	config(line: string, on: boolean): void {
		this.edits.push(`${line}:${on}:${on ? 1 : 0}`);
	}
	look(stage: string): void {
		this.looks.push({ stage, ...this.now });
	}
	watch(stage: string, seconds: number, mode: WatchMode): boolean {
		this.watches.push({ stage, seconds, mode, ...this.now });
		const killed = killedOf(this.record.watches[stage]?.events) !== null;
		if (killed) this.now = { ...this.now, launch: null };
		return killed;
	}
	fault(label: string, fault: Fault): void {
		this.faults.push(`${label}:${fault}:${FAULT_STATE[fault]}`);
	}
	sessions(): void {
		// A preference: the panes' own facts show it.
	}
	ephemeral(): void {
		// The explicit command's fact reads its one observation.
	}
	pause(): void {
		// No observation.
	}
	backup(): void {
		// No observation.
	}
	repair(): void {
		// The `repaired` fact shows it.
	}
	act(from: string, _action: string, stage: string, label: string): void {
		this.ask(from, "script", stage);
		this.find(stage, label);
	}
	close(_label: string, from: string, stage: string): void {
		this.ask(from, "script", stage);
		this.layouts.push(stage);
	}
	undo(from: string, stage: string): void {
		this.ask(from, "script", stage);
		this.layouts.push(stage);
	}
	kill(label: string, stage: string): void {
		this.ask(label, "kill", stage);
	}
	find(stage: string, label: string): void {
		this.found.push({ key: `${stage}.${label}`, ...this.now });
	}
	orphan(label: string): void {
		this.panes.push(label);
	}
	stamp(stage: string): void {
		this.stamps.push(stage);
	}
	reaper(): void {
		// The preference: the reaper fact reads the interval from the plan.
	}
	home(): void {
		// The fake home: the long-path fact reads the socket path.
	}
	wait(): void {
		// No observation.
	}
	loopback(): void {
		this.loopbacks.push({ ...this.now });
	}
	cliContracts(): void {
		this.cliSteps.push({ ...this.now });
	}
	build(label: string, stage: string): void {
		this.builds.push({ key: `${stage}.${label}`, ...this.now });
	}
	copies(stage: string): void {
		this.copyLists.push({ stage, ...this.now });
	}
}

// ---- one record ----

const sameList = (a: string[], b: string[]) => a.join(",") === b.join(",");
const sameSet = (a: string[], b: string[]) =>
	sameList([...a].sort(), [...b].sort());
/** Whether a run starts or relaunches the candidate, so its record names it. */
export const usesCandidate = (plan: SessionPlan) =>
	[plan.start, ...plan.relaunches.map((r) => r.to)].includes("candidate");

const sameFields = <T extends object>(got: T | null, want: T): boolean =>
	got !== null &&
	(Object.keys(want) as (keyof T)[]).every((k) => got[k] === want[k]);

function standingFindings(
	r: SessionCaseRecord,
	plan: SessionPlan,
	pins: Pins,
): string[] {
	const out: string[] = [];
	if (r.kind !== SESSIONS_KIND || r.evidence !== "executed")
		out.push("the record is not an executed session case");
	if (r.finished !== true || r.cleanup.deleted !== true)
		out.push("the run did not finish or left its clone");
	if (r.plan_sha256 !== planDigest(plan))
		out.push("the run followed another plan");
	if (!sameFields(r.apps.release, pins.release))
		out.push("not the pinned release");
	if (usesCandidate(plan) && !sameFields(r.apps.candidate, pins.candidate))
		out.push("not the pinned candidate");
	return out;
}

function paneFindings(r: SessionCaseRecord, want: Replay): string[] {
	const out = r.panes
		.filter((p) => p.nonce_type !== "scalar")
		.map(
			(p) =>
				`the nonce of ${p.label} is ${p.nonce_type}, not an unexported scalar`,
		);
	if (
		!sameList(
			r.panes.map((p) => p.label),
			want.panes,
		)
	)
		out.push("the panes are not the plan's");
	if (new Set(r.panes.map((p) => p.digest)).size !== r.panes.length)
		out.push("two panes have one nonce digest");
	return out;
}

function appFindings(r: SessionCaseRecord, want: Replay): string[] {
	const out: string[] = [];
	if (
		!sameList(
			r.launches.map((l) => l.app),
			want.launches,
		)
	)
		out.push("the launches are not the plan's");
	r.launches.forEach((l, i) => {
		if (typeof l.restored_state !== "boolean")
			out.push(`launch ${i + 1} has no restore decision`);
	});
	if (
		!sameList(
			r.ends.map((e) => e.method),
			want.ends,
		)
	)
		out.push("the ends are not the plan's");
	r.ends.forEach((e, i) => {
		if (e.ended_by !== want.ends[i])
			out.push(
				`end ${i + 1} was by ${e.ended_by}, not by the planned ${want.ends[i]}`,
			);
	});
	return out;
}

const watchText = (w: { seconds: number; mode: WatchMode }, stage: string) =>
	`${stage}:${w.seconds}:${w.mode}`;
const commandName = (c: CommandResult) => `${c.stage}.${c.label}.${c.command}`;

/** The record holds exactly the plan's observations. */
function stepFindings(r: SessionCaseRecord, want: Replay): string[] {
	const held: [string, boolean][] = [
		[
			"looks",
			sameSet(
				Object.keys(r.looks),
				want.looks.map((l) => l.stage),
			),
		],
		["layouts", sameSet(Object.keys(r.layouts), want.layouts)],
		[
			"watches",
			sameSet(
				Object.entries(r.watches).map(([s, w]) => watchText(w, s)),
				want.watches.map((w) => watchText(w, w.stage)),
			),
		],
		[
			"commands",
			sameList(
				r.commands.map(commandName),
				want.commands.map((c) => c.name),
			),
		],
		[
			"faults",
			sameList(
				r.faults.map((f) => `${f.label}:${f.fault}:${f.state}`),
				want.faults,
			),
		],
		[
			"found shells",
			sameSet(
				Object.keys(r.found ?? {}),
				want.found.map((f) => f.key),
			),
		],
		["stamps", sameSet(Object.keys(r.stamps ?? {}), want.stamps)],
		[
			"loopback steps",
			(r.loopback !== undefined && r.loopback !== null) ===
				want.loopbacks.length > 0,
		],
		[
			"CLI steps",
			(r.cli !== undefined && r.cli !== null) === want.cliSteps.length > 0,
		],
		[
			"build steps",
			sameSet(
				Object.keys(r.builds ?? {}),
				want.builds.map((b) => b.key),
			),
		],
		[
			"copy listings",
			sameSet(
				Object.keys(r.copies ?? {}),
				want.copyLists.map((c) => c.stage),
			),
		],
		[
			"window readings",
			sameSet(
				Object.keys(r.windows ?? {}),
				want.readings.map((w) => w.stage),
			),
		],
		[
			"config edits",
			sameList(
				(r.config_edits ?? []).map((e) => `${e.line}:${e.on}:${e.count}`),
				want.edits,
			),
		],
	];
	const out = held
		.filter(([, ok]) => !ok)
		.map(([what]) => `the ${what} are not the plan's`);
	want.looks.slice(1).forEach(({ stage }, i) => {
		const before = r.looks[want.looks[i]?.stage ?? ""];
		const look = r.looks[stage];
		if (look && before && look.t <= before.t)
			out.push(`look ${stage} is not after the look before it`);
	});
	return out;
}

/** Why a result did not come from the planned bundle and launch; a planned app that was gone is a condition instead. */
function placeFindings(
	r: SessionCaseRecord,
	what: string,
	got: InPlace,
	want: Beside,
	pins: Pins,
): string[] {
	const out: string[] = [];
	if (got.installed_sha256 !== expectedExe(pins, want.app))
		out.push(`${what} was taken with another bundle than the ${want.app}`);
	if (got.running_pid === null) return out;
	if (want.launch === null)
		out.push(`${what} ran beside an app where the plan has none`);
	else if (got.running_pid !== r.launches[want.launch - 1]?.pid)
		out.push(`${what} ran beside another process than launch ${want.launch}`);
	return out;
}

function lookFindings(
	r: SessionCaseRecord,
	want: Replay["looks"][number],
	pins: Pins,
): string[] {
	const look = r.looks[want.stage];
	if (!look) return [];
	const what = `look ${want.stage}`;
	const out: string[] = [];
	if (look.installed_sha256 !== expectedExe(pins, want.app))
		out.push(`${what} was taken with another bundle than the ${want.app}`);
	if (want.launch === null)
		return look.app.alive
			? [...out, `${what} found an app where the plan has none`]
			: out;
	if (look.app.pid !== r.launches[want.launch - 1]?.pid)
		out.push(`${what} names another process than launch ${want.launch}`);
	if (look.app.alive && look.app.exe_sha256 !== expectedExe(pins, want.app))
		out.push(`${what} ran another executable than the ${want.app}`);
	return out;
}

/** A watch ran its declared length, or stopped for the one reason its mode has. */
function lengthFindings(stage: string, w: Watch): string[] {
	const at = (word: string) =>
		Number(w.events.find((e) => e.startsWith(`${word} `))?.split(" ")[1]);
	// The stamps have two decimals, so compare whole hundredths.
	const length = Math.round((at("end") - at("begin")) * 100) / 100;
	const sessions = Object.values(watched(w.events));
	const back = sessions.filter((s) => s.ended === null);
	const early =
		(w.mode === "kill" && killedOf(w.events) !== null) ||
		(w.mode === "all" &&
			back.length > 0 &&
			back.every((s) => s.client !== null));
	if (early || length >= w.seconds) return [];
	return [
		`watch ${stage} lasted ${length.toFixed(1)} s, not the declared ${w.seconds} s`,
	];
}

function besideFindings(
	r: SessionCaseRecord,
	want: Replay,
	pins: Pins,
): string[] {
	return [
		...want.looks.flatMap((l) => lookFindings(r, l, pins)),
		...want.watches.flatMap((w) => {
			const got = r.watches[w.stage];
			if (!got) return [];
			return [
				...placeFindings(r, `watch ${w.stage}`, got, w, pins),
				...lengthFindings(w.stage, got),
			];
		}),
		...want.builds.flatMap((w) => {
			const got = r.builds?.[w.key];
			return got
				? placeFindings(r, `the build step ${w.key}`, got, w, pins)
				: [];
		}),
		...want.copyLists.flatMap((w) => {
			const got = r.copies?.[w.stage];
			return got
				? placeFindings(r, `the copy listing ${w.stage}`, got, w, pins)
				: [];
		}),
		...want.readings.flatMap((w) => {
			const got = r.windows?.[w.stage];
			return got
				? placeFindings(r, `the window reading ${w.stage}`, got, w, pins)
				: [];
		}),
		...want.loopbacks.flatMap((w) =>
			r.loopback ? placeFindings(r, "the loopback", r.loopback, w, pins) : [],
		),
		...want.cliSteps.flatMap((w) =>
			r.cli ? placeFindings(r, "the CLI step", r.cli, w, pins) : [],
		),
		...want.found.flatMap((f) => {
			const got = r.found?.[f.key];
			return got ? placeFindings(r, `found shell ${f.key}`, got, f, pins) : [];
		}),
		...want.commands.flatMap((c, i) => {
			const got = r.commands[i];
			if (!got) return [];
			const what = `command ${c.name}`;
			return [
				...placeFindings(r, what, got, c, pins),
				...(got.exit === 126 || got.exit === 127
					? [`${what} never started (exit ${got.exit})`]
					: []),
			];
		}),
	];
}

/** The families whose panes send Apple events. */
const SCRIPTED: SessionPlan["family"][] = [
	"contracts",
	"relaunch",
	"limit",
	"ops",
	"names",
	"rollback",
];

function eventFindings(r: SessionCaseRecord, plan: SessionPlan): string[] {
	const out: string[] = [];
	if (r.apple_events.prompts !== 0)
		out.push(
			`macOS asked a person about Apple events ${r.apple_events.prompts} times`,
		);
	if (SCRIPTED.includes(plan.family) && !(r.apple_events.requests > 0))
		out.push("the privacy log holds no Apple event request");
	return out;
}

// ---- what needs a cause ----

interface Failure {
	name: string;
	observed: string;
}

const factName = (f: FactResult) => `${f.session}.${f.stage}.${f.fact}`;

/** How one command failed, or null. A shell or daemon that was gone counts only where the plan ended none. */
function commandFailure(c: CommandResult, plan: SessionPlan): string | null {
	if (c.exit === 126 || c.exit === 127) return null;
	if (plan.control && (c.asked === "no-shell" || c.asked === "no-session"))
		return null;
	if (c.asked !== "yes") return c.asked;
	return c.exit === 0 ? null : `exit ${c.exit ?? "none"}`;
}

function commandFailures(
	r: SessionCaseRecord,
	plan: SessionPlan,
	want: Replay,
): Failure[] {
	return r.commands.flatMap((c, i) => {
		const name = `${c.label}.${c.stage}.${c.command}`;
		const launch = want.commands[i]?.launch ?? null;
		const failed = commandFailure(c, plan);
		return [
			...(failed === null ? [] : [{ name, observed: failed }]),
			...(launch !== null && c.running_pid === null
				? [
						{
							name: `${name}-app`,
							observed: `the app of launch ${launch} was gone`,
						},
					]
				: []),
		];
	});
}

/** The app was there in each look and through each watch, and left no crash record. */
function appFailures(r: SessionCaseRecord, want: Replay): Failure[] {
	const looks = want.looks.flatMap(({ stage, launch }) => {
		const look = r.looks[stage];
		if (!look) return [];
		const { ips, yencrash } = look.crashes;
		return [
			...(launch !== null && !look.app.alive
				? [
						{
							name: `run.${stage}.app`,
							observed: `the app of launch ${launch} was gone`,
						},
					]
				: []),
			...(ips === 0 && yencrash === 0
				? []
				: [
						{
							name: `run.${stage}.crashes`,
							observed: `${ips} system reports, ${yencrash} YEN records`,
						},
					]),
		];
	});
	const watches = want.watches
		.filter((w) =>
			r.watches[w.stage]?.events.some((e) => /^[\d.]+ app 0$/.test(e)),
		)
		.map((w) => ({
			name: `run.${w.stage}.watch-app`,
			observed: `the app of launch ${w.launch} ended during the watch`,
		}));
	return [...looks, ...watches];
}

/** A survival fact of the session the plan kills before the relaunch, which fails on purpose. */
const isKilled = (plan: SessionPlan, f: FactResult): boolean =>
	plan.killed !== undefined &&
	f.session === plan.killed &&
	(SURVIVE as readonly string[]).includes(f.fact);

/** Everything of one record that fails and needs a cause. A control's facts, and the killed session's survival facts, fail on purpose. */
function failuresOf(
	r: SessionCaseRecord,
	plan: SessionPlan,
	want: Replay,
	facts: FactResult[],
): Failure[] {
	return [
		...appFailures(r, want),
		...commandFailures(r, plan, want),
		...(plan.control ? [] : facts)
			.filter((f) => !f.holds && !isKilled(plan, f))
			.map((f) => ({ name: factName(f), observed: f.observed })),
	];
}

/** A survival fact of the killed session that holds: the check could not tell it from the session the restore built. */
const killedFindings = (plan: SessionPlan, facts: FactResult[]): string[] =>
	facts
		.filter((f) => f.holds && isKilled(plan, f))
		.map(
			(f) => `the killed session ${f.session} holds ${f.fact}: ${f.observed}`,
		);

const controlFindings = (plan: SessionPlan, facts: FactResult[]): string[] =>
	(plan.control ? CONTROL_FAILS[plan.family] : [])
		.filter(
			([session, fact]) =>
				!facts.some(
					(f) =>
						f.fact === fact &&
						!f.holds &&
						(session === "*" || f.session === session),
				),
		)
		.map(([session, fact]) => `the control does not fail ${session} ${fact}`);

/** The causes, with the entries that explained a result. */
class CauseTable {
	private readonly used = new Set<object>();
	constructor(private readonly causes: Cause[]) {}

	failing(run: string, f: Failure): string | null {
		for (const c of this.causes)
			for (const e of c.fails)
				if (e.run === run && e.fact === f.name && e.observed === f.observed) {
					this.used.add(e);
					return c.id;
				}
		return null;
	}

	differing(
		run: string,
		trait: string,
		values: { release: string; candidate: string },
	): string | null {
		for (const c of this.causes)
			for (const e of c.differs)
				if (
					e.run === run &&
					e.trait === trait &&
					e.release === values.release &&
					e.candidate === values.candidate
				) {
					this.used.add(e);
					return c.id;
				}
		return null;
	}

	unused(): string[] {
		return this.causes.flatMap((c) => {
			const names = [
				...c.fails.map((e) => [e, `${e.run} ${e.fact}`] as const),
				...c.differs.map((e) => [e, `${e.run} ${e.trait}`] as const),
			];
			if (names.length === 0)
				return [`cause ${c.id} is unused: it names no result`];
			return names
				.filter(([e]) => !this.used.has(e))
				.map(([, name]) => `cause ${c.id} is unused: ${name}`);
		});
	}
}

function recordFindings(
	r: SessionCaseRecord,
	plan: SessionPlan,
	pins: Pins,
	causes: CauseTable,
): string[] {
	const want = new Replay(plan, r);
	const facts = judge(r, plan);
	const claim = JSON.stringify(
		facts.map((f) => [factName(f), f.holds, f.observed]),
	);
	const said = JSON.stringify(
		r.facts.map((f) => [factName(f), f.holds, f.observed]),
	);
	return [
		...standingFindings(r, plan, pins),
		...paneFindings(r, want),
		...appFindings(r, want),
		...stepFindings(r, want),
		...besideFindings(r, want, pins),
		...eventFindings(r, plan),
		...(claim === said ? [] : ["the facts are not those of the observations"]),
		...controlFindings(plan, facts),
		...killedFindings(plan, facts),
		...failuresOf(r, plan, want, facts)
			.filter((f) => causes.failing(r.id, f) === null)
			.map((f) => `${f.name} fails with no cause: ${f.observed}`),
	];
}

// ---- the two apps ----

const filesText = (s: SessionLook) =>
	`${s.socket} ${s.records.zmx} ${s.records.owner} ${s.records.tty}`;

/** Whether a watch saw the first client before the reaper's first sweep, which only a window restore explains. */
function attachedText(
	client: number | null,
	launched: number,
	plan: SessionPlan,
): string {
	if (client === null) return "never";
	const sweep = Math.min(
		LAUNCH_SETTLE_SECONDS,
		plan.interval ?? LAUNCH_SETTLE_SECONDS,
	);
	return client - launched < sweep - 1
		? "before the first sweep"
		: "from the first sweep";
}

/**
 * The name under which a watch's session is compared. The reaper brings the
 * sessions back by UUID, and a UUID is random, so the interrupted runs compare
 * the first of one run with the first of the other and not label with label.
 */
function watchedAs(r: SessionCaseRecord, plan: SessionPlan) {
	if (plan.family !== "interrupt") return (label: string) => label;
	const order = [...r.panes]
		.sort((a, b) => ((a.session ?? "") < (b.session ?? "") ? -1 : 1))
		.map((p) => p.label);
	return (label: string) => `uuid-${order.indexOf(label) + 1}`;
}

/** What the two apps are compared by: no PID, time, UUID or build name. */
export function traits(
	r: SessionCaseRecord,
	plan: SessionPlan,
): Record<string, string> {
	const lists = new Map<string, string[]>();
	const add = (name: string, value: string) =>
		lists.set(name, [...(lists.get(name) ?? []), value]);
	// The limit picks sessions by UUID, so its sessions are compared as a group.
	const who = (label: string) =>
		plan.family === "limit" && label !== "run" ? "*" : label;
	const want = new Replay(plan, r);
	const inWatch = watchedAs(r, plan);
	for (const f of judge(r, plan))
		add(
			`fact.${who(f.session)}.${f.stage}.${f.fact}`,
			f.holds ? "holds" : "fails",
		);
	for (const [label, env] of Object.entries(r.environment))
		for (const [name, digest] of Object.entries(env))
			add(`env.${label}.${name}`, digest);
	r.launches.forEach((l, i) => {
		add(`restored.${i + 1}`, String(l.restored_state));
	});
	addLooks(r, add, who);
	for (const [stage, windows] of Object.entries(r.layouts))
		add(`layout.${stage}`, layoutShape(windows));
	addAnswers(r, add);
	addFound(r, add);
	for (const w of want.watches) {
		const launched = r.launches[(w.launch ?? 0) - 1]?.t ?? Number.NaN;
		const events = watched(r.watches[w.stage]?.events ?? []);
		for (const [label, s] of Object.entries(events))
			add(
				`attached.${w.stage}.${who(inWatch(label))}`,
				attachedText(s.client, launched, plan),
			);
	}
	return Object.fromEntries(
		[...lists].map(([name, values]) => [name, values.sort().join(", ")]),
	);
}

function addLooks(
	r: SessionCaseRecord,
	add: (name: string, value: string) => void,
	who: (label: string) => string,
): void {
	for (const [stage, look] of Object.entries(r.looks)) {
		add(`modes.${stage}`, Object.values(look.modes).join(" "));
		for (const [label, s] of Object.entries(look.sessions))
			add(`files.${stage}.${who(label)}`, filesText(s));
	}
}

/** What each found shell was: never its PID, UUID or path length. */
function addFound(
	r: SessionCaseRecord,
	add: (name: string, value: string) => void,
): void {
	for (const [key, f] of Object.entries(r.found ?? {}))
		add(
			`found.${key}`,
			`${f.found} ${f.folder} ${f.session ? "session" : "none"} zmx ${f.under_zmx} app ${f.under_app} ${f.socket}`,
		);
}

/** A terminal's version reply, or that it is the version of the app that ran. */
function versionReply(r: SessionCaseRecord, stage: string, hex: string) {
	const k = /^t(\d+)$/.exec(stage)?.[1];
	return k && hex === xtversionHex(versionAt(r, Number(k)))
		? "the app's own version"
		: hex;
}

function addAnswers(
	r: SessionCaseRecord,
	add: (name: string, value: string) => void,
): void {
	for (const [stage, answers] of Object.entries(r.answers))
		for (const [label, { info, screen }] of Object.entries(answers)) {
			if (info) add(`size.${stage}.${label}`, `${info.cols}x${info.rows}`);
			if (screen)
				add(
					`reply.${stage}.${label}`,
					`${screen.alt} ${versionReply(r, stage, screen.xtversion)}`,
				);
		}
}

function pairFindings(
	records: Map<string, SessionCaseRecord>,
	causes: CauseTable,
): string[] {
	return PAIRS.flatMap(([release, candidate]) => {
		const [a, b] = [records.get(release), records.get(candidate)];
		if (!a || !b) return [];
		const was = traits(a, SESSION_RUNS[release] as SessionPlan);
		const now = traits(b, SESSION_RUNS[candidate] as SessionPlan);
		const names = [...new Set([...Object.keys(was), ...Object.keys(now)])];
		return names.sort().flatMap((name) => {
			const [x, y] = [was[name] ?? "absent", now[name] ?? "absent"];
			if (
				x === y ||
				causes.differing(candidate, name, { release: x, candidate: y }) !== null
			)
				return [];
			return [
				`${candidate}: ${name} differs with no cause: ${x} in ${release}, ${y} here`,
			];
		});
	});
}

// ---- the tree ----

const parse = (f: CaseFile) => JSON.parse(f.text) as SessionCaseRecord;

/** The findings of one file, and its record when it can be judged. */
function fileFindings(
	f: CaseFile,
	pins: Pins,
	forbid: string[],
	causes: CauseTable,
): { found: string[]; record: SessionCaseRecord | null } {
	const tokens = privateTokenFindings(f.text, {
		privacy: machinePrivacyContext(),
		forbid,
	}).map((p) => p.problem);
	const r = parse(f);
	const plan = SESSION_RUNS[r.id];
	if (!plan)
		return {
			found: [...tokens, `${r.id} is not a declared run`],
			record: null,
		};
	try {
		const found = [...tokens, ...recordFindings(r, plan, pins, causes)];
		return { found, record: r };
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		return {
			found: [...tokens, `the record cannot be judged: ${why}`],
			record: null,
		};
	}
}

/** Every reason the records cannot stand; an empty list is a pass. */
export function caseFindings(
	files: CaseFile[],
	rows: string,
	pins: Pins,
	forbid: string[],
	causes: Cause[] = CAUSES,
	awaiting: Record<string, string> = AWAITING,
): string[] {
	const table = new CauseTable(causes);
	const records = new Map<string, SessionCaseRecord>();
	const ids = files.map((f) => parse(f).id);
	const out = Object.entries(awaiting).flatMap(([id, reason]) => {
		if (!SESSION_RUNS[id])
			return [`${id}: awaits a first record but is not a declared run`];
		if (reason.trim() === "")
			return [`${id}: awaits its first record with no reason`];
		return [];
	});
	const excused = (id: string) =>
		SESSION_RUNS[id] !== undefined && (awaiting[id] ?? "").trim() !== "";
	for (const id of Object.keys(SESSION_RUNS)) {
		const n = ids.filter((x) => x === id).length;
		if (n === 1 || (n === 0 && excused(id))) continue;
		out.push(`${id}: ${n} committed records, not 1`);
	}
	for (const f of files) {
		const { found, record } = fileFindings(f, pins, forbid, table);
		out.push(...found.map((x) => `${f.path}: ${x}`));
		if (record) records.set(record.id, record);
	}
	out.push(...pairFindings(records, table), ...table.unused());
	if (rows !== caseRows(files, causes)) out.push(`${SESSIONS_ROWS} is stale`);
	return out;
}

/** The cause a fact's row names: none for a fact that holds or a control's, the planned kill, or the cause table's entry. */
function rowCause(
	run: string,
	plan: SessionPlan,
	fact: FactResult,
	causes: CauseTable,
): string {
	if (fact.holds || plan.control) return "none";
	if (isKilled(plan, fact)) return KILLED_CAUSE;
	return (
		causes.failing(run, { name: factName(fact), observed: fact.observed }) ??
		"none"
	);
}

function recordRows(f: CaseFile, causes: CauseTable): Row[] {
	const r = parse(f);
	const plan = SESSION_RUNS[r.id];
	if (!plan) return [];
	return r.facts.map((fact) => ({
		id: rowId(ROW_PREFIX, `${r.id}.${factName(fact)}`),
		owner: OWNER,
		evidence: "executed",
		apps: [plan.start, ...plan.relaunches.map((x) => x.to)].join(" "),
		cause: rowCause(r.id, plan, fact, causes),
		control: plan.control ? "yes" : "no",
		fact: fact.fact,
		observed: fact.observed,
		record: f.path,
		result: fact.holds ? "holds" : "fails",
		run: r.id,
		session: fact.session,
		stage: fact.stage,
	}));
}

/** One row per run, session, stage and fact (`session-cases`, SCF). */
export function caseRows(files: CaseFile[], causes: Cause[] = CAUSES): string {
	const table = new CauseTable(causes);
	return canonicalJsonl(files.flatMap((f) => recordRows(f, table)));
}

/** The committed records of a tree. */
export function readCases(root: string): CaseFile[] {
	const dir = join(root, SESSIONS_DIR);
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((n) => n.endsWith(".json"))
		.sort()
		.map((n) => ({
			path: `${SESSIONS_DIR}/${n}`,
			text: readFileSync(join(dir, n), "utf8"),
		}));
}

/** The status, errors and receipt of `--check` for a tree; no record is a failure. */
export function checkCases(
	root: string,
	forbid: string[],
	causes: Cause[] = CAUSES,
	awaiting: Record<string, string> = AWAITING,
): { status: number; errors: string[]; receipt: string } {
	const files = readCases(root);
	const path = join(root, SESSIONS_ROWS);
	const rows = existsSync(path) ? readFileSync(path, "utf8") : "";
	const findings = caseFindings(
		files,
		rows,
		readPins(root),
		forbid,
		causes,
		awaiting,
	);
	const ids = new Set(files.map((f) => parse(f).id));
	const missing = Object.keys(awaiting).filter((id) => !ids.has(id)).length;
	const counts = `records=${files.length} of ${Object.keys(SESSION_RUNS).length} awaiting=${missing} rows=${rows.split("\n").filter(Boolean).length} causes=${causes.length} findings=${findings.length}`;
	const failed = findings.length > 0;
	return {
		status: failed ? 1 : 0,
		errors: findings.map((f) => `FAIL ${f}`),
		receipt: `${failed ? "FAIL" : "RAN"}|guest-sessions|${counts}`,
	};
}
