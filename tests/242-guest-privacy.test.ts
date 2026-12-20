import { afterAll, describe, expect, test } from "bun:test";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { canonicalJson } from "../scripts/lib/rebuild-data";
import { checkReport } from "../scripts/rebuild/12-guest-privacy";
import {
	DETECT_FILE,
	DETECT_LEFT_FACT,
} from "../scripts/rebuild/lib/detect-file-left";
import { CLI_CAUSES } from "../scripts/rebuild/lib/guest-cli-check";
import {
	APPS,
	type App,
	CYCLE_IDS,
	CYCLE_SECONDS,
	type Cycle,
	controlScript,
	cycleEnd,
	detectOf,
	FILE_CONTROL_PATH,
	type FileFact,
	filesOf,
	generalPath,
	LAUNCHES,
	type Launch,
	type LaunchId,
	LEFT_OPEN,
	launchOf,
	launchScript,
	listOf,
	MIN_CONTROL_SAMPLES,
	MIN_CYCLE_SAMPLES,
	MIN_SAMPLES,
	type Offline,
	offlineOf,
	offlineStartScript,
	planSha256,
	privacyRcFragment,
	resetScript,
	SSH_CASES,
	type SshCase,
	type SshResult,
	sshCasesScript,
	sshOf,
	sshServerScript,
	toolsScript,
	WATCH_SECONDS,
	watchOf,
} from "../scripts/rebuild/lib/guest-privacy";
import {
	type Break,
	type Cause,
	checkFindings,
	type Difference,
	PRIVACY_CAUSES,
	PRIVACY_RECORD,
	PRIVACY_REVERSE,
	PRIVACY_ROWS,
	type PrivacyRecord,
	privacyRows,
	resultSteps,
	sessionsOn,
	TABLES,
	type Tables,
	withNames,
} from "../scripts/rebuild/lib/guest-privacy-check";
import {
	CONTROL_PL,
	FILES_PL,
	LEFT_PL,
	LOAD_PL,
	TRACK_PL,
} from "../scripts/rebuild/lib/guest-privacy-tools";
import { keyValues } from "../scripts/rebuild/lib/guest-remote";
import { PAIR_ROOT, pairPins } from "./fixtures/candidate-pair";

// Privacy and reliability in the guest (`_docs/16-rebuild.md` → Privacy and
// reliability in the guest): the programs the run installs in the guest, run
// here on processes and files this test makes, and the rules `--check` judges
// a record by, each proved on a record that breaks the one fact it guards.

// A Unix socket path holds at most 103 bytes, so the folder is a short one.
const temp = realpathSync(mkdtempSync(join(tmpdir(), "y242-")));
const children: ChildProcess[] = [];
afterAll(() => {
	for (const c of children) c.kill("SIGKILL");
	rmSync(temp, { recursive: true, force: true });
}, 30_000);

function program(name: string, text: string): string {
	const path = join(temp, name);
	writeFileSync(path, text);
	return path;
}
const track = program("track.pl", TRACK_PL);
const left = program("left.pl", LEFT_PL);
const files = program("files.pl", FILES_PL);
const control = program("control.pl", CONTROL_PL);
const load = program("load.pl", LOAD_PL);

function perl(args: string[], env: Record<string, string> = {}) {
	const r = spawnSync("/usr/bin/perl", args, {
		encoding: "utf8",
		env: { NODE_ENV: "test", HOME: temp, PATH: "/usr/bin:/bin", ...env },
	});
	expect(r.stderr).toBe("");
	expect(r.status).toBe(0);
	return keyValues(r.stdout);
}

async function until(ok: () => boolean): Promise<void> {
	for (let i = 0; i < 100 && !ok(); i++) await Bun.sleep(50);
	expect(ok()).toBe(true);
}

describe("the tracker finds what it must find", () => {
	test("a listener, a child's UDP socket and a Unix socket; the processes by parentage; the recorded ones end", async () => {
		const ready = join(temp, "c.ready");
		const child = spawn(
			"/bin/sh",
			["-c", `exec /usr/bin/perl ${control} ${temp}/c.sock none > ${ready}`],
			{ stdio: "ignore" },
		);
		children.push(child);
		await until(
			() => existsSync(ready) && readFileSync(ready, "utf8") === "ready\n",
		);
		const prefix = join(temp, "c");
		const kv = perl([track, String(child.pid), "2", "1", prefix, "/dev/null"]);
		const w = watchOf(kv);
		expect(w.alive_at_end).toBe(true);
		expect(w.alive_seconds).toBeGreaterThanOrEqual(2);
		expect(w.samples).toBeGreaterThan(0);
		expect(w.listeners.map((l) => `${l.proto} ${l.scope}`).sort()).toEqual([
			"TCP loopback",
			"UDP loopback",
		]);
		expect(w.unix.some((u) => u.endsWith("HOME/c.sock"))).toBe(true);
		expect(w.processes.reduce((n, p) => n + p.at_end, 0)).toBe(2);
		const tree = `${prefix}.tree`;
		const names = listOf(perl([left, tree, "list"]), "left");
		expect(names.map((n) => n.split("|")[1])).toEqual(["2"]);
		expect(perl([left, tree, "end"]).get("left_after_end")).toBe("0");
	}, 30_000);

	test("a process that ended gives no sample and is not alive", async () => {
		const done = spawnSync("/usr/bin/true");
		const kv = perl([
			track,
			String(done.pid),
			"1",
			"1",
			join(temp, "gone"),
			"/dev/null",
		]);
		const w = watchOf(kv);
		expect([w.samples, w.alive_at_end, w.processes]).toEqual([0, false, []]);
	});

	test("a process that runs from the app's own folder joins without a recorded parent", async () => {
		const root = spawn("/bin/sleep", ["30"], { stdio: "ignore" });
		const daemon = spawn(
			"/bin/bash",
			["-c", `exec -a ${temp}/own/daemon /bin/sleep 30`],
			{ stdio: "ignore" },
		);
		children.push(root, daemon);
		await Bun.sleep(300);
		const names = (own: string[]) =>
			watchOf(
				perl([
					track,
					String(root.pid),
					"1",
					"1",
					join(temp, "own"),
					"/dev/null",
					...own,
				]),
			).processes.map((x) => x.name);
		expect(names([`${temp}/own/`])).toEqual(["daemon", "sleep"]);
		expect(names([])).toEqual(["sleep"]);
	}, 20_000);

	test("a process whose files lsof may not list gives no sample", () => {
		const kv = perl([track, "1", "1", "1", join(temp, "pid1"), "/dev/null"]);
		expect([kv.get("alive_at_end"), kv.get("samples")]).toEqual(["yes", "0"]);
		expect(Number(kv.get("empty_samples"))).toBeGreaterThan(0);
	}, 20_000);

	test("a PID with another start time is not the recorded process", () => {
		const tree = join(temp, "reused.tree");
		writeFileSync(tree, `${process.pid}\tMon Jan  1 00:00:00 2001\tbun\n`);
		expect(listOf(perl([left, tree, "list"]), "left")).toEqual([]);
	});
});

describe("the file snapshot reads what another user may do", () => {
	test("a mode counts only through every folder above it", () => {
		const root = join(temp, "snap");
		const home = join(root, "home");
		const open = join(root, "t");
		mkdirSync(join(home, ".local/state/yen/zmx"), { recursive: true });
		mkdirSync(join(open, "T"), { recursive: true });
		const marker = join(root, "marker");
		writeFileSync(marker, "");
		utimesSync(marker, 1, 1);
		writeFileSync(join(home, ".local/state/yen/zmx/a.owner"), "x");
		writeFileSync(join(home, "unrelated"), "x");
		chmodSync(join(home, ".local/state/yen"), 0o700);
		chmodSync(join(home, ".local/state/yen/zmx/a.owner"), 0o666);
		const kv = perl([files, marker], {
			DARWIN: open,
			HOME: home,
			YEN_TMP_ROOT: open,
		});
		const found = filesOf(kv);
		expect(found.map((f) => f.path)).toEqual([
			"HOME/.local",
			"HOME/.local/state",
			"HOME/.local/state/yen",
			"HOME/.local/state/yen/zmx",
			"HOME/.local/state/yen/zmx/a.owner",
		]);
		const owner = found.at(-1);
		expect([owner?.mode, owner?.owner, owner?.read, owner?.write]).toEqual([
			"0666",
			"self",
			false,
			false,
		]);
	});

	test("an entry older than the marker and a folder the app has no files in are left out", () => {
		const home = join(temp, "old");
		const kept = "Library/Caches/com.yenchat.yen";
		for (const d of [
			kept,
			"Documents/yen",
			"Library/Containers/yen",
			"Library/Caches/other",
		])
			mkdirSync(join(home, d), { recursive: true });
		const marker = join(temp, "marker3");
		writeFileSync(marker, "");
		const paths = (epoch: number) => {
			utimesSync(marker, epoch, epoch);
			const env = {
				DARWIN: home,
				HOME: home,
				YEN_TMP_ROOT: join(home, "none"),
			};
			mkdirSync(env.YEN_TMP_ROOT, { recursive: true });
			return filesOf(perl([files, marker], env))
				.map((f) => f.path)
				.filter((x) => x.startsWith("HOME/"));
		};
		expect(paths(1)).toEqual([`HOME/${kept}`]);
		expect(paths(Date.now() / 1000 + 3600)).toEqual([]);
	});

	test("a file under /private/tmp with an open mode is readable by another user", () => {
		const dir = realpathSync(mkdtempSync("/private/tmp/y242-"));
		try {
			chmodSync(dir, 0o755);
			const marker = join(temp, "marker2");
			writeFileSync(marker, "");
			utimesSync(marker, 1, 1);
			writeFileSync(join(dir, "yen-a"), "x");
			writeFileSync(join(dir, "yen-b"), "x");
			chmodSync(join(dir, "yen-a"), 0o644);
			chmodSync(join(dir, "yen-b"), 0o600);
			const empty = join(temp, "empty");
			mkdirSync(empty);
			const found = filesOf(
				perl([files, marker], {
					DARWIN: empty,
					HOME: empty,
					YEN_TMP_ROOT: dir,
				}),
			);
			expect(found.map((f) => [f.path, f.read, f.write])).toEqual([
				["TMP/yen-a", true, false],
				["TMP/yen-b", false, false],
			]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

test("the load's progress stops when nothing reads its output", async () => {
	const progress = join(temp, "load.txt");
	const child = spawn("/usr/bin/perl", [load, progress], {
		stdio: ["ignore", "pipe", "ignore"],
	});
	children.push(child);
	child.stdout?.resume();
	const lines = () =>
		existsSync(progress)
			? readFileSync(progress, "utf8").split("\n").length
			: 0;
	await until(() => lines() >= 3);
	child.stdout?.pause();
	await Bun.sleep(1200);
	const stopped = lines();
	await Bun.sleep(1200);
	expect(lines()).toBe(stopped);
	child.kill("SIGKILL");
}, 20_000);

describe("the pane shell's fragment, with the detect step of the app's own integration", () => {
	const SHELLS = "yen-terminal/customizations/shell-integration";
	/** The integration's own functions of the step, cut from the tracked file. */
	function detectStep(shell: "zsh" | "bash"): string {
		const text = readFileSync(
			join(import.meta.dir, "..", SHELLS, shell, `yen-integration.${shell}`),
			"utf8",
		);
		// The start ends the detect before it, with the two functions it calls.
		return ["detect_running", "end_detect", "start_detect"]
			.map((name) => {
				const found = new RegExp(
					`^( *)(?:function _)?_yen_ide_${name}\\(\\) \\{\\n[\\s\\S]*?\\n\\1\\}$`,
					"m",
				).exec(text);
				if (!found)
					throw new Error(`no _yen_ide_${name} in the ${shell} integration`);
				return found[0];
			})
			.join("\n");
	}
	function shellRun(shell: "zsh" | "bash", body: string): void {
		const r = spawnSync(
			`/bin/${shell}`,
			[shell === "zsh" ? "-f" : "--norc", "-c", body],
			{
				encoding: "utf8",
				env: { NODE_ENV: "test", HOME: temp, PATH: "/usr/bin:/bin" },
			},
		);
		expect([r.status, r.stderr]).toEqual([0, ""]);
	}

	test("zsh: the name is random and only the owner reads the file, also beside 1.313's next name", () => {
		const dir = join(temp, "pane");
		mkdirSync(dir);
		writeFileSync(join(dir, "label"), "release-sessions\n");
		shellRun(
			"zsh",
			`umask 022
_YEN_IDE_DETECT_PREFIX="${dir}/yen-ide-detect-$$"; _YEN_IDE_DETECT_FILE=""; _YEN_IDE_DETECT_PID=""
typeset -gi _YEN_IDE_DETECT_SEQ=0
_yen_app_bin() { return 1 }
${detectStep("zsh")}
${privacyRcFragment(dir)}
for f in $precmd_functions; do $f; done
_yen_ide_start_detect
kill -USR1 $$
# The trap only counts; sched runs the beat from an interactive prompt.
_yen_pv_beat
for f in $precmd_functions; do $f; done`,
		);
		const kv = keyValues(
			readFileSync(join(dir, "detect.txt"), "utf8").replace(/^/gm, "detect_"),
		);
		expect(detectOf(kv)).toEqual({
			first_name: "yen-ide-detect-<n>-1.<r>",
			first_folder: "other",
			first_mode: "0600",
			second_name: "yen-ide-detect-<n>-2.<r>",
			second_mode: "0600",
		});
		// The run's own file goes, so it is no file an app left.
		expect(readdirSync(dir).filter((n) => n.includes("XXXXXX"))).toEqual([]);
		// One prompt per shell, whatever the number of prompts it draws.
		expect(readFileSync(join(dir, "prompts.txt"), "utf8")).toMatch(
			/^release-sessions \d+ \d+\.\d+\n$/,
		);
	});

	test("bash: the same step does the same", () => {
		const dir = join(temp, "bash");
		mkdirSync(dir);
		shellRun(
			"bash",
			`umask 022
_yen_ide_detect_prefix="${dir}/d"; _yen_ide_detect_file=""; _yen_ide_detect_pid=""; _yen_ide_detect_seq=0
_yen_app_bin() { return 1; }
${detectStep("bash")}
__yen_ide_start_detect; echo "$_yen_ide_detect_file $(/usr/bin/stat -f %04Lp "$_yen_ide_detect_file")" > "${dir}/out"
: > "${dir}/d-2.XXXXXX.env"
__yen_ide_start_detect; echo "$_yen_ide_detect_file $(/usr/bin/stat -f %04Lp "$_yen_ide_detect_file")" >> "${dir}/out"`,
		);
		expect(readFileSync(join(dir, "out"), "utf8")).toMatch(
			/\/d-1\.[A-Za-z0-9]{8} 0600\n.*\/d-2\.[A-Za-z0-9]{8} 0600\n$/,
		);
	});
});

describe("the guest scripts", () => {
	const scripts = [
		toolsScript(),
		sshServerScript(),
		...APPS.flatMap((a) => [
			controlScript(a),
			offlineStartScript(a),
			sshCasesScript(a),
			...[...LAUNCHES, "cycle-01", "cycle-02"].flatMap((l) => [
				resetScript(a, l),
				launchScript(a, l),
			]),
		]),
	];
	test("each one parses as sh", () => {
		for (const s of scripts) {
			const r = spawnSync("/bin/sh", ["-n"], { input: s, encoding: "utf8" });
			expect([r.status, r.stderr]).toEqual([0, ""]);
		}
	});
	test("none signals by name, uses sudo, or changes a protected setting", () => {
		for (const s of scripts)
			expect(s).not.toMatch(
				/pkill|killall|sudo|spctl --|csrutil|tccutil|pfctl|socketfilterfw|pbcopy|pbpaste|keystroke/,
			);
	});
	test("a launch the plan does not hold is refused", () => {
		expect(() => resetScript("release", "cycle-99")).toThrow();
		expect(() => launchScript("release", "cycle-99")).toThrow();
	});
	test("a PID, a digest and a random suffix in a path become general", () => {
		expect(generalPath("DARWIN/T/yen-ide-detect-17-1.XXXXXX.env")).toBe(
			"DARWIN/T/yen-ide-detect-<n>-1.XXXXXX.env",
		);
		for (const random of ["aB3dE6gH", "a1234567", "012345678901234"])
			expect(generalPath(`DARWIN/T/yen-ide-detect-17-1.${random}`)).toBe(
				"DARWIN/T/yen-ide-detect-<n>-1.<r>",
			);
		// A run of X that nothing filled is no random part.
		expect(generalPath("DARWIN/T/yen-ide-detect-17-1.XXXXXXXX")).toBe(
			"DARWIN/T/yen-ide-detect-<n>-1.XXXXXXXX",
		);
		expect(generalPath("HOME/zmx/bin/zmx-a712610bc4cd166f")).toBe(
			"HOME/zmx/bin/zmx-<hex>",
		);
		expect(generalPath("TMP/yen-ls.aB3dE6gH")).toBe("TMP/yen-ls.<r>");
	});
});

// ---- the rules ----

const ROOT = join(import.meta.dir, "..");
const pins = pairPins(ROOT);
const D = (n: number) => n.toString(16).padStart(64, "0");
const both = <T>(make: (app: App) => T) =>
	Object.fromEntries(APPS.map((a) => [a, make(a)])) as Record<App, T>;

function launch(app: App, seconds = WATCH_SECONDS): Launch {
	return {
		alive_seconds: seconds,
		alive_at_end: true,
		samples: 30,
		processes: [
			{ name: "login", owner: "root", sampled: false, at_end: 1 },
			{ name: "sh", owner: "self", sampled: false, at_end: 0 },
			{ name: "yen", owner: "self", sampled: true, at_end: 1 },
			{ name: "zsh", owner: "self", sampled: true, at_end: 1 },
		],
		listeners: [],
		remotes: [{ name: "yen", proto: "TCP", class: "update-host" }],
		unix: ["yen|/var/run/example"],
		own_before: 0,
		pid_found: true,
		exe_sha256: pins[app].executable_sha256,
		from_installed: true,
		prompt_seconds: 2.5,
		ended_by: "term",
		crash_new: 0,
		ips_new: 0,
		installer_new: 0,
		left: [],
		left_after_end: 0,
		temp: ["DARWIN/T/yen-detect-<n>.env"],
		rss_kib: 100_000,
	};
}

function cycle(app: App, i: number): Cycle {
	const end = cycleEnd(i + 1);
	return {
		...launch(app, CYCLE_SECONDS),
		samples: MIN_CYCLE_SAMPLES,
		ended_by: end,
		end,
		load: { points: 10, lines: 9000, age_seconds: 0.4 },
	};
}

const ZMX = "HOME/.local/state/yen/zmx";
const file = (path: string, type: string, mode: string): FileFact => ({
	path,
	type,
	mode,
	owner: "self",
	group: "staff",
	read: false,
	write: false,
	acl: false,
});

function sshResult(c: SshCase): SshResult {
	const trusted = c.key_state === "trusted";
	return {
		exit: c.exit,
		known_hosts_same: true,
		connections: 1,
		sign_ins: trusted ? 1 : 0,
		asked: false,
		said: trusted ? "none" : c.key_state,
	};
}

function runSteps(first: App) {
	const order = [first, ...APPS.filter((a) => a !== first)];
	return [
		{ name: "pv-ssh-server", markers: { server_owner: "self" } },
		...order.flatMap((a) => [
			{
				name: `sv-replace-${a}`,
				markers: {
					codesign: "verified",
					installed_exe_sha256: pins[a].executable_sha256,
				},
			},
			...resultSteps(a).map((name) => ({ name, markers: {} })),
		]),
	];
}

/** A complete record in which both apps keep every rule and agree; `first` ran first in the clone. */
function record(first: App = "release"): PrivacyRecord {
	const ok = { exit: 0, status: 200 };
	const no = { exit: 6, status: 0 };
	return {
		kind: "guest-privacy",
		id: "privacy",
		evidence: "executed",
		finished: true,
		generator: "scripts/rebuild/12-guest-privacy.ts --run",
		plan_sha256: planSha256(),
		apps: {
			release: { ...pins.release },
			candidate: {
				...pins.candidate,
				archive_sha256: D(5),
				codesign: "verified",
				gatekeeper: "accepted",
				signature: "other",
			},
		},
		boot: {},
		cleanup: { deleted: true },
		host_before: {},
		idle_wait_seconds: 0,
		steps: runSteps(first),
		controls: both((app) => ({
			alive_seconds: 6,
			alive_at_end: true,
			samples: MIN_CONTROL_SAMPLES,
			processes: [],
			listeners: [
				{ name: "perl", proto: "TCP", scope: "loopback" },
				{ name: "perl", proto: "UDP", scope: "loopback" },
			],
			remotes: [{ name: "perl", proto: "TCP", class: "apple" }],
			unix: [`perl|/Users/Shared/yen-run/pv/out/control-${app}.sock`],
			left_after_end: 0,
		})),
		launches: Object.fromEntries(
			LAUNCHES.map((id) => [id, both((app) => launch(app))]),
		) as PrivacyRecord["launches"],
		cycles: Object.fromEntries(
			CYCLE_IDS.map((id, i) => [id, both((app) => cycle(app, i))]),
		),
		files: both(() => [
			file(ZMX, "folder", "0700"),
			file(`${ZMX}/<uuid>`, "socket", "0755"),
			file(`${ZMX}/<uuid>.owner`, "file", "0644"),
			file(`${ZMX}/<uuid>.tty`, "file", "0600"),
			file(`${ZMX}/<uuid>.zmx`, "file", "0644"),
			file(`${ZMX}/logs`, "folder", "0700"),
		]),
		file_control: both(() => ({
			...file(FILE_CONTROL_PATH, "file", "0644"),
			read: true,
		})),
		detect: both(() => ({
			first_name: "yen-ide-detect-<n>-1.XXXXXX.env",
			first_folder: "per-user",
			first_mode: "0600",
			second_name: "yen-ide-detect-<n>-2.env",
			second_mode: "0644",
		})),
		ssh: both((app) => ({
			exe_sha256: pins[app].executable_sha256,
			terminal: "no",
			cases: Object.fromEntries(SSH_CASES.map((c) => [c.id, sshResult(c)])),
		})),
		offline: both(() => ({
			route: { before: "yes", during: "no", end: "no", after: "yes" },
			probes: { before: ok, during: no, end: no, after: ok },
		})),
		left_open: { ...LEFT_OPEN },
		breaks: [],
		differences: [],
	};
}

const TREE_FILES: [string, string[]][] = [
	[
		ROOT,
		[
			"rebuild/reference.json",
			"rebuild/captures/reference-artifact-files.jsonl",
		],
	],
	[
		PAIR_ROOT,
		[
			"rebuild/build/candidate/root.json",
			"rebuild/build/candidate/parity-bundle.json",
			"rebuild/build/candidate/signed.json",
			"rebuild/build/candidate/root-2.json",
			"rebuild/build/candidate/parity-bundle-2.json",
			"rebuild/build/candidate/seals-2.json",
		],
	],
];
const NONE: Tables = { causes: [], breaks: [] };

let trees = 0;
function put(root: string, path: string, text: string): void {
	mkdirSync(dirname(join(root, path)), { recursive: true });
	writeFileSync(join(root, path), text);
}
/** The committed inputs with the two records and their rows. */
function tree(
	rec: PrivacyRecord | null,
	reverse: PrivacyRecord | null = record("candidate"),
): string {
	const root = join(temp, `t${trees++}`);
	for (const [from, files] of TREE_FILES)
		for (const f of files) put(root, f, readFileSync(join(from, f), "utf8"));
	if (rec) put(root, PRIVACY_RECORD, canonicalJson(rec));
	if (reverse) put(root, PRIVACY_REVERSE, canonicalJson(reverse));
	put(
		root,
		PRIVACY_ROWS,
		privacyRows({ [PRIVACY_RECORD]: rec, [PRIVACY_REVERSE]: reverse }),
	);
	return root;
}
const findings = (
	rec: PrivacyRecord | null,
	tables = NONE,
	reverse?: PrivacyRecord | null,
	forbid: string[] = [],
) => checkFindings(tree(rec, reverse), forbid, tables).findings;

/** The findings of a record after one edit; its breaks and differences are stated as the run would state them. */
function after(
	edit: (r: PrivacyRecord) => void,
	tables = NONE,
	restate = true,
): string[] {
	const r = record();
	edit(r);
	return findings(restate ? withNames(r, tables) : r, tables);
}
const only = (text: string) => [`${PRIVACY_RECORD}: ${text}`];

type Edit = (r: PrivacyRecord) => void;
function cycleAt(r: PrivacyRecord, id: string, app: App): Cycle {
	const c = r.cycles[id]?.[app];
	if (!c) throw new Error(`no ${id}`);
	return c;
}

describe("a complete record in which both apps keep the rules stands", () => {
	test("no finding, and the receipt counts what was judged", () => {
		expect(findings(record())).toEqual([]);
		const r = checkReport(tree(record()), [], NONE);
		expect(r.status).toBe(0);
		expect(r.receipt).toBe(
			"RAN|guest-privacy|records=2 launches=12 cycles=80 ssh=20 breaks=0 differences=0 rows=44 stale=0 findings=0",
		);
	});
	test("a missing record, stale rows and a finding fail the report", () => {
		expect(findings(null)).toEqual(only("no committed record"));
		expect(findings(record(), NONE, null)).toEqual([
			`${PRIVACY_REVERSE}: no committed record`,
		]);
		const root = tree(record());
		put(root, PRIVACY_ROWS, "");
		const r = checkReport(root, [], NONE);
		expect(r.status).toBe(1);
		expect(r.errors).toEqual([`FAIL ${PRIVACY_ROWS} is stale`]);
		expect(r.receipt).toMatch(/^FAIL\|guest-privacy\|.* findings=1$/);
	});
});

describe("a record of another app, plan or order, or an unfinished one, is refused", () => {
	const cases: [string, Edit, string][] = [
		[
			"DMG",
			(r) => (r.apps.release.dmg_sha256 = D(1)),
			"not the pinned release",
		],
		[
			"version",
			(r) => (r.apps.release.version = "1"),
			"not the pinned release",
		],
		[
			"release executable",
			(r) => (r.apps.release.executable_sha256 = D(1)),
			"not the pinned release",
		],
		[
			"tar",
			(r) => (r.apps.candidate.tar_sha256 = D(1)),
			"not the pinned candidate",
		],
		[
			"manifest",
			(r) => (r.apps.candidate.manifest_sha256 = D(1)),
			"not the pinned candidate",
		],
		[
			"commit",
			(r) => (r.apps.candidate.commit = "0"),
			"not the pinned candidate",
		],
		[
			"candidate executable",
			(r) => (r.apps.candidate.executable_sha256 = D(1)),
			"not the pinned candidate",
		],
		["kind", (r) => (r.kind = "guest-cli"), "the record's kind is guest-cli"],
		["plan", (r) => (r.plan_sha256 = D(1)), "a record of another plan"],
		[
			"evidence",
			(r) => (r.evidence = "unverified"),
			"the record is not an executed run",
		],
		[
			"finish",
			(r) => (r.finished = false),
			"the run did not finish or left its clone",
		],
		[
			"cleanup",
			(r) => (r.cleanup.deleted = false),
			"the run did not finish or left its clone",
		],
		[
			"open clause",
			(r) => (r.left_open["lost input"] = "done"),
			"the open clauses are not the plan's",
		],
		[
			"order",
			(r) => (r.steps = runSteps("candidate")),
			"the run did not put the release first",
		],
		[
			"server owner",
			(r) => {
				const s = r.steps.find((x) => x.name === "pv-ssh-server");
				if (s) s.markers = { server_owner: "other" };
			},
			"the SSH server was not the guest user's own",
		],
	];
	for (const [name, edit, text] of cases)
		test(name, () => expect(after(edit)).toEqual(only(text)));
	test("a private token and a forbidden name", () => {
		const r = record();
		r.boot = { note: "10.1.2.3" };
		expect(findings(r)).toEqual(only("IP address"));
		r.boot = { note: "guesthost" };
		expect(findings(r, NONE, undefined, ["guesthost"])).toEqual(
			only("forbidden name"),
		);
	});
});

describe("a planned result that is missing is named", () => {
	const gone = <T extends object>(by: T, app: string) =>
		delete (by as Record<string, unknown>)[app];
	const cases: [string, Edit][] = [
		["control", (r) => gone(r.controls, "candidate")],
		["launch default", (r) => gone(r.launches.default, "candidate")],
		["cycle cycle-20", (r) => gone(r.cycles["cycle-20"] ?? {}, "candidate")],
		["file snapshot", (r) => gone(r.files, "candidate")],
		["detect step", (r) => (r.detect.candidate = null)],
		["ssh list-changed", (r) => gone(r.ssh.candidate.cases, "list-changed")],
		["offline proof", (r) => gone(r.offline, "candidate")],
	];
	for (const [name, edit] of cases)
		test(name, () =>
			expect(after(edit, NONE, false)).toEqual(
				only(`${name}: no result for the candidate`),
			),
		);
});

describe("a record counts only for the signed copy", () => {
	const FIELDS = [
		"tar_sha256",
		"manifest_sha256",
		"executable_sha256",
	] as const;
	/** Write the digests of a build that was not signed for the copy's. */
	const swap =
		(fields: readonly (typeof FIELDS)[number][]): Edit =>
		(r) => {
			const [first, second] = pins.builds;
			if (!first || !second) throw new Error("the copy and a build expected");
			let text = JSON.stringify(r);
			for (const f of fields) text = text.replaceAll(first[f], second[f]);
			return Object.assign(r, JSON.parse(text));
		};
	test("a run of an admitted build that was not signed fails", () => {
		expect(after(swap(FIELDS)).join("\n")).toContain(
			"not the pinned candidate",
		);
	});
	for (const f of FIELDS)
		test(`that build's ${f} in a run of the copy`, () => {
			expect(after(swap([f])).join("\n")).toContain("not the pinned candidate");
		});
});

describe("a process that has ended is not one at the end", () => {
	const proc = (name: string, at_end: number, sampled = true) => ({
		name,
		owner: "self",
		sampled,
		at_end,
	});
	/** Add processes to the candidate's cycle 18; `zsh` is the number of shells at the end. */
	const cycle18 = (
		more: ReturnType<typeof proc>[],
		zsh = 1,
		left: string[] = [],
	) =>
		after((r) => {
			const c = cycleAt(r, "cycle-18", "candidate");
			c.processes = [
				...c.processes.map((p) =>
					p.name === "zsh" ? { ...p, at_end: zsh } : p,
				),
				...more,
			];
			c.left = left;
		});
	const named = only(
		"cycle:cycle-18 processes: a difference with no named cause",
	);

	// macOS writes the name of an ended process in parentheses.
	test("it is not compared and needs no sample", () => {
		expect(cycle18([proc("(mv)", 1, false)])).toEqual([]);
		expect(cycle18([proc("mv", 1)])).toEqual(named);
		expect(cycle18([proc("mv", 1, false)])).toContain(
			`${PRIVACY_RECORD}: cycle:cycle-18 (candidate): no sample of mv`,
		);
		expect(cycle18([proc("(half", 1)])).toEqual(named);
	});

	// The detect runs in a subshell of the pane's zsh, whose one program is the
	// CLI, a bash script: that bash just ended, and nothing stayed.
	test("the detect's subshell counts with its ended command only", () => {
		expect(cycle18([proc("(bash)", 1), proc("(mv)", 1, false)], 2)).toEqual([]);
		expect(cycle18([], 2)).toEqual(named);
		expect(cycle18([proc("(mv)", 1, false)], 2)).toEqual(named);
		expect(cycle18([proc("(bash)", 1)], 3)).toEqual(named);
		expect(cycle18([proc("(bash)", 1)], 2, ["zsh|1"]).join("\n")).toContain(
			"cycle:cycle-18 processes: a difference with no named cause",
		);
		expect(
			after((r) => {
				const l = r.launches.default.candidate;
				l.processes = [
					...l.processes.map((p) =>
						p.name === "zsh" ? { ...p, at_end: 2 } : p,
					),
					proc("(perl)", 1),
				];
			}),
		).toEqual(
			only("launch:default processes: a difference with no named cause"),
		);
	});
});

describe("a detect file that stays is named and nothing beside it", () => {
	const T = "DARWIN/T/yen-ide-detect-<n>";
	const OWN = { release: `${T}-1.XXXXXX.env`, candidate: `${T}-1.<r>` };
	const CACHE = "DARWIN/T/yen-detect-<n>.env";
	const PRIVATE =
		"file 0600 owner self group staff read false write false acl false";
	const causes = (
		subject: string,
		field: string,
		release: string,
		candidate: string,
	) =>
		PRIVACY_CAUSES.filter((c) =>
			c.explains({ subject, field, release, candidate }, "release"),
		).map((c) => c.id);
	const list = (...names: string[]) => [CACHE, ...names].sort().join(",");
	const temp = (cycle: string, release: string[], candidate: string[]) =>
		causes(`cycle:${cycle}`, "temp", list(...release), list(...candidate));
	const times = (name: string, n: number) => Array<string>(n).fill(name);
	const LEFT = ["detect-file-left"];

	test("1.313's own file in a cycle, at most one for each cycle so far, and never a candidate's", () => {
		expect(temp("cycle-11", [OWN.release], [])).toEqual(LEFT);
		expect(temp("cycle-03", times(OWN.release, 3), [])).toEqual(LEFT);
		expect(temp("cycle-03", times(OWN.release, 4), [])).toEqual([]);
		expect(temp("cycle-08", [], [OWN.candidate])).toEqual([]);
		expect(temp("cycle-18", [OWN.release], times(OWN.candidate, 4))).toEqual(
			[],
		);
		expect(temp("cycle-03", [], times(OWN.candidate, 3))).toEqual([]);
		expect(temp("cycle-08", times(OWN.release, 2), [OWN.release])).toEqual([]);
	});

	test("not the other app's name, a later detect, another file or another launch", () => {
		expect(temp("cycle-08", [], [OWN.release])).toEqual([]);
		expect(temp("cycle-08", [OWN.candidate], [])).toEqual([]);
		expect(temp("cycle-08", [], [`${T}-2.<r>`])).toEqual([]);
		expect(temp("cycle-08", [], [`${T}-1.XXXXXXXX`])).toEqual([]);
		expect(temp("cycle-08", [], [OWN.candidate, "DARWIN/T/yen-new"])).toEqual(
			[],
		);
		expect(
			causes("launch:default", "temp", list(), list(OWN.candidate)),
		).toEqual([]);
		expect(
			causes("cycle:cycle-08", "left", list(), list(OWN.candidate)),
		).toEqual([]);
	});

	test("in the snapshot, each app's own name with owner-only access", () => {
		const NAMED = ["detect-file-private"];
		expect(causes("files", OWN.release, PRIVATE, "absent")).toEqual(NAMED);
		expect(causes("files", OWN.candidate, "absent", PRIVATE)).toEqual(NAMED);
		expect(causes("files", OWN.release, "absent", PRIVATE)).toEqual([]);
		expect(causes("files", OWN.candidate, PRIVATE, "absent")).toEqual([]);
		expect(
			causes("files", OWN.candidate, "absent", PRIVATE.replace("0600", "0644")),
		).toEqual([]);
		expect(
			causes("files", OWN.release, PRIVATE.replace("0600", "0644"), "absent"),
		).toEqual([]);
		expect(causes("files", `${T}-1.new`, "absent", PRIVATE)).toEqual([]);
	});
});

/** The tables with only the named causes and known breaks, so an entry the test is not about names nothing unused. */
const some = (...ids: string[]): Tables => ({
	causes: TABLES.causes.filter((c) => ids.includes(c.id)),
	breaks: TABLES.breaks.filter((b) => ids.includes(b.id)),
});

describe("1.313's detect file is its defect, and the fixed candidate never leaves one", () => {
	const OWN = DETECT_FILE;
	const LEFT = some("detect-file-left");
	const BOTH = some("detect-file-left", "detect-file-private");
	const filed =
		(app: App, cycles: string[], name = OWN[app]): Edit =>
		(r) => {
			for (const id of cycles) cycleAt(r, id, app).temp.push(name);
		};
	const refuted = (cycle: string) =>
		`${PRIVACY_RECORD}: cause detect-file-left does not hold: cycle:${cycle}: the candidate left its detect file`;

	test("a file 1.313 left stands, from its cycle on", () => {
		expect(after(filed("release", CYCLE_IDS.slice(1)), LEFT)).toEqual([]);
	});

	test("a file the candidate left after its shell ended is a finding, under either name and beside 1.313's own", () => {
		expect(after(filed("candidate", ["cycle-08"]), LEFT)).toContain(
			refuted("cycle-08"),
		);
		expect(
			after(filed("candidate", ["cycle-08"], OWN.release), LEFT),
		).toContain(refuted("cycle-08"));
		const both: Edit = (r) => {
			filed("release", ["cycle-08"])(r);
			filed("candidate", ["cycle-08"])(r);
		};
		expect(after(both, BOTH)).toContain(refuted("cycle-08"));
	});

	test("the file of a launch's live shell, which its kept session holds, is no finding", () => {
		const live: Edit = (r) => {
			for (const a of APPS) r.launches.default[a].temp.push(OWN[a]);
			filed("release", ["cycle-20"])(r);
		};
		expect(after(live, BOTH)).toEqual([]);
	});

	test("the CLI records and the privacy records judge the fact by one definition", () => {
		const fact = (causes: { id: string; fact: string }[]) =>
			causes.find((c) => c.id === "detect-file-left")?.fact;
		expect(fact(PRIVACY_CAUSES)).toBe(DETECT_LEFT_FACT);
		expect(fact(CLI_CAUSES)).toBe(DETECT_LEFT_FACT);
	});
});

describe("no cause or known break excuses a zsh left after a cycle", () => {
	// The renewed records hold no process after any cycle of either app, so
	// the tables name none, and a zsh that one cycle leaves is a finding.
	const RETIRED = "release-zsh-left-at-kill";
	const zsh =
		(app: App, cycle = "cycle-02", value = "zsh|1"): Edit =>
		(r) => {
			cycleAt(r, cycle, app).left = [value];
		};
	const broken = (path: string, app: App, value = "zsh|1") =>
		`${path}: ${app} cycle:cycle-02 left-behind: a broken rule no entry names (${value})`;
	const unnamed = `${PRIVACY_RECORD}: cycle:cycle-02 left: a difference with no named cause`;

	test("the committed records show no process left after any cycle", () => {
		for (const path of [PRIVACY_RECORD, PRIVACY_REVERSE]) {
			const text = readFileSync(join(ROOT, path), "utf8");
			const r = JSON.parse(text) as PrivacyRecord;
			for (const id of CYCLE_IDS)
				for (const a of APPS) expect(cycleAt(r, id, a).left).toEqual([]);
		}
	});

	test("the tables name neither the retired cause nor its known break", () => {
		expect(TABLES.causes.map((c) => c.id)).not.toContain(RETIRED);
		expect(TABLES.breaks.map((b) => b.id)).not.toContain(RETIRED);
	});

	test("1.313's zsh at the kill end of cycle-02, in the run that puts it first, is a finding", () => {
		expect(cycleEnd(2)).toBe("kill");
		const found = after(zsh("release"), TABLES);
		expect(found).toContain(broken(PRIVACY_RECORD, "release"));
		expect(found).toContain(unnamed);
	});

	test("the same zsh on the candidate, with another value or in the other run, is a finding", () => {
		const found = after(zsh("candidate"), TABLES);
		expect(found).toContain(broken(PRIVACY_RECORD, "candidate"));
		expect(found).toContain(unnamed);
		expect(after(zsh("release", "cycle-02", "zsh|2"), TABLES)).toContain(
			broken(PRIVACY_RECORD, "release", "zsh|2"),
		);
		const reverse = record("candidate");
		zsh("release")(reverse);
		expect(
			findings(withNames(record(), TABLES), TABLES, withNames(reverse, TABLES)),
		).toContain(broken(PRIVACY_REVERSE, "release"));
	});
});

describe("the private detect file is the one named cause", () => {
	const T = "DARWIN/T/yen-ide-detect-<n>";
	const explains = (d: Partial<Parameters<Cause["explains"]>[0]>) =>
		PRIVACY_CAUSES.filter((c) =>
			c.explains(
				{ subject: "detect", field: "", release: "", candidate: "", ...d },
				null,
			),
		).map((c) => c.id);
	const NAMED = ["detect-file-private"];
	const name = {
		field: "first_name",
		release: "yen-ide-detect-<n>-1.XXXXXX.env",
		candidate: "yen-ide-detect-<n>-1.<r>",
	};
	const mode = { field: "second_mode", release: "0644", candidate: "0600" };
	const temp = {
		subject: "launch:default",
		field: "temp",
		release: `DARWIN/T/yen-detect-<n>.env,${T}-1.XXXXXX.env`,
		candidate: `DARWIN/T/yen-detect-<n>.env,${T}-1.<r>`,
	};

	test("a whole record with 1.313's and the candidate's values stands", () => {
		const r = record();
		r.detect.candidate = {
			first_name: "yen-ide-detect-<n>-1.<r>",
			first_folder: "per-user",
			first_mode: "0600",
			second_name: "yen-ide-detect-<n>-2.<r>",
			second_mode: "0600",
		};
		cycleAt(r, "cycle-08", "release").temp.push(
			"DARWIN/T/yen-ide-detect-<n>-1.XXXXXX.env",
		);
		const other = record("candidate");
		other.detect.candidate = { ...r.detect.candidate };
		const DETECT = some("detect-file-private", "detect-file-left");
		expect(
			findings(withNames(r, DETECT), DETECT, withNames(other, DETECT)),
		).toEqual([]);
	});

	test("it names the new name and mode, and the same files under each app's name", () => {
		expect(explains(name)).toEqual(NAMED);
		expect(explains(mode)).toEqual(NAMED);
		expect(explains(temp)).toEqual(NAMED);
		expect(explains({ ...temp, subject: "cycle:cycle-03" })).toEqual(NAMED);
	});

	test("it names nothing else", () => {
		const others = [
			{ ...name, candidate: "yen-ide-detect-<n>-1.XXXXXXXX" },
			{ ...name, release: name.candidate, candidate: name.release },
			{ ...mode, candidate: "0644" },
			{ ...mode, field: "first_mode" },
			{ ...mode, subject: "files" },
			{ field: "first_folder", release: "per-user", candidate: "other" },
			{ ...temp, candidate: "DARWIN/T/yen-detect-<n>.env" },
			{ ...temp, candidate: `${temp.candidate},DARWIN/T/yen-new` },
			{ ...temp, candidate: `${temp.candidate},${T}-1.<r>` },
			{ ...temp, release: temp.candidate, candidate: temp.release },
			{ ...temp, field: "left" },
		];
		for (const d of others) expect(explains(d)).toEqual([]);
	});
});

describe("each result came while its own pinned bundle was in place", () => {
	const replace = (r: PrivacyRecord, app: App) =>
		r.steps.find((s) => s.name === `sv-replace-${app}`)?.markers ?? {};
	test("another executable, a failed signature and a missing step", () => {
		const all = resultSteps("candidate").map(
			(s) =>
				`${PRIVACY_RECORD}: ${s} ran without the pinned candidate in place`,
		);
		expect(
			after((r) => {
				replace(r, "candidate").installed_exe_sha256 =
					pins.release.executable_sha256;
			}),
		).toEqual(all);
		expect(
			after((r) => {
				replace(r, "candidate").codesign = "failed";
			}),
		).toEqual(all);
		expect(
			after((r) => {
				r.steps = r.steps.filter((s) => s.name !== "pv-ssh-release");
			}),
		).toEqual(only("no step pv-ssh-release"));
	});
	test("the last bundle put in place before the step counts", () => {
		expect(
			after((r) => {
				const i = r.steps.findIndex((s) => s.name === "pv-ssh-release");
				const [moved] = r.steps.splice(i, 1);
				if (moved) r.steps.push(moved);
			}),
		).toEqual(only("pv-ssh-release ran without the pinned release in place"));
	});
});

describe("a run that proves nothing fails", () => {
	const control: [string, Edit, string][] = [
		[
			"too few control samples",
			(r) => (r.controls.release.samples = MIN_CONTROL_SAMPLES - 1),
			`${MIN_CONTROL_SAMPLES - 1} samples`,
		],
		[
			"no TCP control",
			(r) => r.controls.release.listeners.splice(0, 1),
			"the TCP listener was not found",
		],
		[
			"no UDP control",
			(r) => r.controls.release.listeners.splice(1, 1),
			"the UDP socket was not found",
		],
		[
			"no Unix control",
			(r) => (r.controls.release.unix = []),
			"the Unix socket was not found",
		],
		[
			"no remote control",
			(r) => (r.controls.release.remotes = []),
			"the remote end was not found",
		],
		[
			"a TCP control outside loopback",
			(r) =>
				Object.assign(r.controls.release.listeners[0] ?? {}, { scope: "any" }),
			"the TCP listener was not found",
		],
		[
			"a remote control of another class",
			(r) =>
				Object.assign(r.controls.release.remotes[0] ?? {}, { class: "other" }),
			"the remote end was not found",
		],
		[
			"a remote control of another protocol",
			(r) =>
				Object.assign(r.controls.release.remotes[0] ?? {}, { proto: "UDP" }),
			"the remote end was not found",
		],
		[
			"a control process that stayed",
			(r) => (r.controls.release.left_after_end = 1),
			"a control process stayed",
		],
	];
	for (const [name, edit, why] of control)
		test(name, () =>
			expect(after(edit)).toEqual(only(`control (release): ${why}`)),
		);

	const runs: [string, (l: Launch) => void, string][] = [
		["no process", (l) => (l.pid_found = false), "no app process"],
		[
			"an earlier process",
			(l) => (l.own_before = 2),
			"2 processes of the app ran before",
		],
		[
			"another executable",
			(l) => (l.exe_sha256 = D(1)),
			"another executable was in place",
		],
		[
			"another path",
			(l) => (l.from_installed = false),
			"the app did not run from the installed bundle",
		],
		["no samples", (l) => (l.samples = 0), "0 samples of"],
		[
			"an app process that was not sampled",
			(l) => {
				const p = l.processes.find((x) => x.name === "yen");
				if (p) Object.assign(p, { sampled: false, at_end: 0 });
			},
			"the app process has no sample",
		],
		[
			"a child that was not sampled",
			(l) => {
				const p = l.processes.find((x) => x.name === "zsh");
				if (p) p.sampled = false;
			},
			"no sample of zsh",
		],
		[
			"a recorded process that stayed",
			(l) => (l.left_after_end = 1),
			"a recorded process stayed after its end",
		],
	];
	for (const [name, edit, why] of runs)
		test(`${name}, in a launch and in a cycle of both apps`, () => {
			const found = after((r) => {
				for (const app of APPS) {
					edit(r.launches.offline[app]);
					edit(cycleAt(r, "cycle-02", app));
				}
			});
			expect(found.length).toBe(4);
			for (const [i, at] of [
				"launch offline (release)",
				"cycle:cycle-02 (release)",
				"launch offline (candidate)",
				"cycle:cycle-02 (candidate)",
			].entries())
				expect(found[i]).toStartWith(`${PRIVACY_RECORD}: ${at}: ${why}`);
		});
	test("a launch that lived less than the declared time", () => {
		const short = (r: PrivacyRecord, at: Launch[]) => {
			for (const l of at) l.alive_seconds -= 1;
			return r;
		};
		expect(after((r) => void short(r, [r.launches.default.candidate]))).toEqual(
			only(
				"launch default (candidate): lived 59 s of 60, running at the end true",
			),
		);
		expect(
			after((r) => void short(r, [cycleAt(r, "cycle-07", "candidate")])),
		).toEqual(
			only(
				"cycle:cycle-07 (candidate): lived 7 s of 8, running at the end true",
			),
		);
		expect(
			after((r) => {
				for (const app of APPS) r.launches.default[app].alive_at_end = false;
			}),
		).toEqual([
			...only(
				"launch default (release): lived 60 s of 60, running at the end false",
			),
			...only(
				"launch default (candidate): lived 60 s of 60, running at the end false",
			),
		]);
	});
	test("a long launch needs more samples than a cycle", () => {
		expect(
			after((r) => {
				r.launches.default.release.samples = MIN_SAMPLES - 1;
			}),
		).toEqual(
			only(
				`launch default (release): ${MIN_SAMPLES - 1} samples of ${MIN_SAMPLES}`,
			),
		);
	});
	for (const field of ["points", "lines"] as const)
		test(`a cycle whose load has no ${field}`, () =>
			expect(
				after((r) => {
					cycleAt(r, "cycle-03", "release").load[field] = 0;
				}),
			).toEqual(only("cycle:cycle-03 (release): no output load ran")));

	test("a snapshot without a session file or without its readable control", () => {
		for (let i = 0; i < 6; i++)
			expect(
				after((r) => {
					for (const app of APPS) r.files[app].splice(i, 1);
				}).map((f) => f.replace(/: no (folder|socket|file) .*/, ": gone")),
			).toEqual([
				...only("files (release): gone"),
				...only("files (candidate): gone"),
			]);
		const why = only(
			"files (release): the control file was not found readable",
		);
		expect(after((r) => (r.file_control.release = null))).toEqual(why);
		expect(
			after((r) => {
				(r.file_control.release as FileFact).read = false;
			}),
		).toEqual(why);
		expect(
			after((r) => {
				(r.file_control.release as FileFact).path = "TMP/yen-other";
			}),
		).toEqual(why);
	});

	const offline: [string, (o: Offline) => void, string][] = [
		["route before", (o) => (o.route.before = "no"), "no route before"],
		[
			"route during",
			(o) => (o.route.during = "yes"),
			"a route at the start of the launch",
		],
		[
			"route end",
			(o) => (o.route.end = "yes"),
			"a route at the end of the launch",
		],
		["route after", (o) => (o.route.after = "no"), "no route after"],
		...(["before", "after"] as const).flatMap(
			(k): [string, (o: Offline) => void, string][] => [
				[
					`exit ${k}`,
					(o) => (o.probes[k] = { exit: 6, status: 200 }),
					`the request did not work ${k}`,
				],
				[
					`status ${k}`,
					(o) => (o.probes[k] = { exit: 0, status: 302 }),
					`the request did not work ${k}`,
				],
			],
		),
		...(["during", "end"] as const).flatMap(
			(k): [string, (o: Offline) => void, string][] => [
				[
					`exit ${k}`,
					(o) => (o.probes[k] = { exit: 0, status: 0 }),
					`the request did not fail at the ${k === "during" ? "start" : "end"}`,
				],
				[
					`status ${k}`,
					(o) => (o.probes[k] = { exit: 28, status: 200 }),
					`the request did not fail at the ${k === "during" ? "start" : "end"}`,
				],
			],
		),
	];
	for (const [name, edit, why] of offline)
		test(`offline: ${name}`, () =>
			expect(after((r) => edit(r.offline.candidate))).toEqual(
				only(`offline (candidate): ${why}`),
			));

	test("an SSH case that never started, never reached the server or could ask", () => {
		const ssh = (r: PrivacyRecord, id: string) =>
			r.ssh.release.cases[id] as SshResult;
		for (const exit of [126, 127])
			expect(
				after((r) => {
					ssh(r, "list-unknown").exit = exit;
				}),
			).toContain(
				`${PRIVACY_RECORD}: ssh list-unknown (release): did not start`,
			);
		expect(
			after((r) => {
				ssh(r, "list-unknown").connections = 0;
			}),
		).toContain(
			`${PRIVACY_RECORD}: ssh list-unknown (release): never reached the server`,
		);
		expect(
			after((r) => {
				ssh(r, "list-trusted").sign_ins = 0;
			}),
		).toContain(
			`${PRIVACY_RECORD}: ssh list-trusted (release): the trusted control did not sign in`,
		);
		expect(after((r) => (r.ssh.release.terminal = "yes"))).toEqual(
			only("ssh (release): the command had a terminal to ask on"),
		);
		expect(after((r) => (r.ssh.release.exe_sha256 = D(1)))).toEqual(
			only("ssh (release): another executable was in place"),
		);
	});
});

/** One edit per broken rule, made on one app's facts. */
const BREAKS: [string, string, (r: PrivacyRecord, app: App) => void][] = [
	[
		"listener",
		"launch:default",
		(r, a) =>
			r.launches.default[a].listeners.push({
				name: "yen",
				proto: "TCP",
				scope: "loopback",
			}),
	],
	...["other", "private"].map(
		(cls): [string, string, (r: PrivacyRecord, app: App) => void] => [
			"remote",
			"launch:sessions",
			(r, a) =>
				r.launches.sessions[a].remotes.push({
					name: "yen",
					proto: "TCP",
					class: cls,
				}),
		],
	),
	[
		"crash-record",
		"launch:offline",
		(r, a) => (r.launches.offline[a].crash_new = 1),
	],
	[
		"crash-record",
		"launch:offline",
		(r, a) => (r.launches.offline[a].ips_new = 1),
	],
	[
		"no-prompt",
		"launch:offline",
		(r, a) => (r.launches.offline[a].prompt_seconds = null),
	],
	[
		"end",
		"launch:default",
		(r, a) => (r.launches.default[a].ended_by = "term-timeout"),
	],
	[
		"end",
		"cycle:cycle-02",
		(r, a) => (cycleAt(r, "cycle-02", a).ended_by = "term"),
	],
	[
		"left-behind",
		"launch:default",
		(r, a) => (r.launches.default[a].left = ["zsh|1"]),
	],
	[
		"left-behind",
		"cycle:cycle-20",
		(r, a) => (cycleAt(r, "cycle-20", a).left = ["perl|1"]),
	],
	[
		"load-stalled",
		"cycle:cycle-04",
		(r, a) => (cycleAt(r, "cycle-04", a).load.age_seconds = 2.1),
	],
	...(["read", "write", "acl"] as const).map(
		(k): [string, string, (r: PrivacyRecord, app: App) => void] => [
			"file-exposed",
			ZMX,
			(r, a) => ((r.files[a][0] as FileFact)[k] = true),
		],
	),
	[
		"file-exposed",
		ZMX,
		(r, a) => ((r.files[a][0] as FileFact).owner = "other"),
	],
	...(
		[
			["ssh-exit", { exit: 0 }],
			["known-hosts-written", { known_hosts_same: false }],
			["ssh-asked", { asked: true }],
			["host-key-taken", { sign_ins: 1 }],
			["ssh-message", { said: "none" }],
		] as [string, Partial<SshResult>][]
	).map(
		([rule, over]): [string, string, (r: PrivacyRecord, app: App) => void] => [
			rule,
			"ssh:attach-changed",
			(r, a) =>
				Object.assign(r.ssh[a].cases["attach-changed"] as SshResult, over),
		],
	),
];

describe("a broken rule is a finding for its app, even when both apps share it", () => {
	const explain: Tables = {
		causes: [{ id: "t", fact: "a test cause", explains: () => true }],
		breaks: [{ id: "k", fact: "a test entry", names: () => true }],
	};
	for (const [i, [rule, subject, edit]] of BREAKS.entries())
		test(`${rule} at ${subject} (${i})`, () => {
			const name = (a: App) => `${PRIVACY_RECORD}: ${a} ${subject} ${rule}`;
			const shared = after((r) => {
				for (const a of APPS) edit(r, a);
			});
			expect(shared.length).toBe(2);
			for (const [n, a] of APPS.entries())
				expect(shared[n]).toStartWith(
					`${name(a)}: a broken rule no entry names`,
				);
			// Named in the table, only the candidate's own break stays a finding.
			const mine = after((r) => edit(r, "candidate"), explain);
			expect(mine).toContain(
				`${name("candidate")}: the candidate breaks a rule 1.313 keeps`,
			);
			expect(after((r) => edit(r, "release"), explain)).toEqual([]);
		});
	test("a cycle must end as the plan says, not as the record says it planned", () => {
		expect(
			after((r) => {
				for (const a of APPS)
					Object.assign(cycleAt(r, "cycle-02", a), {
						end: "term",
						ended_by: "term",
					});
			}),
		).toEqual(
			APPS.flatMap((a) =>
				only(`${a} cycle:cycle-02 end: a broken rule no entry names (term)`),
			),
		);
	});
	test("Apple, loopback and the update host are allowed remote ends", () => {
		expect(
			after((r) => {
				for (const a of APPS)
					r.launches.default[a].remotes = [
						"apple",
						"loopback",
						"update-host",
					].map((c) => ({ name: "yen", proto: "TCP", class: c }));
			}),
		).toEqual([]);
	});
	test("another broken rule of 1.313 does not excuse the candidate's", () => {
		expect(
			after((r) => {
				r.launches.default.release.ips_new = 1;
				r.launches.offline.candidate.ips_new = 1;
			}, explain),
		).toEqual(
			only(
				"candidate launch:offline crash-record: the candidate breaks a rule 1.313 keeps",
			),
		);
	});
	describe("a launch with sessions on keeps one daemon and its one shell", () => {
		const SESSION = ["zmx-<hex>|1", "zsh|1"];
		const leaves = (id: LaunchId, left: string[]) =>
			after((r) => {
				for (const a of APPS) r.launches[id][a].left = left;
			});
		const broken = (subject: string, left: string[]) =>
			APPS.flatMap((a) =>
				only(
					`${a} ${subject} left-behind: a broken rule no entry names (${left.join(",")})`,
				),
			);

		// The release identity keeps sessions with no preference set, and each
		// watched launch has no preference or one that says yes.
		for (const id of LAUNCHES)
			test(`launch:${id}`, () => {
				expect(leaves(id, SESSION)).toEqual([]);
				for (const more of [
					["zmx-<hex>|2", "zsh|1"],
					["zmx-<hex>|1", "zsh|2"],
					["find|1", "zmx-<hex>|1", "zsh|1"],
					["zmx-<hex>|1"],
					["zsh|1"],
					["zmx|1", "zsh|1"],
				])
					expect(leaves(id, more)).toEqual(broken(`launch:${id}`, more));
			});

		test("a cycle turns sessions off and keeps nothing", () => {
			expect(
				after((r) => {
					for (const a of APPS) cycleAt(r, "cycle-05", a).left = SESSION;
				}),
			).toEqual(broken("cycle:cycle-05", SESSION));
		});

		test("the preference decides, and without one the release identity's default", () => {
			const KEY = "com.yenchat.yen.persistentSessions";
			expect(sessionsOn([])).toBe(true);
			expect(sessionsOn([["SUEnableAutomaticChecks", false]])).toBe(true);
			expect(sessionsOn([[KEY, true]])).toBe(true);
			expect(sessionsOn([[KEY, false]])).toBe(false);
			const swift = readFileSync(
				join(
					ROOT,
					"yen-terminal/overlays/macos/Sources/Features/Sessions/PersistentSessions.swift",
				),
				"utf8",
			);
			expect(swift).toContain(`enabledDefaultsKey = "${KEY}"`);
			expect(swift).toContain('releaseBundleIdentifier = "com.yenchat.yen"');
			expect(swift).toContain(
				"return bundleIdentifier == releaseBundleIdentifier",
			);
		});
	});
	test("a break the record does not state, states with another value, or that no fact shows", () => {
		const edit: Edit = (r) => {
			for (const a of APPS) r.launches.default[a].left = ["zsh|1"];
		};
		const tables = { causes: [], breaks: explain.breaks };
		expect(after(edit, tables)).toEqual([]);
		const r = record();
		edit(r);
		expect(findings(r, tables)).toEqual(
			APPS.flatMap((a) =>
				only(
					`${a} launch:default left-behind: a broken rule the record does not state`,
				),
			),
		);
		const s = withNames(r, tables);
		(s.breaks[0] as Break).value = "zsh|2";
		expect(findings(s, tables)).toEqual([
			...only(
				"release launch:default left-behind: a broken rule the record does not state",
			),
			...only(
				"release launch:default left-behind: a stated broken rule the facts do not show",
			),
		]);
	});
	test("an entry that names no broken rule", () => {
		expect(findings(record(), { causes: [], breaks: explain.breaks })).toEqual([
			"known break k names no broken rule",
		]);
	});
});

/** One edit per field the two apps are compared by, on the candidate only. */
const FIELDS: [string, string, Edit][] = [
	...(
		[
			["alive_at_end", { alive_at_end: false }],
			["prompt", { prompt_seconds: null }],
			["ended_by", { ended_by: "died" }],
			["crash_new", { crash_new: 1 }],
			["ips_new", { ips_new: 1 }],
			["installer_new", { installer_new: 1 }],
			["listeners", { listeners: [{ name: "a", proto: "TCP", scope: "any" }] }],
			["remotes", { remotes: [] }],
			["unix", { unix: [] }],
			["left", { left: ["zsh|1"] }],
			["temp", { temp: [] }],
		] as [string, Partial<Launch>][]
	).flatMap(([field, over]): [string, string, Edit][] => [
		[
			"launch:sessions",
			field,
			(r) => Object.assign(r.launches.sessions.candidate, over),
		],
		[
			"cycle:cycle-09",
			field,
			(r) => Object.assign(cycleAt(r, "cycle-09", "candidate"), over),
		],
	]),
	[
		"cycle:cycle-09",
		"load",
		(r) => (cycleAt(r, "cycle-09", "candidate").load.age_seconds = 3),
	],
	...(["name", "owner", "at_end"] as const).map((k): [string, string, Edit] => [
		"launch:default",
		"processes",
		(r) =>
			Object.assign(r.launches.default.candidate.processes[0] ?? {}, {
				[k]: k === "at_end" ? 2 : "x",
			}),
	]),
	...(["type", "mode", "owner", "group", "read", "write", "acl"] as const).map(
		(k): [string, string, Edit] => [
			"files",
			`${ZMX}/logs`,
			(r) =>
				Object.assign(r.files.candidate[5] as FileFact, {
					[k]: ["read", "write", "acl"].includes(k) ? true : "x",
				}),
		],
	),
	...(
		[
			"first_name",
			"first_folder",
			"first_mode",
			"second_name",
			"second_mode",
		] as const
	).map((k): [string, string, Edit] => [
		"detect",
		k,
		(r) => Object.assign(r.detect.candidate ?? {}, { [k]: "x" }),
	]),
	...(
		[
			["exit", 1],
			["known_hosts_same", false],
			["connections", 2],
			["sign_ins", 1],
			["asked", true],
			["said", "x"],
		] as [string, unknown][]
	).map(([k, v]): [string, string, Edit] => [
		"ssh:list-unknown",
		k,
		(r) =>
			Object.assign(r.ssh.candidate.cases["list-unknown"] ?? {}, { [k]: v }),
	]),
];

describe("each field the two apps are compared by", () => {
	for (const [i, [subject, field, edit]] of FIELDS.entries())
		test(`${subject} ${field} (${i})`, () => {
			expect(after(edit)).toContain(
				`${PRIVACY_RECORD}: ${subject} ${field}: a difference with no named cause`,
			);
		});
	test("a file only one app made is a difference", () => {
		expect(
			after((r) => {
				r.files.candidate.push(file("HOME/.cache/yen", "folder", "0700"));
			}),
		).toEqual(only("files HOME/.cache/yen: a difference with no named cause"));
	});
	test("a short-lived process and the memory are facts, not differences", () => {
		expect(
			after((r) => {
				r.launches.default.candidate.processes.splice(1, 1);
				r.launches.default.candidate.rss_kib = 5;
				r.launches.default.candidate.prompt_seconds = 9;
			}),
		).toEqual([]);
	});
});

describe("a difference stands only as the facts show it and with a cause", () => {
	const edit: Edit = (r) => {
		r.launches.default.candidate.temp = [];
	};
	const cause = (over: Partial<Cause> = {}): Tables => ({
		causes: [
			{
				id: "t",
				fact: "a test cause",
				explains: (d) => d.field === "temp" && d.candidate === "",
				...over,
			},
		],
		breaks: [],
	});
	test("named and stated", () => expect(after(edit, cause())).toEqual([]));
	for (const field of ["release", "candidate", "cause"] as const)
		test(`another stated ${field}`, () => {
			const r = record();
			edit(r);
			const s = withNames(r, cause());
			(s.differences[0] as Difference)[field] = "x";
			expect(findings(s, cause())).toEqual([
				...only("launch:default temp: a difference the record does not state"),
				...only(
					"launch:default temp: a stated difference the facts do not show",
				),
			]);
		});
	test("a cause that explains nothing", () => {
		expect(findings(record(), cause())).toEqual([
			"cause t explains no difference",
		]);
	});
	test("a cause that follows the run order must show in both runs, on the app that ran first", () => {
		const order = cause({
			order: true,
			explains: (d, first) => first !== null && d[first] === "",
		});
		const r = record();
		r.launches.default.release.temp = [];
		const v = record("candidate");
		v.launches.default.candidate.temp = [];
		expect(findings(withNames(r, order), order, withNames(v, order))).toEqual(
			[],
		);
		expect(findings(withNames(r, order), order)).toEqual([
			`${PRIVACY_REVERSE}: cause t follows the run order, and this run does not show it`,
		]);
	});
});

describe("the parsers read the guest's markers", () => {
	test("two entries of one general path keep the weakest facts", () => {
		const kv = new Map([
			["file_count", "2"],
			["file_1", "file|0600|self|staff|no|no|no|TMP/yen-ls.aaaaaaaa"],
			["file_2", "file|0644|root|other|yes|yes|yes|TMP/yen-ls.bbbbbbbb"],
		]);
		expect(filesOf(kv)).toEqual([
			{
				path: "TMP/yen-ls.<r>",
				type: "file",
				mode: "0644",
				owner: "mixed",
				group: "mixed",
				read: true,
				write: true,
				acl: true,
			},
		]);
	});
	test("a missing marker throws, it is never a zero", () => {
		expect(() => launchOf(new Map([["pid_found", "yes"]]))).toThrow();
		expect(() => sshOf(new Map())).toThrow();
		expect(() => listOf(new Map([["left_count", "1"]]), "left")).toThrow();
	});
	test("an SSH marker and an offline marker", () => {
		const kv = new Map(
			SSH_CASES.map((c): [string, string] => [
				`ssh_${c.id.replace("-", "_")}`,
				"11|yes|1|0|no|unknown",
			]),
		);
		expect(sshOf(kv)["list-unknown"]).toEqual({
			exit: 11,
			known_hosts_same: true,
			connections: 1,
			sign_ins: 0,
			asked: false,
			said: "unknown",
		});
		const probes = ["before", "during", "end", "after"].map(
			(k): [string, string] => [`probe_${k}`, "6|000"],
		);
		const o = offlineOf(new Map(probes));
		expect(o.probes.during).toEqual({ exit: 6, status: 0 });
		expect(o.route.before).toBe("none");
		// An absent probe is not a failed request.
		expect(() => offlineOf(new Map(probes.slice(1)))).toThrow();
	});
});
