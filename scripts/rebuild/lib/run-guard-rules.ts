// One entry per run-guard rule (`_docs/16-rebuild.md` → Run guards): the
// mistake it catches, the test in `tests/207-rebuild-run-guards.test.ts` that
// makes that mistake and sees the guard fail for that reason, and the
// harness rule of the isolation record it implements.
// `16-run-guard-rows.ts` turns these into the `RGD` rows.

export const GUARDS = [
	"target",
	"script",
	"write",
	"leftover",
	"plan",
	"entry",
] as const;
export type Guard = (typeof GUARDS)[number];

export interface GuardRule {
	key: string;
	guard: Guard;
	rule: string;
	mistake: string;
	/** The exact name of the test in tests/207 that is this rule's negative control. */
	test: string;
	iso_rule: string | null;
}

const TARGET = "ISO-rule.target-bundle-pid";
const PROCS = "ISO-rule.processes-sockets";
const PTY = "ISO-rule.single-pty-writer";
const PROVIDER = "ISO-rule.no-real-provider-logs";
const ENV = "ISO-rule.clean-launch-environment";

export const RULES: GuardRule[] = [
	{
		key: "target.installed-app",
		guard: "target",
		rule: "Refuse a step aimed at /Applications/YEN.app or ~/Applications/YEN.app before looking at any process.",
		mistake: "Automation aimed at the operator's installed app.",
		test: "refuses the installed app before it looks at a process",
		iso_rule: TARGET,
	},
	{
		key: "target.release-identifier",
		guard: "target",
		rule: "On a shared Mac, refuse a bundle whose identifier is the release identifier com.yenchat.yen.",
		mistake:
			"A copy that shares the installed app's identifier, preferences and Apple Event address.",
		test: "refuses the release identifier on a shared Mac and accepts it on a guest",
		iso_rule: TARGET,
	},
	{
		key: "target.decoy-bundle",
		guard: "target",
		rule: "Refuse a pid whose running image is not the main executable of the intended bundle.",
		mistake: "A step aimed at a decoy bundle's process.",
		test: "refuses the pid of a decoy bundle with another identifier",
		iso_rule: TARGET,
	},
	{
		key: "target.other-process",
		guard: "target",
		rule: "Refuse a pid that belongs to a process outside the intended bundle.",
		mistake: "A pid that the harness did not launch.",
		test: "refuses a pid that belongs to another process",
		iso_rule: TARGET,
	},
	{
		key: "target.executable-changed",
		guard: "target",
		rule: "Refuse a recorded pid that now runs another executable.",
		mistake: "A pid that exec'd another program after it was recorded.",
		test: "refuses a pid whose executable changed since it was recorded",
		iso_rule: TARGET,
	},
	{
		key: "target.start-changed",
		guard: "target",
		rule: "Refuse a recorded pid whose start time differs from the recorded one.",
		mistake: "A pid reused by another process after the recorded one ended.",
		test: "refuses a recorded pid whose start time differs",
		iso_rule: TARGET,
	},
	{
		key: "target.resigned",
		guard: "target",
		rule: "Refuse a recorded target whose code-signing identifier or executable file changed.",
		mistake: "A bundle replaced or re-signed in the middle of a run.",
		test: "refuses a bundle re-signed with another identifier",
		iso_rule: TARGET,
	},
	{
		key: "target.not-running",
		guard: "target",
		rule: "Refuse a pid that is not running.",
		mistake:
			"A step sent after the target ended, which a name lookup would send to another instance.",
		test: "refuses a pid that is not running",
		iso_rule: TARGET,
	},
	{
		key: "script.builder",
		guard: "script",
		rule: "Build System Events text that names (first process whose unix id is <pid>) in every expression, and app commands only to the guarded bundle path.",
		mistake: "A hand-written script that drops the pid from one expression.",
		test: "every built script names the pid in each expression and passes the lint",
		iso_rule: TARGET,
	},
	{
		key: "script.process-by-name",
		guard: "script",
		rule: "Refuse a process addressed by name or by any filter other than its unix id.",
		mistake: 'process "yen", which reaches the installed app.',
		test: "refuses a process addressed by name or by another filter",
		iso_rule: TARGET,
	},
	{
		key: "script.application-by-name",
		guard: "script",
		rule: 'Refuse tell application "YEN" or any application name other than System Events.',
		mistake: "An Apple Event routed by application name.",
		test: "refuses an application addressed by name",
		iso_rule: TARGET,
	},
	{
		key: "script.application-id",
		guard: "script",
		rule: "Refuse application id.",
		mistake:
			"tell application id, which reaches another session's copy with the same identifier.",
		test: "refuses an application addressed by bundle identifier",
		iso_rule: TARGET,
	},
	{
		key: "script.stored-reference",
		guard: "script",
		rule: "Refuse a process reference stored in a variable with set, copy or a reference to.",
		mistake: "A saved reference that resolves again by the process name.",
		test: "refuses a process reference stored in a variable",
		iso_rule: TARGET,
	},
	{
		key: "script.tell-block",
		guard: "script",
		rule: "Refuse a tell block whose target is the process reference.",
		mistake: "A block whose later expressions do not name the pid themselves.",
		test: "refuses a tell block on the process reference",
		iso_rule: TARGET,
	},
	{
		key: "script.other-pid",
		guard: "script",
		rule: "Refuse a unix id other than the target pid.",
		mistake: "A script built for another run's pid.",
		test: "refuses a script that names another pid",
		iso_rule: TARGET,
	},
	{
		key: "script.other-path",
		guard: "script",
		rule: "Refuse an application path other than the guarded bundle.",
		mistake: "A quit or new window sent to another copy's path.",
		test: "refuses an application path other than the guarded bundle",
		iso_rule: TARGET,
	},
	{
		key: "script.jxa",
		guard: "script",
		rule: "Refuse a JavaScript for Automation Application() call whose argument is not the target pid.",
		mistake:
			"Application('YEN') or Application('com.yenchat.yenverify') in a JXA step.",
		test: "refuses a JXA application addressed by name or identifier",
		iso_rule: TARGET,
	},
	{
		key: "script.global-key",
		guard: "script",
		rule: "Refuse keystroke, key code, key down and key up, which System Events sends to the frontmost app.",
		mistake: "A keystroke that lands in the operator's frontmost window.",
		test: "refuses keystrokes and key codes sent to the frontmost app",
		iso_rule: TARGET,
	},
	{
		key: "script.click-at",
		guard: "script",
		rule: "Refuse click at, which clicks screen coordinates whatever window is there.",
		mistake: "A click at coordinates that lands on the operator's window.",
		test: "refuses a click at screen coordinates",
		iso_rule: TARGET,
	},
	{
		key: "script.escape",
		guard: "script",
		rule: "Refuse do shell script, run script, load script, open location and raw Apple Event codes.",
		mistake:
			"A step that leaves the target through a shell, another script, a URL or a raw event.",
		test: "refuses shell, script, URL and raw event escapes",
		iso_rule: TARGET,
	},
	{
		key: "script.launch",
		guard: "script",
		rule: "Refuse launch, which can start an app the harness did not record.",
		mistake: "A step that starts a second copy or the installed app.",
		test: "refuses launch",
		iso_rule: TARGET,
	},
	{
		key: "script.application-expression",
		guard: "script",
		rule: "Allow application only before the literal System Events or the guarded bundle path, and refuse a variable or an expression.",
		mistake:
			"tell application n, or tell application (path to frontmost application as text).",
		test: "refuses an application named by a variable or an expression",
		iso_rule: TARGET,
	},
	{
		key: "script.current-application",
		guard: "script",
		rule: "Refuse current application and me.",
		mistake: "A step that addresses the script runner or whatever app runs it.",
		test: "refuses current application and me",
		iso_rule: TARGET,
	},
	{
		key: "script.path-running",
		guard: "script",
		rule: "Require a tell of the guarded bundle path to read tell application <path> to if it is running then <command>.",
		mistake: "A path tell that starts the copy again after it quit.",
		test: "refuses a path tell that does not check that the copy is running",
		iso_rule: TARGET,
	},
	{
		key: "script.jxa-escape",
		guard: "script",
		rule: "In JXA, require every Application token to be exactly Application(<target pid>), and refuse currentApplication, doShellScript, ObjC, eval and Function.",
		mistake: "const A = Application; A('YEN').quit().",
		test: "refuses a JXA Application alias, currentApplication, doShellScript and ObjC",
		iso_rule: TARGET,
	},
	{
		key: "write.control-fixture",
		guard: "write",
		rule: "Fail the run when the untouched control copy of the fixture home changed, and name the path.",
		mistake: "A run that writes a fixture other than its own.",
		test: "one byte written to the control fixture fails and names the file",
		iso_rule: "ISO-rule.control-fixture",
	},
	{
		key: "write.canary",
		guard: "write",
		rule: "Fail the run when a canary folder outside the fixture changed, and name the path.",
		mistake:
			"A run that writes the fixture's parent folder or the per-user temporary folder.",
		test: "one byte written to a canary fails and names the canary",
		iso_rule: "ISO-rule.operator-state-hash",
	},
	{
		key: "write.operator-root",
		guard: "write",
		rule: "On a shared Mac, fail the run when any operator root of the isolation record changed, and name the path.",
		mistake:
			"A run that writes the operator's config, Application Support, preferences, sessions or shell startup.",
		test: "a file added under a hashed operator root fails and names the file",
		iso_rule: "ISO-rule.operator-state-hash",
	},
	{
		key: "write.canary-classes",
		guard: "write",
		rule: "Place canaries only in location classes the isolation record names, and fail when the record drops one.",
		mistake: "A canary list that drifts from the isolation record.",
		test: "the canary classes come from the isolation record and a dropped class fails",
		iso_rule: "ISO-rule.operator-state-hash",
	},
	{
		key: "write.quiet-window",
		guard: "write",
		rule: "Refuse to start when an operator root changes during the quiet window before the run.",
		mistake:
			"A run started while the live app writes its own state, whose difference would then be unattributable.",
		test: "a change during the quiet window refuses the run",
		iso_rule: "ISO-rule.operator-state-hash",
	},
	{
		key: "write.class-paths-record",
		guard: "write",
		rule: "Take the class paths outside the home from the isolation record, and fail when the record names none for a class.",
		mistake: "A class path list that drifts from the isolation record.",
		test: "the class paths come from the isolation record and a record without one fails",
		iso_rule: "ISO-rule.operator-state-hash",
	},
	{
		key: "write.class-socket",
		guard: "write",
		rule: "List the fixed LSP socket folder by name, type and size, and fail on a new or changed entry.",
		mistake:
			"A run that leaves a language-server socket in the operator's fixed /tmp folder.",
		test: "a stray socket in a fixed path the record names fails",
		iso_rule: PROCS,
	},
	{
		key: "write.class-image",
		guard: "write",
		rule: "List the clipboard-image folder of the per-user temporary folder by name, type and size, and fail on a new or changed entry.",
		mistake:
			"A run that pastes an image into the operator's clipboard-image folder.",
		test: "a stray image in the clipboard-image folder fails",
		iso_rule: "ISO-rule.operator-state-hash",
	},
	{
		key: "write.own-control",
		guard: "write",
		rule: "Remove or write a control copy only when its name ends in -control-<session token>.",
		mistake:
			"A forged or stale state file that points cleanup at an operator folder.",
		test: "removing refuses a folder that is not the guard's own control copy",
		iso_rule: "ISO-rule.operator-state-hash",
	},
	{
		key: "write.own-symlink",
		guard: "write",
		rule: "Refuse to remove or write a watched path that is a symlink.",
		mistake: "A control path that links to a folder outside the guard's own.",
		test: "removing refuses a symlink to a foreign folder",
		iso_rule: "ISO-rule.operator-state-hash",
	},
	{
		key: "write.own-canary",
		guard: "write",
		rule: "Remove a canary folder only when it is yen-run-guard-canary-<session token> and its canary file holds that token.",
		mistake: "A canary of another session removed by this one.",
		test: "removing refuses a canary with another session's token",
		iso_rule: "ISO-rule.operator-state-hash",
	},
	{
		key: "leftover.bundle-process",
		guard: "leftover",
		rule: "Fail when a process runs an executable inside the bundle under test or the fixture, descends from the harness, or is a recorded pid still running.",
		mistake: "An app copy or helper left running after the run.",
		test: "a stub left running fails by its executable, its parent and its recorded pid",
		iso_rule: PROCS,
	},
	{
		key: "leftover.socket-left",
		guard: "leftover",
		rule: "Fail when a socket file remains under the fixture.",
		mistake: "A session socket left behind by a killed daemon.",
		test: "a socket file left behind fails and names it",
		iso_rule: PROCS,
	},
	{
		key: "leftover.socket-held",
		guard: "leftover",
		rule: "Fail when a live process still holds a socket under the fixture, and name the process.",
		mistake: "A session daemon still listening after the run.",
		test: "a socket a live process holds fails and names the process",
		iso_rule: PROCS,
	},
	{
		key: "leftover.daemon-token",
		guard: "leftover",
		rule: "Fail when a process carries the run's token, even after it was reparented away from the harness.",
		mistake: "A session daemon that double-forked and outlives the run.",
		test: "a reparented daemon stand-in that carries the run token fails",
		iso_rule: PROCS,
	},
	{
		key: "leftover.daemon-cwd",
		guard: "leftover",
		rule: "Fail when a process works inside the fixture, which catches platform binaries whose environment ps does not show.",
		mistake:
			"A shell or sleep left running in the fixture after its parent exited.",
		test: "a reparented platform binary working in the fixture fails",
		iso_rule: PROCS,
	},
	{
		key: "leftover.lock-held",
		guard: "leftover",
		rule: "Fail when a live process holds a lock file under the fixture.",
		mistake: "A state lock still held after the run.",
		test: "a held lock file fails and an unheld one does not",
		iso_rule: PROCS,
	},
	{
		key: "plan.shared-pty",
		guard: "plan",
		rule: "Refuse a plan in which two backends write one PTY.",
		mistake: "Both backends attached as writers to one PTY.",
		test: "two backends writing one PTY are refused",
		iso_rule: PTY,
	},
	{
		key: "plan.shared-socket",
		guard: "plan",
		rule: "Refuse a plan in which two backends write one session socket.",
		mistake: "Both backends attached to one session daemon.",
		test: "two backends writing one session socket are refused",
		iso_rule: PTY,
	},
	{
		key: "plan.shared-session-dir",
		guard: "plan",
		rule: "Refuse a plan in which two backends write one session folder, nested folders, or one fixture home.",
		mistake:
			"Shared session state, so one backend's sessions appear in the other's comparison.",
		test: "two backends writing one or nested session folders are refused",
		iso_rule: PTY,
	},
	{
		key: "plan.fixture-symlink",
		guard: "plan",
		rule: "Refuse a fixture path that resolves outside its fixture home after symlinks.",
		mistake: "A symlink inside the fixture that points at another folder.",
		test: "a fixture path that leaves its root through a symlink is refused",
		iso_rule: ENV,
	},
	{
		key: "plan.provider-operator-home",
		guard: "plan",
		rule: "Refuse a provider log path that resolves into the operator's home.",
		mistake: "A comparison that reads the operator's real provider logs.",
		test: "a provider log in the operator's home is refused",
		iso_rule: PROVIDER,
	},
	{
		key: "plan.token-reader-symlink",
		guard: "plan",
		rule: "Refuse a token-reader path inside the fixture that resolves into the operator's home through a symlink.",
		mistake: "A fixture folder linked to the operator's tool records.",
		test: "a token reader linked into the operator's home is refused",
		iso_rule: PROVIDER,
	},
	{
		key: "plan.config-include",
		guard: "plan",
		rule: "Refuse a fixture config that loads, directly or through another include, a config-file that resolves outside the fixture home.",
		mistake:
			"A run whose config reads a file another account or the operator can write.",
		test: "a fixture config that includes a file outside the fixture home is refused",
		iso_rule: "ISO-config.includes",
	},
	{
		key: "plan.update-feed",
		guard: "plan",
		rule: "Refuse a fixture config whose last auto-update line is not off, or that misses another key the isolation record requires.",
		mistake: "A run that can fetch the real update feed.",
		test: "a fixture config that does not turn the update feed off is refused",
		iso_rule: "ISO-class.update-feed",
	},
	{
		key: "plan.env-missing",
		guard: "plan",
		rule: "On a shared Mac, refuse an environment that misses a variable of the shared-Mac list.",
		mistake:
			"A launch that falls back to the operator's home for one state class.",
		test: "an environment missing a shared-Mac variable is refused",
		iso_rule: ENV,
	},
	{
		key: "plan.env-outside",
		guard: "plan",
		rule: "On a shared Mac, refuse a shared-Mac variable that points outside the fixture home.",
		mistake: "A redirect aimed at a real home.",
		test: "a shared-Mac variable outside the fixture home is refused",
		iso_rule: ENV,
	},
	{
		key: "entry.cli",
		guard: "entry",
		rule: "check-plan, before and after each print a RAN|run-guard receipt with counts, or FAIL lines with the failing path and exit 1.",
		mistake: "A guard step that cannot run but reads as a pass.",
		test: "the CLI prints receipts, and after fails on a mutated canary and names it",
		iso_rule: null,
	},
	{
		key: "entry.capture-routed",
		guard: "entry",
		rule: "04-capture-runtime.ts cannot launch without the session before returns, sends no Apple Event, asks the copy nothing and signals nothing without the target guard, and writes every problem the after guard finds into its capture and fails.",
		mistake: "A capture that skips a guard.",
		test: "04-capture-runtime.ts cannot launch without before or report without after",
		iso_rule: null,
	},
	{
		key: "entry.runtime-routed",
		guard: "entry",
		rule: "83-app-runtime.ts takes a guard session before each launch, records the copy, passes the target guard before its keys, quit and signal, and fails a run the after guard fails before the run file is written.",
		mistake: "A runtime run that keys, quits or records without a guard.",
		test: "83-app-runtime.ts cannot launch, key, quit or record without the guards",
		iso_rule: null,
	},
	{
		key: "entry.runtime-key-script",
		guard: "entry",
		rule: "83-app-runtime.ts sends keys only through a path tell that passed the lint, and every run guard problem fails the run.",
		mistake:
			"A key sender that builds its own script text, or a guard problem dropped by the runtime run.",
		test: "the key sender's script is the guarded path tell, and a run guard problem fails the run",
		iso_rule: "ISO-rule.target-bundle-pid",
	},
];
