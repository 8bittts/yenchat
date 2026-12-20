import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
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
	readingsOf,
	shellLines,
	TW_RUNS,
	type WatchRecord,
	watchFindings,
	watchSteps,
} from "../scripts/rebuild/lib/guest-telemetry-watch";

// S9m, the lead's ruling on EPV-no-account-no-telemetry: the row keeps its
// hour. The watch is its own run, coded and not run, so it can go in an
// unattended queue: every reading carries the guest clock, and the watch fails
// when it is shorter than the hour or has a gap. The control is a short watch
// that must fail for that reason.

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
	return {
		id,
		control: TW_RUNS[id]?.control ?? false,
		copy: { commit: COMMIT, version: "2.000", exe_sha256: "0".repeat(64) },
		watch: readingsOf(kv),
		steps: { "tw-end": { ended: "yes" } },
	};
};
const holds = (r: WatchRecord) =>
	Object.fromEntries(judgeWatch(r).map((f) => [f.fact, f.holds]));

describe("the telemetry watch runs", () => {
	test("watch the hour in the candidate and a short watch in the control", () => {
		expect(HOUR_SECONDS).toBe(3600);
		expect(TW_RUNS["tw-candidate"]).toEqual({ control: false, seconds: 3600 });
		expect(TW_RUNS["tw-control"]?.control).toBe(true);
		expect(TW_RUNS["tw-control"]?.seconds).toBeLessThan(HOUR_SECONDS);
	});

	test("hold both facts for an hour of clean readings", () => {
		expect(holds(record("tw-candidate", 3600))).toEqual({
			"watch-hour": true,
			"no-telemetry": true,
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
		r.steps["tw-end"] = { ended: "no" };
		expect(watchFindings(r, COMMIT)).toEqual([
			"tw-candidate: the copy carries commit fffffff, not abc1234",
			"tw-candidate: the copy did not end by SIGTERM",
		]);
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
		expect(WATCH_JUDGES).toEqual({
			"EPV-no-account-no-telemetry": {
				by: [
					{ run: "tw-candidate", facts: ["watch-hour", "no-telemetry"] },
					{ run: "tw-control", facts: [] },
				],
			},
		});
	});

	test("change only that row: pass with both records, pending without", () => {
		const text = readFileSync(join(ROOT, path), "utf8");
		const before = text.trim().split("\n");
		const id = "EPV-no-account-no-telemetry";
		const statusOf = (out: string) =>
			out
				.trim()
				.split("\n")
				.map((l) => JSON.parse(l) as { id: string; status: string })
				.find((r) => r.id === id)?.status;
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
		const out = pass.trim().split("\n");
		expect(out).toHaveLength(before.length);
		for (const [i, line] of out.entries())
			if (!line.includes(`"id":"${id}"`)) expect(line).toBe(before[i] ?? "");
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
