// The steps and the judge of the update rehearsal. The guest is not here, so
// each script that decides something runs against stand-ins for the programs
// it asks, in a folder of its own.

import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addedLines, step } from "../scripts/rebuild/28-guest-run";
import { checkFindings } from "../scripts/rebuild/125-guest-rehearsal";
import { SNAPSHOT_PL } from "../scripts/rebuild/lib/guest-collect";
import {
	feedScript,
	type Inputs,
	installedScript,
	killInstallerScript,
	logsScript,
	outcomeScript,
	paneScript,
	personScript,
	play,
	REHEARSAL_KIND,
	REHEARSALS,
	type RehearsalRecord,
	rehearsalFindings,
	rehearsalHomeScript,
	rehearsalSteps,
	serverScript,
	updateLine,
	windowsScript,
} from "../scripts/rebuild/lib/guest-rehearsal";
import {
	baseCheckScript,
	baseScript,
	desktopScript,
} from "../scripts/rebuild/lib/rehearsal-base";
import { stubSsh } from "./fixtures/stub-ssh";

// A script here starts some hundred short processes, and the host can be busy.
setDefaultTimeout(120_000);

const roots: string[] = [];
afterAll(() => {
	for (const r of roots) rmSync(r, { recursive: true, force: true });
});

const SHA = "a".repeat(64);
const INPUTS: Inputs = {
	version: "2.000",
	archive: { name: "yen-2000.dmg", sha256: SHA },
	deltas: { "1312": "c".repeat(64), "1313": "d".repeat(64) },
	tools: { sha256: SHA, feed_bytes: 100 },
};
const RUNS = Object.keys(REHEARSALS);

/** A clone in a folder: the scripts' fixed paths moved there, and stand-ins first in the PATH. */
function clone(programs: Record<string, string> = {}) {
	const dir = mkdtempSync(join(tmpdir(), "yen-rehearsal-"));
	roots.push(dir);
	for (const d of ["bin", "home", "run/rh/work", "run/sv"])
		mkdirSync(join(dir, d), { recursive: true });
	writeFileSync(join(dir, "run/snap.pl"), SNAPSHOT_PL);
	writeFileSync(join(dir, "clock"), "1000\n");
	const all = {
		sleep: `t=$(cat "@ROOT/clock"); echo $((t + \${1%.*})) > "@ROOT/clock"`,
		date: `[ "$1" = +%s ] && exec cat "@ROOT/clock"; exec /bin/date "$@"`,
		pgrep: "exit 1",
		defaults: "echo 1.313",
		...programs,
	};
	for (const [name, body] of Object.entries(all)) {
		writeFileSync(
			join(dir, "bin", name),
			`#!/bin/sh\n${body.replaceAll("@ROOT", dir)}\n`,
		);
		chmodSync(join(dir, "bin", name), 0o755);
	}
	const moved = (script: string) =>
		script
			.replaceAll("/Users/Shared/yen-run", join(dir, "run"))
			.replaceAll("/Applications/YEN.app", join(dir, "YEN.app"))
			.replaceAll("/etc/hosts", join(dir, "hosts"));
	return {
		dir,
		moved,
		write: (path: string, text: string) =>
			writeFileSync(join(dir, "run", path), text),
		read: (path: string) => readFileSync(join(dir, "run", path), "utf8"),
		sh(script: string) {
			const r = spawnSync("/bin/sh", ["-s"], {
				input: moved(script),
				encoding: "utf8",
				env: {
					NODE_ENV: "test",
					HOME: join(dir, "home"),
					PATH: `${join(dir, "bin")}:/usr/bin:/bin:/usr/sbin`,
				},
			});
			const markers = Object.fromEntries(
				r.stdout
					.split("\n")
					.filter((l) => l.includes("="))
					.map((l) => [
						l.slice(0, l.indexOf("=")),
						l.slice(l.indexOf("=") + 1),
					]),
			);
			return { status: r.status, markers, stderr: r.stderr };
		},
	};
}

/** What the updater did when the step's feed did what it is for. */
function goodOutcome(name: string): Record<string, string> {
	const refused = /wrongkey|short|cut/.test(name);
	if (name === "rh-outcome-untouched")
		return {
			staged: "no",
			feed_requests: "1",
			archive_requests: "0",
			delta_requests: "0",
		};
	return {
		staged: refused ? "no" : "yes",
		feed_requests: "1",
		archive_requests: "1",
		delta_requests: "1",
		delivered: name === "rh-outcome-shipped" ? "delta" : "full",
		signature_accepted: refused ? "0" : "1",
		signature_refused: "1",
	};
}

/** What a run in which everything held prints. */
function goodMarkers(name: string): Record<string, string> {
	const bundle = {
		installer_running: "no",
		codesign: "verified",
		gatekeeper: "accepted",
		unread: "0",
		entries: "900",
		bundle_id: "com.yenchat.yen",
		team: "T",
		public_key: "K",
	};
	const started = {
		app_before: "no",
		open_exit: "0",
		app_count: "1",
		app_executable: "/Applications/YEN.app/Contents/MacOS/yen",
	};
	if (name === "rh-archive")
		return { ...bundle, version: "2.000", build: "2000", manifest: "new" };
	if (name === "rh-installed-new") return { ...bundle, manifest: "new" };
	if (name.startsWith("rh-installed-"))
		return { ...bundle, manifest: "old", version: "1.313" };
	if (name.startsWith("sv-launch-")) return started;
	if (name === "rh-person")
		return { ...started, relaunched: "yes", delivered: "delta" };
	if (name.startsWith("rh-pane-"))
		return {
			pane_command: "ran",
			pane_term: "xterm-yen",
			pane_version: "2.000",
		};
	if (name.startsWith("up-quit-")) return { ended_by: "quit" };
	if (name.startsWith("rh-outcome-")) return goodOutcome(name);
	const fixed: Record<string, Record<string, string>> = {
		"rh-devtools": { developer_tools: "absent" },
		"rh-server": { trusted: "yes", resolves: "1", feed_read: "whole" },
		"rh-windows-before": { system_dialogs: "0" },
		"rh-windows-old": { system_dialogs: "2", update_dialogs: "0" },
		"rh-windows-new": {
			new_dialogs: "0",
			app_windows: "1",
			app_dialogs: "0",
		},
		"up-crash-before": { crash_records: "1" },
		"up-crash-after": { crash_records: "1" },
		"up-show-config": { show_config_exit: "0" },
		"sv-ready": { set_session: "present" },
		"sv-sample-before": {
			shell_alive: "yes",
			daemon_alive: "yes",
			shell_start: "5",
		},
		"sv-sample-after": { shell_alive: "yes" },
		"sv-trap-after": { trap_answered: "yes" },
		"rh-kill": { installer_ended: "yes" },
	};
	return fixed[name] ?? {};
}

function record(
	run: string,
	change?: (at: (step: string) => Record<string, string>) => void,
): RehearsalRecord {
	const steps = rehearsalSteps(run, INPUTS).map((s) => ({
		name: s.name,
		markers: goodMarkers(s.name),
	}));
	// No delta starts from a version that nobody released, nor from an old one.
	const whole = run === "ur-next" || run === "ur-old";
	for (const { name, markers } of steps) {
		if (name === "rh-installed-old")
			markers.version = REHEARSALS[run]?.from ?? "";
		if (whole && markers.delivered) markers.delivered = "full";
	}
	change?.((step) => {
		const found = steps.find((s) => s.name === step);
		if (!found) throw new Error(`no ${step}`);
		return found.markers;
	});
	return {
		kind: REHEARSAL_KIND,
		run,
		inputs: INPUTS,
		cleanup: { deleted: true },
		steps,
	};
}

describe("the steps", () => {
	test.each(RUNS)(
		"%s: each step has one name, prints it, and parses",
		(run) => {
			const steps = rehearsalSteps(run, INPUTS);
			expect(new Set(steps.map((s) => s.name)).size).toBe(steps.length);
			const seen = { "sv-sample-before": { shell_start: "5" } };
			for (const s of steps) {
				const script = typeof s.script === "string" ? s.script : s.script(seen);
				expect(script).toContain(`marker=${s.name}"`);
				expect(spawnSync("/bin/sh", ["-n"], { input: script }).status).toBe(0);
				expect(script).not.toMatch(/\b(pkill|killall)\b|rm -[a-zA-Z]*[rR]/);
				if (s.name !== "rh-server") expect(script).not.toMatch(/\bsudo\b/);
			}
		},
	);

	test("the controls end with the update, on the same rig, after 4 refusals", () => {
		const names = rehearsalSteps("ur-controls", INPUTS).map((s) => s.name);
		const order = ["wrongkey", "short", "cut", "killed", "new"].map((l) =>
			names.indexOf(`rh-installed-${l}`),
		);
		expect(order).toEqual([...order].sort((a, b) => a - b));
		expect(order[0]).toBeGreaterThan(0);
		expect(names.indexOf("rh-kill")).toBeLessThan(
			names.indexOf("up-quit-killed"),
		);
	});

	test("the old app's dialogs are listed after its last quit, before the new app runs", () => {
		for (const run of RUNS.filter((r) => r !== "ur-fresh")) {
			const names = rehearsalSteps(run, INPUTS).map((s) => s.name);
			const old = names.indexOf("rh-windows-old");
			const starts =
				run === "ur-click" || run === "ur-next"
					? ["rh-person"]
					: names.filter((n) => n.startsWith("sv-launch-")).slice(-1);
			expect(old).toBeGreaterThan(
				names.findLastIndex(
					(n) => n.startsWith("rh-pane-") && n !== "rh-pane-new",
				),
			);
			expect(names.indexOf(starts[0] ?? "")).toBeGreaterThan(old);
		}
	});

	test("each run's home says what YEN does about updates, and 2.000's own default holds in ur-next", () => {
		const last = (run: string) => {
			const spec = REHEARSALS[run];
			if (!spec) throw new Error(`no ${run}`);
			return addedLines(spec.fixture, updateLine(spec)).findLast((l) =>
				l.startsWith("auto-update"),
			);
		};
		expect(Object.fromEntries(RUNS.map((run) => [run, last(run)]))).toEqual({
			"ur-update": "auto-update = download",
			"ur-controls": "auto-update = download",
			"ur-click": "auto-update = check",
			"ur-next": undefined,
			"ur-old": "auto-update = download",
			"ur-fresh": undefined,
		});
		// The populated home names a value, so only an empty one shows the default.
		expect(REHEARSALS["ur-next"]?.fixture).toBe("fresh");
	});

	test("only the 2 runs of a person need one", () => {
		const who = RUNS.filter((r) =>
			rehearsalSteps(r, INPUTS).some((s) => s.person),
		);
		expect(who).toEqual(["ur-click", "ur-next"]);
	});
});

describe("the judge", () => {
	test.each(RUNS)(
		"%s: a run in which each step held has no finding, and each missing marker is one",
		(run) => {
			expect(rehearsalFindings(record(run))).toEqual([]);
			for (const s of rehearsalSteps(run, INPUTS)) {
				for (const key of Object.keys(s.want)) {
					const r = record(run, (at) => {
						delete at(s.name)[key];
					});
					expect(rehearsalFindings(r)).toContain(
						`${run}: ${s.name} ${key}=none`,
					);
				}
				const without = record(run);
				without.steps = without.steps.filter((x) => x.name !== s.name);
				expect(rehearsalFindings(without)).toContain(
					`${run}: ${s.name} did not run`,
				);
			}
		},
	);

	test.each([
		["ur-update", "rh-installed-new", "manifest", "old"],
		["ur-update", "rh-archive", "team", "other"],
		["ur-update", "rh-archive", "public_key", "other"],
		["ur-update", "rh-archive", "bundle_id", "com.yenchat.other"],
		["ur-update", "rh-outcome-shipped", "staged", "no"],
		["ur-update", "rh-outcome-shipped", "delivered", "none"],
		["ur-update", "rh-outcome-shipped", "delivered", "delta-then-full"],
		["ur-click", "rh-person", "delivered", "delta-then-full"],
		["ur-update", "rh-pane-new", "pane_version", "1.313"],
		["ur-update", "rh-pane-new", "pane_command", "none"],
		["ur-update", "rh-windows-new", "app_dialogs", "1"],
		["ur-update", "rh-windows-new", "new_dialogs", "1"],
		["ur-update", "rh-windows-old", "update_dialogs", "1"],
		["ur-fresh", "rh-windows-new", "new_dialogs", "1"],
		["ur-update", "rh-windows-new", "app_windows", "0"],
		["ur-update", "sv-trap-after", "trap_answered", "no"],
		["ur-update", "up-quit-new", "ended_by", "quit-timeout-kill"],
		["ur-update", "up-crash-after", "crash_records", "2"],
		["ur-controls", "rh-installed-wrongkey", "manifest", "new"],
		["ur-controls", "rh-outcome-wrongkey", "staged", "yes"],
		["ur-controls", "rh-outcome-wrongkey", "signature_refused", "0"],
		["ur-controls", "rh-outcome-cut", "archive_requests", "0"],
		["ur-controls", "rh-installed-killed", "manifest", "new"],
		["ur-controls", "rh-installed-new", "manifest", "old"],
		["ur-click", "rh-person", "app_count", "2"],
		["ur-old", "rh-outcome-shipped", "delivered", "none"],
		["ur-fresh", "rh-devtools", "developer_tools", "present"],
		["ur-next", "rh-installed-old", "codesign", "failed"],
		["ur-next", "rh-outcome-untouched", "feed_requests", "0"],
		["ur-next", "rh-outcome-untouched", "archive_requests", "1"],
		["ur-next", "rh-outcome-untouched", "delta_requests", "1"],
		["ur-next", "rh-outcome-untouched", "staged", "yes"],
		["ur-next", "rh-person", "delivered", "delta"],
	])("%s: %s %s=%s is a finding", (run, step, key, value) => {
		const r = record(run, (at) => {
			at(step)[key] = value;
		});
		expect(rehearsalFindings(r)).toContain(`${run}: ${step} ${key}=${value}`);
	});

	test("the delta or the full image may deliver the update", () => {
		for (const [run, step] of [
			["ur-update", "rh-outcome-shipped"],
			["ur-click", "rh-person"],
		] as const)
			for (const delivered of ["delta", "full"]) {
				const r = record(run, (at) => {
					at(step).delivered = delivered;
					if (delivered === "full") at(step).delta_requests = "0";
				});
				expect(rehearsalFindings(r)).toEqual([]);
			}
	});

	test("a dialog that the old app left is recorded and does not fail the new app", () => {
		const r = record("ur-update", (at) => {
			Object.assign(at("rh-windows-old"), {
				system_dialogs: "3",
				dialogs: "UserNotificationCenter:0:400x200",
			});
		});
		expect(rehearsalFindings(r)).toEqual([]);
	});

	test("an old session that ended did not hang", () => {
		const r = record("ur-update", (at) => {
			at("sv-sample-after").shell_alive = "no";
			at("sv-trap-after").trap_answered = "no";
		});
		expect(rehearsalFindings(r)).toEqual([]);
	});

	test("a run that left its clone on the guest's host does not stand", () => {
		for (const deleted of [false, undefined]) {
			const left = { ...record("ur-fresh"), cleanup: { deleted } };
			expect(rehearsalFindings(left)).toEqual([
				"ur-fresh: the clone was not deleted",
			]);
		}
	});

	test("the check wants a record of each run, for the archive that ships", () => {
		const root = mkdtempSync(join(tmpdir(), "yen-rehearsal-"));
		roots.push(root);
		expect(checkFindings(root, "")).toEqual([
			"public/stable/version.json names no archive digest yet",
		]);
		expect(checkFindings(root, SHA)).toEqual(
			RUNS.map((r) => `${r}: no record`),
		);
		mkdirSync(join(root, "rebuild/guest/rehearsal"), { recursive: true });
		for (const run of RUNS)
			writeFileSync(
				join(root, `rebuild/guest/rehearsal/${run}.json`),
				JSON.stringify(record(run)),
			);
		expect(checkFindings(root, SHA)).toEqual([]);
		expect(checkFindings(root, "b".repeat(64))).toEqual(
			RUNS.map((r) => `${r}: the record is of another archive; run again`),
		);
		const appcast = (copy: string) =>
			createHash("sha256").update(`<title>${copy}</title>`).digest("hex");
		const original = appcast("one");
		const mismatch = RUNS.map(
			(r) => `${r}: missing or different appcast digest; run again`,
		);
		expect(checkFindings(root, SHA, INPUTS.deltas, original)).toEqual(mismatch);
		for (const run of RUNS)
			writeFileSync(
				join(root, `rebuild/guest/rehearsal/${run}.json`),
				JSON.stringify({
					...record(run),
					inputs: { ...INPUTS, appcast_sha256: original },
				}),
			);
		expect(checkFindings(root, SHA, INPUTS.deltas, appcast("two"))).toEqual(
			mismatch,
		);
		// A release folder also has its deltas compared, in any order.
		const { "1312": first = "", "1313": second = "" } = INPUTS.deltas;
		const folder = (deltas: Record<string, string>) =>
			checkFindings(root, SHA, deltas, original);
		expect(folder({ "1313": second, "1312": first })).toEqual([]);
		for (const other of [
			{},
			{ "1313": second },
			{ "1312": first, "1313": "e".repeat(64) },
			{ ...INPUTS.deltas, "1311": first },
		])
			expect(folder(other)).toEqual(
				RUNS.map((r) => `${r}: the record is of other deltas; run again`),
			);
	});
});

// A person trusted the base's certificate once, so no run may delete the base or
// clone over it. A base that still runs makes each later guest run wait.
describe("the base of the rehearsal", () => {
	const BASE = "yen-rh-base";

	async function base(action: string, fail = "", has?: "Running" | "Stopped") {
		const dir = mkdtempSync(join(tmpdir(), "yen-rehearsal-base-"));
		roots.push(dir);
		const env = stubSsh(dir, fail);
		if (has) writeFileSync(join(dir, "clone"), BASE);
		if (has === "Running") writeFileSync(join(dir, "running"), "");
		const child = spawn(
			process.execPath,
			[
				join(import.meta.dir, "../scripts/rebuild/125-guest-rehearsal.ts"),
				...["--base", action, "--ssh", "dev@build-host"],
			],
			// Its own process group, as a command in a terminal has.
			{ detached: true, env },
		);
		let output = "";
		for (const stream of [child.stdout, child.stderr])
			stream.on("data", (d) => {
				output += d;
			});
		const ended = new Promise<number | null>((done) => {
			child.on("close", done);
		});
		if (fail.includes("hang-")) {
			while (!existsSync(join(dir, "hangs")) && child.exitCode === null)
				await Bun.sleep(50);
			process.kill(-(child.pid as number), "SIGINT");
		}
		const code = await ended;
		const asked = readFileSync(join(dir, "log"), "utf8");
		return {
			code,
			output,
			changed: [...asked.matchAll(/limactl (clone|start|stop|delete) /g)].map(
				(m) => m[1],
			),
			kept: existsSync(join(dir, "clone")),
			runs: existsSync(join(dir, "running")),
		};
	}
	const STOPPED = { kept: true, runs: false };

	test("is made, started again for a look and left stopped", async () => {
		const r = await base("prepare");
		expect(r.output).toContain(`RAN|guest-rehearsal|base=${BASE}`);
		expect(r).toMatchObject({ code: 0, ...STOPPED });
		expect(r.changed).toEqual(["clone", "start", "stop", "start", "stop"]);
	});

	test.each([
		["prepare", "a failed", "rh-base", undefined],
		["prepare", "a failed", "rh-base-desktop", undefined],
		["prepare", "Control-C in", "rh-base-desktop", undefined],
		["finish", "a failed", "rh-base-check", "Stopped"],
	] as const)(
		"is stopped when %s ends at %s %s",
		async (action, how, name, has) => {
			const fail = how === "a failed" ? name : `hang-${name}`;
			const r = await base(action, fail, has);
			expect(r.output).toContain(`step ${name}: `);
			expect(r).toMatchObject({ code: 1, ...STOPPED });
			expect(r.changed.at(-1)).toBe("stop");
			expect(r.changed).not.toContain("delete");
		},
	);

	test("that cannot be stopped is an error beside the one that ended the step", async () => {
		const r = await base("finish", "rh-base-check stop", "Running");
		expect(r.output).toContain("step rh-base-check: ");
		expect(r.output).toContain("limactl stop exited 1");
		expect(r).toMatchObject({ code: 1, kept: true, runs: true });
	});

	test("is not touched when it is there already", async () => {
		const r = await base("prepare", "", "Stopped");
		expect(r.output).toContain(`clone ${BASE} already exists`);
		expect(r).toMatchObject({ code: 1, changed: [], ...STOPPED });
	});
});

describe("the player", () => {
	const drive = (run: string, broken: string) => {
		const ran: string[] = [];
		const said: string[] = [];
		let kept = 0;
		const go = () =>
			play(rehearsalSteps(run, INPUTS), {
				run(name) {
					ran.push(name);
					return name === broken ? {} : goodMarkers(name);
				},
				keep: () => kept++,
				picture: (name) => said.push(`picture ${name}`),
				say: (line) => said.push(line),
			});
		return { go, ran, said, kept: () => kept };
	};

	test("stops at a broken setup and still keeps the logs", () => {
		const d = drive("ur-update", "rh-server");
		expect(d.go).toThrow("rh-server trusted=none");
		expect(d.ran).toEqual(["rh-server"]);
		expect(d.kept()).toBe(1);
	});

	test("goes on after a broken step of the update, and returns it", () => {
		const d = drive("ur-update", "rh-pane-new");
		expect(d.go()).toContain("rh-pane-new pane_command=none");
		expect(d.ran.at(-1)).toBe("up-crash-after");
		expect(d.said).toContain("picture rh-pane-new");
	});

	test("reports the real cause when the logs or a picture cannot be kept", () => {
		const said: string[] = [];
		const lost = () => {
			throw new Error("ssh timed out");
		};
		const go = (broken: string) =>
			play(rehearsalSteps("ur-update", INPUTS), {
				run: (name) => (name === broken ? {} : goodMarkers(name)),
				keep: lost,
				picture: lost,
				say: (line) => said.push(line),
			});
		expect(() => go("rh-server")).toThrow("rh-server trusted=none");
		expect(go("rh-pane-new")).toContain("rh-pane-new pane_command=none");
		expect(said).toContain("LOST|guest-rehearsal|logs: ssh timed out");
		expect(said).toContain(
			"LOST|guest-rehearsal|picture rh-pane-new: ssh timed out",
		);
	});

	test("tells the person what to do before the wait", () => {
		const d = drive("ur-click", "");
		expect(d.go()).toEqual([]);
		expect(d.said.filter((l) => l.startsWith("PERSON|"))).toHaveLength(1);
	});
});

describe("a step that fails", () => {
	test("names itself and the last lines the guest wrote", () => {
		const c = clone({
			ssh: "cat > /dev/null; echo last=1; echo refused >&2; exit 255",
		});
		const path = process.env.PATH;
		process.env.PATH = `${join(c.dir, "bin")}:${path}`;
		try {
			expect(() =>
				step([], "guest-host", "yen-x", "rh-x", "exit 255", 20),
			).toThrow("step rh-x: guest script exited 255: refused | output: last=1");
		} finally {
			process.env.PATH = path;
		}
	});

	/** A clone whose base holds the certificate, with a `security` that answers `exit`. */
	function served(exit: number, files = ["cert.pem", "key.pem"]) {
		const c = clone({
			sudo: `case "$1" in -S) cat > /dev/null ;; -k) ;; *) echo "sudo $1" >&2; exit 99 ;; esac`,
			security: `echo "$*" > "@ROOT/asked"; echo "no trusted root" >&2; exit ${exit}`,
		});
		writeFileSync(join(c.dir, "home/password"), "stand-in\n");
		mkdirSync(join(c.dir, "home/yen-rehearsal"));
		for (const f of files)
			writeFileSync(join(c.dir, "home/yen-rehearsal", f), f);
		mkdirSync(join(c.dir, "tools"));
		const tar = join(c.dir, "run/tools.tgz");
		spawnSync("/usr/bin/tar", ["-czf", tar, "-C", join(c.dir, "tools"), "."]);
		const digest = createHash("sha256").update(readFileSync(tar)).digest("hex");
		return { c, r: c.sh(serverScript(digest, 100)) };
	}

	test("the server step stops before any change when the base is not trusted", () => {
		const { c, r } = served(1);
		expect([r.status, r.markers.server_step]).toEqual([1, "trust"]);
		expect(r.stderr).toContain("no trusted root");
		expect(readFileSync(join(c.dir, "asked"), "utf8")).toMatch(
			/^verify-cert .*-p ssl -s yen\.chat$/m,
		);
		expect(existsSync(join(c.dir, "hosts"))).toBe(false);
		const none = served(0, []).r;
		expect([none.status, none.markers.server_step]).toEqual([1, "certificate"]);
	});

	test("the server step takes the certificate of a trusted base", () => {
		const { c, r } = served(0);
		expect([r.markers.trusted, r.markers.server_step]).toEqual([
			"yes",
			"redirect",
		]);
		expect(c.read("rh/cert.pem")).toBe("cert.pem");
	});
});

describe("the base that a person trusts once", () => {
	const flag = (kept: string) => ({
		defaults: `echo "$*" >> "@ROOT/defaults"; [ "$1" = read ] && echo ${kept}; exit 0`,
	});

	test("opens on the desktop, because the login no longer starts Setup Assistant", () => {
		const c = clone(flag("0"));
		expect(c.sh(baseScript()).markers.setup_assistant).toBe("off");
		expect(readFileSync(join(c.dir, "defaults"), "utf8")).toContain(
			"write com.apple.loginwindow MiniBuddyLaunch -bool false\n",
		);
		expect(readFileSync(join(c.dir, "defaults"), "utf8")).toContain(
			"write com.apple.loginwindow LoginwindowLaunchesRelaunchApps -bool false\n",
		);
		const kept = clone(flag("1")).sh(baseScript());
		expect(kept.status).not.toBe(0);
		expect(kept.markers.marker).toBeUndefined();
	});

	test("counts as open on the desktop only with a Dock and no Setup Assistant", () => {
		const seen = (dock: number, assistant: number) =>
			clone({
				pgrep: `case "$*" in "-x Dock") exit ${dock} ;; "-x Setup Assistant") exit ${assistant} ;; esac; exit 2`,
			}).sh(desktopScript());
		expect(seen(0, 1)).toMatchObject({
			status: 0,
			markers: { desktop: "clear", marker: "rh-base-desktop" },
		});
		for (const [dock, assistant] of [
			[0, 0],
			[1, 1],
			[0, 2],
		] as const) {
			const r = seen(dock, assistant);
			expect(r.status).not.toBe(0);
			expect(r.markers.desktop).not.toBe("clear");
			expect(r.markers.marker).toBeUndefined();
		}
	});

	test("holds one certificate for yen.chat, no root key, and a file that raises the prompt", () => {
		const c = clone(flag("0"));
		const r = c.sh(baseScript());
		expect(r.markers).toMatchObject({
			root_key: "absent",
			yen_before: "absent",
			marker: "rh-base",
		});
		const dir = join(c.dir, "home/yen-rehearsal");
		expect(readdirSync(dir).filter((f) => f.endsWith(".key"))).toEqual([]);
		const file = join(c.dir, "home/Desktop/Trust YEN rehearsal.command");
		expect(statSync(file).mode & 0o777).toBe(0o755);
		expect(spawnSync("/bin/zsh", ["-n", file]).status).toBe(0);
		const text = readFileSync(file, "utf8");
		expect(text).toContain("security add-trusted-cert -r trustRoot -p ssl ");
		expect(text).not.toMatch(/sudo|authorizationdb|osascript|password"/);
		expect(c.sh(baseScript()).status).not.toBe(0);
	});

	test("is ready only when macOS accepts the certificate without a given root and the password window is closed", () => {
		const base = (refused: number, closed: number) => {
			const c = clone({
				...flag("0"),
				security: `echo "$*" > "@ROOT/asked"; exit ${refused}`,
				pgrep: `[ "$*" = "-x TextEdit" ] && exit ${closed}; exit 1`,
			});
			c.sh(baseScript());
			return { c, r: c.sh(baseCheckScript()) };
		};
		const good = base(0, 1);
		expect(good.r.markers).toMatchObject({
			trusted: "yes",
			root_key: "absent",
			password_window: "closed",
			marker: "rh-base-check",
		});
		expect(readFileSync(join(good.c.dir, "asked"), "utf8")).not.toContain(
			" -r ",
		);
		expect(base(1, 0).r.markers).toMatchObject({
			trusted: "no",
			password_window: "open",
		});
	});

	test("no step of a run or of the base sets trust or answers a prompt", () => {
		const scripts = RUNS.flatMap((run) =>
			rehearsalSteps(run, INPUTS).map((s) =>
				typeof s.script === "string"
					? s.script
					: s.script({ "sv-sample-before": { shell_start: "5" } }),
			),
		);
		for (const s of [...scripts, baseCheckScript()])
			expect(s).not.toMatch(
				/add-trusted-cert|authorizationdb|trust-settings|tccutil|TCC\.db|NSAppTransportSecurity|keystroke/,
			);
		expect(baseScript().match(/add-trusted-cert/g)).toHaveLength(1);
	});
});

describe("the guest scripts against stand-ins", () => {
	test("a pane counts once its shell ran a command in the pane's own folder", () => {
		const c = clone({
			open: `cd "$3" && printf 'exit\\n' | ZDOTDIR="$HOME" TERM=xterm-yen YEN_VERSION=2.000 /usr/bin/perl -MPOSIX -e 'defined POSIX::setsid() or die $!; exec @ARGV' /bin/zsh -i > "@ROOT/zsh.txt" 2>&1; exit 0`,
		});
		expect(c.sh(rehearsalHomeScript()).markers.marker).toBe("rh-home");
		const good = c.sh(paneScript("new"));
		expect(good.markers).toMatchObject({
			pane_command: "ran",
			pane_term: "xterm-yen",
			pane_version: "2.000",
			marker: "rh-pane-new",
		});
		const none = clone({ open: "exit 0" });
		none.write("rh/panes.txt", "12 xterm-yen 2.000 ran second-new\n");
		expect(none.sh(paneScript("new", 5)).markers.pane_command).toBe("none");
	});

	const LOG = `case "$*" in *"--start 20"*) cat "@ROOT/log.txt" 2> /dev/null ;; esac`;
	function updater(log: string, requests: string) {
		const c = clone({ log: LOG });
		c.write("rh/requests.txt", "shipped yen-2000.dmg 200 9 9 sparkle\n");
		expect(c.sh(feedScript("x", "wrongkey")).markers.marker).toBe("rh-feed-x");
		expect(c.read("rh/mode")).toBe("wrongkey\n");
		writeFileSync(join(c.dir, "log.txt"), log);
		writeFileSync(join(c.dir, "run/rh/requests.txt"), requests, { flag: "a" });
		return c.sh(outcomeScript("x", 60, 90)).markers;
	}

	test("an update is staged when the app says so", () => {
		expect(
			updater(
				"OK: EdDSA signature is correct for update\nVersion: 2.000 installed silently, waiting for relaunch...\n",
				"x feed 200 5 5 sparkle\nx YEN2000-1313.delta 200 5 5 sparkle\n",
			),
		).toMatchObject({
			staged: "yes",
			feed_requests: "1",
			archive_requests: "0",
			delta_requests: "1",
			signature_accepted: "1",
			signature_refused: "0",
		});
	});

	test("a refused update is watched for its whole minute after the download, and older or foreign requests do not count", () => {
		expect(
			updater(
				"EdDSA signature does not match. Data of the update\n",
				"x feed 200 5 5 sparkle\nx feed 200 5 5 other\nx yen-2000.dmg 200 9 9 sparkle\n",
			),
		).toMatchObject({
			staged: "no",
			outcome_seconds: "60",
			feed_requests: "1",
			archive_requests: "1",
			signature_refused: "1",
		});
	});

	test("an update that nobody asked for is waited for, and then reported", () => {
		expect(updater("", "")).toMatchObject({
			staged: "no",
			outcome_seconds: "90",
			feed_requests: "0",
			archive_requests: "0",
		});
	});

	test("a full image after the delta says that the delta did not apply", () => {
		const done = "Version: 2.000 installed silently, waiting for relaunch...\n";
		const delta = "x YEN2000-1313.delta 200 5 5 sparkle\n";
		const full = "x yen-2000.dmg 200 9 9 sparkle\n";
		expect(updater(done, delta).delivered).toBe("delta");
		expect(updater(done, full).delivered).toBe("full");
		expect(updater(done, delta + full).delivered).toBe("delta-then-full");
		expect(
			updater(done, delta.replace("sparkle", "other") + full).delivered,
		).toBe("full");
		expect(updater(done, "").delivered).toBe("none");
	});

	test("the wait ends by the clock, however slow the log is", () => {
		const c = clone({
			log: `t=$(cat "@ROOT/clock"); echo $((t + 40)) > "@ROOT/clock"`,
		});
		c.write("rh/requests.txt", "");
		c.sh(feedScript("x", "full"));
		const seconds = Number(
			c.sh(outcomeScript("x", 60, 90)).markers.outcome_seconds,
		);
		expect(seconds).toBeGreaterThanOrEqual(90);
		expect(seconds).toBeLessThan(140);
	});

	test("the logs of the server and of each launch leave the clone", () => {
		const c = clone();
		c.write("rh/server.txt", "port is taken\n");
		c.write("rh/key.pem", "key\n");
		c.write("sv/open-stderr-1.txt", "");
		const tar = spawnSync("/bin/sh", ["-s"], { input: c.moved(logsScript()) });
		const names = spawnSync("/usr/bin/tar", ["-tzf", "-"], {
			input: tar.stdout,
			encoding: "utf8",
		});
		expect(names.stdout.trim().split("\n").sort()).toEqual([
			"rh/server.txt",
			"sv/open-stderr-1.txt",
		]);
	});

	test("the feed changes only while no app runs", () => {
		const c = clone({ pgrep: "exit 0" });
		const r = c.sh(feedScript("x", "full"));
		expect([r.status, r.markers.app_running]).toEqual([1, "yes"]);
		expect(existsSync(join(c.dir, "run/rh/mode"))).toBe(false);
	});

	test("the manifest of the installed app changes with one byte, mode, link or added file", () => {
		const c = clone({ codesign: "exit 0", spctl: "exit 0" });
		const app = join(c.dir, "YEN.app/Contents");
		mkdirSync(app, { recursive: true });
		writeFileSync(join(app, "a"), "one");
		const facts = () => c.sh(installedScript("x")).markers;
		const first = facts();
		expect(first).toMatchObject({
			entries: "3",
			unread: "0",
			codesign: "verified",
			installer_running: "no",
		});
		expect(facts().manifest).toBe(first.manifest as string);
		const seen = new Set([first.manifest]);
		writeFileSync(join(app, "a"), "two");
		seen.add(facts().manifest);
		chmodSync(join(app, "a"), 0o755);
		seen.add(facts().manifest);
		writeFileSync(join(app, "b"), "");
		seen.add(facts().manifest);
		expect(seen.size).toBe(4);
		chmodSync(join(app, "b"), 0o000);
		expect(facts().unread).toBe("1");
	});

	test("the interruption ends the installer by its pid, and nothing else", async () => {
		const waiting = spawn("/bin/sleep", ["60"]);
		const ended = new Promise((done) =>
			waiting.on("exit", (_c, signal) => done(signal)),
		);
		const other = clone({
			pgrep: `echo ${waiting.pid}`,
			ps: "echo /usr/bin/other",
		});
		expect(other.sh(killInstallerScript()).status).toBe(1);
		expect(waiting.exitCode ?? waiting.signalCode).toBeNull();
		const c = clone({
			pgrep: `echo ${waiting.pid}`,
			ps: "echo /x/org.sparkle-project.Sparkle/Launcher/Autoupdate",
			sleep: "/bin/sleep 0.1",
		});
		const run = Bun.spawn(["/bin/sh", "-s"], {
			stdin: new Blob([c.moved(killInstallerScript())]),
			stdout: "pipe",
			env: { PATH: `${join(c.dir, "bin")}:/usr/bin:/bin` },
		});
		expect(await new Response(run.stdout).text()).toContain(
			"installer_ended=yes",
		);
		expect(await ended).toBe("SIGKILL");
		const none = clone().sh(killInstallerScript());
		expect([none.status, none.markers.stopped]).toEqual([1, "no installer"]);
	});

	test("the person's step ends when the new app runs from the new bundle", () => {
		const programs = {
			defaults: "echo 2000",
			pgrep: "echo 77",
			ps: "echo EXE",
		};
		const c = clone(programs);
		c.write("sv/app-pid.txt", "12\n");
		c.write("rh/base.txt", "1\n");
		c.write(
			"rh/requests.txt",
			"x yen-2000.dmg 200 9 9 sparkle\nx YEN2000-1313.delta 200 5 5 sparkle\n",
		);
		expect(c.sh(personScript("2.000")).markers).toMatchObject({
			delivered: "delta",
			relaunched: "yes",
			app_count: "1",
			marker: "rh-person",
		});
		expect(c.read("sv/app-pid.txt")).toBe("77\n");
		const same = clone({ ...programs, pgrep: "echo 12" });
		same.write("sv/app-pid.txt", "12\n");
		expect(same.sh(personScript("2.000", 3)).markers.relaunched).toBe("no");
		const old = clone({ ...programs, defaults: "echo 1313" });
		old.write("sv/app-pid.txt", "12\n");
		expect(old.sh(personScript("2.000", 3)).markers.marker).toBeUndefined();
	});

	test("a dialog the old app left open is not the new app's, and a new one is", () => {
		const w = (owner: string, pid: number, layer: number, height = 9) =>
			JSON.stringify({ owner, pid, layer, name: "", width: 90, height });
		// macOS gives a window owner's name in 30 characters.
		const CLT = "Install Command Line Developer ";
		const left = [
			w(CLT, 5, 0),
			w("universalAccessAuthWarn", 6, 8),
			w("Dock", 7, 20),
		];
		const c = clone({ osascript: `cat "@ROOT/list.txt"`, pgrep: "echo 77" });
		const seen = (label: string, windows: string[], since?: string) => {
			const end = JSON.stringify({ end: true, windows: windows.length });
			writeFileSync(
				join(c.dir, "list.txt"),
				`${[...windows, end].join("\n")}\n`,
			);
			return c.sh(windowsScript(label, since)).markers;
		};
		expect(seen("old", left)).toMatchObject({
			system_dialogs: "2",
			update_dialogs: "0",
			dialogs:
				"Install Command Line Developer :0:90x9,universalAccessAuthWarn:8:90x9",
		});
		expect(
			seen("asked", [...left, w("UserNotificationCenter", 8, 0)])
				.update_dialogs,
		).toBe("0");
		for (const owner of [
			"SecurityAgent",
			"CoreServicesUIAgent",
			"Problem Reporter",
		])
			expect(seen("asked", [...left, w(owner, 8, 0)]).update_dialogs).toBe("1");
		const app = [w("YEN", 77, 0, 600), w("YEN", 77, 0, 180), w("YEN", 77, 8)];
		expect(seen("new", [...left.toReversed(), ...app], "old")).toMatchObject({
			new_dialogs: "0",
			app_windows: "2",
			app_window_sizes: "90x600,90x180",
			app_dialogs: "1",
		});
		const panel = [w("YEN", 77, 3, 452), w("YEN", 77, 25, 24)];
		expect(seen("new", [...left, ...panel], "old")).toMatchObject({
			app_dialogs: "1",
			app_dialog_windows: "YEN:3:90x452",
		});
		// The level of the Configuration Errors window is popUpMenu.
		expect(seen("new", [...left, w("YEN", 77, 101, 270)], "old")).toMatchObject(
			{
				app_dialogs: "1",
				app_dialog_windows: "YEN:101:90x270",
			},
		);
		for (const added of [
			w("universalAccessAuthWarn", 61, 8),
			w(CLT, 51, 0),
			w("CoreServicesUIAgent", 9, 8),
		])
			expect(seen("new", [...left, added], "old").new_dialogs).toBe("1");
		seen("before", [w("Dock", 7, 20)]);
		expect(seen("new", app, "before").new_dialogs).toBe("0");
		expect(seen("new", left, "before").new_dialogs).toBe("2");
		writeFileSync(join(c.dir, "list.txt"), "");
		expect(c.sh(windowsScript("x")).status).not.toBe(0);
		expect(c.sh(windowsScript("x", "none")).status).not.toBe(0);
	});

	test("refuse an unsafe label, digest or name", () => {
		expect(() => paneScript("a b")).toThrow("unsafe label");
		expect(() => installedScript("$(x)")).toThrow("unsafe label");
		expect(() => personScript("2")).toThrow("unsafe version");
		expect(() =>
			rehearsalSteps("ur-update", {
				...INPUTS,
				archive: { name: "a;b.dmg", sha256: SHA },
			}),
		).toThrow("unsafe archive name");
	});
});

describe("the copy that calls itself an earlier version", () => {
	const SCRIPT = join(
		import.meta.dir,
		"../scripts/rebuild/lib/earlier-copy.sh",
	);
	const run = (command: string, ...args: string[]) => {
		const r = spawnSync(command, args, { encoding: "utf8" });
		return { status: r.status, text: `${r.stdout}${r.stderr}` };
	};
	const must = (command: string, ...args: string[]): string => {
		const r = run(command, ...args);
		if (r.status !== 0) throw new Error(`${command}: ${r.text}`);
		return r.text;
	};
	const hash = (code: string) =>
		/^CDHash=(.*)$/m.exec(must("/usr/bin/codesign", "-dvvv", code))?.[1];

	/** An image with an app that holds one nested program, both signed ad hoc. */
	function image(): string {
		const dir = mkdtempSync(join(tmpdir(), "yen-earlier-"));
		roots.push(dir);
		const app = join(dir, "source/YEN.app/Contents");
		for (const d of ["MacOS", "Helpers"])
			mkdirSync(join(app, d), { recursive: true });
		copyFileSync("/usr/bin/true", join(app, "MacOS/yen"));
		copyFileSync("/usr/bin/true", join(app, "Helpers/tool"));
		writeFileSync(
			join(app, "Info.plist"),
			`<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>yen</string>
<key>CFBundleIdentifier</key><string>com.yenchat.yen</string>
<key>CFBundleShortVersionString</key><string>2.000</string>
<key>CFBundleVersion</key><string>2000</string></dict></plist>`,
		);
		for (const code of [join(app, "Helpers/tool"), join(app, "..")])
			must("/usr/bin/codesign", "--force", "--sign", "-", code);
		must(
			"/usr/bin/hdiutil",
			...["create", "-quiet", "-srcfolder", join(dir, "source")],
			...["-format", "UDZO", join(dir, "release.dmg")],
		);
		return dir;
	}

	test("differs from the release in its 2 version numbers and its own signature only", () => {
		const dir = image();
		const release = join(dir, "release.dmg");
		const out = join(dir, "earlier.dmg");
		must("/bin/bash", SCRIPT, release, out, "1.999", "-");
		const at = join(dir, "mnt");
		must(
			"/usr/bin/hdiutil",
			...["attach", "-nobrowse", "-readonly", "-mountpoint", at, out],
		);
		try {
			const app = join(at, "YEN.app");
			const old = join(dir, "source/YEN.app");
			const plist = readFileSync(join(app, "Contents/Info.plist"), "utf8");
			expect(plist).toContain("<string>1.999</string>");
			expect(plist).toContain("<string>1999</string>");
			expect(plist).not.toMatch(/2\.?000/);
			must("/usr/bin/codesign", "--verify", "--strict", app);
			expect(hash(app)).not.toBe(hash(old));
			expect(hash(join(app, "Contents/Helpers/tool"))).toBe(
				hash(join(old, "Contents/Helpers/tool")),
			);
		} finally {
			must("/usr/bin/hdiutil", "detach", at);
		}
		const again = run("/bin/bash", SCRIPT, release, out, "1.999", "-");
		expect(again.status).toBe(1);
		expect(again.text).toContain("exists");
	});

	test("refuses a version that is none", () => {
		const r = run("/bin/bash", SCRIPT, "none.dmg", "out.dmg", "2; id");
		expect(r.status).toBe(1);
		expect(r.text).toContain("unsafe version");
	});
});
