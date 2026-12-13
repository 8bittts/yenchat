// The session cases as data (`_docs/16-rebuild.md` → Session contracts and
// faults in the guest): each run's app, panes, faults and relaunches, the
// facts it is judged by, the fixture text, and the causes that may explain a
// difference. The expected values come from `_docs/01-architecture.md` →
// Persistent sessions, or from what 1.313 does, never from the candidate.

import { canonicalLine, sha256 } from "../../lib/rebuild-data";
import type { Fault } from "./guest-sessions";
import type { SessionCaseRecord } from "./guest-sessions-judge";
import type { AppKind, EndMethod } from "./guest-survival";

export const SESSIONS_KIND = "session-cases";
export const SESSIONS_DIR = "rebuild/guest/sessions";
export const SESSIONS_ROWS = "rebuild/rows/session-cases.jsonl";
export const ROW_PREFIX = "SCF";

/** The most orphans one launch reopens (01-architecture: "at most 8"). */
export const ADOPTION_LIMIT = 8;
/** The reaper's first sweep after launch, unless the interval is shorter (01-architecture: 30 seconds). */
export const LAUNCH_SETTLE_SECONDS = 30;
/** The value the launch passes to the app, which each pane must inherit. */
export const INHERITED = "inherited";
/** A session the app claims to run in; no pane may keep it. */
export const PLANTED_SESSION = "11111111-2222-4333-8444-555555555555";

export type Family =
	| "contracts"
	| "relaunch"
	| "faults"
	| "interrupt"
	| "limit";

export interface Pane {
	label: string;
	/** `launch` opens with the app, `open` through LaunchServices, `split` through the AppleScript of a pane. */
	by: "launch" | "open" | "split";
	from?: string;
	direction?: "right" | "down";
}

export interface Relaunch {
	to: AppKind;
	end: EndMethod;
}

export interface SessionPlan {
	family: Family;
	start: AppKind;
	/** A control run breaks each fact on purpose, and each must fail. */
	control: boolean;
	config: string[];
	interval?: number;
	grace?: number;
	panes: Pane[];
	relaunches: Relaunch[];
	faults: { label: string; fault: Fault }[];
	/** The sessions whose record is put back before the last relaunch. */
	repairs: string[];
}

const NEW_WINDOW = "macos-dock-drop-behavior = new-window";
/** No window restore, as after a crash that saved none: only the reaper recovers sessions. */
const NO_RESTORE = "window-save-state = never";

const contracts = (start: AppKind, control = false): SessionPlan => ({
	family: "contracts",
	start,
	control,
	config: control ? [NEW_WINDOW, "command = direct:/bin/zsh"] : [NEW_WINDOW],
	interval: 10,
	panes: [
		{ label: "a", by: "launch" },
		{ label: "b", by: "open" },
		{ label: "c", by: "split", from: "a", direction: "right" },
	],
	relaunches: [],
	faults: [],
	repairs: [],
});

const TWO_SPLIT_WINDOWS: Pane[] = [
	{ label: "a", by: "launch" },
	{ label: "b", by: "split", from: "a", direction: "right" },
	{ label: "c", by: "open" },
	{ label: "d", by: "split", from: "c", direction: "down" },
];

const relaunch = (
	start: AppKind,
	to: AppKind[],
	control = false,
): SessionPlan => ({
	family: "relaunch",
	start,
	control,
	config: control ? [NEW_WINDOW, NO_RESTORE] : [NEW_WINDOW],
	panes: TWO_SPLIT_WINDOWS,
	relaunches: to.map((k) => ({ to: k, end: "quit" })),
	// The control ends the daemon of `a`; the harness also wipes, moves and asks `c` while no app runs.
	faults: control ? [{ label: "a", fault: "stale-socket" }] : [],
	repairs: [],
});

/** The sessions whose daemon a fault leaves alive, with whether the contract reattaches them. */
export const FAULT_SESSIONS: Record<string, { reattached: boolean }> = {
	intact: { reattached: true },
	// "Sockets without a build record use the bundled client."
	missing: { reattached: true },
	// "Sessions with an unusable record appear as unreachable and are excluded from automatic recovery and cleanup."
	unreadable: { reattached: false },
	malformed: { reattached: false },
};

const faults = (start: AppKind, to: AppKind, control = false): SessionPlan => ({
	family: "faults",
	start,
	control,
	config: [NEW_WINDOW, NO_RESTORE],
	interval: 10,
	grace: 30,
	panes: ["intact", "missing", "unreadable", "malformed", "stale"].map(
		(label, i) => ({ label, by: i === 0 ? "launch" : "open" }),
	),
	relaunches: [
		{ to, end: "kill" },
		{ to, end: "kill" },
	],
	faults: [
		{ label: "missing", fault: "missing-record" },
		{ label: "unreadable", fault: "unreadable-record" },
		{ label: "malformed", fault: "malformed-record" },
		// The control ends a daemon that could be recovered, and leaves the one that should be stale.
		{ label: control ? "missing" : "stale", fault: "stale-socket" },
	],
	repairs: control ? ["malformed"] : ["missing", "unreadable", "malformed"],
});

const interrupt = (
	start: AppKind,
	to: AppKind,
	control = false,
): SessionPlan => ({
	family: "interrupt",
	start,
	control,
	config: [NEW_WINDOW, NO_RESTORE],
	interval: 10,
	// One below the limit: the interrupted launch opens a window of its own, and
	// the next launch reopens that session too.
	panes: Array.from({ length: ADOPTION_LIMIT - 1 }, (_, i) => ({
		label: `r${i + 1}`,
		by: i === 0 ? ("launch" as const) : ("open" as const),
	})),
	relaunches: [
		{ to, end: "kill" },
		{ to, end: "kill" },
	],
	faults: control ? [{ label: "r1", fault: "stale-socket" }] : [],
	repairs: [],
});

/** Eleven sessions, three past the limit: six panes in one window and five in another. */
const LIMIT_PANES: Pane[] = Array.from({ length: 11 }, (_, i): Pane => {
	const label = `s${String(i + 1).padStart(2, "0")}`;
	if (i === 0) return { label, by: "launch" };
	if (i === 6) return { label, by: "open" };
	return {
		label,
		by: "split",
		from: `s${String(i).padStart(2, "0")}`,
		direction: i % 2 === 1 ? "right" : "down",
	};
});

const limit = (start: AppKind, to: AppKind, control = false): SessionPlan => ({
	family: "limit",
	start,
	control,
	config: [NEW_WINDOW, NO_RESTORE],
	interval: 10,
	...(control ? {} : { grace: 40 }),
	panes: control
		? LIMIT_PANES.map((p, i) => ({
				label: p.label,
				by: i === 0 ? ("launch" as const) : ("open" as const),
			}))
		: LIMIT_PANES,
	relaunches: [{ to, end: "kill" }],
	faults: control
		? [
				...LIMIT_PANES.map((p) => ({
					label: p.label,
					fault: "other-owner" as const,
				})),
				// Four of eleven: at least one is among the eight the launch would reopen.
				...LIMIT_PANES.slice(0, 4).map((p) => ({
					label: p.label,
					fault: "stale-socket" as const,
				})),
			]
		: [],
	repairs: [],
});

/** One clone per run, one guest at a time; the record is `rebuild/guest/sessions/<run>.json`. */
export const SESSION_RUNS: Record<string, SessionPlan> = {
	"se-contracts-release": contracts("release"),
	"se-contracts-candidate": contracts("candidate"),
	"se-contracts-control": contracts("release", true),
	"se-relaunch-release": relaunch("release", ["release"]),
	"se-relaunch-candidate": relaunch("candidate", ["candidate"]),
	"se-upgrade": relaunch("release", ["candidate", "release"]),
	"se-relaunch-control": relaunch("release", ["release"], true),
	"se-faults-release": faults("release", "release"),
	"se-faults-candidate": faults("candidate", "candidate"),
	"se-faults-upgrade": faults("release", "candidate"),
	"se-faults-control": faults("release", "release", true),
	"se-interrupt-release": interrupt("release", "release"),
	"se-interrupt-candidate": interrupt("candidate", "candidate"),
	"se-interrupt-upgrade": interrupt("release", "candidate"),
	"se-interrupt-control": interrupt("release", "release", true),
	"se-limit-release": limit("release", "release"),
	"se-limit-candidate": limit("candidate", "candidate"),
	"se-limit-upgrade": limit("release", "candidate"),
	"se-limit-control": limit("release", "release", true),
};

/** The digest of a plan with the fixture text, so a record of another plan fails. */
export const planDigest = (plan: SessionPlan): string =>
	sha256(canonicalLine({ plan, fixture: FIXTURE_TEXT }));

/** The runs whose results must agree, 1.313 first. */
export const PAIRS: [string, string][] = [
	["se-contracts-release", "se-contracts-candidate"],
	["se-relaunch-release", "se-relaunch-candidate"],
	["se-faults-release", "se-faults-candidate"],
	["se-interrupt-release", "se-interrupt-candidate"],
	["se-limit-release", "se-limit-candidate"],
];

// ---- the fixture text ----

const BEGIN = "YEN-SE-BEGIN";
const END = "YEN-SE-END";
const short = (from: number, to: number) =>
	Array.from(
		{ length: to - from + 1 },
		(_, i) => `short ${String(from + i).padStart(3, "0")}`,
	);
const long = (name: string, length: number) =>
	Array.from(
		{ length: Math.ceil(length / 5) },
		(_, i) => `${name}${String(i).padStart(3, "0")}.`,
	)
		.join("")
		.slice(0, length);

/** The logical lines between the marks: short ones, and two longer than any pane is wide. */
export const FIXTURE_LINES = [
	...short(1, 80),
	long("A", 613),
	...short(81, 100),
	long("B", 1187),
	...short(101, 120),
];
/** What a pane shell writes: the marked lines, then enough rows to push them into the scrollback. */
export const FIXTURE_TEXT = [
	BEGIN,
	...FIXTURE_LINES,
	END,
	...Array.from({ length: 120 }, () => "."),
].join("\n");

const isShort = (row: string) => /^short \d{3}$/.test(row);

/** The rows a terminal of `cols` columns holds for the marked lines. */
export function fixtureRows(cols: number): string[] {
	return FIXTURE_LINES.flatMap((line) =>
		Array.from({ length: Math.ceil(line.length / cols) }, (_, i) =>
			line.slice(i * cols, (i + 1) * cols),
		),
	);
}

export interface HistoryFacts {
	/** The marked rows that are short lines, and the digest of them in order. */
	short_rows: number;
	short_sha256: string;
	/** The other marked rows, and the digest of them joined with no separator. */
	wrapped_rows: number;
	wrapped_sha256: string;
}

/** The digests of rows between the marks; null when a mark is missing, so no other screen text is read. */
export function historyFacts(text: string): HistoryFacts | null {
	const rows = text.split("\n").map((r) => r.trimEnd());
	const from = rows.lastIndexOf(BEGIN);
	const to = rows.indexOf(END, from);
	if (from < 0 || to < 0) return null;
	return rowFacts(rows.slice(from + 1, to));
}

function rowFacts(rows: string[]): HistoryFacts {
	const shorts = rows.filter(isShort);
	const wrapped = rows.filter((r) => !isShort(r));
	return {
		short_rows: shorts.length,
		short_sha256: sha256(shorts.join("\n")),
		wrapped_rows: wrapped.length,
		wrapped_sha256: sha256(wrapped.join("")),
	};
}

/** The facts the fixture has at a width, from the fixture alone. */
export const expectedHistory = (cols: number): HistoryFacts =>
	rowFacts(fixtureRows(cols));

/** XTVERSION of 1.313 in a persistent pane (`AQR-xtversion`), as hex. */
export const XTVERSION_HEX = "1b503e7c79656e20312e302e3331331b5c";

// ---- the facts ----

export const SURVIVE = ["daemon", "shell", "trap", "counter"] as const;

/** The facts of each family; a control run of the family must fail each one at least once. */
export const FAMILY_FACTS: Record<Family, readonly string[]> = {
	contracts: [
		"login-shell",
		"environment",
		"own-session",
		"working-directory",
		"pane-id",
		"records",
		"ephemeral-command",
		"intentional-end",
		"records-removed",
	],
	relaunch: [
		...SURVIVE,
		"client",
		"pane-id",
		"working-directory",
		"scrollback",
		"wrapped-rows",
		"xtversion",
		"layout",
	],
	faults: [...SURVIVE, "reattached", "stale-cleared", "repaired"],
	interrupt: [...SURVIVE, "interrupted", "client"],
	limit: [...SURVIVE, "split-windows", "adopted", "waits", "timed-end"],
};

/** The session and fact each control breaks; `*` is any session. Together they cover every fact of the family. */
export const CONTROL_FAILS: Record<Family, [string, string][]> = {
	contracts: [
		["a", "login-shell"],
		["a", "environment"],
		["a", "own-session"],
		["b", "working-directory"],
		["c", "pane-id"],
		["a", "records"],
		["e", "ephemeral-command"],
		["b", "intentional-end"],
		["b", "records-removed"],
	],
	relaunch: [
		["a", "daemon"],
		["a", "shell"],
		["a", "trap"],
		["a", "counter"],
		["a", "client"],
		["a", "pane-id"],
		["c", "working-directory"],
		["c", "scrollback"],
		["c", "wrapped-rows"],
		["c", "xtversion"],
		["run", "layout"],
	],
	faults: [
		["missing", "daemon"],
		["missing", "shell"],
		["missing", "trap"],
		["missing", "counter"],
		["missing", "reattached"],
		["stale", "stale-cleared"],
		["unreadable", "repaired"],
	],
	interrupt: [
		["r1", "daemon"],
		["r1", "shell"],
		["r1", "trap"],
		["r1", "counter"],
		["r1", "client"],
		["run", "interrupted"],
	],
	limit: [
		["*", "daemon"],
		["*", "shell"],
		["*", "trap"],
		["*", "counter"],
		["run", "split-windows"],
		["run", "adopted"],
		["run", "waits"],
		["run", "timed-end"],
	],
};

/** Why the cause's fact does not hold in the record, or null when it does. */
export type CauseRefutation = (r: SessionCaseRecord) => string | null;

/** Why a fact of a run may fail, or a result may differ between the apps; each one must be used. */
export interface Cause {
	id: string;
	text: string;
	/** Each failing result it explains: the run, `<session or run>.<stage>.<fact>` and what was observed. */
	fails: {
		run: string;
		fact: string;
		observed: string;
		refuted?: CauseRefutation;
	}[];
	/** Each difference it explains: the candidate run of the pair, the trait and both apps' values. */
	differs: {
		run: string;
		trait: string;
		release: string;
		candidate: string;
		refuted?: CauseRefutation;
	}[];
}

/** The most centiseconds between two counter lines that the counter cause counts as one tick written again. */
const SHORT_TICK_CS = 5;

/**
 * Why a pane's counter series is not one the look's signal broke: each break
 * must be a tick of at most 5 centiseconds within 0.1 s of one of the pane's
 * look times, and the count between the first and last look must have
 * advanced by the elapsed seconds within 2.
 */
export function counterBreaksAtLooks(
	r: SessionCaseRecord,
	label: string,
): string | null {
	const line = r.counters?.[label];
	const seen = Object.values(r.looks ?? {})
		.flatMap((l) => {
			const s = l.sessions?.[label];
			return s && s.counter.t !== null ? [s] : [];
		})
		.sort((a, b) => (a.counter.t ?? 0) - (b.counter.t ?? 0));
	const [a, b] = [seen[0]?.counter, seen.at(-1)?.counter];
	if (!line || !a || !b || a.n === null || b.n === null || seen.length < 2)
		return "no counter series or fewer than two looks";
	if (line.breaks === 0) return "the series has no break";
	const ticks = line.ticks.split(" ").filter(Boolean).map(Number);
	let at = line.t * 100;
	const short: number[] = [];
	for (const d of ticks) {
		at += d;
		if (d <= SHORT_TICK_CS) short.push(at / 100);
	}
	if (short.length !== line.breaks)
		return `${line.breaks} breaks and ${short.length} ticks of at most ${SHORT_TICK_CS} cs`;
	const looks = seen.flatMap((s) => (s.trap.t === null ? [] : [s.trap.t]));
	const far = short.find((t) => !looks.some((l) => Math.abs(l - t) <= 0.1));
	if (far !== undefined)
		return `a short tick at ${far.toFixed(2)} s is 0.1 s or more from every look`;
	const counted = b.n - a.n;
	const elapsed = (b.t as number) - (a.t as number);
	return Math.abs(counted - elapsed) <= 2
		? null
		: `the count advanced ${counted} in ${elapsed.toFixed(2)} s`;
}

export const CAUSES: Cause[] = [
	{
		id: "inherited-marker",
		text: "1.313 removes a session marker from a pane's own variables and not from the app's process environment, so a pane with an explicit command runs in the session that the launch planted and outlives the app. The candidate removes the marker before main (YENMinimumSystemVersion.m, tests/250-inherited-session-marker.test.ts) and keeps the fact.",
		fails: [
			{
				run: "se-contracts-release",
				fact: "e.gone.ephemeral-command",
				observed: `session ${PLANTED_SESSION}, socket absent, under the app true, after the app alive`,
			},
		],
		differs: [
			{
				run: "se-contracts-candidate",
				trait: "fact.e.gone.ephemeral-command",
				release: "fails",
				candidate: "holds",
			},
		],
	},
	{
		id: "counter-tick-at-look",
		text: "The harness's counter, not the app, can write one number three times when the look's SIGUSR1 meets its TMOUT alarm. The harness's own pane fragment in plain zsh, with no app and no guest, did so once in 1,983 signals sent within 0.06 s of the alarm. In se-limit-candidate the pane s10 wrote one number three times within 0.03 s of its last look's signal and counted on. The cause holds only when each break of the pane's series is a tick of at most 5 centiseconds within 0.1 s of one of the pane's look times, and the count between the first and last look advanced by the elapsed seconds within 2.",
		fails: [
			{
				run: "se-limit-candidate",
				fact: "s10.t1.counter",
				observed: "8 at 49.04 s, then 132 at 173.63 s",
				refuted: (r) => counterBreaksAtLooks(r, "s10"),
			},
		],
		differs: [
			{
				run: "se-limit-candidate",
				trait: "fact.*.t1.counter",
				release: "holds, holds, holds, holds, holds, holds, holds, holds",
				candidate: "fails, holds, holds, holds, holds, holds, holds, holds",
				refuted: (r) => counterBreaksAtLooks(r, "s10"),
			},
		],
	},
];
