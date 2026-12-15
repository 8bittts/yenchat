import { sha256 } from "../../scripts/lib/rebuild-data";
import {
	AUTO_RUNS,
	BASH_LAUNCH,
	CYCLES,
	type Family,
	KEPT,
	KILLED,
	LOOKS,
	RESTARTS,
	SIZES_OFF,
	STEPS,
	stepsDigest,
} from "../../scripts/rebuild/lib/guest-auto";
import {
	AUTO_KIND,
	type AutoRecord,
	type Seen,
	valuesOf,
} from "../../scripts/rebuild/lib/guest-auto-check";
import {
	CUTS,
	IDE_COMMANDS,
	inputText,
	SIZES,
	TOOLS,
} from "../../scripts/rebuild/lib/guest-auto-jobs";
import type { AppKind } from "../../scripts/rebuild/lib/guest-survival";
import type { Pins } from "../../scripts/rebuild/lib/guest-survival-check";

/**
 * Markers of an app that keeps its contracts, written from the contracts and
 * from what a step prints. They are evidence for the rules, not for an app.
 */

type Markers = Record<string, string>;
const hex = sha256;
const uuid = (n: number) =>
	`AAAAAAAA-0000-4000-8000-${String(n).padStart(12, "0")}`;

function shellMarkers(label: string, n: number): Markers {
	const plain = label === "bash-plain";
	const init = label.endsWith("-init");
	const own = !plain && !init;
	const m: Markers = {
		recorded: "yes",
		pid: String(500 + n),
		session: uuid(n),
		surface: uuid(n),
		kind: label.startsWith("zsh") ? "zsh" : "bash",
		login: "1",
		wrappers: plain ? "0" : "14",
		retired: plain ? "0" : "4",
		retired_exit: plain ? "none" : "127",
		y: own ? "yes" : "no",
		hooks: own ? "yes" : "no",
		path: "yes",
		term: "xterm-yen",
		version: "1.313",
		terminfo: "0",
		terminfo_unset: "1",
		folder: own ? "reported" : "not-reported",
	};
	for (const t of TOOLS) m[`tool_${t}`] = plain ? "none|none" : `0|${hex(t)}`;
	return Object.fromEntries(
		Object.entries(m).map(([k, v]) => [`${label}.${k}`, v]),
	);
}

const census = (tag: string, n: number, app = "yes"): Markers => ({
	[`${tag}.app`]: app,
	[`${tag}.terminals`]: app === "yes" ? String(n) : "0",
	[`${tag}.zmx`]: String(app === "yes" ? 2 * n : n),
	[`${tag}.login`]: app === "yes" ? String(n) : "0",
	[`${tag}.sockets`]: String(n),
	[`${tag}.rss_kib`]: "200000",
});

/** The looks of one count from `start` seconds into the cycle step: the terminals that `n` panes use, and one more for each closed pane in `kept`, by name and session, that the app alone holds. */
const looks = (
	tag: string,
	n: number,
	kept: [string, string][] = [],
	start = 12,
): Markers => {
	const all = Array.from({ length: n + kept.length }, (_, i) => i + 2);
	const left = all.slice(n);
	return {
		...Object.fromEntries(
			Array.from({ length: LOOKS }, (_, i) => [
				`${tag}_${i + 1}`,
				`${start + 5 * i}.0|${all.join(",")}|${left.join(",") || "none"}`,
			]),
		),
		[`${tag}.kept`]:
			left
				.map(
					(m, i) =>
						`${m}: pane ${kept[i]?.[0]}, session ${kept[i]?.[1]}, opened earlier, closed earlier, held by yen 1302 41u, used by none`,
				)
				.join("; ") || "none",
		...census(tag, n),
		[`${tag}.terminals`]: String(n + kept.length),
	};
};

function ideMarkers(app: AppKind): Markers {
	const exits: Record<string, string> = {
		"env-load-untrusted": "1",
		"gate-denied": "1",
	};
	const commands = Object.fromEntries(
		IDE_COMMANDS.map(({ id }) => {
			const detects = id === "detect" || id === "workflow-list";
			const tools = detects && app === "release" ? 2 : 0;
			return [
				`ide_${id}`,
				`${exits[id] ?? "0"}|${hex(`${id}${tools}`)}|${id === "env-load-trusted" ? 1 : 0}|${tools}`,
			];
		}),
	);
	return { ...commands, pane_inside: "0|1", pane_outside: "1|0" };
}

const sizes = (list: string[], works: boolean): Markers => ({
	start: "36x96",
	...Object.fromEntries(
		list.map((s, i) => [`size_${i + 1}`, `${s}|${works ? s : "36x96"}`]),
	),
	sizes: String(list.length),
});

const pane = (label: string) => {
	const n = 20 + KEPT.indexOf(label as (typeof KEPT)[number]);
	return { label, pid: 700 + n, daemon: 600 + n, digest: hex(label), id: n };
};

function sample(restart: number): Markers {
	const out: Markers = {
		sample_t: String(restart * 30),
		app_pid: String(900 + restart),
	};
	for (const p of KEPT.map(pane)) {
		const dead = restart === RESTARTS.length && p.label === KILLED;
		const alive = dead ? "no" : "yes";
		Object.assign(
			out,
			Object.fromEntries(
				Object.entries({
					shell_alive: alive,
					shell_start: "4",
					daemon_pid: String(p.daemon),
					daemon_alive: alive,
					client_count: dead ? "0" : "1",
					clients_under_app: dead ? "0" : "1",
					socket: "socket",
					trap_answered: alive,
					...(dead
						? {}
						: { trap_digest: p.digest, trap_pid: String(p.pid), trap_t: "9" }),
					counter_last: "3|4.00",
					now_t: "9.00",
				}).map(([k, v]) => [`${p.label}.${k}`, v]),
			),
		);
	}
	return out;
}

/** In its second run each app still holds the doomed pane when the cycles start (BDF-app.kept-latest-pane). */
/** Which runs still hold the doomed pane when the cycles start: every candidate run and 1.313's second and third, as committed (BDF-app.kept-latest-pane). */
const keptBefore = (app: AppKind, repeat: number) =>
	app === "candidate" || repeat >= 2;

function shellSeen(app: AppKind, exe: string, repeat: number): Seen {
	const zmx = hex(`zmx-${app}`);
	const say = pane("served").digest.slice(0, 8);
	const doomed = hex("doomed");
	const attach = (cuts: number, where: string): Markers => ({
		say_0: say,
		serve_0: `${where}|${zmx}`,
		...Object.fromEntries(
			Array.from({ length: cuts }, (_, i) => [
				[`cut_${i + 1}`, "1"],
				[`say_${i + 1}`, say],
				[`serve_${i + 1}`, `${where}|${zmx}`],
			]).flat(),
		),
		exit: "0",
	});
	return {
		"au-tools": { peer_exe_sha256: exe, peer_zmx_sha256: zmx },
		"au-shells-bash": Object.assign(
			{},
			...BASH_LAUNCH.map((l, i) => shellMarkers(l, i + 1)),
		),
		"au-shells-zsh": shellMarkers("zsh-auto", 9),
		"au-result-ide": ideMarkers(app),
		"au-result-resize": sizes(SIZES, true),
		"au-result-resize-off": sizes(SIZES_OFF, false),
		"au-result-attach-peer": attach(CUTS, "peer"),
		"au-result-attach-direct": attach(0, "installed"),
		"se-open-doomed": {
			pane_found: "yes",
			set_digest: doomed,
			set_pid: "790",
			set_session: uuid(30),
			nonce_type: "scalar",
			daemon_pid: "690",
		},
		"au-result-attach-ended": {
			say_0: doomed.slice(0, 8),
			serve_0: `state|${zmx}`,
			cut_1: "1",
			say_1: "ended",
			serve_1: "none|none",
			exit: "14",
		},
		"au-result-attach-gone": {
			say_0: "ended",
			serve_0: "none|none",
			exit: "14",
		},
		"au-remote-exits": {
			exit_listed: "0",
			exit_unreachable: "10",
			"exit_not-installed": "12",
			"exit_key-refused": "16",
		},
		"au-panes": { pane_doomed: `7|${uuid(41)}` },
		"au-cycles": {
			...looks(
				"before",
				5,
				keptBefore(app, repeat) ? [["doomed", uuid(41)]] : [],
			),
			...Object.fromEntries(
				Array.from({ length: CYCLES }, (_, i) => [
					[`cycle_${i + 1}`, "1.4|gone|absent"],
					[
						`pane_${i + 1}`,
						`${i === CYCLES - 1 ? 8 : 7}|90.0|91.5|${uuid(i + 1)}`,
					],
					[`held_${i + 1}`, "91.8|2,3,4,5,6,7|7"],
				]).flat(),
			),
			...looks("middle", 5),
			cycle_open: "1.5|alive|socket",
			pane_open: `7|300.0|302.0|${uuid(40)}`,
			...census("open", 6),
			...looks(
				"after",
				5,
				app === "release" && repeat === 3
					? [
							["open", uuid(40)],
							["20", uuid(20)],
						]
					: [],
				312,
			),
		},
		...Object.fromEntries(
			KEPT.map(pane).map((p) => [
				`se-open-${p.label}`,
				{
					pane_found: "yes",
					set_digest: p.digest,
					set_pid: String(p.pid),
					set_session: uuid(p.id),
					nonce_type: "scalar",
					daemon_pid: String(p.daemon),
				},
			]),
		),
		...Object.fromEntries(
			RESTARTS.map((_, i) => [`se-sample-r${i + 1}`, sample(i + 1)]),
		),
		"au-census-left": census("now", 5, "no"),
		"au-census-planted": { ...census("now", 5, "no"), "now.zmx": "6" },
	};
}

const EVENTS_ON: Markers = {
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
	"scroll-refused": "error -1701 other",
	"no-terminal": "error -1728 other",
	close: "4",
	"close-tab": "1",
	activate: "done",
	"close-window": "1",
	active: "false",
};
const OFF: Markers = {
	windows: "0",
	"new-window": "error -1743 disabled",
	configuration: "error -1743 disabled",
	"no-terminal": "error -1728 other",
	active: "unknown",
};
const events = (on: boolean): Markers => ({
	reach: "yes",
	...Object.fromEntries(
		Object.entries(EVENTS_ON).map(([id, v]) => [
			`event_${id}`,
			on ? v : (OFF[id] ?? "error -2753 other"),
		]),
	),
});

const UNDO = ["me", "pane", "tab", "window", "late", "quit"];
const idOf = (label: string) => uuid(40 + UNDO.indexOf(label));

/** Windows as the state script prints them: `<window>|tab|<name>|<selected>|<ids>`. */
function state(key: string, windows: [string, boolean, string[]][][]): Markers {
	const lines = windows.flatMap((tabs, w) =>
		tabs.map(
			([name, selected, panes]) =>
				`${w + 1}|tab|${name}|${selected}|${panes.map(idOf).join(" ")} `,
		),
	);
	return {
		...Object.fromEntries(lines.map((l, i) => [`${key}_${i + 1}`, l.trim()])),
		[`${key}_count`]: String(lines.length),
	};
}
const tree = (first: string[]): [string, boolean, string[]][][] => [
	[
		["", false, first],
		["", true, ["tab"]],
	],
	[["au-tab", true, ["window"]]],
];

/** An undone window comes back as a tab, without its name, in both apps (BDF-app.undone-window-joins-tabs). */
const joined = (
	first: string[],
	name: string,
): [string, boolean, string[]][][] => [
	[
		["", false, first],
		["", false, ["tab"]],
		[name, true, ["window"]],
	],
];

/** The candidate's layouts with the fix of BDF-app.undone-window-joins-tabs: the undone window is a window again, with its name. */
const separate = (
	first: string[],
	selected: boolean,
): [string, boolean, string[]][][] => [
	[
		["", false, first],
		["", selected, ["tab"]],
	],
	[["au-tab", true, ["window"]]],
];

/** The event script closes a window just after it opened it, so in 1.313 each later undo answers true (BDF-app.undo-answers-with-none-due); the candidate answers false. */
function undoMarkers(app: AppKind): Markers {
	const fixed = app === "candidate";
	const line = (n: string) => `${800 + UNDO.indexOf(n)}|${hex(n)}|socket`;
	const gone = (n: string) => `${800 + UNDO.indexOf(n)}|gone|absent`;
	const kept = ["pane", "tab", "window"];
	const all = (prefix: string, list: string[], f: (n: string) => string) =>
		Object.fromEntries(list.map((n) => [`${prefix}_${n}`, f(n)]));
	return {
		reach: "yes",
		...all("id", UNDO, idOf),
		named: "au-tab",
		...all("before", [...kept, "late", "quit"], line),
		undo_idle: String(!fixed),
		...state("created", tree(["me", "quit", "late", "pane"])),
		...state("opened", tree(["me", "quit", "late", "pane"])),
		...all("close", [...kept, "late", "quit"], () => "closed"),
		...all("undo", kept, () => "true"),
		...all("after", kept, line),
		...state(
			"undone",
			fixed
				? tree(["me", "quit", "late", "pane"])
				: joined(["me", "quit", "late", "pane"], ""),
		),
		undo_late: String(!fixed),
		undo_again: String(!fixed),
		renamed: "au-tab",
		after_late: gone("late"),
		...state(
			"saved",
			fixed
				? separate(["me", "quit", "pane"], true)
				: joined(["me", "quit", "pane"], "au-tab"),
		),
		app_after_quit: "gone",
		quit_quit: gone("quit"),
		...all("quit", kept, line),
	};
}

const scriptSeen = (app: AppKind): Seen => ({
	"au-result-events": events(true),
	"au-result-events-off": events(false),
	"au-result-input": {
		reach: "yes",
		"sent_read-all": "20",
		"read-all.lines": "2000",
		"read-all.sha256": sha256(inputText()),
		"read-all.ended": "end",
		"sent_read-cut": "19",
		"read-cut.lines": "1900",
		"read-cut.sha256": sha256(inputText(7)),
		"read-cut.ended": "end",
	},
	"au-result-undo": undoMarkers(app),
	// With AppleScript off 1.313 ignores the quit request (BDF-app.quit-request-without-applescript).
	"au-end-4": { ended_by: app === "candidate" ? "quit" : "quit-timeout" },
	"au-result-probe": {
		reach: "yes",
		// Both apps bring the window of the pane that quit back with its first tab selected (the au-layout probes).
		...state(
			"seen",
			app === "candidate"
				? [
						[
							["", true, ["me", "pane"]],
							["", false, ["tab"]],
						],
						[["au-tab", true, ["window"]]],
					]
				: joined(["me", "pane"], "au-tab"),
		),
	},
	"au-result-probe-never": {
		reach: "yes",
		...state(
			"seen",
			["me", "pane", "tab", "window"].map((n) => [["", true, [n]]]),
		),
	},
});

function seenOf(
	family: Family,
	app: AppKind,
	exe: string,
	repeat: number,
): Seen {
	const own: Seen =
		family === "shell"
			? {
					...shellSeen(app, exe, repeat),
					// 1.313's second and third runs miss the quit after the cycles
					// (unbounded-zmx-queue); the candidate's bounded zmx quits.
					...(app === "release" && repeat >= 2
						? { "au-end-2": { ended_by: "quit-timeout" } }
						: {}),
				}
			: scriptSeen(app);
	const shared: Seen = {
		"au-load-running": { load_points: "90", load_age: "0.4" },
		"au-load-stopped": { load_points: "90", load_age: "6.2" },
		"se-apple-events": { ae_requests: "9", ae_prompts: "0" },
		"au-closing": {
			installed_sha256: exe,
			team: "release",
			asked_count: "0",
			crash_ips: "0",
			crash_yencrash: "0",
			installers: "0",
		},
	};
	return Object.fromEntries(
		STEPS[family].map(({ name, ends }) => [
			name,
			own[name] ??
				shared[name] ??
				(name.startsWith("se-launch-")
					? { app_pid: String(1300 + Number(name.slice(-1))) }
					: ends && ends !== "script"
						? { ended_by: ends }
						: {}),
		]),
	);
}

export function simulatedRun(id: string, pins: Pins, repeat = 1): AutoRecord {
	const run = AUTO_RUNS[id];
	if (!run) throw new Error(`no run ${id}`);
	const exe = pins[run.app].executable_sha256;
	const seen = seenOf(run.family, run.app, exe, repeat);
	return {
		id,
		kind: AUTO_KIND,
		evidence: "executed",
		finished: true,
		generator: "simulated",
		steps_sha256: stepsDigest(run.family),
		apps: {
			release: { ...pins.release },
			candidate: run.app === "candidate" ? { ...pins.candidate } : null,
		},
		boot: {},
		cleanup: { deleted: true },
		host_before: {},
		idle_wait_seconds: 0,
		steps: [
			"clone 1",
			`sv-replace-${run.app} 1`,
			...STEPS[run.family].map((s) => `${s.name} 1`),
		],
		seen,
		values: valuesOf(run.family, seen),
	};
}
