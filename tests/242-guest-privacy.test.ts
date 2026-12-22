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
	CYCLE_IDS,
	CYCLE_SECONDS,
	type Cycle,
	controlScript,
	cycleEnd,
	FILE_CONTROL_PATH,
	type FileFact,
	filesOf,
	generalPath,
	LAUNCHES,
	type Launch,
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
	checkFindings,
	PRIVACY_RECORD,
	type PrivacyRecord,
	RESULT_STEPS,
	sessionsOn,
} from "../scripts/rebuild/lib/guest-privacy-check";
import {
	CONTROL_PL,
	FILES_PL,
	LEFT_PL,
	LOAD_PL,
	TRACK_PL,
} from "../scripts/rebuild/lib/guest-privacy-tools";
import { keyValues } from "../scripts/rebuild/lib/guest-remote";
import { copyPins, putPins } from "./fixtures/signed-copy";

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

describe("the pane shell's fragment records the first prompt", () => {
	function zshRun(body: string): void {
		const r = spawnSync("/bin/zsh", ["-f", "-c", body], {
			encoding: "utf8",
			env: { NODE_ENV: "test", HOME: temp, PATH: "/usr/bin:/bin" },
		});
		expect([r.status, r.stderr]).toEqual([0, ""]);
	}

	test("one prompt per shell, whatever the number of prompts it draws", () => {
		const dir = join(temp, "pane");
		mkdirSync(dir);
		writeFileSync(join(dir, "label"), "sessions\n");
		zshRun(`umask 022
${privacyRcFragment(dir)}
for f in $precmd_functions; do $f; done
for f in $precmd_functions; do $f; done`);
		expect(readFileSync(join(dir, "prompts.txt"), "utf8")).toMatch(
			/^sessions \d+ \d+\.\d+\n$/,
		);
		expect(readdirSync(dir).sort()).toEqual(["label", "prompts.txt"]);
	});
});

describe("the guest scripts", () => {
	const scripts = [
		toolsScript(),
		sshServerScript(),
		controlScript(),
		offlineStartScript(),
		sshCasesScript(),
		...[...LAUNCHES, "cycle-01", "cycle-02"].flatMap((l) => [
			resetScript(l),
			launchScript(l),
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
		expect(() => resetScript("cycle-99")).toThrow();
		expect(() => launchScript("cycle-99")).toThrow();
	});
	test("a PID, a digest and a random suffix in a path become general", () => {
		expect(
			generalPath("zmx/0f8fad5b-d9cb-469f-a165-70867728950e.log-12345"),
		).toBe("zmx/<uuid>.log-<n>");
		expect(generalPath("HOME/zmx/bin/zmx-a712610bc4cd166f")).toBe(
			"HOME/zmx/bin/zmx-<hex>",
		);
		expect(generalPath("TMP/yen-ls.aB3dE6gH")).toBe("TMP/yen-ls.<r>");
	});
});

// ---- the rules ----

const ROOT = join(import.meta.dir, "..");
const pins = copyPins(ROOT);
const EXE = pins.candidate.executable_sha256;
const D = (n: number) => n.toString(16).padStart(64, "0");

const proc = (name: string, at_end: number, owner = "self") => ({
	name,
	owner,
	sampled: owner === "self" && at_end > 0,
	at_end,
});

/** A launch with persistent sessions on, in which every rule holds. */
function launch(): Launch {
	return {
		alive_seconds: WATCH_SECONDS,
		alive_at_end: true,
		samples: 30,
		processes: [
			proc("login", 1, "root"),
			proc("sh", 0),
			proc("yen", 1),
			proc("zmx-<hex>", 2),
			proc("zsh", 1),
		],
		listeners: [],
		remotes: [{ name: "yen", proto: "TCP", class: "update-host" }],
		unix: ["yen|/var/run/example"],
		own_before: 0,
		pid_found: true,
		exe_sha256: EXE,
		from_installed: true,
		prompt_seconds: 2.5,
		ended_by: "term",
		crash_new: 0,
		ips_new: 0,
		installer_new: 0,
		left: ["zmx-<hex>|1", "zsh|1"],
		left_after_end: 0,
		temp: [],
		rss_kib: 100_000,
	};
}

function cycle(i: number): Cycle {
	const end = cycleEnd(i + 1);
	return {
		...launch(),
		alive_seconds: CYCLE_SECONDS,
		samples: MIN_CYCLE_SAMPLES,
		processes: [
			proc("login", 1, "root"),
			proc("perl", 1),
			proc("yen", 1),
			proc("zsh", 1),
		],
		left: [],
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

/** A complete record in which the candidate keeps every rule. */
function record(): PrivacyRecord {
	const ok = { exit: 0, status: 200 };
	const no = { exit: 6, status: 0 };
	return {
		kind: "guest-privacy",
		id: "privacy",
		evidence: "executed",
		finished: true,
		generator: "scripts/rebuild/12-guest-privacy.ts --run",
		plan_sha256: planSha256(),
		candidate: {
			...pins.candidate,
			archive_sha256: D(5),
			codesign: "verified",
			gatekeeper: "accepted",
			signature: "other",
		},
		boot: {},
		cleanup: { deleted: true },
		host_before: {},
		idle_wait_seconds: 0,
		steps: [
			{ name: "pv-ssh-server", markers: { server_owner: "self" } },
			{
				name: "sv-replace-candidate",
				markers: { codesign: "verified", installed_exe_sha256: EXE },
			},
			...RESULT_STEPS.map((name) => ({ name, markers: {} })),
		],
		control: {
			alive_seconds: 6,
			alive_at_end: true,
			samples: MIN_CONTROL_SAMPLES,
			processes: [],
			listeners: [
				{ name: "perl", proto: "TCP", scope: "loopback" },
				{ name: "perl", proto: "UDP", scope: "loopback" },
			],
			remotes: [{ name: "perl", proto: "TCP", class: "apple" }],
			unix: ["perl|/Users/Shared/yen-run/pv/out/control.sock"],
			left_after_end: 0,
		},
		launches: { default: launch(), sessions: launch(), offline: launch() },
		cycles: Object.fromEntries(CYCLE_IDS.map((id, i) => [id, cycle(i)])),
		files: [
			file(ZMX, "folder", "0700"),
			file(`${ZMX}/<uuid>`, "socket", "0755"),
			file(`${ZMX}/<uuid>.owner`, "file", "0644"),
			file(`${ZMX}/<uuid>.tty`, "file", "0600"),
			file(`${ZMX}/<uuid>.zmx`, "file", "0644"),
			file(`${ZMX}/logs`, "folder", "0700"),
		],
		file_control: { ...file(FILE_CONTROL_PATH, "file", "0644"), read: true },
		ssh: {
			exe_sha256: EXE,
			terminal: "no",
			cases: Object.fromEntries(SSH_CASES.map((c) => [c.id, sshResult(c)])),
		},
		offline: {
			route: { before: "yes", during: "no", end: "no", after: "yes" },
			probes: { before: ok, during: no, end: no, after: ok },
		},
		left_open: { ...LEFT_OPEN },
	};
}

let trees = 0;
/** A tree with the pins and, when given, the record. */
function tree(rec: PrivacyRecord | null): string {
	const root = join(temp, `t${trees++}`);
	putPins(ROOT, root);
	if (rec) {
		const path = join(root, PRIVACY_RECORD);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, canonicalJson(rec));
	}
	return root;
}
const findings = (rec: PrivacyRecord | null, forbid: string[] = []) =>
	checkFindings(tree(rec), forbid).findings;

type Edit = (r: PrivacyRecord) => void;
/** The findings of the complete record after one edit. */
function after(edit: Edit): string[] {
	const r = record();
	edit(r);
	return findings(r);
}
const only = (...texts: string[]) =>
	texts.map((text) => `${PRIVACY_RECORD}: ${text}`);

function cycleAt(r: PrivacyRecord, id: string): Cycle {
	const c = r.cycles[id];
	if (!c) throw new Error(`no ${id}`);
	return c;
}

describe("a complete record in which the candidate keeps the rules stands", () => {
	test("no finding, and the receipt counts what was judged", () => {
		expect(checkReport(tree(record()), [])).toEqual({
			status: 0,
			errors: [],
			receipt:
				"RAN|guest-privacy|records=1 launches=3 cycles=20 files=6 ssh=5 findings=0",
		});
	});
	test("a missing record fails the report", () => {
		const why = only("no committed record");
		expect(checkReport(tree(null), [])).toEqual({
			status: 1,
			errors: why.map((f) => `FAIL ${f}`),
			receipt:
				"FAIL|guest-privacy|records=0 launches=0 cycles=0 files=0 ssh=0 findings=1",
		});
	});
	test("the committed record", () => {
		expect(checkFindings(ROOT, []).findings).toEqual([]);
	});
});

describe("a record of another app or plan, or an unfinished one, is refused", () => {
	const cases: [string, Edit, string][] = [
		["tar", (r) => (r.candidate.tar_sha256 = D(1)), "not the pinned candidate"],
		[
			"manifest",
			(r) => (r.candidate.manifest_sha256 = D(1)),
			"not the pinned candidate",
		],
		["commit", (r) => (r.candidate.commit = "0"), "not the pinned candidate"],
		[
			"candidate executable",
			(r) => (r.candidate.executable_sha256 = D(1)),
			"not the pinned candidate",
		],
		[
			"kind",
			(r) => (r.kind = "guest-other"),
			"the record's kind is guest-other",
		],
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
		expect(findings(r, ["guesthost"])).toEqual(only("forbidden name"));
	});
});

describe("a planned result that is missing is named", () => {
	const cases: [string, Edit][] = [
		["control", (r) => Reflect.deleteProperty(r, "control")],
		["launch default", (r) => Reflect.deleteProperty(r.launches, "default")],
		["cycle cycle-20", (r) => Reflect.deleteProperty(r.cycles, "cycle-20")],
		["file snapshot", (r) => Reflect.deleteProperty(r, "files")],
		[
			"ssh list-changed",
			(r) => Reflect.deleteProperty(r.ssh.cases, "list-changed"),
		],
		["offline proof", (r) => Reflect.deleteProperty(r, "offline")],
	];
	for (const [name, edit] of cases)
		test(name, () => expect(after(edit)).toEqual(only(`${name}: no result`)));
});

describe("each result came while the pinned candidate was in place", () => {
	const replaced = (r: PrivacyRecord) =>
		r.steps.find((s) => s.name === "sv-replace-candidate")?.markers ?? {};
	const all = only(
		...RESULT_STEPS.map(
			(s) => `${s} ran without the pinned candidate in place`,
		),
	);
	test("another executable, a failed signature and a missing step", () => {
		expect(
			after((r) => {
				replaced(r).installed_exe_sha256 = pins.release.executable_sha256;
			}),
		).toEqual(all);
		expect(
			after((r) => {
				replaced(r).codesign = "failed";
			}),
		).toEqual(all);
		expect(
			after((r) => {
				r.steps = r.steps.filter((s) => s.name !== "pv-ssh");
			}),
		).toEqual(only("no step pv-ssh"));
	});
	test("the last bundle put in place before the step counts", () => {
		expect(
			after((r) => {
				r.steps.splice(r.steps.length - 1, 0, {
					name: "sv-replace-release",
					markers: {
						codesign: "verified",
						installed_exe_sha256: pins.release.executable_sha256,
					},
				});
			}),
		).toEqual(only("pv-ssh ran without the pinned candidate in place"));
	});
});

describe("a run that proves nothing fails", () => {
	const control: [string, Edit, string][] = [
		[
			"too few control samples",
			(r) => (r.control.samples = MIN_CONTROL_SAMPLES - 1),
			`${MIN_CONTROL_SAMPLES - 1} samples`,
		],
		[
			"no TCP control",
			(r) => r.control.listeners.splice(0, 1),
			"the TCP listener was not found",
		],
		[
			"no UDP control",
			(r) => r.control.listeners.splice(1, 1),
			"the UDP socket was not found",
		],
		[
			"no Unix control",
			(r) => (r.control.unix = []),
			"the Unix socket was not found",
		],
		[
			"no remote control",
			(r) => (r.control.remotes = []),
			"the remote end was not found",
		],
		[
			"a TCP control outside loopback",
			(r) => Object.assign(r.control.listeners[0] ?? {}, { scope: "any" }),
			"the TCP listener was not found",
		],
		[
			"a remote control of another class",
			(r) => Object.assign(r.control.remotes[0] ?? {}, { class: "other" }),
			"the remote end was not found",
		],
		[
			"a remote control of another protocol",
			(r) => Object.assign(r.control.remotes[0] ?? {}, { proto: "UDP" }),
			"the remote end was not found",
		],
		[
			"a control process that stayed",
			(r) => (r.control.left_after_end = 1),
			"a control process stayed",
		],
	];
	for (const [name, edit, why] of control)
		test(name, () => expect(after(edit)).toEqual(only(`control: ${why}`)));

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
		test(`${name}, in a launch and in a cycle`, () => {
			for (const [at, pick] of [
				["launch offline", (r: PrivacyRecord) => r.launches.offline],
				["cycle cycle-02", (r: PrivacyRecord) => cycleAt(r, "cycle-02")],
			] as const)
				expect(after((r) => edit(pick(r)))[0]).toStartWith(
					`${PRIVACY_RECORD}: ${at}: ${why}`,
				);
		});
	test("a launch that lived less than the declared time, or not to its end", () => {
		expect(
			after((r) => {
				r.launches.default.alive_seconds -= 1;
			}),
		).toEqual(
			only("launch default: lived 59 s of 60, running at the end true"),
		);
		expect(
			after((r) => {
				cycleAt(r, "cycle-07").alive_seconds -= 1;
			}),
		).toEqual(only("cycle cycle-07: lived 7 s of 8, running at the end true"));
		expect(
			after((r) => {
				r.launches.default.alive_at_end = false;
			}),
		).toEqual(
			only("launch default: lived 60 s of 60, running at the end false"),
		);
	});
	test("a long launch needs more samples than a cycle", () => {
		expect(
			after((r) => {
				r.launches.default.samples = MIN_SAMPLES - 1;
			}),
		).toEqual(
			only(`launch default: ${MIN_SAMPLES - 1} samples of ${MIN_SAMPLES}`),
		);
	});
	for (const field of ["points", "lines"] as const)
		test(`a cycle whose load has no ${field}`, () =>
			expect(
				after((r) => {
					cycleAt(r, "cycle-03").load[field] = 0;
				}),
			).toEqual(only("cycle cycle-03: no output load ran")));

	test("a snapshot without a session file or without its readable control", () => {
		for (let i = 0; i < 6; i++)
			expect(
				after((r) => {
					r.files.splice(i, 1);
				}).map((f) => f.replace(/: no (folder|socket|file) .*/, ": gone")),
			).toEqual(only("files: gone"));
		const why = only("files: the control file was not found readable");
		expect(after((r) => (r.file_control = null))).toEqual(why);
		expect(
			after((r) => {
				(r.file_control as FileFact).read = false;
			}),
		).toEqual(why);
		expect(
			after((r) => {
				(r.file_control as FileFact).path = "TMP/yen-other";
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
			expect(after((r) => edit(r.offline))).toEqual(only(`offline: ${why}`)));

	test("an SSH case that never started, never reached the server or could ask", () => {
		const ssh = (r: PrivacyRecord, id: string) => r.ssh.cases[id] as SshResult;
		for (const exit of [126, 127])
			expect(
				after((r) => {
					ssh(r, "list-unknown").exit = exit;
				}),
			).toContain(`${PRIVACY_RECORD}: ssh list-unknown: did not start`);
		expect(
			after((r) => {
				ssh(r, "list-unknown").connections = 0;
			}),
		).toContain(
			`${PRIVACY_RECORD}: ssh list-unknown: never reached the server`,
		);
		expect(
			after((r) => {
				ssh(r, "list-trusted").sign_ins = 0;
			}),
		).toContain(
			`${PRIVACY_RECORD}: ssh list-trusted: the trusted control did not sign in`,
		);
		expect(after((r) => (r.ssh.terminal = "yes"))).toEqual(
			only("ssh: the command had a terminal to ask on"),
		);
		expect(after((r) => (r.ssh.exe_sha256 = D(1)))).toEqual(
			only("ssh: another executable was in place"),
		);
	});
});

/** One edit per broken rule and what the check says of it. */
const BREAKS: [string, Edit, string][] = [
	[
		"a listener",
		(r) =>
			r.launches.default.listeners.push({
				name: "yen",
				proto: "TCP",
				scope: "loopback",
			}),
		"launch default: listens: yen TCP loopback",
	],
	...["other", "private"].map((cls): [string, Edit, string] => [
		`a remote end of class ${cls}`,
		(r) =>
			r.launches.sessions.remotes.push({
				name: "yen",
				proto: "TCP",
				class: cls,
			}),
		`launch sessions: another remote end: yen TCP ${cls}`,
	]),
	[
		"a YEN crash record",
		(r) => (r.launches.offline.crash_new = 1),
		"launch offline: 1 crash records",
	],
	[
		"a system crash report",
		(r) => (cycleAt(r, "cycle-11").ips_new = 1),
		"cycle cycle-11: 1 crash records",
	],
	[
		"no prompt",
		(r) => (r.launches.offline.prompt_seconds = null),
		"launch offline: no prompt",
	],
	[
		"an app that hung at its end",
		(r) => (r.launches.default.ended_by = "term-timeout"),
		"launch default: ended by term-timeout, not term",
	],
	[
		"a cycle that did not end as the plan says, whatever the record says it planned",
		(r) =>
			Object.assign(cycleAt(r, "cycle-02"), { end: "term", ended_by: "term" }),
		"cycle cycle-02: ended by term, not kill",
	],
	[
		"a request for developer tools",
		(r) => (r.launches.default.installer_new = 1),
		"launch default: asked to install developer tools",
	],
	[
		"a temporary file",
		(r) => (cycleAt(r, "cycle-09").temp = ["DARWIN/T/yen-x"]),
		"cycle cycle-09: left temporary files: DARWIN/T/yen-x",
	],
	[
		"a stalled load",
		(r) => (cycleAt(r, "cycle-04").load.age_seconds = 2.1),
		"cycle cycle-04: the output load stood still for 2.1 s",
	],
	...(
		[
			["read", { read: true }, "read"],
			["write", { write: true }, "write"],
			["acl", { acl: true }, "access list"],
			["owner", { owner: "other" }, "owner other"],
		] as [string, Partial<FileFact>, string][]
	).map(([name, over, why]): [string, Edit, string] => [
		`a file open by ${name}`,
		(r) => Object.assign(r.files[0] ?? {}, over),
		`files: ${ZMX} is open to another user: ${why}`,
	]),
	...(
		[
			["exit", { exit: 0 }, "exit 0, not 15"],
			["known hosts", { known_hosts_same: false }, "known_hosts changed"],
			["question", { asked: true }, "asked whether to trust the key"],
			["sign-in", { sign_ins: 1 }, "signed in past the host key"],
			["message", { said: "none" }, "said none, not changed"],
		] as [string, Partial<SshResult>, string][]
	).map(([name, over, why]): [string, Edit, string] => [
		`an SSH ${name}`,
		(r) => Object.assign(r.ssh.cases["attach-changed"] ?? {}, over),
		`ssh attach-changed: ${why}`,
	]),
];

describe("a broken rule is a finding", () => {
	for (const [name, edit, why] of BREAKS)
		test(name, () => expect(after(edit)).toEqual(only(why)));

	test("Apple, loopback and the update host are allowed remote ends", () => {
		expect(
			after((r) => {
				r.launches.default.remotes = ["apple", "loopback", "update-host"].map(
					(c) => ({ name: "yen", proto: "TCP", class: c }),
				);
			}),
		).toEqual([]);
	});

	describe("a pane runs its own processes and no other", () => {
		const PANES: [string, (r: PrivacyRecord) => Launch, string][] = [
			[
				"launch default",
				(r) => r.launches.default,
				"login|root|1,yen|self|1,zmx-<hex>|self|2,zsh|self|1",
			],
			[
				"cycle cycle-18",
				(r) => cycleAt(r, "cycle-18"),
				"login|root|1,perl|self|1,yen|self|1,zsh|self|1",
			],
		];
		for (const [at, pick, pane] of PANES)
			test(at, () => {
				expect(after((r) => pick(r).processes.push(proc("mv", 1)))).toEqual(
					only(
						`${at}: ran ${[...pane.split(","), "mv|self|1"].sort().join(",")}, not ${pane}`,
					),
				);
				const second = after((r) => {
					for (const p of pick(r).processes) if (p.name === "zsh") p.at_end = 2;
				});
				expect(second).toEqual(
					only(`${at}: ran ${pane.replace(/1$/, "2")}, not ${pane}`),
				);
				// A command that had ended before the last sample does not count, and
				// macOS writes the name of one that is ending in parentheses.
				expect(
					after((r) =>
						pick(r).processes.push(proc("mv", 0), {
							...proc("(mv)", 1),
							sampled: false,
						}),
					),
				).toEqual([]);
			});
	});

	describe("a launch with sessions on keeps one daemon and its one shell", () => {
		const SESSION = ["zmx-<hex>|1", "zsh|1"];
		for (const id of LAUNCHES)
			test(`launch ${id}`, () => {
				const leaves = (left: string[]) =>
					after((r) => {
						r.launches[id].left = left;
					});
				expect(leaves(SESSION)).toEqual([]);
				expect(leaves([])).toEqual([]);
				for (const more of [
					["zmx-<hex>|2", "zsh|1"],
					["zmx-<hex>|1", "zsh|2"],
					["find|1", "zmx-<hex>|1", "zsh|1"],
					["zmx-<hex>|1"],
					["zsh|1"],
					["zmx|1", "zsh|1"],
				])
					expect(leaves(more)).toEqual(
						only(`launch ${id}: left processes behind: ${more.join(",")}`),
					);
			});

		test("a cycle turns sessions off and keeps nothing", () => {
			expect(
				after((r) => {
					cycleAt(r, "cycle-05").left = SESSION;
				}),
			).toEqual(
				only(`cycle cycle-05: left processes behind: ${SESSION.join(",")}`),
			);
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
