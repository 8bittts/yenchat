import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	WATCH_JUDGES,
	watchRowsFindingsOf,
	watchRowsText,
} from "../scripts/rebuild/105-guest-telemetry-watch";
import {
	CHUNK_SECONDS,
	GAP_SLACK_SECONDS,
	HOUR_SECONDS,
	judgeWatch,
	paneLines,
	probeLine,
	readingsOf,
	STAND_IN,
	shellLines,
	TW_DIR,
	TW_RUNS,
	TW_TAILSCALE,
	TW_TAILSCALE_LOG,
	type WatchRecord,
	watchFindings,
	watchSteps,
} from "../scripts/rebuild/lib/guest-telemetry-watch";

// Each case starts shells or tools, which are slow on a busy Mac.
setDefaultTimeout(60_000);

// S9m, the lead's ruling on EPV-no-account-no-telemetry: the row keeps its
// hour. The watch is its own run, coded and not run, so it can go in an
// unattended queue: every reading carries the guest clock, and the watch fails
// when it is shorter than the hour or has a gap. The control is a short watch
// that must fail for that reason.
//
// EPV-discovery-on-request rides the same hour: a stand-in Tailscale CLI that
// counts its runs, reached through YEN_TAILSCALE_BIN, which the launch passes
// with open --env. The candidate's pane only checks that the variable reached
// the copy; the control's pane runs the stand-in once, so its count must rise.

const ROOT = join(import.meta.dir, "..");
const COMMIT = "abc1234";
const reading = (t: number, over: Partial<Record<string, string>> = {}) =>
	[t, over.l ?? "0", over.b ?? "0", over.a ?? "yes", over.s ?? "55"].join("|");
const record = (
	id: string,
	seconds: number,
	edit: (r: string[]) => string[] = (r) => r,
): WatchRecord => {
	const start = 1_000_000;
	const rows: string[] = [];
	for (let t = start + CHUNK_SECONDS; t <= start + seconds; t += CHUNK_SECONDS)
		rows.push(reading(t));
	const kv: Record<string, string> = { watch_start: String(start) };
	for (const [i, r] of edit(rows).entries()) kv[`reading_${i + 1}`] = r;
	const control = TW_RUNS[id]?.control ?? false;
	return {
		id,
		control,
		copy: { commit: COMMIT, version: "2.000", exe_sha256: "0".repeat(64) },
		watch: readingsOf(kv),
		steps: {
			"tw-end": {
				ended: "yes",
				tailscale_wired: "yes",
				tailscale_runs: control ? "1" : "0",
				tailscale_app_runs: "0",
			},
		},
	};
};
const holds = (r: WatchRecord) =>
	Object.fromEntries(judgeWatch(r).map((f) => [f.fact, f.holds]));
const endOf = (r: WatchRecord) => r.steps["tw-end"] as Record<string, string>;

describe("the telemetry watch runs", () => {
	test("watch the hour in the candidate and a short watch in the control", () => {
		expect(HOUR_SECONDS).toBe(3600);
		expect(TW_RUNS["tw-candidate"]).toEqual({ control: false, seconds: 3600 });
		expect(TW_RUNS["tw-control"]?.control).toBe(true);
		expect(TW_RUNS["tw-control"]?.seconds).toBeLessThan(HOUR_SECONDS);
	});

	test("hold every fact for an hour of clean readings and no stand-in run", () => {
		expect(holds(record("tw-candidate", 3600))).toEqual({
			"watch-hour": true,
			"no-telemetry": true,
			"no-discovery": true,
		});
	});

	test("fail the hour when the watch is shorter or has a gap", () => {
		expect(holds(record("tw-candidate", 3540))["watch-hour"]).toBe(false);
		const gap = record("tw-candidate", 3600, (r) =>
			r.filter((_, i) => i !== 30),
		);
		expect(holds(gap)["watch-hour"]).toBe(false);
		expect(CHUNK_SECONDS + GAP_SLACK_SECONDS).toBeLessThan(2 * CHUNK_SECONDS);
		const late = record("tw-candidate", 3600, (r) => r.slice(1));
		expect(holds(late)["watch-hour"]).toBe(false);
		expect(holds(record("tw-candidate", 3600, () => []))["watch-hour"]).toBe(
			false,
		);
	});

	test("fail no-telemetry on a remote end, a listener, a dead app or an empty sample", () => {
		for (const over of [{ b: "1" }, { l: "1" }, { a: "no" }, { s: "0" }]) {
			const r = record("tw-candidate", 3600, (rows) =>
				rows.map((x, i) =>
					i === 10 ? reading(Number(x.split("|")[0]), over) : x,
				),
			);
			expect({ over, holds: holds(r)["no-telemetry"] }).toEqual({
				over,
				holds: false,
			});
		}
	});

	test("let the control stand only when it fails the hour by its length", () => {
		const short = record("tw-control", TW_RUNS["tw-control"]?.seconds ?? 0);
		expect(holds(short)["watch-hour"]).toBe(false);
		expect(watchFindings(short, COMMIT)).toEqual([]);
		expect(watchFindings(record("tw-control", 3600), COMMIT)).toEqual([
			"tw-control: the control does not fail watch-hour by its length",
		]);
		const gap = record("tw-control", 300, (r) => r.filter((_, i) => i !== 2));
		expect(watchFindings(gap, COMMIT)).toEqual([
			"tw-control: the control does not fail watch-hour by its length",
		]);
	});

	test("let a record stand only for the signed commit and a copy ended by SIGTERM", () => {
		const r = record("tw-candidate", 3600);
		expect(watchFindings(r, COMMIT)).toEqual([]);
		r.copy.commit = "fffffff";
		endOf(r).ended = "no";
		expect(watchFindings(r, COMMIT)).toEqual([
			"tw-candidate: the copy carries commit fffffff, not abc1234",
			"tw-candidate: the copy did not end by SIGTERM",
		]);
	});
});

describe("the discovery count of the watch", () => {
	test("fail no-discovery on any stand-in run, a missing count or a stand-in that never reached the copy", () => {
		const one = record("tw-candidate", 3600);
		endOf(one).tailscale_runs = "1";
		expect(holds(one)["no-discovery"]).toBe(false);
		const none = record("tw-candidate", 3600);
		const { tailscale_runs: _, ...countless } = endOf(none);
		none.steps["tw-end"] = countless;
		expect(holds(none)["no-discovery"]).toBe(false);
		const cut = record("tw-candidate", 3600);
		endOf(cut).tailscale_wired = "no";
		expect(holds(cut)["no-discovery"]).toBe(false);
		expect(watchFindings(cut, COMMIT)).toEqual([
			"tw-candidate: the Tailscale stand-in did not reach the copy's environment",
		]);
		expect(watchFindings(none, COMMIT)).toEqual([
			"tw-candidate: the record has no stand-in run count",
		]);
	});

	test("let the control stand only when its stand-in counted a run", () => {
		const live = record("tw-control", 300);
		expect(holds(live)["no-discovery"]).toBe(false);
		expect(watchFindings(live, COMMIT)).toEqual([]);
		const dead = record("tw-control", 300);
		endOf(dead).tailscale_runs = "0";
		expect(holds(dead)["no-discovery"]).toBe(true);
		expect(watchFindings(dead, COMMIT)).toEqual([
			"tw-control: the control's stand-in recorded no run",
		]);
	});

	test("find a record of the shape before the count as not standing", () => {
		for (const id of Object.keys(TW_RUNS)) {
			const old = record(id, TW_RUNS[id]?.seconds ?? 0);
			old.steps["tw-end"] = { ended: "yes", marker: "tw-end" };
			expect(watchFindings(old, COMMIT)).toEqual([
				`${id}: the record has no stand-in run count`,
				`${id}: the Tailscale stand-in did not reach the copy's environment`,
			]);
		}
	});

	test("the stand-in counts each run with its arguments and reports a running Tailscale with no peers", () => {
		const dir = mkdtempSync(join(tmpdir(), "yen-tw-stand-in-"));
		mkdirSync(join(dir, "bin"));
		mkdirSync(join(dir, "out"));
		const bin = join(dir, "bin/tailscale");
		writeFileSync(bin, STAND_IN, { mode: 0o755 });
		const r = spawnSync(bin, ["status", "--json"], {
			encoding: "utf8",
			env: { NODE_ENV: "test", PATH: "/usr/bin:/bin", TAILSCALE_BE_CLI: "1" },
		});
		expect(r.status).toBe(0);
		const status = JSON.parse(r.stdout) as Record<string, unknown>;
		// The shape TailscaleDiscovery.parseStatus reads as .running(peers: [])
		// (TailscaleDiscoveryTests.runningWithNoPeersListsNone).
		expect(status).toEqual({
			BackendState: "Running",
			Self: { ID: "nSelf", UserID: 1, OS: "macOS" },
			Peer: null,
		});
		spawnSync(
			bin,
			["--socket=/var/run/tailscaled.socket", "status", "--json"],
			{
				encoding: "utf8",
				env: { NODE_ENV: "test", PATH: "/usr/bin:/bin" },
			},
		);
		const log = readFileSync(join(dir, "out/tailscale-runs.log"), "utf8")
			.trim()
			.split("\n");
		expect(log).toHaveLength(2);
		expect(log[0]).toMatch(/^run\|status --json\|be_cli=1\|parent=.+$/);
		expect(log[1]).toMatch(
			/^run\|--socket=\/var\/run\/tailscaled\.socket status --json\|be_cli=\|parent=.+$/,
		);
		const sh = spawnSync("/bin/sh", ["-n"], {
			input: STAND_IN,
			encoding: "utf8",
		});
		expect(sh.status).toBe(0);
		expect(TW_TAILSCALE).toBe(`${TW_DIR}/bin/tailscale`);
		expect(TW_TAILSCALE_LOG).toBe(`${TW_DIR}/out/tailscale-runs.log`);
	});

	test("the candidate's pane only checks the variable; the control's pane runs the stand-in once as the copy would", () => {
		const candidate = probeLine(false);
		expect(candidate).toContain(`"$YEN_TAILSCALE_BIN" == "${TW_TAILSCALE}"`);
		expect(candidate).toContain('-x "$YEN_TAILSCALE_BIN"');
		expect(candidate).not.toContain("status --json");
		const control = probeLine(true);
		expect(control).toContain(
			'TAILSCALE_BE_CLI=1 "$YEN_TAILSCALE_BIN" status --json > /dev/null',
		);
		for (const run of Object.keys(TW_RUNS)) {
			const lines = paneLines(run);
			expect(lines[0]).toBe(probeLine(TW_RUNS[run]?.control ?? false));
			expect(lines.slice(1)).toEqual(shellLines(TW_RUNS[run]?.seconds ?? 0));
			const zsh = spawnSync("/bin/zsh", ["-n"], {
				input: lines.join("\n"),
				encoding: "utf8",
			});
			expect(zsh.status).toBe(0);
		}
	});

	test("the tools write the stand-in before the launch, the launch passes it with open --env, and the end counts its runs", () => {
		for (const run of Object.keys(TW_RUNS)) {
			const steps = watchSteps("a".repeat(64), run);
			const script = (name: string) =>
				steps.find((s) => s.name === name)?.script ?? "";
			expect(script("tw-tools")).toContain(STAND_IN.trim());
			expect(script("tw-tools")).toContain(`: > "${TW_TAILSCALE_LOG}"`);
			expect(script("tw-tools")).toContain(paneLines(run).join("\n"));
			expect(script("tw-tools")).toContain(
				'echo "reason=the Tailscale stand-in is not an executable sh script"',
			);
			expect(script("tw-launch")).toContain(
				`open --env YEN_TAILSCALE_BIN=${TW_TAILSCALE} -a`,
			);
			const end = script("tw-end");
			expect(end.indexOf("kill -TERM")).toBeLessThan(
				end.indexOf("tailscale_runs="),
			);
			expect(end).toContain("tailscale_runs=");
			expect(end).toContain("tailscale_app_runs=");
			expect(end).toContain("tailscale_wired=");
			expect(end.trim().split("\n").at(-1)).toBe('echo "marker=tw-end"');
		}
	});
});

describe("the telemetry watch steps", () => {
	const steps = (control: boolean) =>
		watchSteps("a".repeat(64), control ? "tw-control" : "tw-candidate");

	test("run tools, the copy, the launch, the watch and the end, in order", () => {
		expect(steps(false).map((s) => s.name)).toEqual([
			"tw-tools",
			"tw-app",
			"tw-launch",
			"tw-watch",
			"tw-end",
		]);
		const watch = steps(false).find((s) => s.name === "tw-watch");
		expect(watch?.seconds).toBeGreaterThan(HOUR_SECONDS);
	});

	test("read the guest clock for each reading and track the copy with the privacy tracker", () => {
		const watch = steps(false).find((s) => s.name === "tw-watch")?.script;
		expect(watch).toContain("date +%s");
		expect(watch).toContain(`end=$((start + ${HOUR_SECONDS}))`);
		expect(watch).toContain('perl "$TW/track.pl"');
		const control = steps(true).find((s) => s.name === "tw-watch")?.script;
		expect(control).toContain(
			`end=$((start + ${TW_RUNS["tw-control"]?.seconds}))`,
		);
	});

	test("type shell lines for longer than the watch", () => {
		for (const run of Object.keys(TW_RUNS)) {
			const lines = shellLines(TW_RUNS[run]?.seconds ?? 0);
			expect(lines.length * 5).toBeGreaterThan(TW_RUNS[run]?.seconds ?? 0);
			const zsh = spawnSync("/bin/zsh", ["-n"], {
				input: lines.join("\n"),
				encoding: "utf8",
			});
			expect(zsh.status).toBe(0);
		}
	});

	test("are valid sh, answer no prompt and send no Apple event", () => {
		for (const control of [false, true])
			for (const s of steps(control)) {
				const sh = spawnSync("/bin/sh", ["-n"], {
					input: s.script,
					encoding: "utf8",
				});
				expect({ step: s.name, status: sh.status }).toEqual({
					step: s.name,
					status: 0,
				});
				expect(s.script).not.toContain("tccutil");
				expect(s.script).not.toContain("TCC.db");
				expect(s.script).not.toContain("tell application");
				expect(s.script).not.toContain("StrictHostKeyChecking");
			}
	});
});

describe("the row of the telemetry watch", () => {
	const path = "rebuild/rows/entry-privacy.jsonl";

	test("judge EPV-no-account-no-telemetry by both facts and the control", () => {
		expect(WATCH_JUDGES["EPV-no-account-no-telemetry"]).toEqual({
			by: [
				{ run: "tw-candidate", facts: ["watch-hour", "no-telemetry"] },
				{ run: "tw-control", facts: [] },
			],
		});
	});

	test("judge EPV-discovery-on-request by the hour and the count, and wait for a person for the rest", () => {
		const judge = WATCH_JUDGES["EPV-discovery-on-request"];
		expect(judge?.by).toEqual([
			{ run: "tw-candidate", facts: ["watch-hour", "no-discovery"] },
			{ run: "tw-control", facts: [] },
		]);
		expect(judge?.waits?.for).toBe("a person");
		expect(judge?.waits?.reason).toContain("open Hosts once");
		expect(judge?.waits?.reason).toContain(
			"not that the copy's own discovery reaches it",
		);
		expect(Object.keys(WATCH_JUDGES).sort()).toEqual([
			"EPV-discovery-on-request",
			"EPV-no-account-no-telemetry",
		]);
	});

	test("change only its rows: pass and the observed half with both records, pending without", () => {
		const text = readFileSync(join(ROOT, path), "utf8");
		const before = text.trim().split("\n");
		const id = "EPV-no-account-no-telemetry";
		const discovery = "EPV-discovery-on-request";
		const rowOf = (out: string, which: string) =>
			out
				.trim()
				.split("\n")
				.map(
					(l) =>
						JSON.parse(l) as { id: string; status: string; notes?: string },
				)
				.find((r) => r.id === which);
		const statusOf = (out: string) => rowOf(out, id)?.status;
		const pass = watchRowsText(
			text,
			[
				record("tw-candidate", 3600),
				record("tw-control", TW_RUNS["tw-control"]?.seconds ?? 0),
			],
			COMMIT,
		);
		expect(statusOf(pass)).toBe("pass");
		expect(statusOf(watchRowsText(text, [], COMMIT))).toBe("pending");
		expect(rowOf(pass, discovery)?.status).toBe("pending");
		expect(rowOf(pass, discovery)?.notes).toContain(
			"Pending: waits for a person.",
		);
		expect(rowOf(pass, discovery)?.notes).toContain(
			"The observed half holds in tw-candidate (watch-hour, no-discovery) and tw-control (the control stands).",
		);
		const out = pass.trim().split("\n");
		expect(out).toHaveLength(before.length);
		for (const [i, line] of out.entries())
			if (
				!line.includes(`"id":"${id}"`) &&
				!line.includes(`"id":"${discovery}"`)
			)
				expect(line).toBe(before[i] ?? "");
		expect(watchRowsFindingsOf(ROOT)).toEqual([]);
	});

	test("has its two rows in the scripts readme", () => {
		const readme = readFileSync(
			join(ROOT, "scripts/00-scripts-readme.md"),
			"utf8",
		);
		expect(readme).toContain(
			"| `rebuild/105-guest-telemetry-watch.ts --run <tw-run> --ssh <t> ...`",
		);
		expect(readme).toContain(
			"| `rebuild/105-guest-telemetry-watch.ts [--check]`",
		);
	});
});
