// The facts of the automation runs and the rules of their records
// (`_docs/16-rebuild.md` → Shells, AppleScript and cycles in the guest).
//
// `valuesOf` turns the recorded markers into values with no PID, UUID or time.
// Each fact names the value it needs, where that value is stated, and a
// control: another value of the same run, taken where the fact is broken on
// purpose, which must differ. `SHOWN` holds the values that every run must show
// and that no other value of the run can control. No expected value comes from
// a record.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	canonicalLine,
	machinePrivacyContext,
	type Row,
	rowId,
	sha256,
} from "../../lib/rebuild-data";
import { privateTokenFindings } from "../17-guest-evaluation";
import {
	AUTO_RUNS,
	CYCLES,
	type Family,
	KEPT,
	LOOKS,
	RECORDS,
	REMOTE_EXITS,
	RESTARTS,
	SHELLS,
	SIZES_OFF,
	STEPS,
	stepsDigest,
} from "./guest-auto";
import {
	CUTS,
	EVENT_IDS,
	INPUT_LINES,
	inputText,
	SIZES,
	UNDO_PANES,
} from "./guest-auto-jobs";
import { lookOf, paneRecord } from "./guest-sessions-parse";
import {
	expectedExe,
	OWNER,
	type Pins,
	readPins,
} from "./guest-survival-check";

export const AUTO_KIND = "guest-automation";
export const AUTO_DIR = "rebuild/guest/automation";
export const AUTO_ROWS = "rebuild/rows/guest-automation.jsonl";

export const ROW_PREFIX = "GAU";

export type Seen = Record<string, Record<string, string>>;
export type Values = Record<string, string>;

export interface AutoRecord {
	id: string;
	kind: string;
	evidence: string;
	finished: boolean;
	generator: string;
	steps_sha256: string;
	/** The candidate is the signed copy that the receipt names (`signed-candidate.ts`). */
	apps: { release: Pins["release"]; candidate: Pins["candidate"] };
	boot: unknown;
	cleanup: { deleted?: unknown };
	host_before: unknown;
	idle_wait_seconds: number;
	/** `<step> <seconds>`, in order. */
	steps: string[];
	/** The markers of each step; a value that holds a path is recorded as `path`. */
	seen: Seen;
	values: Values;
}

/** A marker as the record keeps it: no path and nothing but plain text. */
export function recorded(value: string): string {
	if (value.includes("/")) return "path";
	if (!/^[\w .,:;|=<>()+*%-]*$/.test(value))
		throw new Error("a marker holds unexpected text");
	return value;
}

// ---- values ----

const at = (seen: Seen, step: string, key: string): string => {
	const v = seen[step]?.[key];
	if (v === undefined) throw new Error(`${step} has no ${key}`);
	return v;
};
const list = <T>(n: number, f: (i: number) => T): T[] =>
	Array.from({ length: n }, (_, i) => f(i + 1));
/** A list as one word, so a control of another length is read by the same scale. */
const share = (good: number, all: number) =>
	all > 0 && good === all ? "every one" : good === 0 ? "none" : "some";

/** What `browse --version` did in a shell: the exit status and the count of version lines. */
function browseValue(marker: string): string {
	if (marker === "none") return "no function";
	const [exit, lines] = marker.split("|");
	return marker === "0|1"
		? "prints its version"
		: `exit ${exit}, version lines ${lines}`;
}

function shellValues(seen: Seen): Values {
	const out: Values = {};
	for (const label of SHELLS) {
		const step = label === "zsh-auto" ? "au-shells-zsh" : "au-shells-bash";
		const get = (k: string) => at(seen, step, `${label}.${k}`);
		for (const k of ["kind", "login", "y", "hooks", "folder"])
			out[`${label}.${k}`] = get(k);
		for (const k of ["path", "term", "terminfo"]) out[`${label}.${k}`] = get(k);
		out[`${label}.terminfo-unset`] =
			get("terminfo_unset") === "0" ? "0" : "not found";
		out[`${label}.version`] = /^\d+\.\d{3}$/.test(get("version"))
			? "a release name"
			: "a semantic version";
		out[`${label}.session`] =
			get("session") !== "none" && get("session") === get("surface")
				? "its own"
				: "none";
		out[`${label}.browse`] = browseValue(get("browse"));
	}
	return out;
}

function paneValues(seen: Seen): Values {
	const report = (k: string) => {
		const [exit, own] = at(seen, "au-result-pane", `pane_${k}`).split("|");
		return `exit ${exit}, ${own === "1" ? "its own pane" : "no pane"}`;
	};
	return { "pane.inside": report("inside"), "pane.outside": report("outside") };
}

function sizeValue(seen: Seen, step: string, sizes: string[]): string {
	const held = sizes.filter((want, i) => {
		const [asked, got] = at(seen, step, `size_${i + 1}`).split("|");
		return asked === want && got === want;
	});
	return share(held.length, sizes.length);
}

/** The attaches of the remote case, with the pane each one is for and how often it is cut. */
const ATTACHES = {
	peer: { pane: "served", cuts: CUTS },
	direct: { pane: "served", cuts: 0 },
	ended: { pane: "doomed", cuts: 1 },
	gone: { pane: null, cuts: 0 },
} as const;

/** Where the serving programs of one attach ran from; another zmx than the peer copy's is named. */
function servedBy(seen: Seen, step: string, cuts: number): string {
	const zmx = at(seen, "au-tools", "peer_zmx_sha256");
	const from = Array.from({ length: cuts + 1 }, (_, i) => {
		const [where, sha] = (seen[step]?.[`serve_${i}`] ?? "none|").split("|");
		return where === "none" || sha === zmx
			? where
			: `${where} with another zmx`;
	});
	return [...new Set(from)].sort().join(", ");
}

function remoteValues(seen: Seen): Values {
	const shellOf = (pane: string | null) =>
		pane && at(seen, `se-open-${pane}`, "set_digest").slice(0, 8);
	const out: Values = {};
	for (const [name, { pane, cuts }] of Object.entries(ATTACHES)) {
		const step = `au-result-attach-${name}`;
		const said = at(seen, step, "say_0");
		const back = list(cuts, (i) => i).filter(
			(i) =>
				Number(seen[step]?.[`cut_${i}`] ?? 0) > 0 &&
				seen[step]?.[`say_${i}`] === shellOf(pane),
		);
		const other = /^[0-9a-f]{8}$/.test(said) ? "another" : "none";
		out[`remote.${name}.served-by`] = servedBy(seen, step, cuts);
		out[`remote.${name}.shell`] =
			said === shellOf("served") ? "the session's" : other;
		out[`remote.${name}.reconnected`] = share(back.length, cuts);
		out[`remote.${name}.exit`] = at(seen, step, "exit");
	}
	for (const { id } of REMOTE_EXITS)
		out[`remote.exit.${id}`] = at(seen, "au-remote-exits", `exit_${id}`);
	return out;
}

const HELD = ["app", "terminals", "zmx", "login", "sockets"] as const;
const census = (seen: Seen, step: string, tag: string) =>
	HELD.map((k) => `${k} ${at(seen, step, `${tag}.${k}`)}`).join(", ");

/** After a quit each session keeps its one daemon, and nothing else of the app runs. */
function leftValue(seen: Seen, step: string): string {
	const n = (k: string) => Number(at(seen, step, `now.${k}`));
	return at(seen, step, "now.app") === "no" &&
		n("sockets") > 0 &&
		n("zmx") === n("sockets") &&
		n("login") === 0
		? "one daemon per session"
		: "more";
}

/** The last looks that must show the same terminals. */
const SAME_LOOKS = 4;

/** Whether the last looks of a count, and the count after them, agree. */
function settled(seen: Seen, tag: string): boolean {
	const held = list(
		LOOKS,
		(i) => at(seen, "au-cycles", `${tag}_${i}`).split("|")[1] ?? "none",
	).slice(-SAME_LOOKS);
	const last = held.at(-1) ?? "none";
	const n = last === "none" ? 0 : last.split(",").length;
	return (
		held.every((x) => x === last) &&
		n === Number(at(seen, "au-cycles", `${tag}.terminals`))
	);
}

/** How many terminals a settled count keeps: those of its last look that no child of the app runs on. */
function keptIn(seen: Seen, tag: string): string {
	if (!settled(seen, tag)) return "never";
	const kept = at(seen, "au-cycles", `${tag}_${LOOKS}`).split("|")[2];
	return !kept || kept === "none" ? "0" : String(kept.split(",").length);
}

/**
 * What the app holds in one count, against the panes that were open before the
 * cycles: a terminal, a `login`, a socket, and a daemon with its client for
 * each.
 */
function heldValue(seen: Seen, tag: string): string {
	const panes = Number(at(seen, "au-cycles", "before.sockets"));
	const n = (k: string) => Number(at(seen, "au-cycles", `${tag}.${k}`));
	const whole =
		panes > 0 &&
		at(seen, "au-cycles", `${tag}.app`) === "yes" &&
		["terminals", "login", "sockets"].every((k) => n(k) === panes) &&
		n("zmx") === 2 * panes;
	return whole ? "one of each per pane" : census(seen, "au-cycles", tag);
}

// ---- a closed pane's terminal that the app alone holds ----

/** The counts in which the app may still hold closed panes' terminals beside one set per pane: before and after the cycles, not in their middle. */
const CLOSED_HELD_COUNTS = ["before", "after"];
const WHOLE = "one of each per pane";

interface ClosedPane {
	terminal: string;
	session: string;
	/** When it closed, in the seconds of the cycle step; 0 for the remote case's pane, which a step before the cycles ended. */
	closed: number;
}

/** The panes that the record shows closed: the remote case's pane, and each pane the cycles opened and ended. */
function closedPanes(seen: Seen): ClosedPane[] {
	const out: ClosedPane[] = [];
	const [m, id] = (seen["au-panes"]?.pane_doomed ?? "").split("|");
	if (m && id) out.push({ terminal: m, session: id, closed: 0 });
	for (const [k, v] of Object.entries(seen["au-cycles"] ?? {})) {
		if (!/^pane_(?:\d+|open)$/.test(k)) continue;
		const [terminal, , closed, session] = v.split("|");
		if (terminal && session && /^[\d.]+$/.test(closed ?? ""))
			out.push({ terminal, session, closed: Number(closed) });
	}
	return out;
}

/** One kept terminal of a settled count, as the count names it. */
const KEPT_ENTRY =
	/^(\d+): pane \S+, session ([0-9A-F-]{36}), opened \S+, closed \S+, held by yen (\d+) \d+u, used by none$/;

/** How many terminals a settled count kept, when each is a closed pane's that the app alone holds and nothing uses; otherwise null. */
function closedKept(seen: Seen, tag: string): number | null {
	const text = seen["au-cycles"]?.[`${tag}.kept`] ?? "absent";
	if (text === "none") return 0;
	const app = seen["se-launch-2"]?.app_pid ?? "absent";
	const closed = closedPanes(seen);
	const entries = text.split("; ");
	const ok = entries.every((e) => {
		const [, m, session, by] = KEPT_ENTRY.exec(e) ?? [];
		return (
			by === app &&
			closed.some((p) => p.session === session && p.terminal === m)
		);
	});
	return ok ? entries.length : null;
}

/** One look of a count: when it looked, the terminals the app holds and those of them that no child of the app runs on. */
function countLook(seen: Seen, tag: string, i: number) {
	const [t = "", held = "none", kept = "none"] = (
		seen["au-cycles"]?.[`${tag}_${i}`] ?? ""
	).split("|");
	const list = (x: string) => (x === "none" || x === "" ? [] : x.split(","));
	return { t: Number(t), held: list(held), kept: list(kept) };
}

/**
 * Whether a count before or after the cycles holds one set per pane beside
 * terminals that the app alone holds for closed panes and nothing uses: the
 * settled count names each kept terminal as a closed pane's, held by the app
 * process; and its last looks hold the same terminals in use, one per pane,
 * and differ at most by kept terminals of panes that had closed by then.
 */
function closedHeldStands(seen: Seen, tag: string): boolean {
	if (!CLOSED_HELD_COUNTS.includes(tag)) return false;
	const c = seen["au-cycles"] ?? {};
	const panes = Number(c["before.sockets"] ?? Number.NaN);
	const n = (k: string) => Number(c[`${tag}.${k}`] ?? Number.NaN);
	const kept = closedKept(seen, tag);
	if (
		kept === null ||
		!(panes > 0) ||
		c[`${tag}.app`] !== "yes" ||
		n("login") !== panes ||
		n("sockets") !== panes ||
		n("zmx") !== 2 * panes ||
		n("terminals") !== panes + kept
	)
		return false;
	const closed = closedPanes(seen);
	const looks = list(LOOKS, (i) => countLook(seen, tag, i)).slice(-SAME_LOOKS);
	const inUse = (x: { held: string[]; kept: string[] }) =>
		x.held.filter((m) => !x.kept.includes(m)).join(",");
	const last = looks.at(-1);
	return (
		last !== undefined &&
		last.held.length === n("terminals") &&
		last.held.length - last.kept.length === panes &&
		looks.every(
			(x) =>
				inUse(x) === inUse(last) &&
				x.kept.every((m) =>
					closed.some((p) => p.terminal === m && p.closed <= x.t),
				),
		)
	);
}

/** The values a record is judged by: a count before or after the cycles that holds only closed panes' terminals beside one set per pane counts as one set per pane. */
export function judgedValues(values: Values, seen: Seen): Values {
	const out = { ...values };
	for (const tag of CLOSED_HELD_COUNTS) {
		const key = `cycles.${tag}`;
		if (key in out && out[key] !== WHOLE && closedHeldStands(seen, tag))
			out[key] = WHOLE;
	}
	return out;
}

/** The counts that are judged once they settled, because the app keeps a closed pane until it can no longer be undone (`replaceSurfaceTree`). */
const COUNTS = ["before", "middle", "after"] as const;

function cycleValues(seen: Seen): Values {
	const step = "au-cycles";
	const ended = (key: string) =>
		/^[\d.]+\|gone\|absent$/.test(at(seen, step, key));
	const open = heldValue(seen, "open");
	return {
		"cycles.ended": share(
			list(CYCLES, (i) => `cycle_${i}`).filter(ended).length,
			CYCLES,
		),
		"cycles.open-ended": share(ended("cycle_open") ? 1 : 0, 1),
		"cycles.panes": at(seen, step, "before.sockets"),
		...Object.fromEntries(
			COUNTS.map((tag) => [
				`cycles.${tag}`,
				settled(seen, tag) ? heldValue(seen, tag) : "never settled",
			]),
		),
		// Its terminals depend on how long ago the last cycle ended.
		"cycles.one-open": open === "one of each per pane" ? open : "more",
		"quit.left": leftValue(seen, "au-census-left"),
		"quit.planted": leftValue(seen, "au-census-planted"),
	};
}

/** How many shells one restart kept: the same process with the same nonce, its daemon alive, and a client below the new app. */
function keptBy(seen: Seen, i: number): number {
	const panes = KEPT.map((l) =>
		paneRecord(l, new Map(Object.entries(seen[`se-open-${l}`] ?? {}))),
	);
	const look = lookOf(
		new Map(Object.entries(seen[`se-sample-r${i}`] ?? {})),
		panes,
	);
	return panes.filter((p) => {
		const x = look.sessions[p.label];
		return (
			x?.shell.alive &&
			x.daemon.alive &&
			x.daemon.pid === p.daemon_pid &&
			x.trap.pid === p.pid &&
			x.trap.digest === p.digest &&
			x.client.under_app > 0
		);
	}).length;
}

/** The given restarts as one value. */
const restartValue = (seen: Seen, restarts: number[]) =>
	share(
		restarts.reduce((n, i) => n + keptBy(seen, i), 0),
		restarts.length * KEPT.length,
	);

const loadValue = (seen: Seen, tag: string) =>
	Number(at(seen, `au-load-${tag}`, "load_age")) <= 3 ? "prints" : "stopped";

function shellRunValues(seen: Seen): Values {
	const last = RESTARTS.length;
	return {
		...shellValues(seen),
		...paneValues(seen),
		"resize.allowed": sizeValue(seen, "au-result-resize", SIZES),
		"resize.default": sizeValue(seen, "au-result-resize-off", SIZES_OFF),
		...remoteValues(seen),
		...cycleValues(seen),
		"restarts.kept": restartValue(
			seen,
			list(last - 1, (i) => i),
		),
		"restarts.killed-daemon": restartValue(seen, [last]),
		"load.running": loadValue(seen, "running"),
		"load.stopped": loadValue(seen, "stopped"),
	};
}

/** One look at a pane of the undo case against the look before its close. */
function fate(before: string, now: string): string {
	const [pid, digest, socket] = before.split("|");
	if (!pid || !/^[0-9a-f]{64}$/.test(digest ?? "") || socket !== "socket")
		return "no shell before";
	if (now === before) return "same shell";
	return now === `${pid}|gone|absent` ? "ended" : "other";
}

interface Tab {
	name: string;
	selected: string;
	panes: string[];
}

/** The windows of one state reading, with the undo case's panes by name and any other pane left out. */
function windowsOf(
	seen: Seen,
	step: string,
	key: string,
	names: Map<string, string>,
): Tab[][] {
	const windows = new Map<string, Tab[]>();
	for (const line of list(Number(at(seen, step, `${key}_count`)), (i) =>
		at(seen, step, `${key}_${i}`),
	)) {
		const [w, , name, selected, ids] = line.split("|") as string[];
		const panes = (ids ?? "").split(" ").flatMap((id) => names.get(id) ?? []);
		if (panes.length === 0) continue;
		const tabs = windows.get(w as string) ?? [];
		tabs.push({ name: name ?? "", selected: selected ?? "", panes });
		windows.set(w as string, tabs);
	}
	// The order of the windows on screen is not part of what they hold.
	return [...windows.values()].sort((a, b) =>
		(a[0]?.panes[0] ?? "") < (b[0]?.panes[0] ?? "") ? -1 : 1,
	);
}

const treeText = (windows: Tab[][], selection: boolean) =>
	windows
		.map((w) =>
			w
				.map(
					(t) =>
						`${t.name || "-"}${selection && t.selected === "true" ? "*" : ""}(${t.panes.join(" ")})`,
				)
				.join(" "),
		)
		.join(" + ");

/** Two trees as one word; an empty one compares with nothing. */
function compared(now: string, then: string, same: string): string {
	if (then === "") return "nothing";
	return now === then ? same : "changed";
}

function afterClose(seen: Seen, names: Map<string, string>): string {
	const step = "au-result-undo";
	const count = at(seen, step, "after_close_count");
	const keys = Object.keys(seen[step] ?? {}).filter((k) =>
		/^after_close_\d+$/.test(k),
	);
	if (!/^[1-9]\d*$/.test(count) || Number(count) !== keys.length)
		throw new Error("invalid after_close tab count");
	if (at(seen, step, "close_quit") !== "closed")
		throw new Error("the last split did not close");
	for (const key of keys) {
		if (
			!/^[1-9]\d*\|tab\|[^|]*\|(true|false)\|[^|]+$/.test(at(seen, step, key))
		)
			throw new Error(`invalid ${key} tab`);
	}
	return treeText(windowsOf(seen, step, "after_close", names), true);
}

const expectedAfterClose = "-(me pane) -*(tab) + au-tab*(window)";

function restoredSelection(
	saved: string,
	closed: string,
	seen: string,
): string {
	if (!saved || !closed || !seen) return "nothing";
	if (saved !== "-(me quit pane) -*(tab) + au-tab*(window)")
		return "unexpected layout before close";
	if (closed !== expectedAfterClose) return "changed at close";
	return compared(seen, closed, "as saved");
}

function undoValues(seen: Seen): Values {
	const step = "au-result-undo";
	const get = (k: string) => at(seen, step, k);
	const labels = Object.keys(UNDO_PANES) as (keyof typeof UNDO_PANES)[];
	const inTime = labels.filter((n) => UNDO_PANES[n].undo === "in-time");
	const names = new Map(
		["me", ...labels].map((n) => [get(`id_${n}`), n] as const),
	);
	const kept = new Map([...names].filter(([, n]) => n !== "quit"));
	const tree = (s: string, key: string, who = names, selection = false) =>
		treeText(windowsOf(seen, s, key, who), selection);
	const opened = tree(step, "opened");
	const saved = tree(step, "saved", kept, true);
	const closed = afterClose(seen, names);
	const seenAgain = tree("au-result-probe", "seen", names, true);
	const back = (key: string, n: string) =>
		windowsOf(seen, step, key, names)
			.flat()
			.some((t) => t.panes.includes(n))
			? "back"
			: "stays closed";
	const undone = tree(step, "undone");
	const out: Values = {
		"undo.opened": opened,
		"undo.idle": compared(opened, tree(step, "created"), "nothing changed"),
		"undo.layout":
			compared(undone, opened, "as opened") === "changed"
				? undone
				: compared(undone, opened, "as opened"),
		"undo.layout-late": compared(tree(step, "saved"), opened, "as opened"),
		"quit.app": get("app_after_quit"),
		"quit.departed": fate(get("before_quit"), get("quit_quit")),
		"quit.kept": [
			...new Set(inTime.map((n) => fate(get(`before_${n}`), get(`quit_${n}`)))),
		].join(", "),
		"saved.windows": saved,
		"saved.after-close": closed,
		"saved.seen": seenAgain,
		"saved.restored": restoredSelection(
			tree(step, "saved", names, true),
			closed,
			seenAgain,
		),
		"saved.never": compared(
			tree("au-result-probe-never", "seen", kept, true),
			saved,
			"as saved",
		),
	};
	for (const n of [...inTime, "late"] as const)
		out[`undo.${n}`] =
			`${back(n === "late" ? "saved" : "undone", n)}, ${fate(get(`before_${n}`), get(`after_${n}`))}`;
	for (const n of [...inTime, "late", "again", "idle"])
		out[`undo.answer.${n}`] = get(`undo_${n}`);
	return out;
}

function inputValues(seen: Seen): Values {
	return Object.fromEntries(
		["read-all", "read-cut"].map((r) => {
			const get = (k: string) => at(seen, "au-result-input", `${r}.${k}`);
			const whole = get("sha256") === sha256(inputText());
			return [
				`input.${r}`,
				`${get("lines")} lines, ${whole ? "all and in order" : "not the text sent"}`,
			];
		}),
	);
}

/** The dictionary makes `y` a required parameter, so a scroll without it is refused before YEN's handler can word the error: only the number is stated. */
const eventValue = (id: string, value: string) =>
	id === "scroll-refused" ? value.replace(/^(error -?\d+) .*$/, "$1") : value;

function scriptRunValues(seen: Seen): Values {
	const events = (name: string, prefix: string) =>
		Object.fromEntries(
			[...EVENT_IDS, "active"].map((id) => [
				`${prefix}.${id}`,
				eventValue(id, at(seen, `au-result-${name}`, `event_${id}`)),
			]),
		);
	return {
		...events("events", "event"),
		...events("events-off", "event-off"),
		...inputValues(seen),
		"load.running": loadValue(seen, "running"),
		"load.stopped": loadValue(seen, "stopped"),
		...undoValues(seen),
	};
}

/** The values of a run's markers; throws when a marker is missing. */
export const valuesOf = (family: Family, seen: Seen): Values =>
	family === "shell" ? shellRunValues(seen) : scriptRunValues(seen);

// ---- facts ----

export interface Fact {
	value: string;
	want: string;
	/** Where the expected value is stated. */
	from: string;
	/** The value that must differ from `want`. */
	control: string;
}

const COMMANDS = "12-commands: Shell Integration";
const PANE = "yen pane --help, 12-commands: pane";
const REMOTE = "01-architecture: Remote attach";
const SESSIONS = "01-architecture: Persistent sessions";
/** "After this time, the operation will be removed from the undo stack and cannot be undone"; `undo` then leaves its key to the terminal. */
const UNDO_TIME = "Config.zig: undo-timeout; Binding.zig: undo";
const DICTIONARY = "YEN.sdef, 12-commands: AppleScript";
const PLAIN = "bash-plain";

const f = (
	value: string,
	want: string,
	control: string,
	from: string,
): Fact => ({ value, want, from, control });

const shellRows = (
	shell: string,
	y: string,
	folder: string,
	other: string,
): Fact[] => [
	f(`${shell}.browse`, "prints its version", `${PLAIN}.browse`, COMMANDS),
	f(`${shell}.y`, y, `${other}.y`, COMMANDS),
	f(`${shell}.folder`, folder, `${other}.folder`, COMMANDS),
	f(`${shell}.hooks`, y, `${other}.hooks`, COMMANDS),
	f(`${shell}.terminfo`, "0", `${shell}.terminfo-unset`, COMMANDS),
];

/** The dictionary's commands: what each step of the event script must give with AppleScript on. */
const EVENT_WANT: Record<string, string> = {
	windows: "1",
	"new-window": "1",
	"new-tab": "2",
	"selected-tab": "true",
	split: "5",
	"name-override": "au-name",
	folder: "true",
	"select-tab": "true",
	focus: "true",
	"action-allowed": "true",
	"action-blocked": "error -10000 not-allowlisted",
	"action-unlisted": "error -10000 not-allowlisted",
	configuration: "14",
	"key-refused": "error -1700 unknown-key",
	"button-refused": "error -1700 unknown-modifier",
	"position-refused": "error -1700 unknown-modifier",
	"scroll-refused": "error -1701",
	"no-terminal": "error -1728 other",
	close: "4",
	"close-tab": "1",
	activate: "done",
	"close-window": "1",
};
const DISABLED = "error -1743 disabled";

export const FACTS: Record<Family, Fact[]> = {
	shell: [
		...shellRows("bash-source", "yes", "reported", "bash-init"),
		...shellRows("bash-init", "no", "not-reported", "bash-source"),
		...shellRows("zsh-auto", "yes", "reported", "zsh-init"),
		...shellRows("zsh-init", "no", "not-reported", "zsh-auto"),
		f("bash-source.version", "a release name", `${PLAIN}.version`, COMMANDS),
		f("zsh-auto.version", "a release name", "zsh-init.version", COMMANDS),
		f("pane.inside", "exit 0, its own pane", "pane.outside", PANE),
		f("pane.outside", "exit 1, no pane", "pane.inside", PANE),
		f(
			"resize.allowed",
			"every one",
			"resize.default",
			"Config.zig: vt-window-resize-allowed",
		),
		f(
			"resize.default",
			"none",
			"resize.allowed",
			"Config.zig: vt-window-resize-allowed",
		),
		f("remote.peer.served-by", "peer", "remote.direct.served-by", REMOTE),
		f("remote.peer.shell", "the session's", "remote.ended.shell", REMOTE),
		f(
			"remote.peer.reconnected",
			"every one",
			"remote.ended.reconnected",
			REMOTE,
		),
		f("remote.peer.exit", "0", "remote.gone.exit", REMOTE),
		f("remote.gone.exit", "14", "remote.peer.exit", REMOTE),
		f("remote.ended.exit", "14", "remote.peer.exit", REMOTE),
		...REMOTE_EXITS.map(({ id, exit }) =>
			f(
				`remote.exit.${id}`,
				String(exit),
				`remote.exit.${exit === 0 ? "unreachable" : "listed"}`,
				REMOTE,
			),
		),
		f("cycles.ended", "every one", "cycles.open-ended", SESSIONS),
		...COUNTS.map((tag) =>
			f(`cycles.${tag}`, "one of each per pane", "cycles.one-open", SESSIONS),
		),
		f("restarts.kept", "every one", "restarts.killed-daemon", SESSIONS),
		f("quit.left", "one daemon per session", "quit.planted", SESSIONS),
		f("load.running", "prints", "load.stopped", "the run's own load"),
	],
	script: [
		...Object.entries(EVENT_WANT).map(([id, want]) =>
			f(
				`event.${id}`,
				want,
				// A missing terminal is the same error with scripting off.
				id === "no-terminal" ? "event.folder" : `event-off.${id}`,
				DICTIONARY,
			),
		),
		f("event-off.windows", "0", "event.windows", DICTIONARY),
		f("event-off.new-window", DISABLED, "event.new-window", DICTIONARY),
		f("event-off.configuration", DISABLED, "event.configuration", DICTIONARY),
		f(
			"input.read-all",
			`${INPUT_LINES} lines, all and in order`,
			"input.read-cut",
			DICTIONARY,
		),
		f("load.running", "prints", "load.stopped", "the run's own load"),
		...["pane", "tab", "window"].map((n) =>
			f(`undo.${n}`, "back, same shell", "undo.late", SESSIONS),
		),
		f("undo.late", "stays closed, ended", "undo.pane", UNDO_TIME),
		...["pane", "tab", "window"].map((n) =>
			f(`undo.answer.${n}`, "true", "undo.answer.late", UNDO_TIME),
		),
		...["late", "again", "idle"].map((n) =>
			f(`undo.answer.${n}`, "false", "undo.answer.pane", UNDO_TIME),
		),
		f("undo.layout", "as opened", "undo.layout-late", SESSIONS),
		f("quit.departed", "ended", "quit.kept", SESSIONS),
		f("quit.kept", "same shell", "quit.departed", SESSIONS),
		f("saved.restored", "as saved", "saved.never", SESSIONS),
	],
};

/** The values that every run of a family must show; a run holds no value that differs from one of them on purpose. */
const SHOWN: Record<Family, Values> = {
	shell: {
		...Object.fromEntries(
			SHELLS.flatMap((label) => [
				[`${label}.kind`, label.startsWith("zsh") ? "zsh" : "bash"],
				[`${label}.login`, "1"],
				[`${label}.path`, "yes"],
				[`${label}.session`, "its own"],
				[`${label}.term`, "xterm-yen"],
			]),
		),
		"remote.direct.exit": "0",
		"remote.direct.shell": "the session's",
		"remote.ended.served-by": "none, state",
		"remote.gone.served-by": "none",
		"remote.gone.shell": "none",
	},
	script: {
		"event.active": "false",
		"quit.app": "gone",
		"undo.idle": "nothing changed",
		"undo.opened": "-(me quit late pane) -(tab) + au-tab(window)",
		"saved.windows": expectedAfterClose,
		"saved.after-close": expectedAfterClose,
	},
};

// ---- causes ----

/** Why a fact of one run may fail. Each entry must be used. */
export interface Cause {
	id: string;
	text: string;
	fails: { run: string; value: string; got: string }[];
	/** Values that each record of a run must show for the cause to hold. */
	requires?: { run: string; value: string; want: string }[];
}

class CauseTable {
	private readonly used = new Set<object>();
	constructor(private readonly causes: Cause[]) {}

	failing(run: string, value: string, got: string): string | null {
		for (const c of this.causes)
			for (const e of c.fails)
				if (e.run === run && e.value === value && e.got === got) {
					this.used.add(e);
					return c.id;
				}
		return null;
	}

	/** A value that a cause requires and a record of its run does not show. */
	required(records: { name: string; record: AutoRecord }[]): string[] {
		return this.causes.flatMap((c) =>
			(c.requires ?? []).flatMap((q) => {
				const of = records.filter((x) => x.record.id === q.run);
				if (of.length === 0)
					return [`cause ${c.id} does not hold: no record of ${q.run}`];
				return of.flatMap(({ name, record }) => {
					const got = record.values?.[q.value] ?? "absent";
					return got === q.want
						? []
						: [
								`cause ${c.id} does not hold: ${name} shows ${q.value} ${got}, not ${q.want}`,
							];
				});
			}),
		);
	}

	unused(): string[] {
		return this.causes.flatMap((c) => {
			if (c.fails.length === 0) return [`cause ${c.id} names no result`];
			return c.fails
				.filter((e) => !this.used.has(e))
				.map((e) => `cause ${c.id} is unused: ${e.value}`);
		});
	}
}

// ---- one record ----

const samePins = <T extends object>(got: T | null | undefined, want: T) =>
	!!got && (Object.keys(want) as (keyof T)[]).every((k) => got[k] === want[k]);

function standingFindings(r: AutoRecord, family: Family, pins: Pins): string[] {
	const out: string[] = [];
	if (r.kind !== AUTO_KIND || r.evidence !== "executed")
		out.push("the record is not an executed automation run");
	if (r.finished !== true || r.cleanup?.deleted !== true)
		out.push("the run did not finish or left its clone");
	if (r.steps_sha256 !== stepsDigest(family))
		out.push("the run followed other steps");
	if (!samePins(r.apps?.release, pins.release))
		out.push("not the pinned release");
	if (!samePins(r.apps?.candidate, pins.candidate))
		out.push("not the pinned candidate");
	return out;
}

/** The record holds the plan's steps, in order, and one observation for each. */
function stepFindings(r: AutoRecord, family: Family): string[] {
	const ran = r.steps.map((x) => x.split(" ")[0]);
	const want = STEPS[family].map((x) => x.name);
	const from = ran.indexOf(want[0]);
	const out: string[] = [];
	if (from < 0 || ran.slice(from).join() !== want.join())
		out.push("the steps are not the plan's");
	if (Object.keys(r.seen).sort().join() !== [...want].sort().join())
		out.push("the observations are not those of the steps");
	return out;
}

/** How a step ended the app; the undo job ends it through the app's own quit command. */
function endedBy(seen: Seen, step: string, ends: string): string {
	if (ends !== "script") return at(seen, step, "ended_by");
	return at(seen, step, "app_after_quit") === "gone" ? "script" : "nothing";
}

/** The scripts that raised an error outside the event script; the quit command ends the app before it can answer. */
const scriptFindings = (r: AutoRecord): string[] =>
	Object.entries(r.seen).flatMap(([step, kv]) =>
		Object.entries(kv).flatMap(([k, code]) => {
			const name = /^failed_(.+)$/.exec(k)?.[1];
			return name && name !== "quit"
				? [`the script ${name} failed with ${code} in ${step}`]
				: [];
		}),
	);

/** Each app ended as planned, or as a cause states for that step. */
const endFindings = (
	r: AutoRecord,
	family: Family,
	causes: CauseTable,
): string[] =>
	STEPS[family].flatMap(({ name, ends }) => {
		const by = ends && endedBy(r.seen, name, ends);
		return by === ends || causes.failing(r.id, `end.${name}`, by ?? "") !== null
			? []
			: [`${name} ended the app by ${by}, not by ${ends}`];
	});

/** The planned bundle was in place to the end with the release's signature, and no crash or privacy prompt came. */
function conditionFindings(
	r: AutoRecord,
	family: Family,
	exe: string,
): string[] {
	const close = (k: string) => at(r.seen, "au-closing", k);
	const prompts = at(r.seen, "se-apple-events", "ae_prompts");
	const held: [boolean, string][] = [
		[
			close("installed_sha256") === exe,
			"another bundle was in place at the end",
		],
		[
			family !== "shell" || at(r.seen, "au-tools", "peer_exe_sha256") === exe,
			"the peer copy is another app",
		],
		[
			close("crash_ips") === "0" && close("crash_yencrash") === "0",
			`new crash records: ${close("crash_ips")} from the system, ${close("crash_yencrash")} from YEN`,
		],
		[
			close("team") === "release",
			`the release's team did not sign the app: ${close("team")}`,
		],
		[
			prompts === "0",
			`macOS asked a person about Apple events ${prompts} times`,
		],
	];
	return held.filter(([ok]) => !ok).map(([, text]) => text);
}

/** Who asked macOS for the developer tools: each program with its parent, or none. An app of the run is known by its PID. */
function askedFor(seen: Seen): string {
	const apps = Object.values(seen).flatMap((kv) => kv.app_pid ?? []);
	const asked = list(Number(at(seen, "au-closing", "asked_count")), (i) => {
		const [who, pid, parent] = at(seen, "au-closing", `asked_${i}`).split("|");
		return `${who} of ${apps.includes(pid ?? "") ? "the app" : parent}`;
	});
	return [...new Set(asked)].sort().join(", ") || "none";
}

function dialogFindings(r: AutoRecord): string[] {
	const asked = askedFor(r.seen);
	if (asked === "none" && at(r.seen, "au-closing", "installers") === "0")
		return [];
	return [`the developer tools dialog opened: asked for by ${asked}`];
}

/** The steps in which macOS kept the pane from its app: no fact can be read, and only an app with the release's team changes that. */
export const blockedSteps = (seen: Seen): string[] =>
	Object.entries(seen)
		.filter(([, kv]) => kv.reach === "blocked")
		.map(([name]) => name);

/** Why a run cannot go on after a step, with what the job left, or null. */
export function stopReason(
	name: string,
	kv: Map<string, string>,
): string | null {
	const left = [...kv]
		.filter(([k]) => /^(partial_|failed_|last_error$)/.test(k))
		.map(([k, v]) => `${k}=${v}`)
		.join(" ");
	if (kv.get("reach") === "blocked" || kv.get("partial_reach") === "blocked")
		return `${name}: macOS did not let the pane reach the app; ${left}`;
	if (kv.get("result") === "no")
		return `${name}: the job gave no result; ${left}`;
	const stopped = kv.get("stopped") ?? kv.get("error");
	return stopped === undefined
		? null
		: `${name}: the job stopped: ${stopped}; ${left}`;
}

export interface FactResult extends Fact {
	got: string;
	holds: boolean;
	control_got: string;
	control_fails: boolean;
}

export const factsOf = (family: Family, values: Values): FactResult[] =>
	FACTS[family].map((x) => {
		const got = values[x.value] ?? "absent";
		const control = values[x.control] ?? "absent";
		return {
			...x,
			got,
			holds: got === x.want,
			control_got: control,
			control_fails: control !== "absent" && control !== x.want,
		};
	});

function recordFindings(
	r: AutoRecord,
	pins: Pins,
	causes: CauseTable,
): string[] {
	const run = AUTO_RUNS[r.id];
	if (!run) return [`${r.id} is not a declared run`];
	const out = standingFindings(r, run.family, pins);
	const blocked = blockedSteps(r.seen);
	if (blocked.length > 0)
		return [
			...out,
			`macOS did not let the pane reach the app in ${blocked.join(", ")}`,
		];
	out.push(
		...stepFindings(r, run.family),
		...endFindings(r, run.family, causes),
		...scriptFindings(r),
		...conditionFindings(r, run.family, expectedExe(pins, "candidate")),
		...dialogFindings(r),
	);
	try {
		out.push(...valueFindings(r, run.family, causes));
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		out.push(`the record cannot be judged: ${why}`);
	}
	return out;
}

function valueFindings(
	r: AutoRecord,
	family: Family,
	causes: CauseTable,
): string[] {
	const values = valuesOf(family, r.seen);
	const out: string[] = [];
	if (canonicalLine(values) !== canonicalLine(r.values))
		out.push("the values are not those of the observations");
	for (const [value, want] of Object.entries(SHOWN[family]))
		if (values[value] !== want)
			out.push(`${value} is ${values[value] ?? "absent"}, not ${want}`);
	for (const x of factsOf(family, judgedValues(values, r.seen))) {
		if (!x.holds && causes.failing(r.id, x.value, x.got) === null)
			out.push(`${x.value} is ${x.got}, not ${x.want}`);
		if (!x.control_fails)
			out.push(`the control of ${x.value} passed: ${x.control_got}`);
	}
	return out;
}

// ---- the tree ----

export interface AutoFile {
	path: string;
	text: string;
}

const parse = (file: AutoFile) => JSON.parse(file.text) as AutoRecord;
const nameOf = (file: AutoFile) => basename(file.path, ".json");
/** Whether a file is a declared record of the run it names. */
const declared = (file: AutoFile) =>
	RECORDS[nameOf(file)]?.run === parse(file).id;

function fileFindings(
	file: AutoFile,
	pins: Pins,
	forbid: string[],
	causes: CauseTable,
): string[] {
	const tokens = privateTokenFindings(file.text, {
		privacy: machinePrivacyContext(),
		forbid,
	}).map((x) => x.problem);
	try {
		const r = parse(file);
		const run = RECORDS[nameOf(file)]?.run;
		if (!run) return [...tokens, "not a declared record"];
		if (r.id !== run)
			return [...tokens, `the record is of ${r.id}, not ${run}`];
		return [...tokens, ...recordFindings(r, pins, causes)];
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		return [...tokens, `the record cannot be judged: ${why}`];
	}
}

/** Every reason the records cannot stand; an empty list is a pass. */
export function autoFindings(
	files: AutoFile[],
	rows: string,
	pins: Pins,
	forbid: string[],
	causes: Cause[] = [],
): string[] {
	const table = new CauseTable(causes);
	const names = files.map(nameOf);
	const out = Object.keys(RECORDS).flatMap((name) => {
		const n = names.filter((x) => x === name).length;
		return n === 1 ? [] : [`${name}: ${n} committed records, not 1`];
	});
	for (const file of files)
		out.push(
			...fileFindings(file, pins, forbid, table).map(
				(x) => `${file.path}: ${x}`,
			),
		);
	const records = files
		.filter(declared)
		.map((file) => ({ name: nameOf(file), record: parse(file) }));
	out.push(...table.required(records), ...table.unused());
	if (rows !== autoRows(files, causes)) out.push(`${AUTO_ROWS} is stale`);
	return out;
}

/** The record with its values read again from its observations; nothing else of it changes. */
export function refreshed(file: AutoFile): AutoFile {
	const r = parse(file);
	const run = AUTO_RUNS[r.id];
	if (!run) return file;
	const values = valuesOf(run.family, r.seen);
	return { path: file.path, text: canonicalJson({ ...r, values }) };
}

/** One row per record and fact (`guest-automation`, GAU). */
export function autoRows(files: AutoFile[], causes: Cause[] = []): string {
	const table = new CauseTable(causes);
	const rows = files.flatMap((file): Row[] => {
		const r = parse(file);
		const run = AUTO_RUNS[r.id];
		if (!run) return [];
		return factsOf(run.family, judgedValues(r.values, r.seen)).map((x) => ({
			id: rowId(ROW_PREFIX, `${nameOf(file)}.${x.value}`),
			owner: OWNER,
			evidence: "executed",
			cause: x.holds ? "none" : (table.failing(r.id, x.value, x.got) ?? "none"),
			control: `${x.control}: ${x.control_got}`,
			expected: x.want,
			fact: x.value,
			observed: x.got,
			record: file.path,
			result: x.holds ? "holds" : "fails",
			run: r.id,
			source: x.from,
		}));
	});
	return canonicalJsonl(rows);
}

/** The committed records of a tree. */
export function readAuto(root: string): AutoFile[] {
	const dir = join(root, AUTO_DIR);
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((n) => n.endsWith(".json"))
		.sort()
		.map((n) => ({
			path: `${AUTO_DIR}/${n}`,
			text: readFileSync(join(dir, n), "utf8"),
		}));
}

/** The kept terminals of each settled count of each shell record: `KEPT|<record>|before=<n> middle=<n> after=<n>`. */
function keptLines(files: AutoFile[]): string[] {
	return files.flatMap((file) => {
		try {
			const r = parse(file);
			if (AUTO_RUNS[r.id]?.family !== "shell") return [];
			const counts = COUNTS.map((t) => `${t}=${keptIn(r.seen, t)}`);
			return [`KEPT|${nameOf(file)}|${counts.join(" ")}`];
		} catch {
			return [`KEPT|${nameOf(file)}|unreadable`];
		}
	});
}

/** The status, errors, kept terminals and receipt of `--check` for a tree; no record is a failure. */
export function checkAuto(
	root: string,
	forbid: string[],
	causes: Cause[] = [],
): { status: number; errors: string[]; kept: string[]; receipt: string } {
	const files = readAuto(root);
	const path = join(root, AUTO_ROWS);
	const rows = existsSync(path) ? readFileSync(path, "utf8") : "";
	const findings = autoFindings(files, rows, readPins(root), forbid, causes);
	const failed = findings.length > 0;
	return {
		status: failed ? 1 : 0,
		errors: findings.map((x) => `FAIL ${x}`),
		kept: keptLines(files),
		receipt: `${failed ? "FAIL" : "RAN"}|guest-automation|records=${files.length} of ${Object.keys(RECORDS).length} rows=${rows.split("\n").filter(Boolean).length} causes=${causes.length} findings=${findings.length}`,
	};
}
