import { afterAll, describe, expect, test } from "bun:test";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	APPS,
	controlScript,
	filesOf,
	generalPath,
	LAUNCHES,
	launchScript,
	listOf,
	offlineStartScript,
	resetScript,
	sshCasesScript,
	sshServerScript,
	toolsScript,
	watchOf,
} from "../scripts/rebuild/lib/guest-privacy";
import {
	CONTROL_PL,
	FILES_PL,
	LEFT_PL,
	LOAD_PL,
	TRACK_PL,
} from "../scripts/rebuild/lib/guest-privacy-tools";
import { keyValues } from "../scripts/rebuild/lib/guest-remote";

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
});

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
		expect(generalPath("HOME/zmx/bin/zmx-a712610bc4cd166f")).toBe(
			"HOME/zmx/bin/zmx-<hex>",
		);
		expect(generalPath("TMP/yen-ls.aB3dE6gH")).toBe("TMP/yen-ls.<r>");
	});
});
