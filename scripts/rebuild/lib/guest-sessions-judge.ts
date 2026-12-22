// The judgment of one session-case record (`_docs/16-rebuild.md` → Session
// contracts and faults in the guest). Every function reads only recorded
// observations, so the run and `99 --check` reach the same facts.

import { sha256 } from "../../lib/rebuild-data";
import { UNNAMED_COPY, type WatchMode } from "./guest-sessions";
import {
	ADOPTION_LIMIT,
	BUILD_STAGE,
	CLI_FACTS,
	COPIES_STAGE,
	ERRORS_TITLE,
	expectedHistory,
	FAULT_SESSIONS,
	type HistoryFacts,
	INHERITED,
	LAUNCH_SETTLE_SECONDS,
	LOOPBACK_FACTS,
	PLANTED_SESSION,
	POP_UP_MENU_LEVEL,
	REAPER_QUIT,
	type SessionPlan,
	xtversionHex,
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

/** A shell no step recorded, found by the folder it opened in or as the only new one. */
export interface FoundShell extends InPlace {
	found: boolean;
	pid: number | null;
	/** `work/<label>`, `other` or `none`. */
	folder: string;
	session: string | null;
	surface: string | null;
	under_app: boolean;
	under_zmx: boolean;
	/** The socket of its surface under the home the app used: `socket`, `absent` or `none`. */
	socket: string;
	path_bytes: number | null;
}

/** One check line of the loopback script: the value it saw and the value it wanted. */
export interface LoopbackCheck {
	actual: string;
	expected: string;
}

/** One app's CLI listing a socket whose daemon was killed. */
export interface StaleListing {
	exit: number | null;
	/** The session's state in the listing, or `absent`. */
	state: string;
	/** The listing with the session's UUID and start time replaced. */
	output_sha256: string;
	/** Whether the socket was still there after the listing. */
	socket_after: string;
}

/** What the loopback steps saw: the script's checks by label, its exit status, and the two listings. */
export interface LoopbackSeen extends InPlace {
	exit: number | null;
	checks: Record<string, LoopbackCheck>;
	stale: { release: StaleListing; candidate: StaleListing } | null;
}

/** What the CLI contract step saw: each check's value by label. */
export interface CliSeen extends InPlace {
	checks: Record<string, string>;
}

/** One session used with the installed app's CLI while no app runs. */
export interface BuildUse extends InPlace {
	/** The base name of the copy the session's record named before the kill. */
	copy: string | null;
	/** Whether that copy has the name of the installed app's own zmx. */
	same_as_current: boolean;
	list_exit: number | null;
	/** The session's state in the porcelain listing, or `absent`. */
	listed: string;
	/** The base name of the client the CLI's attach started. */
	attach_client: string | null;
	/** The session's state in a listing while that client ran. */
	attached_state: string;
	daemon_after_attach: boolean;
	kill_exit: number | null;
	said_ended: boolean;
	/** The base name of the zmx the traced kill ran. */
	kill_ran: string | null;
	daemon_after_kill: boolean;
}

/** The digest-named copies under `bin/`, read `t` seconds after the first launch. */
export interface CopiesSeen extends InPlace {
	t: number;
	names: string[];
}

/**
 * What a pane read of the app's windows, two ways: the app's own scripting
 * dictionary, by an Apple event, and the window server's list for the
 * recorded app PID, with no Apple event. A refused or timed-out read is a
 * status, never a stop.
 */
export interface WindowReading extends InPlace {
	dictionary: {
		asked: string;
		exit: number | null;
		/** `ok`, `refused`, `timeout`, `not-running`, `error-<n>`, `exit-<n>`, `no-output` or `no-answer`. */
		status: string;
		/** `name of` each of `windows`, its panes, and whether it holds the pane that read. */
		windows: { name: string; panes: string[]; probe: boolean }[];
	};
	server: {
		asked: string;
		exit: number | null;
		/** `ok`, `error`, `exit-<n>`, `no-output` or `no-answer`. */
		status: string;
		/** The PID whose windows were listed, read from the recorded app PID. */
		pid: number | null;
		/** Whether the pane's app may see other apps' titles (`CGPreflightScreenCaptureAccess`). */
		screen_capture: string;
		/** `AXIsProcessTrusted` of the pane's app. */
		accessibility: string;
		/** Each window's level, whether it is on screen, its size, and its title where the server gave one. */
		windows: {
			layer: number | null;
			onscreen: boolean;
			size: string;
			name: string | null;
		}[];
	};
}

/** One config line added or removed while no app ran, and how many copies the file then held. */
export interface ConfigEdit {
	line: string;
	on: boolean;
	count: number | null;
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
			/** Absent in the records of the candidates before 2.000, which all said 1.313. */
			version?: string;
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
	/** The shells the find steps saw, by `<stage>.<label>`; absent in records of the first families. */
	found?: Record<string, FoundShell>;
	/** The reaper's last sweep, by stage, as the app's preference held it. */
	stamps?: Record<string, string | null>;
	/** The loopback steps; absent in records of the other families. */
	loopback?: LoopbackSeen | null;
	/** The CLI contract step; absent in records of the other families. */
	cli?: CliSeen | null;
	/** The sessions used with the CLI, by `<stage>.<label>`; absent in records of the other families. */
	builds?: Record<string, BuildUse>;
	/** The copy listings, by stage; absent in records of the other families. */
	copies?: Record<string, CopiesSeen>;
	/** The window readings, by stage; absent in records of the other families. */
	windows?: Record<string, WindowReading>;
	/** The config edits, in order; absent in records of the other families. */
	config_edits?: ConfigEdit[];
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

/** The version of the app of launch `k`. */
export function versionAt(r: SessionCaseRecord, k: number): string {
	return r.launches[k]?.app === "candidate"
		? (r.apps.candidate?.version ?? "1.313")
		: r.apps.release.version;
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
			answer?.screen?.xtversion === xtversionHex(versionAt(r, k)),
			answer?.screen?.xtversion ?? "no answer",
		),
	];
}

/**
 * The killed session's survival facts, which must fail, and the fresh shell
 * the restore gives its pane: a new shell in the saved folder, under the
 * pane's own UUID with a daemon and a socket (01-architecture: "A restored
 * pane whose session died gets a fresh shell in its saved directory").
 */
function killedSessionFacts(
	r: SessionCaseRecord,
	label: string,
	k: number,
): FactResult[] {
	const stage = `t${k}`;
	const pane = paneOf(r, label);
	const f = r.found?.[`${stage}.${label}`] ?? NO_SHELL;
	return [
		...survives(r, label, [`t${k - 1}`, `g${k}`, stage]),
		facts(label, stage)(
			"fresh-shell",
			f.found &&
				f.pid !== null &&
				f.pid !== pane.pid &&
				f.folder === `work/${label}` &&
				f.session !== null &&
				f.session === pane.session &&
				f.under_zmx &&
				f.socket === "socket",
			f.found
				? `${f.pid === pane.pid ? "the old shell" : "a new shell"}: ${foundText(f)}`
				: "not found",
		),
	];
}

const judgeRelaunch: Judge = (r, plan) =>
	plan.relaunches.flatMap((_, i) => {
		const k = i + 1;
		const [was, now] = [r.layouts?.t0, r.layouts?.[`t${k}`]];
		return [
			...plan.panes.flatMap((p) =>
				p.label === plan.killed
					? killedSessionFacts(r, p.label, k)
					: relaunchSessionFacts(r, p.label, k),
			),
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

// ---- the operations a person does ----

const NO_SHELL: FoundShell = {
	installed_sha256: null,
	running_pid: null,
	found: false,
	pid: null,
	folder: "none",
	session: null,
	surface: null,
	under_app: false,
	under_zmx: false,
	socket: "none",
	path_bytes: null,
};
const foundOf = (r: SessionCaseRecord, key: string): FoundShell =>
	r.found?.[key] ?? NO_SHELL;
const listed = (r: SessionCaseRecord, stage: string) =>
	(r.layouts?.[stage] ?? []).flat(2);
const foundText = (f: FoundShell) =>
	f.found
		? `session ${f.session ?? "none"} surface ${f.surface ?? "none"} folder ${f.folder}, under zmx ${f.under_zmx}, under the app ${f.under_app}, socket ${f.socket}`
		: "not found";

/** A split and a tab made from a persistent pane each run in a session of their own. */
function ownSessionFact(r: SessionCaseRecord): FactResult {
	const a = r.answers?.open?.a?.info ?? null;
	const first = sessionOf(r, "open", "a");
	const made = [foundOf(r, "open.s"), foundOf(r, "open.t")];
	const ids = [a?.session ?? null, ...made.map((m) => m.session)];
	const holds =
		a !== null &&
		a.surface === a.session &&
		first.socket === "socket" &&
		made.every(
			(m) =>
				m.found &&
				m.surface === m.session &&
				m.under_zmx &&
				m.socket === "socket",
		) &&
		ids.every((x) => x !== null) &&
		new Set(ids).size === ids.length;
	return facts("run", "open")(
		"own-session",
		holds,
		`${new Set(ids.filter(Boolean)).size} distinct sessions; split: ${foundText(made[0] as FoundShell)}; tab: ${foundText(made[1] as FoundShell)}`,
	);
}

/** Undo within the window brings back the pane, and its session outlives the window. */
function undoFact(r: SessionCaseRecord): FactResult {
	const pane = paneOf(r, "u");
	const s = sessionOf(r, "closed", "u");
	const id = pane.session ?? "none";
	const closed = listed(r, "closed-u");
	const back = listed(r, "undo");
	const holds =
		closed.length > 0 &&
		!closed.includes(id) &&
		back.includes(id) &&
		s.daemon.alive &&
		same(s.daemon.pid, pane.daemon_pid) &&
		s.shell.alive &&
		same(s.shell.pid, pane.pid) &&
		s.socket === "socket" &&
		s.client.under_app >= 1;
	return facts("u", "closed")(
		"undo-keeps",
		holds,
		`closed ${r.layouts?.["closed-u"] ? (closed.includes(id) ? "kept" : "left") : "never"}, undo ${back.includes(id) ? "brought it back" : "did not"}; ${shown(s.daemon)}, shell ${shown(s.shell)}, socket ${s.socket}, ${s.client.under_app} client under the app`,
	);
}

const recordsText = (s: SessionLook) =>
	`socket ${s.socket}, records ${s.records.zmx} ${s.records.owner} ${s.records.tty}`;

/**
 * Closing a pane ends its session once undo can no longer bring it back, and
 * the next sweep removes the records of the ended session once they are old.
 */
function closeFact(r: SessionCaseRecord): FactResult {
	const id = paneOf(r, "k").session ?? "none";
	const s = sessionOf(r, "closed", "k");
	const swept = sessionOf(r, "swept", "k");
	const closed = listed(r, "closed-k");
	const holds =
		closed.length > 0 &&
		!closed.includes(id) &&
		!s.daemon.alive &&
		!s.shell.alive &&
		s.socket === "absent" &&
		recordsGone(swept);
	return facts("k", "swept")(
		"close-ends",
		holds,
		`closed ${r.layouts?.["closed-k"] ? "yes" : "never"}; ${shown(s.daemon)}, shell ${s.shell.alive ? "alive" : "gone"}, socket ${s.socket}; after a sweep ${recordsText(swept)}`,
	);
}

/** A pane closed inside the undo window before a quit is ended at quit and gets no window at the relaunch. */
function quitFact(r: SessionCaseRecord): FactResult {
	const id = paneOf(r, "q").session ?? "none";
	const g = sessionOf(r, "g1", "q");
	const closed = listed(r, "closed-q");
	const after = listed(r, "t1");
	const holds =
		closed.length > 0 &&
		!closed.includes(id) &&
		!g.daemon.alive &&
		g.socket === "absent" &&
		after.length > 0 &&
		!after.includes(id);
	return facts("q", "t1")(
		"quit-ends",
		holds,
		`closed ${r.layouts?.["closed-q"] ? "yes" : "never"}; after the quit ${shown(g.daemon)}, socket ${g.socket}; relaunch window ${after.includes(id) ? "yes" : "no"}`,
	);
}

/** A restored pane whose session ended while no app ran gets a new shell in its saved folder. */
function freshFact(r: SessionCaseRecord): FactResult {
	const pane = paneOf(r, "d");
	const kill = r.commands?.find((c) => c.command === "kill" && c.label === "d");
	const g = sessionOf(r, "g1", "d");
	const f = foundOf(r, "t1.d");
	const holds =
		kill?.asked === "yes" &&
		kill.exit === 0 &&
		!g.daemon.alive &&
		g.socket === "absent" &&
		f.found &&
		f.pid !== null &&
		f.pid !== pane.pid &&
		f.folder === "work/d";
	return facts("d", "t1")(
		"fresh-shell",
		holds,
		`kill ${kill ? `exit ${kill.exit ?? "none"}` : "not run"}; after it ${shown(g.daemon)}, socket ${g.socket}; new shell ${f.found ? (f.pid === pane.pid ? "is the old one" : `in ${f.folder}`) : "not found"}`,
	);
}

/** The owner record names the copy that shows the session, and the new process after a relaunch. */
function ownerFact(r: SessionCaseRecord): FactResult {
	const [first, second] = [r.launches?.[0]?.pid, r.launches?.[1]?.pid];
	const was = sessionOf(r, "open", "a").owner;
	const now = sessionOf(r, "t1", "a").owner;
	const names = (o: SessionLook["owner"], pid: number | undefined) =>
		o.id && o.path && same(o.pid, pid ?? null);
	return facts("a", "t1")(
		"owner-rewritten",
		names(was, first) && names(now, second),
		`first launch ${was.pid === first ? "named" : `pid ${was.pid ?? "none"}`}, relaunch ${now.pid === second ? "named" : now.pid === first ? "still the first launch" : `pid ${now.pid ?? "none"}`}, id ${now.id}, path ${now.path}`,
	);
}

/** A tab made after the preference turned off runs with no session. */
function newTabFact(r: SessionCaseRecord): FactResult {
	const f = foundOf(r, "t2.n");
	return facts("n", "t2")(
		"new-tab-ephemeral",
		f.found &&
			f.session === null &&
			f.surface !== null &&
			!f.under_zmx &&
			f.under_app &&
			f.socket === "absent",
		foundText(f),
	);
}

/** With the preference off the reaper never sweeps, so another copy's orphan outlives three of its intervals. */
function reaperOffFact(r: SessionCaseRecord, plan: SessionPlan): FactResult {
	const pane = paneOf(r, "o");
	const s = sessionOf(r, "t3", "o");
	const [before, after] = [r.stamps?.g3 ?? null, r.stamps?.t3 ?? null];
	const every = plan.lateReaper?.interval ?? Number.POSITIVE_INFINITY;
	const need = Math.min(LAUNCH_SETTLE_SECONDS, every) + 3 * every;
	const ran = lookOf(r, "t3").t - (r.launches?.[2]?.t ?? Number.NaN);
	const holds =
		before !== null &&
		after === before &&
		s.daemon.alive &&
		same(s.daemon.pid, pane.daemon_pid) &&
		s.socket === "socket" &&
		ran >= need;
	return facts("o", "t3")(
		"reaper-off",
		holds,
		`last sweep ${before === null ? "none" : after === before ? "unchanged" : "changed"}, orphan ${shown(s.daemon)}, socket ${s.socket}, app ran ${Number.isFinite(ran) ? ran.toFixed(0) : "none"} s of ${need} s`,
	);
}

/** A pane whose socket path would pass the limit stays ephemeral and makes no socket. */
function longPathFact(r: SessionCaseRecord): FactResult {
	const f = foundOf(r, "t4.l");
	return facts("l", "t4")(
		"long-path-ephemeral",
		f.found &&
			f.session === null &&
			f.surface !== null &&
			!f.under_zmx &&
			f.under_app &&
			f.socket === "absent" &&
			(f.path_bytes ?? 0) > 103,
		`${foundText(f)}, socket path ${f.path_bytes ?? "none"} bytes`,
	);
}

const judgeOps: Judge = (r, plan) => [
	ownSessionFact(r),
	undoFact(r),
	closeFact(r),
	quitFact(r),
	freshFact(r),
	ownerFact(r),
	newTabFact(r),
	...survives(r, "p", ["t2", "t3"]),
	facts("p", "t3")(
		"client",
		sessionOf(r, "t3", "p").client.under_app >= 1,
		`${sessionOf(r, "t3", "p").client.under_app} client under the app with the preference off`,
	),
	reaperOffFact(r, plan),
	longPathFact(r),
];

// ---- the loopback SSH fixture ----

/** A listing state that is a live session (01-architecture: attached or detached). */
const LIVE_STATES = ["attached", "detached"];
/** The listing never started (126, 127) or ran past its limit (SIGALRM, 142). */
const NOT_LISTED = [126, 127, 142];

const checkText = (c: LoopbackCheck | undefined) =>
	c === undefined ? "missing" : c.actual === "" ? "empty" : c.actual;

/** One group of the loopback script's checks: each gave its planned value, and the start time is the first listing's and not empty. */
function checksHold(
	l: LoopbackSeen | null,
	checks: { label: string; expect: string | null }[],
): boolean {
	if (l === null) return false;
	return checks.every(({ label, expect }) => {
		const c = l.checks[label];
		if (c === undefined) return false;
		return expect === null
			? c.actual !== "" && c.actual === c.expected
			: c.actual === expect;
	});
}

const judgeLoopback: Judge = (r) => {
	const l = r.loopback ?? null;
	const fact = facts("run", "loopback");
	const s = l?.stale ?? null;
	const listed = (x: StaleListing) =>
		x.exit !== null && !NOT_LISTED.includes(x.exit);
	return [
		...Object.entries(LOOPBACK_FACTS).map(([name, checks]) =>
			fact(
				name,
				checksHold(l, checks),
				l === null
					? "no loopback run"
					: checks
							.map((c) => `${c.label}: ${checkText(l.checks[c.label])}`)
							.join("; "),
			),
		),
		fact(
			"stale-not-live",
			s !== null &&
				!LIVE_STATES.includes(s.release.state) &&
				!LIVE_STATES.includes(s.candidate.state),
			s
				? `1.313 ${s.release.state}, candidate ${s.candidate.state}`
				: "no listing",
		),
		fact(
			"stale-parity",
			s !== null &&
				listed(s.release) &&
				listed(s.candidate) &&
				s.release.exit === s.candidate.exit &&
				s.release.output_sha256 === s.candidate.output_sha256 &&
				s.release.socket_after === s.candidate.socket_after,
			s
				? `exit ${s.release.exit ?? "none"} and ${s.candidate.exit ?? "none"}, listing ${s.release.output_sha256 === s.candidate.output_sha256 ? "equal" : "differs"}, socket after ${s.release.socket_after} and ${s.candidate.socket_after}`
				: "no listing",
		),
	];
};

// ---- the reaper's grace across a quit ----

/** The time of a watch's `end <t>` line. */
function watchEnd(w: Watch | undefined): number {
	const line = (w?.events ?? []).find((e) => /^end [\d.]+$/.test(e));
	return line === undefined ? Number.NaN : Number(line.slice(4));
}

/** NSTimer may fire a sweep up to a fifth of an interval late (PersistentSessionReaper.start). */
const TIMER_TOLERANCE = 0.2;

const judgeReaper: Judge = (r, plan) => {
	const interval = plan.interval ?? Number.NaN;
	const grace = plan.grace ?? Number.NaN;
	const first = Math.min(LAUNCH_SETTLE_SECONDS, interval);
	const w1 = watched(r.watches?.t1?.events ?? []);
	const w2 = watched(r.watches?.t2?.events ?? []);
	const relaunch = r.launches?.[1]?.t ?? Number.NaN;
	const quit = relaunch - watchEnd(r.watches?.t1);
	const ended = (w2.o?.ended ?? Number.NaN) - relaunch;
	// Seen at the relaunch's first sweep, ended at the sweep a grace later, or one or two intervals after it.
	const low = first + grace - 1;
	const high = first + grace + (2 + TIMER_TOLERANCE) * interval + 1;
	const o = sessionOf(r, "t1", "o");
	// Watched alive through the first launch, which ends before the grace.
	const kept = w1.o !== undefined && w1.o.ended === null && o.daemon.alive;
	const x = sessionOf(r, "t1", "x");
	const wx = w1.x;
	const n = (v: number) => (Number.isFinite(v) ? v.toFixed(0) : "none");
	return [
		facts("x", "t1")(
			"not-adopted",
			wx !== undefined &&
				wx.client === null &&
				wx.ended === null &&
				x.daemon.alive &&
				x.client.count === 0,
			`other copy's orphan: client ${wx?.client === null || wx === undefined ? "none" : `at ${wx.client}`}, daemon ${x.daemon.alive && wx?.ended === null ? "alive" : "gone"}, ${x.client.count} clients at the look`,
		),
		facts("run", "t2")(
			"long-quit",
			quit >= REAPER_QUIT.contract,
			`quit ${n(quit)} s, planned ${REAPER_QUIT.contract} s`,
		),
		facts("o", "t2")(
			"restarted",
			kept && ended >= low && ended <= high,
			`${kept ? "lived through the first launch" : "did not live through the first launch"}, ended ${n(ended)} s after the relaunch, of ${n(low)} to ${n(high)} s`,
		),
	];
};

// ---- each session's own zmx build ----

/** A copy listing after the relaunch's first sweep, at min(30 s, interval). */
function sweptCopies(r: SessionCaseRecord, plan: SessionPlan) {
	const seen = r.copies?.[COPIES_STAGE];
	const relaunch = r.launches?.[1]?.t ?? Number.NaN;
	const first = Math.min(LAUNCH_SETTLE_SECONDS, plan.interval ?? Number.NaN);
	const after = (seen?.t ?? Number.NaN) - relaunch;
	return {
		names: seen?.names ?? [],
		swept: after >= first + 1,
		when: `read ${Number.isFinite(after) ? after.toFixed(0) : "never"} s after the relaunch`,
	};
}

const alive = (v: boolean | undefined) => (v ? "alive" : "gone");

/** The CLI listed the session through its own copy, attached with that copy, and ended it with that copy. */
function cliFacts(u: BuildUse | undefined): [string, boolean, string][] {
	const copy = u?.copy ?? null;
	const ranCopy = (ran: string | null | undefined) =>
		copy !== null && ran === copy;
	return [
		[
			"listed",
			u?.list_exit === 0 && u.listed === "detached",
			`list exit ${u?.list_exit ?? "none"}, row ${u?.listed ?? "none"}`,
		],
		[
			"attached",
			ranCopy(u?.attach_client) &&
				u?.attached_state === "attached" &&
				u.daemon_after_attach,
			`client ${u?.attach_client ?? "none"} of record ${copy ?? "none"}, row ${u?.attached_state ?? "none"}, daemon ${alive(u?.daemon_after_attach)} after the detach`,
		],
		[
			"killed",
			ranCopy(u?.kill_ran) &&
				u?.kill_exit === 0 &&
				u.said_ended &&
				!u.daemon_after_kill,
			`kill ran ${u?.kill_ran ?? "none"} of record ${copy ?? "none"}, exit ${u?.kill_exit ?? "none"}, ${u?.said_ended ? "said ended" : "did not say ended"}, daemon ${alive(u?.daemon_after_kill)}`,
		],
	];
}

/** After a sweep, the session's copy is still there and the planted copy is gone. */
function copyFacts(
	r: SessionCaseRecord,
	plan: SessionPlan,
	u: BuildUse | undefined,
): [string, boolean, string][] {
	const { names, swept, when } = sweptCopies(r, plan);
	const copy = u?.copy ?? null;
	const kept = copy !== null && names.includes(copy);
	// The reaper keeps the current build's copy anyway, so only another name shows the record kept it.
	const own = u?.same_as_current === true;
	const planted = r.faults.some(
		(f) =>
			(f.fault === "unnamed-copy" && f.state === "unnamed") ||
			(f.fault === "named-copy" && f.state === "named"),
	);
	const stays = names.includes(UNNAMED_COPY);
	return [
		[
			"copy-kept",
			kept && swept && !own,
			`${copy ?? "no copy"} ${kept ? "kept" : "absent"}${own ? ", the candidate's own copy" : ""}, ${when}`,
		],
		[
			"unnamed-deleted",
			planted && swept && !stays,
			`${planted ? "planted" : "not planted"}, ${stays ? "kept" : "absent"}, ${when}`,
		],
	];
}

const judgeBuild: Judge = (r, plan) => {
	const label = plan.panes[0]?.label ?? "";
	const u = r.builds?.[`${BUILD_STAGE}.${label}`];
	const cli = facts(label, BUILD_STAGE);
	const run = facts("run", COPIES_STAGE);
	return [
		...cliFacts(u).map(([name, ok, seen]) => cli(name, ok, seen)),
		...copyFacts(r, plan, u).map(([name, ok, seen]) => run(name, ok, seen)),
	];
};

// ---- the CLI contracts ----

const cliValue = (v: string | undefined) =>
	v === undefined ? "missing" : v === "" ? "empty" : v;

/** Each fact holds when every check it reads gave its planned value. */
const judgeCli: Judge = (r) => {
	const c = r.cli ?? null;
	const fact = facts("run", "cli");
	return Object.entries(CLI_FACTS).map(([name, checks]) =>
		fact(
			name,
			c !== null && checks.every((k) => c.checks[k.label] === k.expect),
			c === null
				? "no CLI step"
				: checks
						.map((k) => `${k.label} ${cliValue(c.checks[k.label])}`)
						.join(", "),
		),
	);
};

// ---- window names ----

/**
 * Each way a reading shows the Configuration Errors window: its title in
 * either list, or an on-screen window of the app at the level that window
 * has. The level is the shape most likely seen, because the server gives a
 * title only to a reader with the screen capture grant; the probe
 * `se-names-probe` must confirm it before the rollback row is judged.
 */
export function errorsWindowSeen(w: WindowReading): string[] {
	return [
		...(w.dictionary.windows.some((x) => x.name === ERRORS_TITLE)
			? ["the dictionary's name"]
			: []),
		...(w.server.windows.some((x) => x.name === ERRORS_TITLE)
			? ["the window list's name"]
			: []),
		...(w.server.windows.some(
			(x) => x.onscreen && x.layer === POP_UP_MENU_LEVEL,
		)
			? ["the pop-up menu level"]
			: []),
	];
}

const readingText = (w: WindowReading): string => {
	const on = w.server.windows.filter((x) => x.onscreen);
	const seen = errorsWindowSeen(w);
	return `window list ${w.server.status}, ${on.length} on screen at levels ${on.map((x) => x.layer ?? "none").join(" ") || "none"}; dictionary ${w.dictionary.status}, ${w.dictionary.windows.length} windows; the Configuration Errors window ${seen.length > 0 ? `seen by ${seen.join(" and ")}` : "not seen"}`;
};

/** The probe judges no fact: its record is what each reading showed. */
const judgeNames: Judge = () => [];

/** After the rollback no Configuration Errors window shows, by a window list that was read. */
const judgeRollback: Judge = (r, plan) => {
	const stage = `t${plan.relaunches.length}`;
	const w = r.windows?.[stage];
	if (!w) throw new Error(`no window reading ${stage}`);
	return [
		facts("run", stage)(
			"no-config-errors",
			w.server.status === "ok" && errorsWindowSeen(w).length === 0,
			readingText(w),
		),
	];
};

const JUDGES: Record<SessionPlan["family"], Judge> = {
	contracts: judgeContracts,
	relaunch: judgeRelaunch,
	faults: judgeFaults,
	interrupt: judgeInterrupt,
	limit: judgeLimit,
	ops: judgeOps,
	loopback: judgeLoopback,
	reaper: judgeReaper,
	build: judgeBuild,
	cli: judgeCli,
	names: judgeNames,
	rollback: judgeRollback,
};

/** Every fact of one record, from its observations alone; throws when an observation the plan needs is absent. */
export const judge = (r: SessionCaseRecord, plan: SessionPlan): FactResult[] =>
	JUDGES[plan.family](r, plan);
