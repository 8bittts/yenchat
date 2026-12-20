// Upgrade acceptance in a disposable clone of the guest baseline
// (`_docs/16-rebuild.md` → Upgrade runs in the guest).
//
// A sessions run (`up-u1`, and `up-u4` with three faults) places the current
// fixture home, installs the pinned 1.313 release, keeps one persistent pane,
// runs 1.313, ends it with a quit it handles, puts the signed candidate in
// place over /Applications/YEN.app with `ditto`, launches it by path, types
// into the kept 1.313 shell, quits it, and puts 1.313 back for the downgrade.
// A floor run (`up-u2a` with 1.313, `up-u2b` with the candidate instead)
// places the older-forms home and launches the app twice with a Dock tile
// read between, then once with `YEN_CONFIG_PATH`. Each run writes
// `rebuild/guest/upgrade/<run>.json` with the facts of each snapshot and the
// transition method in `transition.method`.
//
// Usage:
//   bun scripts/rebuild/103-guest-upgrade.ts --run <up-u1|up-u4|up-u2a|up-u2b>
//     --ssh <target> --work <scratch dir> --forbid <user>,<host> --tar <candidate tar> [--baseline yen-ref-base]
//   bun scripts/rebuild/103-guest-upgrade.ts [--check] [--forbid <user>,<host>]
//
// The offline mode judges every acceptance row from the committed records and
// prints the group table, each failure, each control's result and the size of
// the display checklist (`lib/guest-upgrade-judge.ts`); it writes no row. With
// `--checklist` it also writes `rebuild/upgrade/display-checklist.md`.

import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { canonicalJson, machinePrivacyContext } from "../lib/rebuild-data";
import { forbidFromArgs, privateTokenFindings } from "./17-guest-evaluation";
import { DEFAULT_BASELINE } from "./19-guest-baseline";
import {
	type Context,
	cloneName,
	executeIn,
	install,
	parseParams,
	preflight,
	push,
	pushFixture,
	type Step,
	step,
} from "./28-guest-run";
import { waitIdle } from "./39-guest-survival";
import { readRows } from "./60-persisted-state";
import { blockSwift, FIXTURE_RECORD } from "./62-fixture-home";
import { ACCEPTANCE_ROWS } from "./63-upgrade-acceptance";
import { writeChecked } from "./lib/checked-write";
import { builtFromTar, checkBuiltInstall } from "./lib/guest-built";
import { LIMACTL, requireSafe, sshBytes } from "./lib/guest-remote";
import {
	captureScript,
	identifyScript,
	sessionsScript,
	toolsScript,
} from "./lib/guest-run";
import {
	type AppKind,
	CLIENT_WAIT_SECONDS,
	DWELL_SECONDS,
	dwellScript,
	endAppScript,
	endDaemonScript,
	launchAppScript,
	READY_WAIT_SECONDS,
	readyScript,
	replaceScript,
	type Sample,
	sampleOf,
	sampleScript,
	stageCandidateScript,
	stageReleaseScript,
	survivalRcFragment,
	survivalToolsScript,
	trapOf,
	trapScript,
	waitClientScript,
} from "./lib/guest-survival";
import {
	expectedExe,
	type Pins,
	pinsOfBuild,
	readPins,
} from "./lib/guest-survival-check";
import {
	ALT_TERM,
	browseScript,
	CLI_LIB,
	cliPinsScript,
	collectUpgradeScript,
	controlAppQuitScript,
	controlAppScript,
	controlStartScript,
	controlWaitScript,
	dockReadScript,
	faultScript,
	iconScript,
	keptCliScript,
	launchWithConfigScript,
	liveScript,
	markLine,
	prefKeysScript,
	promptWaitScript,
	quitAppScript,
	sendScript,
	showConfigScript,
	TRANSITION_METHOD,
	UPGRADE_FAULTS,
	type UpgradeFault,
	upHomeScript,
} from "./lib/guest-upgrade";
import { checklistText } from "./lib/guest-upgrade-checklist";
import {
	childNames,
	configKeysOf,
	domainChanges,
	homeMediaOf,
	homeTree,
	keptEntries,
	markersWith,
	prefFacts,
	prefKeys,
	showConfigValues,
} from "./lib/guest-upgrade-facts";
import {
	type Coverage,
	controlResults,
	DISPLAY_OWED,
	groupOf,
	judgeRow,
	RENAMED_KEYS,
	type Row,
	UPGRADE_DIR,
	UPGRADE_KIND,
	type UpgradeRecord,
	type Verdict,
} from "./lib/guest-upgrade-judge";
import { argValue, checkWorkDir, REPO_ROOT } from "./lib/host";
import { buildFixture, type HomeVariant } from "./lib/upgrade-fixture";

export interface UpgradePlan {
	home: HomeVariant;
	sessions: boolean;
	start: AppKind;
	faults: UpgradeFault[];
	downgrade: boolean;
	configPath: boolean;
	browse: boolean;
	/** A control clone: the same home and timeline with no YEN installed or launched. */
	control?: boolean;
	/** In a control clone, a system app launched where the main run launches YEN. */
	controlApp?: string;
}

const U1_PLAN: UpgradePlan = {
	home: "current",
	sessions: true,
	start: "release",
	faults: [],
	downgrade: true,
	configPath: false,
	browse: true,
};

/** The main sessions run the offline judge reads; up-u1 is kept as evidence outside the repository. */
export const MAIN_RUN = "up-u1b";
/** The fault run whose controls the offline judge checks; up-u4 stays as evidence. */
export const CONTROL_RUN = "up-u4b";
/** The no-YEN control clones the named macOS causes rest on. */
export const NO_YEN_RUNS = ["up-c0", "up-c1"];
/** Where up-u1b launched YEN, quit it and read the home, in seconds after its first launch; the TextEdit control repeats it. */
export const CONTROL_APP_TIMELINE = [
	{ launch: 0, quit: 61, label: "s1", read: 65 },
	{ launch: 72, quit: 124, label: "s2", read: 129 },
	{ launch: 137, quit: 183, label: "s3", read: 188 },
];
/** When the control clone reads the home, in seconds after its start: where up-u1 took s1, s2 and s3 after its first launch. */
export const CONTROL_POINTS: Record<string, number> = {
	s1: 66,
	s2: 183,
	s3: 243,
};

export const UPGRADE_RUNS: Record<string, UpgradePlan> = {
	"up-u1": { ...U1_PLAN },
	"up-u1b": { ...U1_PLAN },
	"up-u4b": {
		home: "current",
		sessions: true,
		start: "release",
		faults: [...UPGRADE_FAULTS],
		downgrade: true,
		configPath: false,
		browse: false,
	},
	"up-c1": {
		home: "current",
		sessions: false,
		start: "release",
		faults: [],
		downgrade: false,
		configPath: false,
		browse: false,
		control: true,
		controlApp: "TextEdit",
	},
	"up-c0": {
		home: "current",
		sessions: false,
		start: "release",
		faults: [],
		downgrade: false,
		configPath: false,
		browse: false,
		control: true,
	},
	"up-u4": {
		home: "current",
		sessions: true,
		start: "release",
		faults: [...UPGRADE_FAULTS],
		downgrade: true,
		configPath: false,
		browse: false,
	},
	"up-u2a": {
		home: "older-forms",
		sessions: false,
		start: "release",
		faults: [],
		downgrade: false,
		configPath: true,
		browse: false,
	},
	"up-u2b": {
		home: "older-forms",
		sessions: false,
		start: "candidate",
		faults: [],
		downgrade: false,
		configPath: true,
		browse: false,
	},
};

/** The config line every run adds: a built-in custom icon, so the icon rows have one to apply. */
export const OVERLAY = ["macos-icon = blueprint"];
export const CHECKLIST = "rebuild/upgrade/display-checklist.md";

const SESSION_LABELS: Record<string, string> = {
	s0: "fixture placed, before the first launch",
	s1: "1.313 ran and quit",
	s2: "the candidate ran over it and quit",
	s3: "1.313 ran again over the candidate and quit",
};
const FLOOR_LABELS: Record<string, string> = {
	f0: "fixture placed, before the first launch",
	f1: "the first launch quit",
	f2: "after the Dock tile plug-in read",
	f3: "the second launch quit",
	f4: "the launch with YEN_CONFIG_PATH quit",
};

class Run {
	readonly kv: Record<string, Map<string, string>> = {};
	constructor(private readonly ctx: Context) {}
	g(name: string, script: string, timeout = 900): Map<string, string> {
		const out = step(
			this.ctx.steps,
			this.ctx.target,
			this.ctx.clone,
			name,
			script,
			timeout,
		);
		this.kv[name] = out;
		return out;
	}
	sample(label: string, shellPid: number, daemonPid = 0): Sample {
		return sampleOf(
			this.g(`sv-sample-${label}`, sampleScript(label, daemonPid)),
			label,
			shellPid,
		);
	}
	snapshot(label: string, showConfig: boolean): void {
		this.g(`capture-${label}`, captureScript(label));
		this.g(`up-prefs-${label}`, prefKeysScript(label));
		this.g(`up-icon-${label}`, iconScript(label));
		if (showConfig) this.g(`up-show-config-${label}`, showConfigScript(label));
	}
}

interface Staged {
	release: Map<string, string>;
	candidate: Map<string, string>;
}

function stage(
	run: Run,
	ctx: Context,
	built: ReturnType<typeof builtFromTar>,
	pins: Pins,
): Staged {
	install(ctx);
	const release = run.g("sv-stage-release", stageReleaseScript());
	if (release.get("executable_sha256") !== pins.release.executable_sha256)
		throw new Error("the installed release is not the pinned executable");
	push(ctx.target, ctx.clone, built.archive, "app.tgz");
	const candidate = run.g(
		"sv-stage-candidate",
		stageCandidateScript(built.record.archive_sha256),
	);
	checkBuiltInstall(candidate, built.record);
	if (candidate.get("executable_sha256") !== pins.candidate.executable_sha256)
		throw new Error("the staged candidate is not the pinned executable");
	run.g("up-cli-pins", cliPinsScript());
	return { release, candidate };
}

function replace(run: Run, kind: AppKind, pins: Pins): void {
	const r = run.g(`sv-replace-${kind}`, replaceScript(kind));
	if (
		r.get("installed_exe_sha256") !== expectedExe(pins, kind) ||
		r.get("codesign") !== "verified"
	)
		throw new Error(`the replaced bundle is not the ${kind}`);
}

function setPid(kv: Map<string, string>): { pid: number; digest: string } {
	const pid = Number(kv.get("set_pid"));
	if (!Number.isInteger(pid) || pid < 1 || kv.get("set_session") !== "present")
		throw new Error("the kept pane wrote no session set line");
	return { pid, digest: kv.get("set_digest") ?? "" };
}

function applyFaults(run: Run, faults: UpgradeFault[], before: Sample): void {
	for (const fault of faults) {
		if (fault !== "daemon-kill") {
			run.g(`up-fault-${fault}`, faultScript(fault));
			continue;
		}
		if (before.daemon.pid === null || before.daemon.start === null)
			throw new Error("no daemon to end");
		run.g(
			"sv-end-daemon",
			endDaemonScript(before.daemon.pid, before.daemon.start),
		);
	}
}

/** The candidate part of a sessions run: launch, type into the kept shell, read, quit. */
function candidatePart(
	run: Run,
	kept: number,
	before: Sample,
	plan: UpgradePlan,
) {
	const daemon = before.daemon.pid ?? 0;
	const prelaunch = run.sample("prelaunch", kept, daemon);
	run.g("sv-launch-2", launchAppScript(2), 120);
	const wait = run.g(
		"sv-wait-candidate",
		waitClientScript("candidate"),
		CLIENT_WAIT_SECONDS + 120,
	);
	const after = run.sample("after", kept, daemon);
	const trapAfter = trapOf(
		run.g("sv-trap-after", trapScript("after", before.shell.start ?? 0)),
	);
	run.g("up-send-mark2", sendScript("mark2", markLine(2)));
	run.g("up-kept-cli", keptCliScript(), 300);
	run.g("up-live-l2", liveScript("l2"));
	run.g("up-icon-c1", iconScript("c1"));
	run.g("sv-dwell-candidate", dwellScript("candidate"), DWELL_SECONDS + 60);
	if (after.app.start !== null)
		run.g(
			"sv-end-candidate",
			endAppScript("quit", after.app.start, "candidate"),
			200,
		);
	const gone = run.sample("candidate-gone", kept, daemon);
	run.snapshot("s2", true);
	return {
		prelaunch,
		after,
		trapAfter,
		clientAfter: wait.get("client_found") === "yes",
		gone,
		plan,
	};
}

function downgradePart(run: Run, kept: number, before: Sample, pins: Pins) {
	replace(run, "release", pins);
	run.g("sv-launch-3", launchAppScript(3), 120);
	const wait = run.g(
		"sv-wait-down",
		waitClientScript("down"),
		CLIENT_WAIT_SECONDS + 120,
	);
	run.g("sv-dwell-down", dwellScript("down"), DWELL_SECONDS + 60);
	const down = run.sample("down", kept, before.daemon.pid ?? 0);
	run.g("up-icon-r2", iconScript("r2"));
	run.g("up-live-l3", liveScript("l3"));
	if (down.app.alive && down.app.start !== null)
		run.g("sv-end-down", endAppScript("quit", down.app.start, "down"), 200);
	run.snapshot("s3", true);
	return { down, clientDown: wait.get("client_found") === "yes" };
}

function sessionsFlow(
	run: Run,
	ctx: Context,
	plan: UpgradePlan,
	built: ReturnType<typeof builtFromTar>,
	pins: Pins,
) {
	run.g("up-home", upHomeScript(survivalRcFragment(), false));
	stage(run, ctx, built, pins);
	run.g("sessions", sessionsScript(true));
	run.snapshot("s0", false);
	run.g("sv-launch-1", launchAppScript(1), 120);
	const set = setPid(run.g("sv-ready", readyScript(), READY_WAIT_SECONDS + 60));
	run.g("up-send-mark1", sendScript("mark1", markLine(1)));
	if (plan.browse) run.g("up-browse", browseScript(), 120);
	run.g("sv-dwell-release", dwellScript("release"), DWELL_SECONDS + 60);
	const before = run.sample("before", set.pid);
	const trapBefore = trapOf(
		run.g("sv-trap-before", trapScript("before", before.shell.start ?? 0)),
	);
	run.g("up-live-l1", liveScript("l1"));
	run.g("up-icon-r1", iconScript("r1"));
	if (before.app.start === null) throw new Error("no 1.313 app start");
	run.g(
		"sv-end-release",
		endAppScript("quit", before.app.start, "release"),
		200,
	);
	run.snapshot("s1", true);
	applyFaults(run, plan.faults, before);
	replace(run, "candidate", pins);
	const cand = candidatePart(run, set.pid, before, plan);
	const down = plan.downgrade
		? downgradePart(run, set.pid, before, pins)
		: null;
	return {
		set,
		before,
		trapBefore,
		cand,
		down,
		labels: ["s0", "s1", "s2", ...(down ? ["s3"] : [])],
	};
}

function floorLaunch(
	run: Run,
	index: number,
	prompts: number,
	withConfig: boolean,
): number {
	run.g(
		`sv-launch-${index}`,
		withConfig ? launchWithConfigScript(index) : launchAppScript(index),
		120,
	);
	const p = run.g(
		`up-prompt-launch${index}`,
		promptWaitScript(`launch${index}`, prompts + 1),
		180,
	);
	run.g(
		`sv-dwell-launch${index}`,
		dwellScript(`launch${index}`),
		DWELL_SECONDS + 60,
	);
	run.g(`up-quit-launch${index}`, quitAppScript(`launch${index}`), 200);
	return Number(p.get("prompt_lines") ?? prompts);
}

function floorFlow(
	run: Run,
	ctx: Context,
	plan: UpgradePlan,
	built: ReturnType<typeof builtFromTar>,
	pins: Pins,
) {
	run.g("up-home", upHomeScript("", true));
	stage(run, ctx, built, pins);
	if (plan.start === "candidate") replace(run, "candidate", pins);
	run.g("sessions", sessionsScript(false));
	run.snapshot("f0", false);
	let prompts = floorLaunch(run, 1, 0, false);
	run.snapshot("f1", true);
	run.g("up-dock-read", dockReadScript("read"), 120);
	run.g("up-prefs-f2", prefKeysScript("f2"));
	run.g("up-icon-f2", iconScript("f2"));
	prompts = floorLaunch(run, 2, prompts, false);
	run.snapshot("f3", true);
	if (plan.configPath) {
		floorLaunch(run, 3, prompts, true);
		run.snapshot("f4", true);
	}
	return {
		labels: ["f0", "f1", "f3", ...(plan.configPath ? ["f4"] : [])],
		prefLabels: ["f0", "f1", "f2", "f3", ...(plan.configPath ? ["f4"] : [])],
	};
}

/** Stream the run folders to local scratch and unpack them. */
function collect(ctx: Context, labels: string[], scratch: string): string {
	const tar = sshBytes(
		ctx.target,
		`${LIMACTL} shell --workdir / ${ctx.clone} /bin/sh -s`,
		collectUpgradeScript(labels),
		600,
	);
	if (tar.status !== 0 || tar.stdout.length === 0)
		throw new Error("the run folders were not collected");
	const dest = join(scratch, "up.tgz");
	writeFileSync(dest, tar.stdout);
	const out = join(scratch, "collected");
	mkdirSync(out, { recursive: true });
	if (spawnSync("tar", ["-xzf", dest, "-C", out]).status !== 0)
		throw new Error("the collection did not unpack");
	return out;
}

/** The config keys each fixture config file sets, from a fresh local build of the same fixture. */
function fixtureConfigKeys(
	work: string,
	variant: HomeVariant,
): Record<string, string[]> {
	const home = join(work, `keys-${variant}`);
	if (!existsSync(home)) buildFixture(home, blockSwift(REPO_ROOT), variant);
	const out: Record<string, string[]> = {};
	const support = "Library/Application Support/com.yenchat.yen";
	for (const rel of [
		".config/yen/config",
		".config/yen/config.yen",
		`${support}/config`,
		`${support}/config.yen`,
		`${support}/fixture-extra.yen`,
	]) {
		const full = join(home, rel);
		if (!existsSync(full)) continue;
		const keys = configKeysOf(readFileSync(full, "utf8"));
		out[rel] =
			rel === `${support}/config.yen`
				? [...new Set([...keys, "command", "auto-update", "macos-icon"])]
				: keys;
	}
	return out;
}

function coverageFiles(): string[] {
	const m = JSON.parse(
		readFileSync(join(REPO_ROOT, FIXTURE_RECORD), "utf8"),
	) as { coverage: Record<string, Coverage> };
	return [...new Set(Object.values(m.coverage).flatMap((c) => c.files))];
}

function parentDirs(files: string[]): string[] {
	return [
		...new Set(
			files.map((f) =>
				f.includes("/") ? f.slice(0, f.lastIndexOf("/")) : ".",
			),
		),
	];
}

interface Raw {
	user: string;
	host: string;
	home: string;
	run: Run;
	labels: string[];
	prefLabels: string[];
	collected: string;
	sessions: ReturnType<typeof sessionsFlow> | null;
}

function crashOf(entries: UpgradeRecord["entries"], label: string): string[] {
	return Object.keys(entries).filter(
		(p) =>
			entries[p]?.[label] &&
			(/^\.local\/state\/yen\/crash\/[^/]+$/.test(p) ||
				/^Library\/Logs\/DiagnosticReports\//.test(p)),
	);
}

function sessionsPart(raw: Raw): UpgradeRecord["sessions"] {
	const s = raw.sessions;
	if (!s) return null;
	return {
		kept_pid: s.set.pid,
		digest: s.set.digest,
		before: s.before,
		prelaunch: s.cand.prelaunch,
		after: s.cand.after,
		candidate_gone: s.cand.gone,
		down: s.down?.down ?? null,
		trap_after: s.cand.trapAfter,
		client_after: s.cand.clientAfter,
		client_down: s.down ? s.down.clientDown : null,
	};
}

function showConfigPart(
	raw: Raw,
	configKeys: Record<string, string[]>,
): UpgradeRecord["show_config"] {
	const keys = [
		...new Set([
			...Object.values(configKeys).flat(),
			...RENAMED_KEYS,
			"background",
			"foreground",
			"palette",
			"cursor-color",
			"macos-custom-icon",
			"term",
		]),
	];
	const out: UpgradeRecord["show_config"] = {};
	for (const label of raw.labels) {
		const kv = raw.run.kv[`up-show-config-${label}`];
		if (!kv) continue;
		const text = readFileSync(
			join(raw.collected, "up", `show-config-${label}.txt`),
			"utf8",
		);
		out[label] = {
			exit: kv.get("show_config_exit") ?? "none",
			values: showConfigValues(text, keys, raw.home),
		};
	}
	return out;
}

function promptsPart(raw: Raw): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [name, kv] of Object.entries(raw.run.kv))
		if (name.startsWith("up-prompt-"))
			out[name.slice("up-prompt-".length)] = kv.get("last_term") ?? "none";
	return out;
}

function byPrefix(
	raw: Raw,
	prefix: string,
): Record<string, Record<string, string>> {
	return Object.fromEntries(
		Object.entries(raw.run.kv)
			.filter(([name]) => name.startsWith(prefix))
			.map(([name, kv]) => [name.slice(prefix.length), markersWith(kv)]),
	);
}

/** The record's transition: the method in a field of its own, so a Sparkle rehearsal can repeat the rows, and the build of each launch. */
export function transitionOf(plan: UpgradePlan): UpgradeRecord["transition"] {
	if (plan.control) return { method: { ...TRANSITION_METHOD }, builds: [] };
	const builds: string[] = plan.sessions
		? ["release", "candidate", ...(plan.downgrade ? ["release"] : [])]
		: [plan.start, plan.start, ...(plan.configPath ? [plan.start] : [])];
	return { method: { ...TRANSITION_METHOD }, builds };
}

function buildRecord(
	name: string,
	plan: UpgradePlan,
	raw: Raw,
	pins: Pins,
	configKeys: Record<string, string[]>,
	meta: Record<string, unknown>,
): UpgradeRecord & Record<string, unknown> {
	const trees = Object.fromEntries(
		raw.labels.map((l) => [
			l,
			homeTree(
				readFileSync(join(raw.collected, "out", `tree-${l}.txt`), "utf8"),
			),
		]),
	);
	const files = [...coverageFiles(), ".zshenv"];
	const entries = keptEntries(trees, files);
	const diffs: Record<string, ReturnType<typeof domainChanges>> = {};
	for (const f of readdirSync(join(raw.collected, "up")).filter((x) =>
		x.startsWith("prefs-diff-"),
	))
		diffs[f.replace(/^prefs-diff-|\.txt$/g, "")] = domainChanges(
			readFileSync(join(raw.collected, "up", f), "utf8"),
		);
	const prefs = prefFacts(
		Object.fromEntries(
			raw.prefLabels.map((l) => [
				l,
				prefKeys(raw.run.kv[`up-prefs-${l}`] ?? new Map()),
			]),
		),
		[],
	);
	const pinsKv = raw.run.kv["up-cli-pins"];
	const browse = raw.run.kv["up-browse"];
	return {
		kind: UPGRADE_KIND,
		run: name,
		home: plan.home,
		start: plan.start,
		faults: plan.faults,
		transition: transitionOf(plan),
		labels: Object.fromEntries(
			raw.prefLabels.map((l) => [
				l,
				(plan.sessions ? SESSION_LABELS : FLOOR_LABELS)[l] ?? l,
			]),
		),
		entries,
		dirs: childNames(trees, [...parentDirs(files), ".", "Movies"]),
		...(plan.control ? { control_app: plan.controlApp ?? null } : {}),
		prefs,
		domain_changes: diffs,
		config_keys: configKeys,
		show_config: showConfigPart(raw, configKeys),
		icon: byPrefix(raw, "up-icon-"),
		live: byPrefix(raw, "up-live-"),
		kept_cli: raw.run.kv["up-kept-cli"]
			? markersWith(raw.run.kv["up-kept-cli"])
			: null,
		cli_pins: pinsKv
			? {
					file: CLI_LIB,
					release: pinsKv.get("cli_release") ?? "none",
					candidate: pinsKv.get("cli_candidate") ?? "none",
				}
			: null,
		sessions: sessionsPart(raw),
		prompts: promptsPart(raw),
		browse: browse
			? {
					ran:
						browse.get("yazi_seen") === "yes" &&
						browse.get("yazi_gone") === "yes",
					at_prompt: raw.sessions?.trapBefore.answered === true,
				}
			: null,
		dock: raw.run.kv["up-dock-read"]
			? markersWith(raw.run.kv["up-dock-read"])
			: null,
		home_media: homeMediaOf(
			readFileSync(join(raw.collected, "up", "home-media.txt"), "utf8"),
		),
		crash: Object.fromEntries(raw.labels.map((l) => [l, crashOf(entries, l)])),
		pins: { release: pins.release, candidate: pins.candidate },
		...meta,
	};
}

/** The control clone: the fixture home, nothing installed or launched, and the home read where up-u1 read it. */
function controlFlow(run: Run, app?: string): string[] {
	run.g("up-home", upHomeScript("", false));
	run.snapshot("s0", false);
	const start = run.g("up-control-start", controlStartScript());
	if (start.get("app_installed") !== "no" || start.get("yen_processes") !== "0")
		throw new Error("the control clone has YEN installed or running");
	if (app) return controlAppTimeline(run, app);
	for (const [label, offset] of Object.entries(CONTROL_POINTS)) {
		run.g(`up-wait-${label}`, controlWaitScript(label, offset), offset + 120);
		run.snapshot(label, false);
	}
	return ["s0", ...Object.keys(CONTROL_POINTS)];
}

/** The control clone with another app: launch, quit and read the home where up-u1b did with YEN. */
function controlAppTimeline(run: Run, app: string): string[] {
	CONTROL_APP_TIMELINE.forEach((p, i) => {
		const launch = `launch${i + 1}`;
		run.g(
			`up-wait-${launch}`,
			controlWaitScript(launch, p.launch),
			p.launch + 120,
		);
		run.g(`up-control-app-${launch}`, controlAppScript(launch, app), 120);
		run.g(
			`up-wait-quit${i + 1}`,
			controlWaitScript(`quit${i + 1}`, p.quit),
			p.quit + 120,
		);
		run.g(`up-control-quit-${launch}`, controlAppQuitScript(launch), 120);
		run.g(
			`up-wait-${p.label}`,
			controlWaitScript(p.label, p.read),
			p.read + 120,
		);
		run.snapshot(p.label, false);
	});
	return ["s0", ...CONTROL_APP_TIMELINE.map((p) => p.label)];
}

function guestPart(
	ctx: Context,
	plan: UpgradePlan,
	built: ReturnType<typeof builtFromTar>,
	pins: Pins,
	scratch: string,
): Raw {
	const run = new Run(ctx);
	try {
		const id = run.g("identify", identifyScript());
		run.g("tools", toolsScript());
		run.g("sv-tools", survivalToolsScript());
		pushFixture(ctx);
		const flow =
			plan.sessions && !plan.control
				? sessionsFlow(run, ctx, plan, built, pins)
				: null;
		const floor =
			plan.sessions || plan.control
				? null
				: floorFlow(run, ctx, plan, built, pins);
		const control = plan.control ? controlFlow(run, plan.controlApp) : null;
		const labels = flow?.labels ?? floor?.labels ?? control ?? [];
		const collected = collect(ctx, labels, scratch);
		return {
			user: id.get("user") ?? "",
			host: id.get("host") ?? "",
			home: id.get("home") ?? "",
			run,
			labels,
			prefLabels: floor?.prefLabels ?? labels,
			collected,
			sessions: flow,
		};
	} catch (error) {
		try {
			collect(ctx, [], join(scratch, "failed"));
		} catch {
			// The failure above is the one reported.
		}
		throw error;
	}
}

function trimSteps(steps: Step[]): Step[] {
	return steps.map((s) => ({
		...s,
		markers: Object.fromEntries(
			Object.entries(s.markers).filter(([k]) => !/^(pk|watch)_\d+$/.test(k)),
		),
	}));
}

function runUpgrade(forbid: string[]): void {
	const name = argValue("--run") ?? "";
	const plan = UPGRADE_RUNS[name];
	if (!plan)
		throw new Error(
			`--run must be one of ${Object.keys(UPGRADE_RUNS).join(", ")}`,
		);
	const target = argValue("--ssh") ?? "";
	const baseline = argValue("--baseline") ?? DEFAULT_BASELINE;
	const clone = cloneName(name);
	requireSafe(target, baseline);
	requireSafe(target, clone);
	const work = checkWorkDir(argValue("--work"));
	const scratch = join(work, name);
	mkdirSync(scratch, { recursive: true });
	const tar = argValue("--tar");
	if (!tar) throw new Error(`${name} needs --tar <candidate tar>`);
	const built = builtFromTar(REPO_ROOT, tar, join(scratch, "built"));
	const pins = pinsOfBuild(
		readPins(REPO_ROOT),
		built.record.candidate?.tar_sha256,
	);
	const params = parseParams(
		(flag) =>
			({
				"--run-id": name,
				"--fixture": plan.home,
				"--sessions": plan.sessions ? "on" : "off",
			})[flag],
		OVERLAY,
	);
	const configKeys = fixtureConfigKeys(scratch, plan.home);
	const waited = waitIdle(target);
	const hostBefore = preflight(target, baseline, clone);
	const { result, boot, after, steps } = executeIn(
		target,
		baseline,
		clone,
		name,
		(s) =>
			guestPart(
				{ target, clone, params, work, steps: s },
				plan,
				built,
				pins,
				scratch,
			),
	);
	const record = canonicalJson(
		buildRecord(name, plan, result, pins, configKeys, {
			boot,
			cleanup: after,
			evidence: "executed",
			generator: "scripts/rebuild/103-guest-upgrade.ts --run",
			host_before: hostBefore,
			idle_wait_seconds: waited,
			steps: trimSteps(steps),
		}),
	);
	const findings = privateTokenFindings(record, {
		privacy: machinePrivacyContext(),
		forbid: [...forbid, result.user, result.host].filter(Boolean),
	});
	if (findings.length > 0) {
		writeFileSync(join(scratch, "rejected.json"), record);
		throw new Error(
			`record privacy findings: ${findings.map((f) => f.problem).join(", ")}`,
		);
	}
	writeChecked(`${UPGRADE_DIR}/${name}.json`, record);
	console.log(`RAN|guest-upgrade|run=${name} deleted=${after.deleted}`);
}

/** The committed records by run name. */
export function readUpgradeRecords(
	root: string,
): Record<string, UpgradeRecord> {
	const dir = join(root, UPGRADE_DIR);
	if (!existsSync(dir)) return {};
	const out: Record<string, UpgradeRecord> = {};
	for (const f of readdirSync(dir).filter((x) => x.endsWith(".json"))) {
		const r = JSON.parse(readFileSync(join(dir, f), "utf8")) as UpgradeRecord;
		if (r.kind === UPGRADE_KIND) out[r.run] = r;
	}
	return out;
}

/** Every row's verdict with the main run, and the control run's verdicts. */
export function judgeAll(root: string): {
	verdicts: Verdict[];
	controls: Verdict[] | null;
	rows: Row[];
} {
	const records = readUpgradeRecords(root);
	const rows = readRows(root, ACCEPTANCE_ROWS) as unknown as Row[];
	const m = JSON.parse(readFileSync(join(root, FIXTURE_RECORD), "utf8")) as {
		coverage: Record<string, Coverage>;
	};
	const base = {
		floorRelease: records["up-u2a"] ?? null,
		floorCandidate: records["up-u2b"] ?? null,
		coverage: m.coverage,
		noYen: NO_YEN_RUNS.flatMap((n) => (records[n] ? [records[n]] : [])),
	};
	const verdicts = rows.map((r) =>
		judgeRow(r, { ...base, main: records[MAIN_RUN] ?? null }, ALT_TERM),
	);
	const controls = records[CONTROL_RUN]
		? rows.map((r) =>
				judgeRow(r, { ...base, main: records[CONTROL_RUN] ?? null }, ALT_TERM),
			)
		: null;
	return { verdicts, controls, rows };
}

/** Each record's home media folder births and launch times. */
function printHomeMedia(root: string): void {
	for (const r of Object.values(readUpgradeRecords(root)))
		if (r.home_media)
			console.log(
				`HOME-MEDIA|${r.run}|${Object.entries(r.home_media.dirs)
					.map(([d, s]) => `${d}=${s ?? "absent"}`)
					.join(" ")}|launches=${
					Object.entries(r.home_media.launches)
						.map(([n, s]) => `${n}@${s}`)
						.join(",") || "none"
				}`,
			);
}

function report(root: string, writeList: boolean): void {
	const { verdicts, controls, rows } = judgeAll(root);
	const groups = new Map<string, Record<string, number>>();
	rows.forEach((row, i) => {
		const v = verdicts[i] as Verdict;
		const g = groups.get(groupOf(row)) ?? {};
		const key = v.outcome === "pending" ? `pending: ${v.reason}` : v.outcome;
		g[key] = (g[key] ?? 0) + 1;
		groups.set(groupOf(row), g);
	});
	for (const [g, counts] of [...groups].sort())
		console.log(
			`GROUP|${g}|${Object.entries(counts)
				.map(([k, n]) => `${k}=${n}`)
				.join(" ")}`,
		);
	for (const v of [...verdicts, ...(controls ?? [])].filter((x) => x.cause))
		console.log(
			`CAUSE|${v.run}|${v.id}|${v.cause?.id}|rests_on=${v.cause?.rests_on.join(",")}|${v.cause?.entries.join(",")}`,
		);
	for (const v of verdicts.filter((x) => x.outcome === "fail"))
		console.log(`FAIL|${v.id}|${v.reason}`);
	printHomeMedia(root);
	if (controls)
		for (const c of controlResults(controls, CONTROL_RUN))
			console.log(
				`CONTROL|${c.fault}|${c.pass ? "pass" : "fail"}|failed=${c.failed.join(",") || "none"}`,
			);
	const owed = verdicts.filter((v) => v.reason === DISPLAY_OWED);
	const text = checklistText(
		owed.map((v) => v.id),
		rows,
		base(root),
	);
	if (writeList) writeChecked(CHECKLIST, text);
	console.log(
		`RAN|guest-upgrade|rows=${rows.length} pass=${verdicts.filter((v) => v.outcome === "pass").length} fail=${verdicts.filter((v) => v.outcome === "fail").length} pending=${verdicts.filter((v) => v.outcome === "pending").length} checklist=${owed.length}`,
	);
}

function base(root: string): Record<string, Coverage> {
	return (
		JSON.parse(readFileSync(join(root, FIXTURE_RECORD), "utf8")) as {
			coverage: Record<string, Coverage>;
		}
	).coverage;
}

function main(): void {
	const forbid = forbidFromArgs();
	if (argValue("--run") !== undefined) {
		if (forbid.length === 0)
			throw new Error(
				"--run needs --forbid <guest-host user>,<guest-host name>",
			);
		runUpgrade(forbid);
		return;
	}
	report(REPO_ROOT, process.argv.includes("--checklist"));
}

if (import.meta.main) main();
