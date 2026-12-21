// The host side of the session-case scripts: step markers and collected files
// become the observations a record keeps. A path, a user name or any screen
// text outside the fixture never passes: each value is a number, a digest, a
// UUID, a fixed word or a grammar match.

import { SE_DIR } from "./guest-sessions";
import type {
	BuildUse,
	CliSeen,
	CommandResult,
	ConfigEdit,
	CopiesSeen,
	CounterLine,
	Ephemeral,
	FoundShell,
	Info,
	InPlace,
	Look,
	LoopbackCheck,
	LoopbackSeen,
	PaneRecord,
	SessionLook,
	StaleListing,
	WindowReading,
} from "./guest-sessions-judge";
import { CLI_FACTS, LOOPBACK_FACTS } from "./guest-sessions-plan";
import type { ProcessFact } from "./guest-survival";

type Markers = Map<string, string>;

const UUID = /^[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}$/;
const HEX64 = /^[0-9a-f]{64}$/;

const num = (v: string | undefined): number | null =>
	v === undefined || v === "" || Number.isNaN(Number(v)) ? null : Number(v);
const uuid = (v: string | undefined): string | null =>
	v !== undefined && UUID.test(v) ? v : null;
const digest = (v: string | undefined): string | null =>
	v !== undefined && HEX64.test(v) ? v : null;
const word = (v: string | undefined): string =>
	v !== undefined && /^[A-Za-z0-9._-]{1,40}$/.test(v) ? v : "none";
const named = (v: string | undefined): string | null =>
	word(v) === "none" ? null : word(v);

/** The bundle and app a step ran beside. */
export const inPlace = (kv: Markers): InPlace => ({
	installed_sha256: digest(kv.get("installed_sha256")),
	running_pid: num(kv.get("running_pid")),
});

/** How one command went: whether it was asked, its exit status, and the bundle in place. */
export const commandResult = (
	kv: Markers,
	stage: string,
	label: string,
	command: string,
): CommandResult => ({
	...inPlace(kv),
	stage,
	label,
	command,
	asked: word(kv.get("asked")),
	exit: num(kv.get("exit")),
});

/** One opened pane; throws when its shell never reached a prompt. */
export function paneRecord(label: string, kv: Markers): PaneRecord {
	const set = digest(kv.get("set_digest"));
	const pid = num(kv.get("set_pid"));
	const daemon = num(kv.get("daemon_pid"));
	if (kv.get("pane_found") !== "yes" || !set || !pid || !daemon)
		throw new Error(`the pane ${label} reached no prompt`);
	return {
		label,
		digest: set,
		pid,
		session: uuid(kv.get("set_session")),
		daemon_pid: daemon,
		nonce_type: word(kv.get("nonce_type")),
	};
}

function proc(at: (k: string) => string | undefined, key: string): ProcessFact {
	return {
		pid: num(at(`${key}_pid`)),
		alive: at(`${key}_alive`) === "yes",
		start: num(at(`${key}_start`)),
		name: named(at(`${key}_name`)),
	};
}

function sessionLook(kv: Markers, pane: PaneRecord): SessionLook {
	const at = (k: string) => kv.get(`${pane.label}.${k}`);
	for (const k of ["shell_alive", "daemon_alive", "client_count", "socket"])
		if (at(k) === undefined) throw new Error(`no ${pane.label}.${k} marker`);
	const [n, t] = (at("counter_last") ?? "").split("|");
	const tty = at("tty_path");
	return {
		shell: {
			...proc(at, "shell"),
			pid: pane.pid,
			ppid: num(at("shell_ppid")),
		},
		daemon: proc(at, "daemon"),
		client: {
			count: Number(at("client_count")),
			under_app: Number(at("clients_under_app")),
			name: named(at("client_name")),
		},
		socket: word(at("socket")),
		records: {
			zmx: word(at("rec_zmx")),
			owner: word(at("rec_owner")),
			tty: word(at("rec_tty")),
		},
		zmx_copy: named(at("zmx_copy")),
		owner: {
			id: named(at("owner_id")) !== null,
			path: (at("owner_path") ?? "none") !== "none",
			pid: num(at("owner_pid")),
		},
		tty_path: tty && /^\/dev\/tty[a-z0-9]+$/.test(tty) ? tty : null,
		trap: {
			answered: at("trap_answered") === "yes",
			digest: digest(at("trap_digest")),
			pid: num(at("trap_pid")),
			t: num(at("trap_t")),
		},
		counter: { n: num(n), t: num(t) },
		t: Number(at("now_t")),
	};
}

/** One sample step: the app, the folders and each recorded session. */
export function lookOf(kv: Markers, panes: PaneRecord[]): Look {
	const t = num(kv.get("sample_t"));
	if (t === null) throw new Error("the sample printed no time");
	return {
		t,
		app: {
			pid: num(kv.get("app_pid")),
			alive: kv.get("app_alive") === "yes",
			start: num(kv.get("app_start")),
			exe_sha256: digest(kv.get("app_exe_sha256")),
		},
		installed_sha256: digest(kv.get("installed_sha256")),
		modes: {
			dir: word(kv.get("dir_mode")),
			logs: word(kv.get("logs_mode")),
			bin: word(kv.get("bin_mode")),
		},
		sockets: Number(kv.get("sockets")),
		crashes: {
			ips: Number(kv.get("crash_ips")),
			yencrash: Number(kv.get("crash_yencrash")),
		},
		sessions: Object.fromEntries(
			panes.map((p) => [p.label, sessionLook(kv, p)]),
		),
	};
}

/** The run's own folder a shell named, or `other`. */
function folderOf(pwd: string): string {
	const folder = pwd.startsWith(`${SE_DIR}/work/`)
		? pwd.slice(SE_DIR.length + 1)
		: "other";
	return /^work\/[a-z0-9-]+$/.test(folder) ? folder : "other";
}

/** What the shell said of itself, or null when it did not answer. */
export function answerInfo(kv: Markers): Info | null {
	if (kv.get("asked") !== "yes") return null;
	const at = (k: string) => kv.get(`out_${k}`) ?? "";
	const [rows, cols] = at("size").split(" ").map(Number);
	const tty = at("tty");
	return {
		folder: folderOf(at("pwd")),
		session: uuid(at("session")),
		surface: uuid(at("surface")),
		marker: word(at("marker")),
		login: at("login") === "1",
		interactive: at("interactive") === "1",
		dash: at("dash") === "1",
		tty: /^\/dev\/tty[a-z0-9]+$/.test(tty) ? tty : "none",
		cols: cols ?? 0,
		rows: rows ?? 0,
	};
}

/** The replies' grammars over hex: `ESC [ ? 1049 ; <0-4> $ y`, and `ESC P > | <printable text> ESC \\`. */
const REPLY = {
	alt: /^1b5b3f313034393b3[0-4]2479$/,
	xtversion: /^1b503e7c(?:[2-6][0-9a-f]|7[0-9a-e]){1,64}1b5c$/,
};

/** A reply as hex when it matches the query's grammar, else `none` or `unmatched`. */
function replyOf(hex: string | undefined, grammar: RegExp): string {
	if (hex === undefined || hex === "none") return "none";
	return grammar.test(hex) ? hex : "unmatched";
}

/** The full-screen program's two replies, or null when the shell did not answer. */
export function answerScreen(
	kv: Markers,
): { alt: string; xtversion: string } | null {
	if (kv.get("asked") !== "yes") return null;
	return {
		alt: replyOf(kv.get("out_alt"), REPLY.alt),
		xtversion: replyOf(kv.get("out_xtversion"), REPLY.xtversion),
	};
}

/** The app's windows, tabs and panes, without the panes of `ignore`. */
export function layoutOf(kv: Markers, ignore: string[] = []): string[][][] {
	const out: string[][][] = [];
	for (let i = 1; kv.has(`line_${i}`); i++) {
		const tabs = (kv.get(`line_${i}`) ?? "")
			.split("tab")
			.map((t) => t.split(/\s+/).filter((id) => UUID.test(id)))
			.map((t) => t.filter((id) => !ignore.includes(id)))
			.filter((t) => t.length > 0);
		if (tabs.length > 0) out.push(tabs);
	}
	return out;
}

const EVENT =
	/^(?:[\d.]+ app [01]|[\d.]+ [a-z][a-z0-9-]* daemon=[01] client=\d+|killed [\d.]+ \d+ \d+|(?:begin|end) [\d.]+)$/;

/** The lines of one watch, in order; throws on a line the watch cannot print or on a watch that did not end. */
export function eventsOf(kv: Markers): string[] {
	const count = Number(kv.get("w_count"));
	const out = Array.from(
		{ length: count },
		(_, i) => kv.get(`w_${i + 1}`) ?? "",
	);
	const bad = out.find((l) => !EVENT.test(l));
	if (bad !== undefined) throw new Error("the watch printed an unknown line");
	if (!out[0]?.startsWith("begin ") || !out.at(-1)?.startsWith("end "))
		throw new Error("the watch did not begin and end");
	return out;
}

/** The counter file as its first line and the centiseconds between lines. */
export function counterLine(text: string, t0: number): CounterLine {
	const lines = text
		.split("\n")
		.map((l) => l.match(/^(\d+) (\d+(?:\.\d+)?)$/))
		.filter((m) => m !== null)
		.map((m) => [Number(m[1]), Math.round((Number(m[2]) - t0) * 100)] as const);
	const first = lines[0];
	if (!first) return { n: 0, t: 0, ticks: "", breaks: 1 };
	const steps = lines.slice(1).map(([n, t], i) => {
		const [pn, pt] = lines[i] as readonly [number, number];
		return { next: n === pn + 1, d: t - pt };
	});
	return {
		n: first[0],
		t: first[1] / 100,
		ticks: steps.map((s) => s.d).join(" "),
		breaks: steps.filter((s) => !s.next).length,
	};
}

/** Each variable name with the digest of its normalized value, or `-`. */
export function environmentOf(text: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const line of text.split("\n")) {
		const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*) ([0-9a-f]{64}|-)$/);
		if (m) out[m[1] as string] = m[2] as string;
	}
	return out;
}

/** The explicit-command pane while the app ran and after it ended. */
export function ephemeralOf(live: Markers, gone: Markers): Ephemeral {
	return {
		found: live.get("eph_found") === "yes",
		session: uuid(live.get("eph_session")),
		surface: uuid(live.get("eph_surface")),
		socket: word(live.get("eph_socket")),
		under_app: live.get("eph_under_app") === "yes",
		under_zmx: live.get("eph_under_zmx") === "yes",
		alive_after_app: gone.get("eph_alive") !== "no",
	};
}

/** A shell no step recorded, as the find step saw it; `found` is false when none or several appeared. */
export function foundOf(kv: Markers): FoundShell {
	const at = (k: string) => kv.get(k);
	const yes = at("found") === "yes";
	return {
		...inPlace(kv),
		found: yes,
		pid: yes ? num(at("pid")) : null,
		folder: yes ? folderOf(at("out_pwd") ?? "") : "none",
		session: uuid(at("out_session")),
		surface: uuid(at("out_surface")),
		under_app: at("under_app") === "yes",
		under_zmx: at("under_zmx") === "yes",
		socket: yes ? word(at("socket")) : "none",
		path_bytes: num(at("path_bytes")),
	};
}

/** When the reaper last swept, as `defaults` prints a date, or null. */
export function stampOf(kv: Markers): string | null {
	const v = kv.get("stamp") ?? "";
	return /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d [+-]\d{4}$/.test(v) ? v : null;
}

/** The labels of the loopback script's checks that the plan reads. */
const LOOPBACK_LABELS = new Set(
	Object.values(LOOPBACK_FACTS)
		.flat()
		.map((c) => c.label),
);

/** A check value: empty, a word, or `other` for anything else, such as a path. */
const checkValue = (v: string): string =>
	v === "" ? "" : /^[A-Za-z0-9._-]{1,40}$/.test(v) ? v : "other";

/** One `PASS: <label> (<value>)` or `FAIL: <label>: expected <value>, got <value>` line. */
function checkLine(
	line: string,
): { label: string; actual: string; expected: string } | null {
	const pass = line.match(/^PASS: (.+) \((.*)\)$/);
	if (pass)
		return {
			label: pass[1] as string,
			actual: pass[2] as string,
			expected: pass[2] as string,
		};
	const fail = line.match(/^FAIL: (.+): expected (.*), got ?(.*)$/);
	if (fail)
		return {
			label: fail[1] as string,
			actual: fail[3] as string,
			expected: fail[2] as string,
		};
	return null;
}

/** The loopback script's exit status and its planned checks; a later line of a label wins. */
export function loopbackOf(kv: Markers): LoopbackSeen {
	const checks: Record<string, LoopbackCheck> = {};
	for (const [key, line] of kv) {
		if (!/^l_\d+$/.test(key)) continue;
		const c = checkLine(line);
		if (c === null || !LOOPBACK_LABELS.has(c.label)) continue;
		checks[c.label] = {
			actual: checkValue(c.actual),
			expected: checkValue(c.expected),
		};
	}
	return {
		...inPlace(kv),
		exit: num(kv.get("loopback_exit")),
		checks,
		stale: null,
	};
}

/** A zmx base name: the bundled `zmx` or a digest-named copy; anything else is null. */
const zmxName = (v: string | undefined): string | null =>
	v !== undefined && /^zmx(-[0-9a-f]{16})?$/.test(v) ? v : null;

/** One session used with the CLI: its row before and while attached, the attached client, and the traced kill. */
export function buildUseOf(kv: Markers): BuildUse {
	return {
		...inPlace(kv),
		copy: zmxName(kv.get("copy")),
		same_as_current: kv.get("same_as_current") === "yes",
		list_exit: num(kv.get("list_exit")),
		listed: word(kv.get("list_state")),
		attach_client: zmxName(kv.get("attach_client")),
		attached_state: word(kv.get("attached_state")),
		daemon_after_attach: kv.get("daemon_after_attach") === "alive",
		kill_exit: num(kv.get("kill_exit")),
		said_ended: kv.get("said_ended") === "yes",
		kill_ran: zmxName(kv.get("kill_ran")),
		daemon_after_kill: kv.get("daemon_after_kill") === "alive",
	};
}

/** The digest-named copies under `bin/` and when they were read. */
export function copiesOf(kv: Markers): CopiesSeen {
	return {
		...inPlace(kv),
		t: num(kv.get("copies_t")) ?? Number.NaN,
		names: (kv.get("copies") ?? "")
			.split(",")
			.filter((n) => /^zmx-[0-9a-f]{16}$/.test(n))
			.sort(),
	};
}

/** Each app's listing of the stale socket. */
export function staleOf(kv: Markers): {
	release: StaleListing;
	candidate: StaleListing;
} {
	const listing = (app: string): StaleListing => ({
		exit: num(kv.get(`stale_${app}_exit`)),
		state: word(kv.get(`stale_${app}_state`)),
		output_sha256: digest(kv.get(`stale_${app}_sha256`)) ?? "none",
		socket_after: word(kv.get(`stale_${app}_socket`)),
	});
	return { release: listing("release"), candidate: listing("candidate") };
}

/** The labels of the CLI contract script's checks that the plan reads. */
const CLI_LABELS = new Set(
	Object.values(CLI_FACTS)
		.flat()
		.map((c) => c.label),
);

/** Each planned check of the CLI contract step, from its `c_<label>` marker; a value that is not a word is `other`. */
export function cliOf(kv: Markers): CliSeen {
	const checks: Record<string, string> = {};
	for (const [key, value] of kv) {
		const label = key.startsWith("c_") ? key.slice(2) : "";
		if (CLI_LABELS.has(label)) checks[label] = checkValue(value);
	}
	return { ...inPlace(kv), checks };
}

// ---- window names ----

/** The `line_<n>` values of a names ask, in order. */
const linesOf = (kv: Markers): string[] => {
	const out: string[] = [];
	for (let i = 1; kv.has(`line_${i}`); i++) out.push(kv.get(`line_${i}`) ?? "");
	return out;
};

/** The value of the first `<key>=<value>` line, or undefined. */
const lineValue = (lines: string[], key: string): string | undefined =>
	lines.find((l) => l.startsWith(`${key}=`))?.slice(key.length + 1);

/**
 * A window title as the guest printed it, its home, user and host names
 * already replaced: kept when it is printable ASCII of at most 120 bytes that
 * names no home folder, else only its length.
 */
function titleOf(v: string): string {
	const kept =
		/^[\x20-\x7e]{0,120}$/.test(v) && !/\/Users\/(?!Shared(\/|$))/.test(v);
	return kept ? v : `<other ${v.length}>`;
}

/** How one names ask went when it printed no status line of its own. */
function askStatus(kv: Markers): string | null {
	if (kv.get("asked") !== "yes") return "no-answer";
	const exit = num(kv.get("exit"));
	if (exit !== 0) return `exit-${exit ?? "none"}`;
	return null;
}

/** The AppleScript error numbers a refused, timed-out or absent app gives. */
const AE_ERRORS: Record<string, string> = {
	"-1743": "refused",
	"-1712": "timeout",
	"-600": "not-running",
	"-609": "not-running",
};

function dictionaryOf(
	kv: Markers,
	probe: string | null,
): WindowReading["dictionary"] {
	const lines = linesOf(kv);
	const status = askStatus(kv) ?? lineValue(lines, "ae");
	const error = status?.match(/^error (-?\d+)$/)?.[1];
	const windows = (status === "ok" ? lines : [])
		.filter((l) => l.startsWith("ae_window="))
		.map((l) => {
			const [, ids = "", ...name] = l.slice("ae_window=".length).split("|");
			const panes = ids.split(" ").filter((id) => UUID.test(id));
			return {
				name: titleOf(name.join("|")),
				panes,
				probe: probe !== null && panes.includes(probe),
			};
		});
	return {
		asked: word(kv.get("asked")),
		exit: num(kv.get("exit")),
		status:
			status === undefined
				? "no-output"
				: error !== undefined
					? (AE_ERRORS[error] ?? `error-${Math.abs(Number(error))}`)
					: word(status),
		windows,
	};
}

function serverOf(kv: Markers): WindowReading["server"] {
	const lines = linesOf(kv);
	const raw = askStatus(kv) ?? lineValue(lines, "cg");
	const status =
		raw === undefined
			? "no-output"
			: raw.startsWith("error")
				? "error"
				: word(raw);
	const windows = (status === "ok" ? lines : [])
		.filter((l) => l.startsWith("cg_window="))
		.map((l) => {
			const [layer, on, size = "", ...name] = l
				.slice("cg_window=".length)
				.split("|");
			const title = name.join("|");
			return {
				layer: num(layer),
				onscreen: on === "1",
				size: /^\d{1,5}x\d{1,5}$/.test(size) ? size : "none",
				name: title.startsWith("=") ? titleOf(title.slice(1)) : null,
			};
		});
	return {
		asked: word(kv.get("asked")),
		exit: num(kv.get("exit")),
		status,
		pid: num(lineValue(lines, "cg_pid")),
		screen_capture: word(lineValue(lines, "cg_screen")),
		accessibility: word(lineValue(lines, "cg_ax")),
		windows,
	};
}

/** One window reading from its two asks; `probe` is the pane id of the pane that read, whose window is marked. */
export const windowsOf = (
	dictionary: Markers,
	server: Markers,
	probe: string | null,
): WindowReading => ({
	...inPlace(dictionary),
	dictionary: dictionaryOf(dictionary, probe),
	server: serverOf(server),
});

/** One config edit as its step reported it. */
export const configEditOf = (
	kv: Markers,
	line: string,
	on: boolean,
): ConfigEdit => ({ line, on, count: num(kv.get("config_count")) });
