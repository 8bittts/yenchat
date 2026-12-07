// The judgment of one session-case record (`_docs/16-rebuild.md` → Session
// contracts and faults in the guest). Every function reads only recorded
// observations, so the run and `99 --check` reach the same facts.

import { sha256 } from "../../lib/rebuild-data";
import type { WatchMode } from "./guest-sessions";
import {
	ADOPTION_LIMIT,
	expectedHistory,
	FAULT_SESSIONS,
	type HistoryFacts,
	INHERITED,
	PLANTED_SESSION,
	type SessionPlan,
	XTVERSION_HEX,
} from "./guest-sessions-plan";
import type { AppKind, ProcessFact } from "./guest-survival";
import { COUNTER_GAP_SECONDS } from "./guest-survival-check";

export interface SessionLook {
	shell: ProcessFact & { ppid: number | null };
	daemon: ProcessFact;
	client: { count: number; under_app: number; name: string | null };
	/** `socket`, `file`, `link`, `unreadable` or `absent`. */
	socket: string;
	records: { zmx: string; owner: string; tty: string };
	zmx_copy: string | null;
	owner: { id: boolean; path: boolean; pid: number | null };
	tty_path: string | null;
	trap: {
		answered: boolean;
		digest: string | null;
		pid: number | null;
		t: number | null;
	};
	counter: { n: number | null; t: number | null };
	t: number;
}

export interface Look {
	t: number;
	app: {
		pid: number | null;
		alive: boolean;
		start: number | null;
		exe_sha256: string | null;
	};
	/** The executable at the app's path, whether or not it runs. */
	installed_sha256: string | null;
	modes: { dir: string; logs: string; bin: string };
	sockets: number;
	crashes: { ips: number; yencrash: number };
	sessions: Record<string, SessionLook>;
}

/** What a pane shell says of itself. */
export interface Info {
	folder: string;
	session: string | null;
	surface: string | null;
	marker: string;
	login: boolean;
	interactive: boolean;
	dash: boolean;
	tty: string;
	cols: number;
	rows: number;
}

export interface Answer {
	info: Info | null;
	screen: { alt: string; xtversion: string } | null;
	history: HistoryFacts | null;
}

/** The counter file of one shell: the first line, then centiseconds between consecutive lines; `breaks` counts lines that are not consecutive. */
export interface CounterLine {
	n: number;
	t: number;
	ticks: string;
	breaks: number;
}

/** Which bundle was installed and which recorded app ran when a result was taken. */
export interface InPlace {
	installed_sha256: string | null;
	running_pid: number | null;
}

/** One command the harness gave a pane shell or ran against its session. */
export interface CommandResult extends InPlace {
	stage: string;
	label: string;
	command: string;
	/** `yes`, `timeout`, `no-shell` or `no-session`. */
	asked: string;
	exit: number | null;
}

export interface Watch extends InPlace {
	mode: WatchMode;
	seconds: number;
	events: string[];
}

export interface PaneRecord {
	label: string;
	digest: string;
	pid: number;
	session: string | null;
	daemon_pid: number;
	nonce_type: string;
}

export interface Ephemeral {
	found: boolean;
	session: string | null;
	surface: string | null;
	socket: string;
	under_app: boolean;
	under_zmx: boolean;
	alive_after_app: boolean;
}

export interface SessionCaseRecord {
	kind: string;
	id: string;
	evidence: string;
	finished: boolean;
	/** The digest of the plan the run followed (`planDigest`). */
	plan_sha256: string;
	cleanup: { deleted?: boolean };
	apps: {
		release: { dmg_sha256: string; version: string; executable_sha256: string };
		candidate: {
			tar_sha256: string;
			manifest_sha256: string;
			commit: string;
			executable_sha256: string;
		} | null;
	};
	panes: PaneRecord[];
	launches: {
		app: AppKind;
		pid: number;
		t: number;
		restored_state: boolean | null;
	}[];
	ends: { method: string; ended_by: string }[];
	looks: Record<string, Look>;
	answers: Record<string, Record<string, Answer>>;
	/** Windows, each a list of tabs, each a list of pane UUIDs. */
	layouts: Record<string, string[][][]>;
	watches: Record<string, Watch>;
	commands: CommandResult[];
	counters: Record<string, CounterLine>;
	environment: Record<string, Record<string, string>>;
	ephemeral: Ephemeral | null;
	faults: { label: string; fault: string; state: string }[];
	apple_events: { requests: number; prompts: number };
	facts: FactResult[];
}

export interface FactResult {
	session: string;
	stage: string;
	fact: string;
	holds: boolean;
	observed: string;
}

const same = (a: number | null, b: number | null) => a !== null && a === b;
const shown = (p: ProcessFact) =>
	`pid ${p.pid ?? "none"} ${p.alive ? "alive" : "gone"} start ${p.start ?? "none"}`;

function lookOf(r: SessionCaseRecord, stage: string): Look {
	const look = r.looks?.[stage];
	if (!look) throw new Error(`no look ${stage}`);
	return look;
}

function sessionOf(
	r: SessionCaseRecord,
	stage: string,
	label: string,
): SessionLook {
	const s = lookOf(r, stage).sessions?.[label];
	if (!s) throw new Error(`no session ${label} in look ${stage}`);
	return s;
}

function paneOf(r: SessionCaseRecord, label: string): PaneRecord {
	const p = r.panes?.find((x) => x.label === label);
	if (!p) throw new Error(`no pane ${label}`);
	return p;
}

/** The counter kept counting between two lines: consecutive, no pause past the bound, and both looks read a line of this series. */
export function counterRuns(
	line: CounterLine | undefined,
	from: SessionLook,
	to: SessionLook,
	bound = COUNTER_GAP_SECONDS,
): boolean {
	const [a, b] = [from.counter, to.counter];
	if (line?.breaks !== 0) return false;
	if (a.n === null || a.t === null || b.n === null || b.t === null)
		return false;
	if (b.n <= a.n || to.t - b.t > bound) return false;
	const ticks = line.ticks.split(" ").filter(Boolean).map(Number);
	if (a.n < line.n || b.n > line.n + ticks.length) return false;
	let at = line.t * 100;
	const times = [at];
	for (const d of ticks) {
		at += d;
		times.push(at);
	}
	const reads = (n: number, t: number) =>
		Math.abs((times[n - (line.n ?? 0)] as number) / 100 - t) <= 0.05;
	const window = ticks.slice(a.n - line.n, b.n - line.n);
	return (
		reads(a.n, a.t) &&
		reads(b.n, b.t) &&
		window.every((d) => d >= 0 && d <= bound * 100)
	);
}

function trapsHold(looks: SessionLook[], pane: PaneRecord): boolean {
	const times = looks.map((l) => l.trap.t ?? Number.NaN);
	return (
		looks.every(
			(l) =>
				l.trap.answered &&
				l.trap.digest === pane.digest &&
				l.trap.pid === pane.pid,
		) && times.every((t, i) => i === 0 || t > (times[i - 1] as number))
	);
}

/** The daemon, shell, trap and counter facts of one session over a list of looks. */
function survives(
	r: SessionCaseRecord,
	label: string,
	stages: string[],
): FactResult[] {
	const pane = paneOf(r, label);
	const looks = stages.map((s) => sessionOf(r, s, label));
	const first = looks[0] as SessionLook;
	const last = looks[looks.length - 1] as SessionLook;
	const stage = stages[stages.length - 1] as string;
	const keeps = (pick: (l: SessionLook) => ProcessFact, pid: number) =>
		looks.every(
			(l) =>
				pick(l).alive &&
				same(pick(l).pid, pid) &&
				same(pick(l).start, pick(first).start),
		);
	const fact = (name: string, holds: boolean, observed: string) => ({
		session: label,
		stage,
		fact: name,
		holds,
		observed,
	});
	return [
		fact(
			"daemon",
			keeps((l) => l.daemon, pane.daemon_pid),
			`${shown(first.daemon)}, then ${shown(last.daemon)}`,
		),
		fact(
			"shell",
			keeps((l) => l.shell, pane.pid) &&
				looks.every(
					(l) => l.shell.ppid === pane.daemon_pid && l.shell.name === "zsh",
				),
			`${shown(first.shell)}, then ${shown(last.shell)}`,
		),
		fact(
			"trap",
			trapsHold(looks, pane),
			last.trap.answered
				? `digest ${last.trap.digest?.slice(0, 12)} pid ${last.trap.pid}`
				: "no answer",
		),
		fact(
			"counter",
			counterRuns(r.counters?.[label], first, last),
			`${first.counter.n ?? "none"} at ${first.counter.t ?? "none"} s, then ${last.counter.n ?? "none"} at ${last.counter.t ?? "none"} s`,
		),
	];
}

// ---- contracts ----

type Judge = (r: SessionCaseRecord, plan: SessionPlan) => FactResult[];

/** A fact builder for one session and stage. */
const facts =
	(session: string, stage: string) =>
	(fact: string, holds: boolean, observed: string): FactResult => ({
		session,
		stage,
		fact,
		holds,
		observed,
	});

/** The shell runs in a session of its own: the one named by its pane, not the planted one, with no marker left. */
function ownSession(
	info: Info | null,
	pane: PaneRecord,
	panes: PaneRecord[],
): boolean {
	if (info === null || info.session === null) return false;
	return (
		info.session === pane.session &&
		info.session !== PLANTED_SESSION &&
		info.session === info.surface &&
		info.marker === "00" &&
		panes.filter((p) => p.session === info.session).length === 1
	);
}

/** The socket, the owner, client and tty records, and the private folders. */
function recordsHold(s: SessionLook, look: Look, info: Info | null): boolean {
	const owner = s.owner.id && s.owner.path && same(s.owner.pid, look.app.pid);
	const client = s.zmx_copy !== null && s.zmx_copy === s.daemon.name;
	const tty = s.tty_path !== null && s.tty_path === info?.tty;
	const modes = Object.values(look.modes).every((m) => m === "700");
	return s.socket === "socket" && owner && client && tty && modes;
}

/** The launch's variable reaches the pane, and the app's own markers do not. */
const environmentHolds = (env: Record<string, string>) =>
	env.YEN_SE_MARK === sha256(INHERITED) &&
	env.YEN_PERSISTENT_SESSION === undefined &&
	env.YEN_PERSISTENT_SESSION_ZMX === undefined;

const infoText = (info: Info | null) =>
	info
		? {
				login: `login ${info.login} interactive ${info.interactive} dash ${info.dash}`,
				own: `session ${info.session ?? "none"} surface ${info.surface ?? "none"} marker ${info.marker}`,
				folder: info.folder,
			}
		: { login: "no answer", own: "no answer", folder: "no answer" };

function contractShellFacts(r: SessionCaseRecord, label: string): FactResult[] {
	const look = lookOf(r, "open");
	const s = sessionOf(r, "open", label);
	const info = r.answers?.open?.[label]?.info ?? null;
	const env = r.environment?.[label] ?? {};
	const listed = (r.layouts?.open ?? []).flat(2);
	const text = infoText(info);
	const fact = facts(label, "open");
	return [
		fact(
			"login-shell",
			info?.login === true && info.interactive && info.dash,
			text.login,
		),
		fact(
			"environment",
			environmentHolds(env),
			`${Object.keys(env).length} names, launch variable ${env.YEN_SE_MARK ? "present" : "absent"}`,
		),
		fact("own-session", ownSession(info, paneOf(r, label), r.panes), text.own),
		fact("working-directory", info?.folder === `work/${label}`, text.folder),
		fact(
			"pane-id",
			listed.includes(info?.surface ?? "none"),
			`${listed.length} panes in the app's list, this one ${listed.includes(info?.surface ?? "none") ? "among them" : "not"}`,
		),
		fact(
			"records",
			recordsHold(s, look, info),
			`socket ${s.socket}, client record ${s.zmx_copy ?? "none"}, owner pid ${s.owner.pid ?? "none"}, modes ${Object.values(look.modes).join(" ")}`,
		),
	];
}

const recordsGone = (s: SessionLook) =>
	Object.values(s.records).every((v) => v === "absent");

const judgeContracts: Judge = (r) => {
	const e = r.ephemeral;
	const ended = sessionOf(r, "ended", "b");
	const swept = sessionOf(r, "swept", "b");
	const kept = sessionOf(r, "swept", "a");
	return [
		...["a", "b", "c"].flatMap((label) => contractShellFacts(r, label)),
		{
			session: "e",
			stage: "gone",
			fact: "ephemeral-command",
			holds:
				e?.found === true &&
				e.session === null &&
				e.socket === "absent" &&
				e.under_app &&
				!e.under_zmx &&
				!e.alive_after_app,
			observed: e?.found
				? `session ${e.session ?? "none"}, socket ${e.socket}, under the app ${e.under_app}, after the app ${e.alive_after_app ? "alive" : "gone"}`
				: "not found",
		},
		{
			session: "b",
			stage: "ended",
			fact: "intentional-end",
			holds:
				!ended.daemon.alive && !ended.shell.alive && ended.socket === "absent",
			observed: `${shown(ended.daemon)}, shell ${ended.shell.alive ? "alive" : "gone"}, socket ${ended.socket}`,
		},
		{
			session: "b",
			stage: "swept",
			fact: "records-removed",
			// The records of the live session `a` are as old, and the sweep must keep them.
			holds: recordsGone(swept) && !recordsGone(kept),
			observed: `client ${swept.records.zmx}, owner ${swept.records.owner}, tty ${swept.records.tty}; live session keeps ${kept.records.zmx}`,
		},
	];
};

// ---- relaunch and upgrade ----

/** A layout as sorted windows, so the order on screen does not count. */
export const layoutText = (windows: string[][][] | undefined): string =>
	(windows ?? [])
		.map((tabs) => tabs.map((t) => t.join(" ")).join(" | "))
		.sort()
		.join(" ; ");

/** The panes of each tab of each window, in an order that does not depend on the screen. */
export const layoutShape = (windows: string[][][] | undefined): string =>
	(windows ?? [])
		.map((tabs) => tabs.map((t) => t.length).join("|"))
		.sort()
		.join(" ");

/** The text the daemon holds equals the fixture at the pane's width. */
function textFacts(
	answer: Answer | undefined,
	fact: ReturnType<typeof facts>,
): FactResult[] {
	const h = answer?.history ?? null;
	const cols = answer?.info?.cols ?? null;
	if (h === null || cols === null)
		return [
			fact("scrollback", false, "no text"),
			fact("wrapped-rows", false, "no text"),
		];
	const want = expectedHistory(cols);
	return [
		fact(
			"scrollback",
			h.short_rows === want.short_rows && h.short_sha256 === want.short_sha256,
			`${h.short_rows} rows ${h.short_sha256.slice(0, 12)}`,
		),
		fact(
			"wrapped-rows",
			h.wrapped_rows === want.wrapped_rows &&
				h.wrapped_sha256 === want.wrapped_sha256,
			`${h.wrapped_rows} rows at ${cols} columns ${h.wrapped_sha256.slice(0, 12)}`,
		),
	];
}

function relaunchSessionFacts(
	r: SessionCaseRecord,
	label: string,
	k: number,
): FactResult[] {
	const stage = `t${k}`;
	const id = paneOf(r, label).session ?? "none";
	const gone = sessionOf(r, `g${k}`, label);
	const after = sessionOf(r, stage, label);
	const answer = r.answers?.[stage]?.[label];
	const was = r.answers?.[`t${k - 1}`]?.[label]?.info?.folder;
	const info = answer?.info ?? null;
	const listed = (r.layouts?.[stage] ?? []).flat(2).includes(id);
	const fact = facts(label, stage);
	return [
		...survives(r, label, [`t${k - 1}`, `g${k}`, stage]),
		fact(
			"client",
			gone.client.count === 0 &&
				after.client.under_app >= 1 &&
				gone.zmx_copy !== null &&
				after.client.name === gone.zmx_copy,
			`${gone.client.count} with no app, then ${after.client.under_app} under the app; ${after.client.name ?? "none"}, recorded ${gone.zmx_copy ?? "none"}`,
		),
		fact(
			"pane-id",
			info?.session === id && info.surface === id && listed,
			`session ${info?.session ?? "none"}, in the app's list ${listed}`,
		),
		fact(
			"working-directory",
			info?.folder === `work/${label}` && was === info.folder,
			infoText(info).folder,
		),
		...textFacts(answer, fact),
		fact(
			"xtversion",
			answer?.screen?.xtversion === XTVERSION_HEX,
			answer?.screen?.xtversion ?? "no answer",
		),
	];
}

const judgeRelaunch: Judge = (r, plan) =>
	plan.relaunches.flatMap((_, i) => {
		const k = i + 1;
		const [was, now] = [r.layouts?.t0, r.layouts?.[`t${k}`]];
		return [
			...plan.panes.flatMap((p) => relaunchSessionFacts(r, p.label, k)),
			{
				session: "run",
				stage: `t${k}`,
				fact: "layout",
				holds: layoutText(was) !== "" && layoutText(now) === layoutText(was),
				observed: `panes per window ${layoutShape(was)}, then ${layoutShape(now)}`,
			},
		];
	});

// ---- faults ----

const judgeFaults: Judge = (r) => {
	const labels = Object.keys(FAULT_SESSIONS);
	const stale = sessionOf(r, "t1", "stale");
	const app = lookOf(r, "t1").app;
	return [
		...labels.flatMap((label) => {
			const want = FAULT_SESSIONS[label]?.reattached === true;
			const after = sessionOf(r, "t1", label);
			const last = sessionOf(r, "t2", label);
			return [
				...survives(r, label, ["t0", "g1", "t1", "g2", "t2"]),
				{
					session: label,
					stage: "t1",
					fact: "reattached",
					holds: after.daemon.alive && after.client.under_app >= 1 === want,
					observed: `${after.client.under_app} client under the app, contract ${want ? "reattaches" : "leaves it detached"}`,
				},
				{
					session: label,
					stage: "t2",
					fact: "repaired",
					holds: last.daemon.alive && last.client.under_app >= 1,
					observed: `${last.client.under_app} client under the app after the repair`,
				},
			];
		}),
		{
			session: "stale",
			stage: "t1",
			fact: "stale-cleared",
			holds: app.alive && !stale.daemon.alive && stale.socket === "absent",
			observed: `socket ${stale.socket}, ${shown(stale.daemon)}, app ${app.alive ? "alive" : "gone"}`,
		},
	];
};

// ---- interrupted recovery ----

/** The `killed <t> <with a client> <of>` line of a kill watch. */
export function killedOf(
	events: string[] | undefined,
): { t: number; with: number; of: number } | null {
	for (const e of events ?? []) {
		const m = e.match(/^killed ([\d.]+) (\d+) (\d+)$/);
		if (m) return { t: Number(m[1]), with: Number(m[2]), of: Number(m[3]) };
	}
	return null;
}

const judgeInterrupt: Judge = (r, plan) => {
	const k = killedOf(r.watches?.interrupt?.events);
	return [
		...plan.panes.flatMap((p) => {
			const after = sessionOf(r, "t1", p.label);
			return [
				...survives(r, p.label, ["t0", "g1", "g2", "t1"]),
				{
					session: p.label,
					stage: "t1",
					fact: "client",
					holds: after.daemon.alive && after.client.under_app >= 1,
					observed: `${after.client.under_app} client under the app`,
				},
			];
		}),
		{
			session: "run",
			stage: "g2",
			fact: "interrupted",
			holds:
				k !== null &&
				k.with >= 1 &&
				k.with < k.of &&
				!lookOf(r, "g2").app.alive,
			observed: k
				? `killed with ${k.with} of ${k.of} sessions reattached`
				: "the recovery was not interrupted",
		},
	];
};

// ---- the adoption limit and the timed end ----

export interface WatchedSession {
	/** Seconds after the first launch at which the watch first saw a client under the app, or null. */
	client: number | null;
	/** Seconds after the first launch at which the watch first saw the daemon gone, or null. */
	ended: number | null;
}

/** Each session's first client and its daemon's end, from a watch's events. */
export function watched(events: string[]): Record<string, WatchedSession> {
	const out: Record<string, WatchedSession> = {};
	for (const e of events) {
		const m = e.match(
			/^([\d.]+) ([a-z][a-z0-9-]*) daemon=([01]) client=(\d+)$/,
		);
		if (!m) continue;
		const label = m[2] as string;
		const s = out[label] ?? { client: null, ended: null };
		if (s.client === null && Number(m[4]) > 0) s.client = Number(m[1]);
		if (s.ended === null && m[3] === "0") s.ended = Number(m[1]);
		out[label] = s;
	}
	return out;
}

/** The sessions 1.313 reopens first: the lowest UUIDs, up to the limit. */
export const firstByUuid = (panes: PaneRecord[]): string[] =>
	[...panes]
		.sort((a, b) => ((a.session ?? "") < (b.session ?? "") ? -1 : 1))
		.slice(0, ADOPTION_LIMIT)
		.map((p) => p.label);

const judgeLimit: Judge = (r, plan) => {
	const expected = firstByUuid(r.panes);
	const w = watched(r.watches?.t1?.events ?? []);
	const labels = plan.panes.map((p) => p.label);
	const got = labels.filter((l) => (w[l]?.client ?? null) !== null);
	const left = labels.filter((l) => !expected.includes(l));
	const sweep = Math.min(...got.map((l) => w[l]?.client ?? Infinity));
	const grace = plan.grace ?? 0;
	const interval = plan.interval ?? 0;
	const waits = left.map((l) => (w[l]?.ended ?? Infinity) - sweep);
	const leftLooks = left.map((l) => sessionOf(r, "t1", l));
	const fact = (name: string, holds: boolean, observed: string) => ({
		session: "run",
		stage: "t1",
		fact: name,
		holds,
		observed,
	});
	return [
		...expected.flatMap((l) => survives(r, l, ["t0", "g1", "t1"])),
		fact(
			"split-windows",
			layoutShape(r.layouts?.t0) === "5 6",
			`panes per window ${layoutShape(r.layouts?.t0)}`,
		),
		fact(
			"adopted",
			[...got].sort().join() === [...expected].sort().join(),
			`${got.length} of ${labels.length} sessions reopened, ${got.filter((l) => expected.includes(l)).length} of the lowest ${ADOPTION_LIMIT} UUIDs`,
		),
		fact(
			"waits",
			// One poll of slack: the watch sees the first client after the sweep that counts it.
			got.length === ADOPTION_LIMIT &&
				left.every((l) => (w[l]?.client ?? null) === null) &&
				waits.every((s) => s >= grace - 2),
			`${left.length} past the limit, ended ${waits.map((s) => (Number.isFinite(s) ? s.toFixed(0) : "never")).join(", ")} s after the first reopening`,
		),
		fact(
			"timed-end",
			waits.every((s) => s <= grace + 3 * interval) &&
				leftLooks.every((s) => !s.daemon.alive && s.socket === "absent"),
			`${leftLooks.filter((s) => !s.daemon.alive).length} of ${left.length} ended, grace ${grace} s, interval ${interval} s`,
		),
	];
};

const JUDGES: Record<SessionPlan["family"], Judge> = {
	contracts: judgeContracts,
	relaunch: judgeRelaunch,
	faults: judgeFaults,
	interrupt: judgeInterrupt,
	limit: judgeLimit,
};

/** Every fact of one record, from its observations alone; throws when an observation the plan needs is absent. */
export const judge = (r: SessionCaseRecord, plan: SessionPlan): FactResult[] =>
	JUDGES[plan.family](r, plan);
