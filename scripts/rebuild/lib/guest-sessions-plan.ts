// The session cases as data (`_docs/16-rebuild.md` → Session contracts and
// faults in the guest): each run's app, panes, faults and relaunches, the
// facts it is judged by, the fixture text, and the causes that may explain a
// difference. The expected values come from `_docs/01-architecture.md` →
// Persistent sessions, or from what 1.313 does, never from the candidate.

import { canonicalLine, sha256 } from "../../lib/rebuild-data";
import { type Fault, SE_DIR } from "./guest-sessions";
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
	| "limit"
	| "ops"
	| "loopback"
	| "reaper"
	| "build"
	| "cli"
	| "names"
	| "rollback";

export interface Pane {
	label: string;
	/** `launch` opens with the app, `open` through LaunchServices, `split` through the AppleScript of a pane, `orphan` with zmx and no app. */
	by: "launch" | "open" | "split" | "orphan";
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
	/** The reaper keys set before the third launch, not at the start. */
	lateReaper?: { interval: number; grace: number };
	/**
	 * The session whose daemon the harness ends before the relaunch in a run
	 * that is not a control: its survival facts must fail, and its pane is
	 * judged by the fresh shell the restore gives it.
	 */
	killed?: string;
	/** A config line added while no app runs, before the last launch. */
	lateConfig?: string;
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

/**
 * An upgrade by a quit with the daemon of `a` ended while no app runs. The
 * candidate restores the pane and starts a new session under the same name
 * (01-architecture: "A restored pane whose session died gets a fresh shell in
 * its saved directory"), so only the recorded PIDs, the nonce and the counter
 * tell the killed session from the one the restore built.
 */
const killone = (): SessionPlan => ({
	...relaunch("release", ["candidate"]),
	faults: [{ label: "a", fault: "stale-socket" }],
	killed: "a",
});

/** Why a survival fact of the killed session fails, in its row. */
export const KILLED_CAUSE = "killed-before-relaunch";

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

/** The fake home of the last launch: its socket path passes the 103-byte limit (01-architecture). */
export const LONG_HOME = `${SE_DIR}/home-long-${"x".repeat(24)}`;
/** The control home, whose socket path stays within the limit. */
export const SHORT_HOME = `${SE_DIR}/home-s`;
/** Folders a pane opens in that are not a recorded pane: the pane of the last launch. */
export const OPS_FOLDERS = ["l"];

/**
 * The operations a person does in a running app, each with one control break:
 * split and tab, undo of a close, close, close then quit, a session ended
 * while no app runs, the owner record, the preference read at pane creation,
 * the reaper with the preference off, and a socket path past the limit.
 */
const ops = (start: AppKind, control = false): SessionPlan => ({
	family: "ops",
	start,
	control,
	// No quit question: the rows are about sessions, not about confirmations.
	config: [NEW_WINDOW, "confirm-close-surface = false"],
	// A sweep soon after a close, so the records of the ended session go while the app runs.
	interval: 10,
	panes: [
		{ label: "a", by: "launch" },
		{ label: "u", by: "split", from: "a", direction: "right" },
		{ label: "k", by: "split", from: "a", direction: "down" },
		{ label: "q", by: "split", from: "u", direction: "down" },
		{ label: "d", by: "open" },
		{ label: "p", by: "open" },
		{ label: "o", by: "orphan" },
	],
	relaunches: [
		{ to: start, end: "quit" },
		{ to: start, end: "quit" },
		{ to: start, end: "quit" },
	],
	faults: [
		// The control keeps the first launch from rewriting the owner record of `a`.
		...(control ? [{ label: "a", fault: "locked-owner" as const }] : []),
		// As if 10 minutes passed: the reaper removes the records of an ended session only then.
		{ label: "k", fault: "aged-records" },
		{ label: "o", fault: "other-owner" },
	],
	repairs: [],
	lateReaper: { interval: 5, grace: 5 },
});

/**
 * The loopback SSH fixture (`_docs/09-quality.md` → Loopback SSH Peer): the
 * loopback script with the candidate's bundled CLI and zmx against an sshd
 * the guest's user starts on 127.0.0.1, then a stale socket listed by both
 * apps' CLIs. No pane, no launch and no Apple event.
 */
const loopback = (control = false): SessionPlan => ({
	family: "loopback",
	start: "candidate",
	control,
	config: [],
	panes: [],
	relaunches: [],
	faults: [],
	repairs: [],
});

/**
 * How long the reaper runs leave the app quit between their two launches.
 * The row's fixture shortens the interval and grace to 5 s and 20 s; these
 * runs use 20 s and 60 s, the same contract scaled (ruling 2), because at
 * 5 s the control's quit would have to end within about 4 s of the last
 * watch to keep the sweep gap at three intervals, below the overhead of one
 * ssh step. The first sweep comes min(30 s, interval) after a launch
 * (01-architecture), so a 45 s quit puts the first sweep of the relaunch more
 * than three intervals after the last sweep, and observation restarts; a 5 s
 * quit keeps it under three intervals, and observation goes on.
 */
export const REAPER_QUIT = { contract: 45, control: 5 } as const;
/** The first launch is watched past its first sweep (20 s) and quit before the second (40 s). */
export const REAPER_FIRST_WATCH = 25;
/** The relaunch is watched past the latest end: the first sweep, the grace, two intervals and the timer's tolerance. */
export const REAPER_LAST_WATCH = 140;

/**
 * The reaper's grace across a quit: two orphans started with zmx while no app
 * runs. `o` has no owner record and is watched to its end; `x` has an owner
 * record naming another copy, so no window opens for it. The control quits
 * for less than three intervals and gives `x` this copy's owner record.
 */
const reaper = (control = false): SessionPlan => ({
	family: "reaper",
	start: "candidate",
	control,
	config: [NEW_WINDOW, NO_RESTORE],
	interval: 20,
	grace: 60,
	panes: [
		{ label: "o", by: "orphan" },
		{ label: "x", by: "orphan" },
	],
	relaunches: [{ to: "candidate", end: "quit" }],
	faults: [{ label: "x", fault: control ? "own-owner" : "other-owner" }],
	repairs: [],
});

/** The stage of the build run's CLI step, and of its copy listing. */
export const BUILD_STAGE = "cli";
export const COPIES_STAGE = "t1";
/** The relaunch is watched past its first two sweeps, at 10 s and 20 s, before the copies are read. */
export const BUILD_WATCH = 25;

/**
 * Each session's own zmx build: two sessions 1.313 started, the candidate
 * installed over it, one session used with the candidate's CLI while no app
 * runs, and a copy no record names planted beside the sessions' copy. The
 * control names the planted copy in `k`'s record and removes the copy `a`
 * records, so the CLI falls back to the bundled zmx and both copies flip.
 */
const zmxBuild = (control = false): SessionPlan => ({
	family: "build",
	start: "release",
	control,
	config: [NEW_WINDOW, NO_RESTORE],
	interval: 10,
	grace: 600,
	panes: [
		{ label: "a", by: "launch" },
		{ label: "k", by: "open" },
	],
	relaunches: [{ to: "candidate", end: "kill" }],
	faults: control
		? [
				{ label: "k", fault: "named-copy" },
				{ label: "a", fault: "missing-copy" },
			]
		: [{ label: "k", fault: "unnamed-copy" }],
	repairs: [],
});

/**
 * The installed candidate's shell and CLI contracts (the ECA rows of
 * `rebuild/rows/entry-shell-cli.jsonl`): its own `bin/yen` and shell
 * integration from a synthetic home, with stand-ins on PATH and no app
 * running. The control changes one input of each check.
 */
const cliContracts = (control = false): SessionPlan => ({
	family: "cli",
	start: "candidate",
	control,
	config: [NEW_WINDOW, NO_RESTORE],
	panes: [],
	relaunches: [],
	faults: [],
	repairs: [],
});

/** A config line both apps reject as an unknown field (`rebuild/guest/cli/fixtures/unknown-key`), so each shows the Configuration Errors window. */
export const BAD_CONFIG = "no-such-key = 1";
/** The title of that window (`ConfigurationErrors.xib`). */
export const ERRORS_TITLE = "Configuration Errors";
/** `NSWindow.Level.popUpMenu`, the level `ConfigurationErrorsController` gives that window. */
export const POP_UP_MENU_LEVEL = 101;
/** How long a launch's pane waits before the names are read, so a window the config load opens is on screen. */
export const NAMES_SETTLE_SECONDS = 3;

/**
 * The four states of the window names probe: the candidate, then 1.313,
 * each with one normal window and with the bad config line. Each state is
 * one launch with persistent sessions off and no window restore, so the app
 * shows the one window of its pane, and the Configuration Errors window when
 * the line is there.
 */
export const NAMES_STATES = [
	{ stage: "c-normal", label: "a", app: "candidate", bad: false },
	{ stage: "c-errors", label: "b", app: "candidate", bad: true },
	{ stage: "r-errors", label: "c", app: "release", bad: true },
	{ stage: "r-normal", label: "d", app: "release", bad: false },
] as const satisfies readonly {
	stage: string;
	label: string;
	app: AppKind;
	bad: boolean;
}[];

/** The probe: what each way of reading the window names shows, judged by no fact. */
const namesProbe = (): SessionPlan => ({
	family: "names",
	start: NAMES_STATES[0].app,
	control: false,
	config: [NEW_WINDOW, NO_RESTORE],
	panes: NAMES_STATES.map((s) => ({ label: s.label, by: "launch" as const })),
	relaunches: NAMES_STATES.slice(1).map((s) => ({
		to: s.app,
		end: "kill" as const,
	})),
	faults: [],
	repairs: [],
});

/**
 * The rollback of `se-upgrade` (1.313, the candidate, 1.313 again, by a
 * quit) with the window names read after each relaunch. The control adds the
 * bad config line before the rollback's launch, so the Configuration Errors
 * window must show and the fact must fail.
 */
const rollback = (control = false): SessionPlan => ({
	...relaunch("release", ["candidate", "release"]),
	family: "rollback",
	control,
	...(control ? { lateConfig: BAD_CONFIG } : {}),
});

/** The app wrappers `yen init` defines, from the CLI universe (`ECL-init.wrapper.*`), not from the CLI. */
export const CLI_WRAPPERS = [
	"bios",
	"browse",
	"btop",
	"fast",
	"fastfetch",
	"fetch",
	"files",
	"fm",
	"gitlazy",
	"gityen",
	"lazygit",
	"monitor",
	"resources",
	"yengit",
] as const;

const yes = (label: string) => ({ label, expect: "yes" });
const exit = (label: string, code: number) => ({
	label: `${label}.exit`,
	expect: String(code),
});

/** The wrapper groups of ruling Q2: each name passes itself to the CLI, which routes the aliases to the primary command and its bundled binary. */
export const WRAPPER_GROUPS = {
	btop: { names: ["btop", "monitor", "resources"], bin: "btop" },
	fastfetch: { names: ["fastfetch", "fetch", "fast"], bin: "fastfetch" },
	yengit: { names: ["yengit", "lazygit", "gitlazy", "gityen"], bin: "lazygit" },
} as const;
export type WrapperGroup = keyof typeof WRAPPER_GROUPS;

/** The calls of one group from the in-app integration and the `yen init` wrappers in both shells, and the refusals with neither folder set. */
const groupCalls = (g: WrapperGroup) => [
	yes(`zsh-integration-${g}.calls`),
	yes(`bash-integration-${g}.calls`),
	yes(`zsh-init-${g}.calls`),
	yes(`bash-init-${g}.calls`),
	{
		label: `zsh-unset-${g}.refused`,
		expect: String(WRAPPER_GROUPS[g].names.length),
	},
	{
		label: `bash-unset-${g}.refused`,
		expect: String(WRAPPER_GROUPS[g].names.length),
	},
];

/**
 * The checks of the CLI contract script that each fact reads, one fact per
 * ECA row, with the value each must give. The texts and exit codes come from
 * the row's expected text and the reference test it cites (tests/258, 51 and
 * 150).
 */
export const CLI_FACTS: Record<string, { label: string; expect: string }[]> = {
	"init-zsh": [
		exit("init-zsh", 0),
		yes("init-zsh.path-line"),
		yes("init-zsh.yen-function"),
		{ label: "init-zsh.wrappers", expect: String(CLI_WRAPPERS.length) },
		yes("init-zsh.handler"),
		yes("init-zsh.no-y"),
		yes("init-zsh.zshrc-unchanged"),
		yes("init-bare.same"),
	],
	"init-bash": [
		exit("init-bash", 0),
		yes("init-bash.same-wrappers"),
		yes("init-bash.handler"),
		yes("init-bash.no-y"),
		exit("init-bash.sourced", 0),
	],
	"init-fish": [
		exit("fish", 0),
		yes("fish.only-path-line"),
		exit("tcsh", 1),
		yes("tcsh.text"),
	],
	"wrapper-browse": [
		yes("zsh-integration.calls"),
		yes("bash-integration.calls"),
		yes("zsh-init.calls"),
		yes("bash-init.calls"),
		yes("fake.never"),
		exit("zsh-unset", 127),
		yes("zsh-unset.text"),
		exit("bash-unset", 127),
		yes("bash-unset.text"),
	],
	"wrapper-btop": [
		...groupCalls("btop"),
		exit("monitor", 0),
		yes("monitor.bundled"),
		exit("resources", 0),
		yes("resources.bundled"),
	],
	"wrapper-fastfetch": [
		...groupCalls("fastfetch"),
		exit("fetch", 0),
		yes("fetch.bundled"),
		exit("fast", 0),
		yes("fast.bundled"),
	],
	"wrapper-yengit": [
		...groupCalls("yengit"),
		exit("lazygit-route", 0),
		yes("lazygit-route.bundled"),
		exit("gitlazy-route", 0),
		yes("gitlazy-route.bundled"),
		exit("gityen-route", 0),
		yes("gityen-route.bundled"),
	],
	"init-wrapper-set": [
		yes("set.zsh-integration"),
		yes("set.bash-integration"),
		yes("set.zsh-init"),
		yes("set.bash-init"),
	],
	"btop-fastfetch-run": [
		exit("fastfetch", 0),
		yes("fastfetch.bundled"),
		exit("btop", 0),
		yes("btop.bundled"),
		yes("path-copy.never"),
	],
	"bios-logo": [
		exit("bios-plain", 0),
		yes("bios-plain.logo"),
		{ label: "bios-layout.forms", expect: "6" },
	],
	"bios-logo-passthrough": [{ label: "bios-pass.exact", expect: "26" }],
	"yengit-launch": [
		exit("yengit", 0),
		yes("yengit.bundled"),
		yes("yengit.path-unused"),
		exit("yengit-refused", 1),
		yes("yengit-refused.text"),
		exit("yengit-fallback", 0),
		yes("yengit-fallback.path"),
	],
	"browse-without-integration": [{ label: "browse.routes", expect: "3" }],
	"macos-floor": [exit("floor", 1), yes("floor.text")],
	"unknown-command": [exit("unknown", 1), yes("unknown.text")],
	"help-per-command": [
		exit("help-sessions", 0),
		yes("help-sessions.text"),
		exit("help-web", 0),
		yes("help-web.text"),
		yes("help-nope.text"),
	],
	"config-guidance": [
		{ label: "config.forms", expect: "6" },
		exit("config-bogus", 1),
		yes("config-bogus.text"),
	],
	"config-reset": [
		yes("reset-n.text"),
		yes("reset-n.kept"),
		yes("reset-y.removed"),
		yes("reset-y.defaults-kept"),
		yes("reset-y.reload-tried"),
		exit("reset-none", 0),
		yes("reset-none.text"),
	],
	"suggest-hidden-builtin": [
		{ label: "suggest-sess.out", expect: "sessions" },
		exit("suggest-sess", 0),
		{ label: "suggest-other.silent", expect: "4" },
		yes("help.no-suggest"),
	],
	"suggest-list-baseline": [yes("builtins.same")],
	"pane-cwd": [
		exit("pane-cwd", 0),
		yes("pane-cwd.report"),
		exit("pane-missing", 1),
		yes("pane-missing.text"),
	],
	"pane-clear-and-usage": [
		exit("pane-clear", 0),
		yes("pane-clear.report"),
		exit("pane-mixed", 2),
		yes("pane-mixed.text"),
		exit("pane-unknown", 2),
		yes("pane-unknown.text"),
		exit("pane-help", 0),
	],
	"help-and-usage": [
		exit("help-yen", 0),
		exit("help-help", 0),
		exit("help-long", 0),
		exit("help-short", 0),
		exit("help-commands", 0),
		yes("help.same"),
		yes("help.listed"),
	],
	"usage-report": [
		exit("usage", 0),
		yes("usage.text"),
		exit("usage-json", 0),
		yes("usage-json.same"),
		exit("usage-here", 0),
		yes("usage-here.text"),
		exit("usage-missing", 1),
		yes("usage-missing.text"),
		exit("usage-bad", 2),
	],
	"web-fail-closed": [
		{ label: "web-down.count", expect: "5" },
		exit("web-script", 1),
		{ label: "web-bad.count", expect: "6" },
		exit("web-help", 0),
		yes("web-help.text"),
		{ label: "web.posted", expect: "0" },
		{ label: "web.sentinel", expect: "1" },
	],
	"privacy-ssh-options": [
		exit("ssh-list", 0),
		yes("ssh-list.options"),
		{ label: "ssh-list.stdin", expect: "empty" },
		exit("ssh-attach", 0),
		yes("ssh-attach.options"),
		yes("ssh-attach.stdin"),
	],
	"privacy-remote-password": [
		exit("pw-list", 16),
		{ label: "pw-list.prompted", expect: "no" },
		{ label: "pw-list.read", expect: "none" },
		exit("pw-attach", 16),
		yes("pw-attach.prompted"),
		yes("pw-attach.read"),
		{ label: "pw.stored", expect: "no" },
	],
	"privacy-listing-digest": [
		exit("digest", 2),
		{ label: "digest.listed", expect: "MissingBuild" },
		{ label: "digest.ran", expect: "no" },
	],
	"session-dir-modes": [
		{ label: "dirmode.list", expect: "0700" },
		{ label: "dirmode.attach", expect: "0700" },
		{ label: "dirmode.kill", expect: "0700" },
	],
};

/** The privacy facts of the CLI run and the EPV row each one judges (`lib/guest-sessions-epv.ts`); every other CLI fact judges its ECA row. */
export const CLI_PRIVACY_ROWS: Record<string, string> = {
	"privacy-ssh-options": "EPV-ssh-options-fixed",
	"privacy-remote-password": "EPV-remote-no-password",
	"privacy-listing-digest": "EPV-listing-helper-digest",
};

/** The CLI facts whose EPV row also needs another run's record; that run's generator judges the row (`106-guest-session-dir.ts`). */
export const CLI_JOINT_ROWS: Record<string, string> = {
	"session-dir-modes": "EPV-session-dir-modes",
};
/**
 * The checks of the loopback script that each loopback fact reads, with the
 * value each must give; the exit codes are those of `_docs/01-architecture.md`
 * → Remote attach. `null` is the start time of the first listing, which must
 * not be empty.
 */
export const LOOPBACK_FACTS: Record<
	string,
	{ label: string; expect: string | null }[]
> = {
	"failure-classes": [
		{ label: "unknown host key under BatchMode", expect: "11" },
		{ label: "changed host key", expect: "15" },
		{ label: "no key signs in without a prompt", expect: "16" },
		{ label: "connection refused", expect: "10" },
		{ label: "YEN not installed on the peer", expect: "12" },
	],
	"user-config": [
		{ label: "RemoteCommand in the config", expect: "0" },
		{ label: "RequestTTY force in the config", expect: "0" },
		{ label: "a LocalForward that cannot bind", expect: "0" },
		{ label: "ProxyJump through a jump host", expect: "0" },
		{
			label: "control: the jump host is on the path (its key refused)",
			expect: "16",
		},
		{ label: "control: plain ssh with that LocalForward fails", expect: "255" },
	],
	"list-detached": [
		{ label: "list", expect: "0" },
		{ label: "session listed as detached", expect: "detached" },
	],
	reattach: [
		{ label: "reattach after the link is cut (kill)", expect: "0" },
		{ label: "reattach after the link is cut (stall)", expect: "0" },
		{ label: "list after reconnects", expect: "0" },
		{ label: "same session, same start time", expect: null },
	],
	"attach-never-creates": [
		{ label: "attach to a session the peer does not have", expect: "14" },
		{ label: "the attach created no socket on the peer", expect: "absent" },
	],
};

/** One clone per run, one guest at a time; the record is `rebuild/guest/sessions/<run>.json`. */
export const SESSION_RUNS: Record<string, SessionPlan> = {
	"se-contracts-release": contracts("release"),
	"se-contracts-candidate": contracts("candidate"),
	"se-contracts-control": contracts("release", true),
	"se-relaunch-release": relaunch("release", ["release"]),
	"se-relaunch-candidate": relaunch("candidate", ["candidate"]),
	"se-upgrade": relaunch("release", ["candidate", "release"]),
	"se-relaunch-control": relaunch("release", ["release"], true),
	"se-upgrade-killone": killone(),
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
	"se-ops-release": ops("release"),
	"se-ops-candidate": ops("candidate"),
	"se-ops-control": ops("release", true),
	"se-cli-loopback": loopback(),
	"se-cli-loopback-control": loopback(true),
	"se-reaper-restart": reaper(),
	"se-reaper-restart-control": reaper(true),
	"se-zmx-build": zmxBuild(),
	"se-zmx-build-control": zmxBuild(true),
	"se-cli-contracts": cliContracts(),
	"se-cli-contracts-control": cliContracts(true),
	"se-names-probe": namesProbe(),
	"se-rollback-names": rollback(),
	"se-rollback-names-control": rollback(true),
};

/**
 * Declared runs that have not run yet, each with the reason: `--check`
 * counts them and needs no record for them. Only a declared run with a reason
 * may be listed, and the list is empty when the slice that added the runs
 * closes.
 */
export const CODED =
	"coded and tested in the desk slice; waits for its first guest run";
/** The rollback runs tell the Configuration Errors window by the shape the probe must confirm. */
const NAMES_CODED = `${CODED}; it tells the Configuration Errors window by its level or its name, which se-names-probe must confirm`;
export const AWAITING: Record<string, string> = {
	"se-names-probe":
		"coded and tested in the desk slice; waits for its first guest run, whose readings show how a pane can tell the Configuration Errors window",
	"se-rollback-names": NAMES_CODED,
	"se-rollback-names-control": NAMES_CODED,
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
	["se-ops-release", "se-ops-candidate"],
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
	ops: [
		"own-session",
		"undo-keeps",
		"close-ends",
		"quit-ends",
		"fresh-shell",
		"owner-rewritten",
		"new-tab-ephemeral",
		...SURVIVE,
		"client",
		"reaper-off",
		"long-path-ephemeral",
	],
	loopback: [...Object.keys(LOOPBACK_FACTS), "stale-not-live", "stale-parity"],
	reaper: ["not-adopted", "long-quit", "restarted"],
	build: ["listed", "attached", "killed", "copy-kept", "unnamed-deleted"],
	cli: Object.keys(CLI_FACTS),
	names: [],
	rollback: ["no-config-errors"],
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
	ops: [
		["run", "own-session"],
		["u", "undo-keeps"],
		["k", "close-ends"],
		["q", "quit-ends"],
		["d", "fresh-shell"],
		["a", "owner-rewritten"],
		["n", "new-tab-ephemeral"],
		["p", "daemon"],
		["p", "shell"],
		["p", "trap"],
		["p", "counter"],
		["p", "client"],
		["o", "reaper-off"],
		["l", "long-path-ephemeral"],
	],
	// Fixed before the first run: the unknown host gets the trusted key, so it
	// signs in (0, not 11); the jump case goes through the jump host that
	// refuses the key (16, not 0); no session is started, so none is listed
	// and none can come back; the id the attach asks for has a live session,
	// so its socket exists; and the candidate's stale socket keeps its daemon,
	// so it lists live and its listing differs from 1.313's.
	loopback: [
		["run", "failure-classes"],
		["run", "user-config"],
		["run", "list-detached"],
		["run", "reattach"],
		["run", "attach-never-creates"],
		["run", "stale-not-live"],
		["run", "stale-parity"],
	],
	// Fixed before the first run: the quit lasts less than three intervals,
	// so observation goes on and the orphan ends sooner than a grace after
	// the relaunch's first sweep; and the other copy's orphan gets this
	// copy's owner record, so the first sweep reopens it.
	reaper: [
		["o", "restarted"],
		["run", "long-quit"],
		["x", "not-adopted"],
	],
	// Fixed before the first run: the copy `a` records is removed, so the
	// listing cannot reach it and the attach and the kill run the bundled zmx;
	// and the planted copy is named by `k`'s record, so the reaper keeps it.
	build: [
		["a", "listed"],
		["a", "attached"],
		["a", "killed"],
		["run", "copy-kept"],
		["run", "unnamed-deleted"],
	],
	// Fixed before the first run: `init bash` is asked where `init zsh` is,
	// and the other way round, `init zsh` for fish and `init bash` for tcsh;
	// the shells source neither the integration nor the `yen init` output, so
	// the fake on PATH answers; the wrapper sets are compared with each other's
	// list, and the yengit aliases ask `yen help`; `YEN_LIB` names a copy of the CLI whose `bin`
	// holds stand-ins; the macOS stand-in prints 27.0; `yen bios` gets a logo
	// source of the user's, then `--pipe` alone, and the passthrough cases a
	// flag that is not a logo source; the bundled lazygit stays for the refused
	// and fallback cases; `browse` runs from that copy, which has no launcher;
	// `yen help` is asked for the unknown command and `yen help nope` for each
	// command's help; each config form gets an unknown word and the unknown
	// word none; the reset answers `y` before `n`; `frobnicate` is suggested for `sess`; the
	// baseline loses its last builtin; the report and the missing-directory
	// check swap their directories; `yen pane --help` replaces both usage
	// errors; each help form gets `frobnicate`; the usage report the first
	// three usage checks name does not exist; the listener's sentinel is
	// posted under the web command's own name; the ssh stand-in records the
	// argv without ForwardAgent=no; the password-only peer accepts the key
	// instead; and the named zmx copy keeps the bytes its name was taken from.
	cli: Object.keys(CLI_FACTS).map((f) => ["run", f] as [string, string]),
	// The probe judges no fact.
	names: [],
	// Fixed before the first run: the bad config line before the rollback's
	// launch, so the Configuration Errors window shows.
	rollback: [["run", "no-config-errors"]],
};

/** Why a fact of a run may fail, or a result may differ between the apps; each one must be used. */
export interface Cause {
	id: string;
	text: string;
	/** Each failing result it explains: the run, `<session or run>.<stage>.<fact>` and what was observed. */
	fails: {
		run: string;
		fact: string;
		observed: string;
	}[];
	/** Each difference it explains: the candidate run of the pair, the trait and both apps' values. */
	differs: {
		run: string;
		trait: string;
		release: string;
		candidate: string;
	}[];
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
];
