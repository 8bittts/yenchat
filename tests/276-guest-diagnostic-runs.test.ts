import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	AUTO_RUNS,
	STEPS,
	stepsDigest,
} from "../scripts/rebuild/lib/guest-auto";
import {
	LAYOUT_RUNS,
	LAYOUT_STEPS,
	layoutDigest,
} from "../scripts/rebuild/lib/guest-layout";
import {
	DIAGNOSTIC_RESTARTS,
	EXIT_HOOK,
	NOHOOK_RUNS,
	NOHOOK_STEPS,
	nohookDigest,
	REARM_RUNS,
	REARM_STEPS,
	RESTART_RUNS,
	RESTART_STEPS,
	rearmDigest,
	restartsDigest,
} from "../scripts/rebuild/lib/guest-restarts";

// The diagnostic runs (au-restarts, au-rearm, au-nohook, au-layout) answer a
// question beside the judged runs: they must leave the judged lists and their
// recorded digests as they are, reuse judged steps unchanged, and be no judged
// run.

const JUDGED_CYCLES_SECONDS = 1500;
const names = (steps: { name: string }[]) => steps.map((s) => s.name);

describe("the diagnostic restart lists", () => {
	test("leave the judged shell list and its recorded digest as they are", () => {
		// The judged shell records predate decision ide-removal, which took the
		// yen ide commands out of the pane report, so they hold the earlier
		// list's digest and the shell list's digest is pinned here as the
		// source holds it.
		const record = JSON.parse(
			readFileSync("rebuild/guest/automation/au-shell-release-1.json", "utf8"),
		);
		expect(record.steps_sha256).toBe(
			"ac2ce2dfeb10c3dfc6eb2cb326197b5ba5683dd81f98f7514052218b0eba2c3a",
		);
		expect(stepsDigest("shell")).toBe(
			"3581333c5425edad2e647a69ba9e1470f0a7b9b510c808ae6c5c357e93441800",
		);
		expect(STEPS.shell.find((s) => s.name === "au-cycles")?.seconds).toBe(
			JUDGED_CYCLES_SECONDS,
		);
	});

	test("take the judged steps up to the first restart, with only the cycles limit longer", () => {
		const first = RESTART_STEPS.findIndex(
			(s) => s.name === "au-restarts-logs-r0",
		);
		const before = RESTART_STEPS.slice(0, first).filter(
			(s) => s.name !== "au-restarts-hook" && s.name !== "au-open-control",
		);
		const judged = STEPS.shell.slice(
			0,
			STEPS.shell.findIndex((s) => s.name === "au-end-2"),
		);
		expect(names(before)).toEqual(names(judged));
		for (const [i, step] of before.entries()) {
			expect(step.script).toBe(judged[i]?.script ?? "");
			if (step.name === "au-cycles")
				expect(step.seconds).toBeGreaterThan(JUDGED_CYCLES_SECONDS);
			else expect(step.seconds).toBe(judged[i]?.seconds ?? -1);
		}
	});

	test("make twelve restarts, by quit and by SIGKILL in turn, and end on a quit", () => {
		const ends = RESTART_STEPS.filter((s) => {
			const m = /^au-end-(\d+)$/.exec(s.name);
			return m !== null && Number(m[1]) >= 2;
		});
		expect(ends.map((s) => s.ends)).toEqual([
			...Array.from({ length: 6 }, () => ["quit", "kill"]).flat(),
			"quit",
		]);
		expect(DIAGNOSTIC_RESTARTS).toHaveLength(12);
	});

	test("each logs step keeps the crash evidence: processes with wait channels, zsh crash reports and ReportCrash lines", () => {
		const logs = RESTART_STEPS.filter((s) =>
			s.name.startsWith("au-restarts-logs-"),
		);
		expect(logs).toHaveLength(DIAGNOSTIC_RESTARTS.length + 2);
		for (const step of logs) {
			expect(step.script).toContain("ps -axo pid=,ppid=,stat=,wchan=");
			expect(step.script).toContain("DiagnosticReports");
			expect(step.script).toContain('process == "ReportCrash"');
		}
	});

	test("the no-hook list is the restart list with the poller and without the exit hook", () => {
		expect(names(NOHOOK_STEPS)).toEqual(names(RESTART_STEPS));
		const hook = (steps: typeof RESTART_STEPS) =>
			steps.find((s) => s.name === "au-restarts-hook")?.script ?? "";
		expect(hook(RESTART_STEPS)).toContain("zshexit_functions+=(_yen_rx_exit)");
		expect(hook(RESTART_STEPS)).toContain("rx-poll.sh");
		expect(hook(NOHOOK_STEPS)).toContain("rx-poll.sh");
		for (const step of NOHOOK_STEPS)
			expect(step.script).not.toContain("_yen_rx_exit");
		const others = (steps: typeof RESTART_STEPS) =>
			steps.filter((s) => s.name !== "au-restarts-hook");
		expect(others(NOHOOK_STEPS)).toEqual(others(RESTART_STEPS));
	});

	test("the re-armed list puts a re-arm before each restart by a quit and none before a kill", () => {
		for (const [i, step] of REARM_STEPS.entries()) {
			const m = /^au-rearm-(\d+)$/.exec(step.name);
			if (m) {
				expect(REARM_STEPS[i + 1]?.name).toBe(`au-end-${m[1]}`);
				expect(REARM_STEPS[i + 1]?.ends).toBe("quit");
			}
			const e = /^au-end-(\d+)$/.exec(step.name);
			const n = e ? Number(e[1]) : 0;
			if (n >= 2 && n <= 13)
				expect(REARM_STEPS[i - 1]?.name === `au-rearm-${n}`).toBe(
					step.ends === "quit",
				);
		}
		const rest = REARM_STEPS.filter((s) => !s.name.startsWith("au-rearm-"));
		expect(rest).toEqual(RESTART_STEPS);
	});

	test("each run is outside the judged runs and has a digest of its own", () => {
		const runs = [
			...Object.keys(RESTART_RUNS),
			...Object.keys(REARM_RUNS),
			...Object.keys(NOHOOK_RUNS),
		];
		for (const run of runs) expect(Object.keys(AUTO_RUNS)).not.toContain(run);
		const digests = [restartsDigest(), rearmDigest(), nohookDigest()];
		expect(new Set(digests).size).toBe(3);
		expect(digests).not.toContain(stepsDigest("shell"));
	});
});

describe("the exit hook", () => {
	// The pane shells are interactive, and the pane fragment loads zsh/datetime and zsh/system.
	const zsh = (script: string) =>
		spawnSync("/bin/zsh", ["-f", "-i", "-c", script], {
			encoding: "utf8",
			timeout: 20_000,
			stdio: ["ignore", "pipe", "pipe"],
		});
	const run = (body: string) => {
		const dir = mkdtempSync(join(tmpdir(), "yen-rx-hook-"));
		const hook = join(dir, "hook.zsh");
		writeFileSync(hook, EXIT_HOOK);
		const plain = zsh(body);
		const r = zsh(
			`zmodload zsh/datetime zsh/system; _yen_se_dir=${dir}; source ${hook}; ${body}`,
		);
		const file = join(dir, "exit.txt");
		const lines = existsSync(file)
			? readFileSync(file, "utf8")
					.trim()
					.split("\n")
					.map((l) => l.replace(/ at=[0-9]+\.[0-9]+$/, ""))
			: [];
		return {
			same: r.status === plain.status && r.signal === plain.signal,
			status: r.status,
			lines,
		};
	};

	test("writes the exit status of a shell that exits", () => {
		expect(run("exit 3")).toEqual({
			same: true,
			status: 3,
			lines: ["exit status=3"],
		});
	});

	test("writes SIGHUP and leaves the shell's end as zsh's own", () => {
		const r = run("kill -HUP $$; sleep 5; exit 7");
		expect(r.same).toBe(true);
		expect(r.status === 7).toBe(false);
		expect(r.lines[0]).toBe("signal=HUP");
	});

	test("writes SIGTERM, which an interactive zsh ignores with or without the hook", () => {
		expect(run("kill -TERM $$; exit 4")).toEqual({
			same: true,
			status: 4,
			lines: ["signal=TERM", "exit status=4"],
		});
	});
});

describe("the au-layout list", () => {
	test("leaves the judged script list and its recorded digest as they are", () => {
		const record = JSON.parse(
			readFileSync("rebuild/guest/automation/au-script-release.json", "utf8"),
		);
		expect(stepsDigest("script")).toBe(record.steps_sha256);
	});

	test("reuses judged steps unchanged and adds only its own", () => {
		const judged = new Map(STEPS.script.map((s) => [s.name, s]));
		const own = [
			"au-layout-tools",
			"se-launch-1",
			"au-result-layout",
			"au-open-lprobe",
			"au-result-lprobe",
		];
		for (const step of LAYOUT_STEPS) {
			if (own.includes(step.name)) continue;
			if (step.name.startsWith("au-clos") || !judged.has(step.name)) continue;
			expect(step).toEqual(judged.get(step.name) as (typeof LAYOUT_STEPS)[0]);
		}
		expect(names(LAYOUT_STEPS).filter((n) => own.includes(n))).toEqual(own);
	});

	test("opens a tab, a window and a tab of that window with no undo, then quits by the app's own command", () => {
		const tools =
			LAYOUT_STEPS.find((s) => s.name === "au-layout-tools")?.script ?? "";
		const order = [
			'ask open tab "$S/work/l-ta" "$me"',
			'ask open window "$S/work/l-w1" "$me"',
			'ask open tab "$S/work/l-t1" "$id_w1"',
			"ask quit",
		].map((t) => tools.indexOf(t));
		expect(order.every((i) => i >= 0)).toBe(true);
		expect([...order].sort((a, b) => a - b)).toEqual(order);
		expect(tools).not.toContain("undo");
		const result = LAYOUT_STEPS.find((s) => s.name === "au-result-layout");
		expect(result?.ends).toBe("script");
	});

	test("is no judged run and has a digest of its own", () => {
		for (const run of Object.keys(LAYOUT_RUNS))
			expect(Object.keys(AUTO_RUNS)).not.toContain(run);
		expect([stepsDigest("script"), stepsDigest("shell")]).not.toContain(
			layoutDigest(),
		);
	});
});
